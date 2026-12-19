import { synth } from '../audio/synth';
import { CLASSES, HORDE_AUGMENTS } from '../data/classes';
import { GADGETS } from '../data/gadgets';
import type { AbilityPadElements } from '../input/InputManager';
import type {
  BotCallout,
  BrawlerMatchStats,
  BrawlerState,
  ClassId,
  GadgetId,
  HordeAugmentId,
  KillFeedEntry,
  OutbreakPrompt,
  OutbreakState,
  SettingsState,
  SimulationSnapshot,
  TeamId,
} from '../types';
import { TacticalMinimap } from './Minimap';
import { SettingsModal } from './SettingsModal';
import { hideTooltip, initCyberTooltips } from './tooltip';
import {
  getHordeMasterySummary,
  getLastMatchDifficulty,
  loadCareerStats,
  loadSettings,
  onGamepadStateChange,
  onSettingsChange,
  recordCareerMatch,
  saveSettings,
  syncExternalSettings,
} from './uiState';
import './ui.css';

export interface HudOptions {
  parent: HTMLElement;
  onPauseToggle: () => void;
  onResume: () => void;
  onPlayAgain: () => void;
  onBackToLobby: () => void;
  /** Dead Circuit: start the next round early during intermission. */
  onStartNextRound?: () => void;
}

const FLASH_MAX_COOLDOWN = 10;
const BLEEDOUT_MAX_SEC = 30;
const COUNTER_DURATION_MS = 900;
const COUNTER_STAGGER_MS = 70;
const RING_RADIUS = 46;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function formatTimer(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatCompactNum(val: number): string {
  const n = Math.round(val);
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString();
}

function createRingSvg(strokeColor: string): {
  svg: SVGSVGElement;
  progressCircle: SVGCircleElement;
} {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.classList.add('ability-ring-svg');

  const track = document.createElementNS(ns, 'circle');
  track.setAttribute('cx', '50');
  track.setAttribute('cy', '50');
  track.setAttribute('r', String(RING_RADIUS));
  track.setAttribute('fill', 'none');
  track.setAttribute('stroke', 'rgba(255,255,255,0.12)');
  track.setAttribute('stroke-width', '6');

  const progressCircle = document.createElementNS(ns, 'circle');
  progressCircle.setAttribute('cx', '50');
  progressCircle.setAttribute('cy', '50');
  progressCircle.setAttribute('r', String(RING_RADIUS));
  progressCircle.setAttribute('fill', 'none');
  progressCircle.setAttribute('stroke', strokeColor);
  progressCircle.setAttribute('stroke-width', '6');
  progressCircle.setAttribute('stroke-linecap', 'round');
  progressCircle.setAttribute(
    'stroke-dasharray',
    RING_CIRCUMFERENCE.toFixed(2)
  );
  progressCircle.setAttribute('stroke-dashoffset', '0');

  svg.append(track, progressCircle);
  return { svg, progressCircle };
}

export class Hud {
  private readonly root: HTMLDivElement;
  private readonly onPauseToggle: () => void;
  private readonly onResume: () => void;
  private readonly onPlayAgain: () => void;
  private readonly onBackToLobby: () => void;
  private readonly onStartNextRound?: () => void;
  private readonly minimap: TacticalMinimap;
  private readonly settingsModal: SettingsModal;
  private readonly unsubSettings: () => void;
  private readonly unsubGamepad: () => void;
  private readonly handlePostMatchKeyDown: (e: KeyboardEvent) => void;

  // Top scoreboard
  private blueSideLabelEl!: HTMLSpanElement;
  private redSideLabelEl!: HTMLSpanElement;
  private blueScoreEl!: HTMLSpanElement;
  private redScoreEl!: HTMLSpanElement;
  private timerEl!: HTMLSpanElement;
  private modeTagEl!: HTMLDivElement;
  private winBannerEl!: HTMLDivElement;
  private controlBarEl!: HTMLDivElement;
  private controlBlueFillEl!: HTMLDivElement;
  private controlRedFillEl!: HTMLDivElement;
  private controlBadgeEl!: HTMLSpanElement;
  private hordeBarEl!: HTMLDivElement;
  private hordeWaveEl!: HTMLSpanElement;
  private hordeRemainingEl!: HTMLSpanElement;
  private hordeIntermissionEl!: HTMLSpanElement;
  private hordeSectorWrapEl!: HTMLDivElement;
  private hordeStageTitleEl!: HTMLDivElement;
  private hordeSectorFillEl!: HTMLDivElement;
  private hordeSectorPctEl!: HTMLSpanElement;
  private hordeStatusChipsEl!: HTMLDivElement;
  private phoenixCorePillEl!: HTMLSpanElement;
  private hordePerkBadgeEl!: HTMLSpanElement;
  private hordeAugmentsRowEl!: HTMLDivElement;
  private bossHpWrapEl!: HTMLDivElement;
  private bossNameEl!: HTMLSpanElement;
  private bossHpValEl!: HTMLSpanElement;
  private bossHpFillEl!: HTMLDivElement;
  private augmentDraftOverlayEl!: HTMLDivElement;
  private augmentDraftTimerEl!: HTMLSpanElement;
  private augmentDraftGridEl!: HTMLDivElement;
  private calloutBannerEl!: HTMLDivElement;
  private countdownEl!: HTMLDivElement;
  private muteChipBtn!: HTMLButtonElement;
  private hudGamepadPillEl!: HTMLSpanElement;
  private killFeedEl!: HTMLDivElement;

  // Dead Circuit (outbreak) HUD
  private outbreakHudEl!: HTMLDivElement;
  private outbreakRoundEl!: HTMLSpanElement;
  private outbreakTypeEl!: HTMLSpanElement;
  private outbreakTitleEl!: HTMLSpanElement;
  private outbreakRemainingEl!: HTMLSpanElement;
  private outbreakIntermissionEl!: HTMLSpanElement;
  private salvageValEl!: HTMLSpanElement;
  private doubleSalvageChipEl!: HTMLSpanElement;
  private overclockChipEl!: HTMLSpanElement;
  private breachRowEl!: HTMLDivElement;
  private nextRoundBtn!: HTMLButtonElement;
  private promptEl!: HTMLDivElement;
  private promptLabelEl!: HTMLDivElement;
  private promptDetailEl!: HTMLDivElement;
  private promptCostEl!: HTMLSpanElement;
  private promptKeyEl!: HTMLSpanElement;
  private promptBarFillEl!: HTMLDivElement;
  private squadStatusEl!: HTMLDivElement;
  private calloutFeedEl!: HTMLDivElement;
  private downedOverlayEl!: HTMLDivElement;
  private downedTitleEl!: HTMLDivElement;
  private downedTimerEl!: HTMLSpanElement;
  private downedBarFillEl!: HTMLDivElement;
  private downedHintEl!: HTMLDivElement;
  private outbreakBannerEl!: HTMLDivElement;
  private letterboxEl!: HTMLDivElement;
  private letterboxHintEl!: HTMLDivElement;
  private interactBtn!: HTMLButtonElement;

  // Pause overlay
  private pauseOverlayEl!: HTMLDivElement;
  private pauseMuteBtn!: HTMLButtonElement;

  // Bottom-right ability cluster
  private attackBtn!: HTMLButtonElement;
  private attackLabelEl!: HTMLSpanElement;
  private superBtn!: HTMLButtonElement;
  private superRingCircle!: SVGCircleElement;
  private flashBtn!: HTMLButtonElement;
  private flashRingCircle!: SVGCircleElement;
  private flashCdTextEl!: HTMLSpanElement;
  private gadgetBtn!: HTMLButtonElement;
  private gadgetRingCircle!: SVGCircleElement;
  private gadgetIconEl!: HTMLImageElement;
  private gadgetCdTextEl!: HTMLSpanElement;

  // Match End overlay
  private matchEndOverlayEl!: HTMLDivElement;
  private matchEndResultEl!: HTMLHeadingElement;
  private matchEndReasonEl!: HTMLParagraphElement;
  private masteryUnlockBannerEl!: HTMLDivElement;
  private mvpSpotlightEl!: HTMLDivElement;
  private matchEndTableBodyEl!: HTMLTableSectionElement;
  private careerSummaryEl!: HTMLDivElement;
  private outbreakSummaryEl!: HTMLDivElement;

  // Diff caches to avoid DOM churn every frame
  private lastBlueLabelText = 'BLUE';
  private lastRedLabelText = 'RED';
  private lastModeTagText = '';
  private lastBlueScoreText = '';
  private lastRedScoreText = '';
  private lastTimerText = '';
  private lastBannerKey = '';
  private lastControlKey = '';
  private lastHordeKey = '';
  private lastSectorKey = '';
  private lastHordeChipsKey = '';
  private lastAugmentsKey = '';
  private lastDraftChoicesKey = '';
  private lastDraftTimerText = '';
  private lastBossKey = '';
  private lastCountdownText = '';
  private lastKillFeedKey = '';
  private lastHasAmmo: boolean | null = null;
  private lastSuperReady: boolean | null = null;
  private lastSuperOffset = '';
  private lastFlashCooldown: boolean | null = null;
  private lastFlashOffset = '';
  private lastFlashSecText = '';
  private lastGadgetCooldown: boolean | null = null;
  private lastGadgetReady: boolean | null = null;
  private lastGadgetOffset = '';
  private lastGadgetSecText = '';
  private lastGadgetId: GadgetId | null = null;
  private lastGadgetCharges = -1;
  private lastAbilityClassId: ClassId | null = null;
  private lastAttackModeKey = '';
  private gameOverRendered = false;

  // Callout tracking
  private lastMultiKill = 0;
  private lastKillStreak = 0;
  private lastOvercharged = false;
  private lastControlTeam: TeamId | null = null;
  private lastHordeWave = 0;
  private lastHordeBoss = false;
  private lastHordeBossEnraged = false;
  private lastHordeIntermission = false;
  private lastHyperSurge = false;
  private lastPhoenixCharges = -1;
  private calloutExpiresAt = 0;
  private lastCalloutVisible = false;

  // Dead Circuit diff caches
  private lastOutbreakKey = '';
  private lastBreachKey = '';
  private lastPromptKey = '';
  private lastSquadKey = '';
  private lastCalloutFeedKey = '';
  private lastDownedKey = '';
  private lastOutbreakBannerKey = '';
  private lastLetterboxKey = '';
  private lastNextRoundKey = '';
  private lastInteractBtnVisible: boolean | null = null;
  private lastCountdownPop = false;
  private outbreakBannerUntil = 0;
  private outbreakBannerKind: 'clear' | 'start' = 'start';
  private lastOutbreakRound = 0;
  private matchEndHold = false;
  private lastOutbreakIntermission = false;
  private lastOutbreakWiped = false;
  private lastBreachedIds = '';
  private counterRafId = 0;
  private counterTargets: Array<{ el: HTMLElement; to: number; delay: number; format: (v: number) => string }> = [];

  constructor(options: HudOptions) {
    initCyberTooltips();
    loadSettings();
    this.onPauseToggle = options.onPauseToggle;
    this.onResume = options.onResume;
    this.onPlayAgain = options.onPlayAgain;
    this.onBackToLobby = options.onBackToLobby;
    this.onStartNextRound = options.onStartNextRound;

    this.minimap = new TacticalMinimap();

    this.root = document.createElement('div');
    this.root.className = 'hud-layer hidden';
    this.buildDom();
    options.parent.appendChild(this.root);

    this.settingsModal = new SettingsModal({ parent: this.root });

    this.minimap.setEnabled(loadSettings().showMinimap);
    this.unsubSettings = onSettingsChange((s) => {
      this.minimap.setEnabled(s.showMinimap);
      this.syncMuteButton();
    });

    this.unsubGamepad = onGamepadStateChange((connected) => {
      this.hudGamepadPillEl.classList.toggle('hidden', !connected);
    });

    this.handlePostMatchKeyDown = (e: KeyboardEvent): void => {
      if (!this.gameOverRendered || this.root.classList.contains('hidden')) return;
      if (this.settingsModal.isOpen()) {
        if (e.code === 'KeyR' || e.code === 'Space') {
          e.stopImmediatePropagation();
        }
        return;
      }
      if (e.code === 'KeyR' || e.code === 'Space') {
        e.preventDefault();
        synth.unlock();
        synth.play('uiClick');
        this.onPlayAgain();
      }
    };
    window.addEventListener('keydown', this.handlePostMatchKeyDown);
  }

  public applySettings(settings: SettingsState): void {
    const merged = syncExternalSettings(settings);
    this.minimap.setEnabled(merged.showMinimap);
    this.syncMuteButton();
  }

  public show(): void {
    this.root.classList.remove('hidden');
    this.gameOverRendered = false;
    this.matchEndOverlayEl.classList.add('hidden');
    this.pauseOverlayEl.classList.add('hidden');
    this.augmentDraftOverlayEl.classList.add('hidden');
    this.lastDraftChoicesKey = '';
    this.settingsModal.close();
    this.minimap.reset();
    this.minimap.setEnabled(loadSettings().showMinimap);
    this.resetCalloutState();
    this.resetOutbreakState();
    this.stopCounters();
    this.setLetterbox(false);
    this.syncMuteButton();
  }

  public hide(): void {
    hideTooltip();
    this.settingsModal.close();
    this.root.classList.add('hidden');
    this.matchEndOverlayEl.classList.add('hidden');
    this.pauseOverlayEl.classList.add('hidden');
    this.augmentDraftOverlayEl.classList.add('hidden');
    this.gameOverRendered = false;
    this.stopCounters();
    this.setLetterbox(false);
  }

  /** Cinematic bars (intro flyover + final-kill slow motion). Dirty-checked. */
  public setLetterbox(active: boolean, hint = ''): void {
    const key = `${active ? 1 : 0}|${hint}`;
    if (key === this.lastLetterboxKey) return;
    this.lastLetterboxKey = key;
    this.letterboxEl.classList.toggle('hidden', !active);
    this.letterboxEl.classList.toggle('is-slowmo', active && hint.length === 0);
    if (this.letterboxHintEl.textContent !== hint) {
      this.letterboxHintEl.textContent = hint;
    }
    this.letterboxHintEl.classList.toggle('hidden', hint.length === 0);
  }

  /**
   * Keeps the post-match overlay hidden while the final-kill slow motion plays.
   * The overlay renders on the first update() after the hold is released.
   */
  public setMatchEndHold(hold: boolean): void {
    this.matchEndHold = hold;
  }

  public setPaused(paused: boolean): void {
    hideTooltip();
    if (!paused) {
      this.settingsModal.close();
    }
    this.pauseOverlayEl.classList.toggle('hidden', !paused);
    this.syncMuteButton();
  }

  public getAbilityPads(): AbilityPadElements {
    return {
      attackEl: this.attackBtn,
      superEl: this.superBtn,
      flashEl: this.flashBtn,
      gadgetEl: this.gadgetBtn,
      interactEl: this.interactBtn,
    };
  }

  public syncMuteButton(): void {
    const muted = synth.isMuted();
    const chipLabel = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
    if (this.muteChipBtn.textContent !== chipLabel) {
      this.muteChipBtn.textContent = chipLabel;
    }
    if (this.pauseMuteBtn.textContent !== chipLabel) {
      this.pauseMuteBtn.textContent = chipLabel;
    }
    this.pauseMuteBtn.classList.toggle('is-muted', muted);
  }

  public update(snapshot: SimulationSnapshot): void {
    // 1. Mode-aware Scoreboard
    const isControl = snapshot.mode === 'control' && snapshot.controlZone !== null;
    const isBounty = snapshot.mode === 'bounty';
    const isHorde = snapshot.mode === 'horde' && snapshot.horde !== null;
    const outbreak = snapshot.outbreak ?? null;
    const isOutbreak = snapshot.mode === 'outbreak' && outbreak !== null;

    const blueLabel = isBounty
      ? `★ YOU:${snapshot.player?.bountyValue ?? 2}`
      : isHorde
        ? 'SQUAD'
        : isOutbreak
          ? 'SALVAGE'
          : 'BLUE';
    const redLabel = isBounty ? 'RED ★' : isHorde || isOutbreak ? 'ZOMBIES' : 'RED';
    if (blueLabel !== this.lastBlueLabelText) {
      this.lastBlueLabelText = blueLabel;
      this.blueSideLabelEl.textContent = blueLabel;
    }
    if (redLabel !== this.lastRedLabelText) {
      this.lastRedLabelText = redLabel;
      this.redSideLabelEl.textContent = redLabel;
    }

    const blueText = isControl
      ? `${Math.min(100, Math.floor(snapshot.controlZone!.blueProgress))}%`
      : isHorde
        ? String(snapshot.horde!.score)
        : isOutbreak
          ? String(outbreak?.salvage ?? 0)
          : String(snapshot.blueScore);
    const redText = isControl
      ? `${Math.min(100, Math.floor(snapshot.controlZone!.redProgress))}%`
      : isOutbreak
        ? String(outbreak?.zombiesRemaining ?? 0)
        : isHorde
          ? String(snapshot.horde!.zombiesRemaining)
          : String(snapshot.redScore);

    if (blueText !== this.lastBlueScoreText) {
      this.lastBlueScoreText = blueText;
      this.blueScoreEl.textContent = blueText;
    }
    if (redText !== this.lastRedScoreText) {
      this.lastRedScoreText = redText;
      this.redScoreEl.textContent = redText;
    }

    const timerText = isOutbreak
      ? formatTimer(snapshot.elapsed)
      : formatTimer(snapshot.matchTimeRemaining);
    if (timerText !== this.lastTimerText) {
      this.lastTimerText = timerText;
      this.timerEl.textContent = timerText;
    }

    const modeTagText =
      snapshot.mode === 'core_grab'
        ? 'CORE GRAB • EXTRACTION'
        : snapshot.mode === 'bounty'
          ? 'BOUNTY • STAR HUNT'
          : snapshot.mode === 'control'
            ? 'CYBER CONTROL • KOTH'
            : snapshot.mode === 'outbreak'
              ? 'DEAD CIRCUIT • ENDLESS SURVIVAL PVE'
              : snapshot.horde?.endless
                ? 'CYBER HORDE • ENDLESS'
                : 'CYBER HORDE • CO-OP PVE';
    if (modeTagText !== this.lastModeTagText) {
      this.lastModeTagText = modeTagText;
      this.modeTagEl.textContent = modeTagText;
    }

    // Update stereo audio listener + adaptive tension music
    if (snapshot.player) {
      synth.setListenerPos(snapshot.player.x, snapshot.player.y);
    }
    const highTension =
      snapshot.phase === 'playing' &&
      (snapshot.blueCountdownTimer > 0 ||
        snapshot.redCountdownTimer > 0 ||
        Boolean(snapshot.controlZone?.overtime) ||
        Boolean(snapshot.horde?.bossActive));
    synth.setMusicTension(highTension);

    // 1b. Cyber Control bar, Cyber Horde wave/boss bars & Dead Circuit HUD
    this.updateControlBar(snapshot);
    this.updateHordeHud(snapshot);
    this.updateOutbreakHud(snapshot);

    // 2. Core Grab 15s win-countdown banner
    let bannerKey = '';
    let bannerClass = 'win-countdown-banner hidden';
    let bannerText = '';
    if (snapshot.blueCountdownTimer > 0 && snapshot.redCountdownTimer <= 0) {
      const sec = snapshot.blueCountdownTimer.toFixed(1);
      bannerKey = `blue:${sec}`;
      bannerClass = 'win-countdown-banner win-countdown-banner--blue';
      bannerText = `BLUE TEAM COUNTDOWN: ${sec}s`;
    } else if (
      snapshot.redCountdownTimer > 0 &&
      snapshot.blueCountdownTimer <= 0
    ) {
      const sec = snapshot.redCountdownTimer.toFixed(1);
      bannerKey = `red:${sec}`;
      bannerClass = 'win-countdown-banner win-countdown-banner--red';
      bannerText = `RED TEAM COUNTDOWN: ${sec}s`;
    } else if (
      snapshot.blueCountdownTimer > 0 &&
      snapshot.redCountdownTimer > 0
    ) {
      bannerKey = 'tie';
      bannerClass = 'win-countdown-banner win-countdown-banner--blue';
      bannerText = 'OVERTIME TIE — CONTESTING CORES!';
    }

    if (bannerKey !== this.lastBannerKey) {
      this.lastBannerKey = bannerKey;
      this.winBannerEl.className = bannerClass;
      if (bannerText !== this.winBannerEl.textContent) {
        this.winBannerEl.textContent = bannerText;
      }
    }

    // 3. Pre-match 3-2-1 countdown (re-triggers the pop animation on every digit)
    let cdText = '';
    if (snapshot.phase === 'countdown') {
      const ceilSec = Math.ceil(snapshot.countdownTimer);
      cdText = ceilSec > 0 ? String(ceilSec) : 'BRAWL!';
    }
    if (cdText !== this.lastCountdownText) {
      this.lastCountdownText = cdText;
      this.countdownEl.textContent = cdText;
      this.countdownEl.classList.toggle('hidden', cdText.length === 0);
      if (cdText.length > 0) {
        this.lastCountdownPop = !this.lastCountdownPop;
        this.countdownEl.classList.toggle('is-pop-a', this.lastCountdownPop);
        this.countdownEl.classList.toggle('is-pop-b', !this.lastCountdownPop);
        this.countdownEl.classList.toggle('is-go', cdText === 'BRAWL!');
      }
    }

    // 4. Kill feed (last 3 entries with class icons)
    this.updateKillFeed(snapshot.killFeed);

    // 5. Tactical Minimap (internally throttled to ~16 Hz)
    this.minimap.update(snapshot);

    // 6. Center-top Multikill / Streak / Event Callout
    this.updateCallouts(snapshot);

    // 7. Player Ability Cluster & Tooltips
    this.updateAbilityCluster(snapshot.player);

    // 8. Match End Overlay
    if (snapshot.phase === 'gameover') {
      if (!this.gameOverRendered && !this.matchEndHold) {
        this.gameOverRendered = true;
        this.pauseOverlayEl.classList.add('hidden');
        this.settingsModal.close();
        this.renderMatchEnd(snapshot);
      }
    } else if (this.gameOverRendered) {
      this.gameOverRendered = false;
      this.matchEndOverlayEl.classList.add('hidden');
    }
  }

  public destroy(): void {
    this.stopCounters();
    window.removeEventListener('keydown', this.handlePostMatchKeyDown);
    this.unsubSettings();
    this.unsubGamepad();
    this.settingsModal.destroy();
    this.root.remove();
  }

  private resetOutbreakState(): void {
    this.lastOutbreakKey = '';
    this.lastBreachKey = '';
    this.lastPromptKey = '';
    this.lastSquadKey = '';
    this.lastCalloutFeedKey = '';
    this.lastDownedKey = '';
    this.lastOutbreakBannerKey = '';
    this.lastNextRoundKey = '';
    this.lastInteractBtnVisible = null;
    this.lastCountdownPop = false;
    this.outbreakBannerUntil = 0;
    this.outbreakBannerKind = 'start';
    this.lastOutbreakRound = 0;
    this.matchEndHold = false;
    this.lastOutbreakIntermission = false;
    this.lastOutbreakWiped = false;
    this.lastBreachedIds = '';
    this.outbreakHudEl.classList.add('hidden');
    this.promptEl.classList.add('hidden');
    this.squadStatusEl.classList.add('hidden');
    this.calloutFeedEl.classList.add('hidden');
    this.downedOverlayEl.classList.add('hidden');
    this.outbreakBannerEl.classList.add('hidden');
    this.nextRoundBtn.classList.add('hidden');
  }

  private resetCalloutState(): void {
    this.lastMultiKill = 0;
    this.lastKillStreak = 0;
    this.lastOvercharged = false;
    this.lastControlTeam = null;
    this.lastHordeWave = 0;
    this.lastHordeBoss = false;
    this.lastHordeBossEnraged = false;
    this.lastHordeIntermission = false;
    this.lastHyperSurge = false;
    this.lastPhoenixCharges = -1;
    this.calloutExpiresAt = 0;
    this.lastCalloutVisible = false;
    this.calloutBannerEl.classList.add('hidden');
  }

  private triggerCallout(
    text: string,
    variant: 'default' | 'overcharge' | 'control' | 'phoenix' = 'default'
  ): void {
    this.calloutBannerEl.textContent = text;
    this.calloutBannerEl.className =
      variant === 'overcharge'
        ? 'hud-callout-banner hud-callout-banner--overcharge'
        : variant === 'control'
          ? 'hud-callout-banner hud-callout-banner--control'
          : variant === 'phoenix'
            ? 'hud-callout-banner hud-callout-banner--phoenix'
            : 'hud-callout-banner';
    this.calloutExpiresAt = performance.now() + 2200;
    this.lastCalloutVisible = true;
  }

  private updateCallouts(snapshot: SimulationSnapshot): void {
    if (snapshot.phase !== 'playing') {
      if (this.lastCalloutVisible) {
        this.lastCalloutVisible = false;
        this.calloutBannerEl.classList.add('hidden');
      }
      return;
    }

    const player = snapshot.player;
    if (player) {
      if (player.multiKillTimer > 0 && player.multiKillCount > this.lastMultiKill) {
        this.lastMultiKill = player.multiKillCount;
        if (player.multiKillCount === 2) this.triggerCallout('⚡ DOUBLE KILL!');
        else if (player.multiKillCount === 3) this.triggerCallout('🔥 TRIPLE KILL!');
        else if (player.multiKillCount >= 4)
          this.triggerCallout(`💥 ${player.multiKillCount}X MEGA KILL!`);
      } else if (player.multiKillTimer <= 0) {
        this.lastMultiKill = 0;
      }

      if (player.killStreak > this.lastKillStreak) {
        this.lastKillStreak = player.killStreak;
        if (player.killStreak === 3) this.triggerCallout('★ KILLING SPREE (3)!');
        else if (player.killStreak === 5) this.triggerCallout('★ RAMPAGE (5)!');
        else if (player.killStreak >= 7 && player.killStreak % 2 === 1)
          this.triggerCallout(`★ UNSTOPPABLE (${player.killStreak})!`);
      } else if (!player.alive) {
        this.lastKillStreak = 0;
      }

      const overcharged = player.overchargeTimer > 0;
      if (overcharged && !this.lastOvercharged) {
        this.triggerCallout('⚡ OVERCHARGE ACTIVE (+20% DMG / +15% SPD)', 'overcharge');
      }
      this.lastOvercharged = overcharged;

      if (snapshot.mode === 'horde') {
        if (
          this.lastPhoenixCharges > 0 &&
          player.phoenixCharges < this.lastPhoenixCharges &&
          player.alive
        ) {
          this.triggerCallout('🔥 PHOENIX REBOOT!', 'phoenix');
        }
        this.lastPhoenixCharges = player.phoenixCharges;
      }
    }

    if (snapshot.controlZone) {
      const ctrl = snapshot.controlZone.controllingTeam;
      if (ctrl && ctrl !== this.lastControlTeam) {
        this.triggerCallout(
          ctrl === 'blue' ? '◈ BLUE TEAM CONTROLS ZONE!' : '◈ RED TEAM CONTROLS ZONE!',
          'control'
        );
      }
      this.lastControlTeam = ctrl;
    }

    if (snapshot.mode === 'core_grab' && snapshot.matchTimeRemaining <= 45) {
      if (!this.lastHyperSurge) {
        this.lastHyperSurge = true;
        this.triggerCallout('⚡ HYPER SURGE! FASTER CORE SPAWNS!', 'overcharge');
      }
    } else {
      this.lastHyperSurge = false;
    }

    if (snapshot.mode === 'horde' && snapshot.horde) {
      const h = snapshot.horde;
      const waveTag = h.endless && h.wave > 5 ? `ENDLESS W${h.wave}` : `WAVE ${h.wave}/${h.maxWaves}`;
      if (h.bossActive && !this.lastHordeBoss) {
        this.triggerCallout(`⚠ BOSS INCOMING: ${h.bossName.toUpperCase()}!`);
      } else if (h.bossActive && h.bossEnraged && !this.lastHordeBossEnraged) {
        this.triggerCallout(`🔥 ${h.bossName.toUpperCase()} ENRAGED!`);
      } else if (h.wave > this.lastHordeWave && h.wave > 0) {
        this.triggerCallout(`☠ ${waveTag} INCOMING!`, 'control');
      } else if (h.intermissionTimer > 0 && !this.lastHordeIntermission && h.wave > 0) {
        this.triggerCallout(`✔ WAVE ${h.wave} CLEARED! (+45% HP)`, 'overcharge');
      }
      this.lastHordeWave = h.wave;
      this.lastHordeBoss = h.bossActive;
      this.lastHordeBossEnraged = h.bossEnraged;
      this.lastHordeIntermission = h.intermissionTimer > 0;
    }

    if (this.lastCalloutVisible && performance.now() > this.calloutExpiresAt) {
      this.lastCalloutVisible = false;
      this.calloutBannerEl.classList.add('hidden');
    }
  }

  private updateHordeHud(snapshot: SimulationSnapshot): void {
    const h = snapshot.horde;
    if (snapshot.mode !== 'horde' || !h) {
      if (this.lastHordeKey !== 'hidden') {
        this.lastHordeKey = 'hidden';
        this.hordeBarEl.classList.add('hidden');
      }
      if (this.lastSectorKey !== 'hidden') {
        this.lastSectorKey = 'hidden';
        this.hordeSectorWrapEl.classList.add('hidden');
      }
      if (this.lastHordeChipsKey !== 'hidden') {
        this.lastHordeChipsKey = 'hidden';
        this.hordeStatusChipsEl.classList.add('hidden');
      }
      if (this.lastAugmentsKey !== 'hidden') {
        this.lastAugmentsKey = 'hidden';
        this.hordeAugmentsRowEl.classList.add('hidden');
      }
      if (this.lastDraftChoicesKey !== 'hidden') {
        this.lastDraftChoicesKey = 'hidden';
        this.augmentDraftOverlayEl.classList.add('hidden');
      }
      if (this.lastBossKey !== 'hidden') {
        this.lastBossKey = 'hidden';
        this.bossHpWrapEl.classList.add('hidden');
      }
      return;
    }

    const player = snapshot.player;
    let blueCount = 0;
    for (let i = 0; i < snapshot.brawlers.length; i++) {
      if (snapshot.brawlers[i].team === 'blue') blueCount++;
    }
    const showPhoenix = Boolean(player && blueCount === 1);
    const phoenixCharges = player?.phoenixCharges ?? 0;
    const perkClass = player?.classId ?? 'brawler';
    const chipsKey = `${showPhoenix ? phoenixCharges : -1}|${perkClass}`;
    if (chipsKey !== this.lastHordeChipsKey) {
      this.lastHordeChipsKey = chipsKey;
      this.hordeStatusChipsEl.classList.remove('hidden');
      if (showPhoenix) {
        this.phoenixCorePillEl.classList.remove('hidden');
        this.phoenixCorePillEl.classList.toggle('is-spent', phoenixCharges <= 0);
        this.phoenixCorePillEl.textContent =
          phoenixCharges > 0 ? '🔥 PHOENIX CORE: READY' : '🔥 PHOENIX: SPENT';
      } else {
        this.phoenixCorePillEl.classList.add('hidden');
      }
      const pDef = CLASSES[perkClass];
      if (pDef?.hordePerk) {
        this.hordePerkBadgeEl.classList.remove('hidden');
        this.hordePerkBadgeEl.style.setProperty('--perk-color', pDef.hordePerk.colorHex);
        this.hordePerkBadgeEl.textContent = `⚡ ${pDef.hordePerk.title.toUpperCase()}`;
        this.hordePerkBadgeEl.dataset.tooltipTitle = `Cyber-Mod: ${pDef.hordePerk.title}`;
        this.hordePerkBadgeEl.dataset.tooltip = pDef.hordePerk.summary;
      } else {
        this.hordePerkBadgeEl.classList.add('hidden');
      }
    }

    const sectorPct = Math.max(0, Math.min(100, Math.round(h.sectorProgress)));
    const sectorKey = `${h.stageTitle}|${sectorPct}`;
    if (sectorKey !== this.lastSectorKey) {
      this.lastSectorKey = sectorKey;
      this.hordeSectorWrapEl.classList.remove('hidden');
      this.hordeStageTitleEl.textContent = h.stageTitle;
      this.hordeSectorFillEl.style.width = `${sectorPct}%`;
      this.hordeSectorPctEl.textContent = `${sectorPct}%`;
    }

    const augs = snapshot.player?.hordeAugments ?? h.selectedAugments ?? [];
    const augKey = augs.join(',');
    if (augKey !== this.lastAugmentsKey) {
      this.lastAugmentsKey = augKey;
      if (augs.length === 0) {
        this.hordeAugmentsRowEl.classList.add('hidden');
        this.hordeAugmentsRowEl.innerHTML = '';
      } else {
        this.hordeAugmentsRowEl.classList.remove('hidden');
        this.hordeAugmentsRowEl.innerHTML = '';
        for (let i = 0; i < augs.length; i++) {
          const id = augs[i] as HordeAugmentId;
          const def = HORDE_AUGMENTS[id];
          if (!def) continue;
          const chip = document.createElement('span');
          chip.className = 'horde-aug-chip';
          chip.style.setProperty('--aug-color', def.colorHex);
          chip.textContent = def.name;
          this.hordeAugmentsRowEl.appendChild(chip);
        }
      }
    }

    const showDraft =
      snapshot.phase === 'playing' &&
      h.augmentDraftActive &&
      h.augmentChoices.length > 0;
    if (!showDraft) {
      if (this.lastDraftChoicesKey !== 'hidden') {
        this.lastDraftChoicesKey = 'hidden';
        this.augmentDraftOverlayEl.classList.add('hidden');
      }
    } else {
      const choicesKey = h.augmentChoices.join('|');
      if (choicesKey !== this.lastDraftChoicesKey) {
        this.lastDraftChoicesKey = choicesKey;
        this.augmentDraftOverlayEl.classList.remove('hidden');
        this.augmentDraftGridEl.innerHTML = '';
        h.augmentChoices.forEach((augId, idx) => {
          const def = HORDE_AUGMENTS[augId];
          if (!def) return;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'augment-choice-btn';
          btn.style.setProperty('--aug-color', def.colorHex);
          btn.setAttribute('data-hud-interactive', 'true');
          btn.innerHTML = `
            <div class="augment-choice-top">
              <span class="augment-choice-tag">${def.tag}</span>
              <span class="augment-choice-key">[${idx + 1}]</span>
            </div>
            <div class="augment-choice-name">${def.name}</div>
            <div class="augment-choice-desc">${def.desc}</div>
          `;
          btn.addEventListener('click', () => {
            synth.unlock();
            synth.play('augmentPick');
            window.dispatchEvent(
              new CustomEvent('gxu:pick-augment', { detail: { id: augId } })
            );
          });
          this.augmentDraftGridEl.appendChild(btn);
        });
      }
      const timerTxt = `${Math.max(0, h.augmentTimer).toFixed(1)}s`;
      if (timerTxt !== this.lastDraftTimerText) {
        this.lastDraftTimerText = timerTxt;
        this.augmentDraftTimerEl.textContent = timerTxt;
      }
    }

    const interText =
      h.intermissionTimer > 0 ? `NEXT WAVE ${h.intermissionTimer.toFixed(1)}s` : '';
    const waveDisplay =
      h.endless && h.wave > 5 ? `ENDLESS W${h.wave}` : `WAVE ${h.wave}/${h.maxWaves}`;
    const hordeKey = `${waveDisplay}|${h.zombiesRemaining}|${h.totalWaveZombies}|${interText}`;
    if (hordeKey !== this.lastHordeKey) {
      this.lastHordeKey = hordeKey;
      this.hordeBarEl.classList.remove('hidden');
      this.hordeWaveEl.textContent = waveDisplay;
      this.hordeRemainingEl.textContent = `LEFT: ${h.zombiesRemaining}/${h.totalWaveZombies}`;
      this.hordeIntermissionEl.textContent = interText;
      this.hordeIntermissionEl.classList.toggle('hidden', interText.length === 0);
    }

    if (!h.bossActive || h.bossMaxHp <= 0) {
      if (this.lastBossKey !== 'hidden') {
        this.lastBossKey = 'hidden';
        this.bossHpWrapEl.classList.add('hidden');
      }
      return;
    }

    const hpNow = Math.max(0, Math.ceil(h.bossHp));
    const hpMax = Math.max(1, Math.ceil(h.bossMaxHp));
    const pct = Math.max(0, Math.min(100, (hpNow / hpMax) * 100)).toFixed(1);
    const bossKey = `${h.bossName}|${h.bossEnraged ? 1 : 0}|${hpNow}|${hpMax}`;
    if (bossKey !== this.lastBossKey) {
      this.lastBossKey = bossKey;
      this.bossHpWrapEl.classList.remove('hidden');
      this.bossNameEl.textContent = h.bossEnraged
        ? `🔥 ${h.bossName.toUpperCase()} [ENRAGED]`
        : `☠ ${h.bossName.toUpperCase()}`;
      this.bossHpValEl.textContent = `${hpNow.toLocaleString()} / ${hpMax.toLocaleString()}`;
      this.bossHpFillEl.style.width = `${pct}%`;
    }
  }

  private updateControlBar(snapshot: SimulationSnapshot): void {
    const cz = snapshot.controlZone;
    if (snapshot.mode !== 'control' || !cz) {
      if (this.lastControlKey !== 'hidden') {
        this.lastControlKey = 'hidden';
        this.controlBarEl.classList.add('hidden');
      }
      return;
    }

    const bluePct = Math.max(0, Math.min(100, Math.round(cz.blueProgress)));
    const redPct = Math.max(0, Math.min(100, Math.round(cz.redProgress)));
    let badgeText = 'ZONE NEUTRAL';
    let badgeMod = '';

    if (cz.overtime) {
      badgeText = 'OVERTIME!';
      badgeMod = 'is-overtime';
    } else if (cz.contested) {
      badgeText = 'CONTESTED';
      badgeMod = 'is-contested';
    } else if (cz.controllingTeam === 'blue') {
      badgeText = `BLUE +${cz.blueCount}`;
      badgeMod = 'is-blue';
    } else if (cz.controllingTeam === 'red') {
      badgeText = `RED +${cz.redCount}`;
      badgeMod = 'is-red';
    }

    const key = `${bluePct}|${redPct}|${badgeText}|${badgeMod}`;
    if (key === this.lastControlKey) return;
    this.lastControlKey = key;

    this.controlBarEl.classList.remove('hidden');
    this.controlBlueFillEl.style.width = `${bluePct}%`;
    this.controlRedFillEl.style.width = `${redPct}%`;
    this.controlBadgeEl.className = badgeMod
      ? `control-status-badge ${badgeMod}`
      : 'control-status-badge';
    this.controlBadgeEl.textContent = badgeText;
  }

  // ================= DEAD CIRCUIT (OUTBREAK) HUD =================

  private updateOutbreakHud(snapshot: SimulationSnapshot): void {
    const o = snapshot.outbreak ?? null;
    const isOutbreak = snapshot.mode === 'outbreak' && o !== null;

    if (this.lastInteractBtnVisible !== isOutbreak) {
      this.lastInteractBtnVisible = isOutbreak;
      this.interactBtn.classList.toggle('hidden', !isOutbreak);
    }

    if (!isOutbreak || !o) {
      if (this.lastOutbreakKey !== 'hidden') {
        this.lastOutbreakKey = 'hidden';
        this.outbreakHudEl.classList.add('hidden');
      }
      if (this.lastPromptKey !== 'hidden') {
        this.lastPromptKey = 'hidden';
        this.promptEl.classList.add('hidden');
      }
      if (this.lastSquadKey !== 'hidden') {
        this.lastSquadKey = 'hidden';
        this.squadStatusEl.classList.add('hidden');
      }
      if (this.lastDownedKey !== 'hidden') {
        this.lastDownedKey = 'hidden';
        this.downedOverlayEl.classList.add('hidden');
      }
      if (this.lastOutbreakBannerKey !== 'hidden') {
        this.lastOutbreakBannerKey = 'hidden';
        this.outbreakBannerEl.className = 'outbreak-banner hidden';
      }
      if (this.lastNextRoundKey !== 'hidden') {
        this.lastNextRoundKey = 'hidden';
        this.nextRoundBtn.classList.add('hidden');
      }
      if (this.lastCalloutFeedKey !== 'hidden') {
        this.lastCalloutFeedKey = 'hidden';
        this.calloutFeedEl.classList.add('hidden');
      }
      return;
    }

    const interText =
      o.intermissionTimer > 0 ? `NEXT ROUND ${o.intermissionTimer.toFixed(1)}s` : '';
    const typeText =
      o.roundType === 'frenzy'
        ? 'FRENZY'
        : o.roundType === 'boss'
          ? 'BOSS'
          : 'NORMAL';
    const dblText =
      o.doubleSalvageTimer > 0 ? `2× SALVAGE ${Math.ceil(o.doubleSalvageTimer)}s` : '';
    const ocText =
      o.overclockTimer > 0 ? `OVERCLOCK ${Math.ceil(o.overclockTimer)}s` : '';
    const outbreakKey = [
      o.round,
      typeText,
      o.roundTitle,
      o.zombiesRemaining,
      o.totalRoundZombies,
      interText,
      o.salvage,
      dblText,
      ocText,
    ].join('|');

    if (outbreakKey !== this.lastOutbreakKey) {
      this.lastOutbreakKey = outbreakKey;
      this.outbreakHudEl.classList.remove('hidden');
      this.outbreakRoundEl.textContent = `ROUND ${o.round}`;
      this.outbreakTypeEl.textContent = typeText;
      this.outbreakTypeEl.className = `outbreak-round-type is-${o.roundType}`;
      this.outbreakTitleEl.textContent = o.roundTitle;
      this.outbreakRemainingEl.textContent = `LEFT: ${o.zombiesRemaining}/${o.totalRoundZombies}`;
      this.outbreakIntermissionEl.textContent = interText;
      this.outbreakIntermissionEl.classList.toggle('hidden', interText.length === 0);
      this.salvageValEl.textContent = `⚙ ${o.salvage.toLocaleString()}`;
      this.doubleSalvageChipEl.textContent = dblText;
      this.doubleSalvageChipEl.classList.toggle('hidden', dblText.length === 0);
      this.overclockChipEl.textContent = ocText;
      this.overclockChipEl.classList.toggle('hidden', ocText.length === 0);
    }

    this.updateBreaches(o);
    this.updatePrompt(o.prompt, snapshot.phase);
    this.updateSquadStatus(snapshot);
    this.updateDownedUi(snapshot);
    this.updateCalloutFeed(snapshot);
    this.updateOutbreakBanner(o);

    const canSkip =
      o.intermissionTimer > 0 && snapshot.phase === 'playing' && !o.squadWiped;
    const nextKey = canSkip ? String(o.round) : '';
    if (nextKey !== this.lastNextRoundKey) {
      this.lastNextRoundKey = nextKey;
      this.nextRoundBtn.classList.toggle('hidden', !canSkip);
      if (canSkip) {
        this.nextRoundBtn.textContent = `▶ START ROUND ${o.round + 1}`;
      }
    }
  }

  private updateBreaches(o: OutbreakState): void {
    let key = '';
    for (let i = 0; i < o.breaches.length; i++) {
      const b = o.breaches[i];
      const tearing = b.planks > 0 && b.queued > 0;
      key += `${b.id}:${b.planks}/${b.maxPlanks}:${b.queued}:${
        tearing ? Math.round(b.tearProgress * 10) : 0
      }|`;
    }
    if (key === this.lastBreachKey) return;
    this.lastBreachKey = key;

    const previousBreached = this.lastBreachedIds;
    let breachedIds = '';
    this.breachRowEl.innerHTML = '';
    for (let i = 0; i < o.breaches.length; i++) {
      const b = o.breaches[i];
      const open = b.planks <= 0;
      if (open) breachedIds += `${b.id},`;

      const card = document.createElement('div');
      card.className = open
        ? 'breach-card is-breached'
        : b.planks < b.maxPlanks
          ? 'breach-card is-damaged'
          : 'breach-card';

      const pips = document.createElement('div');
      pips.className = 'breach-pips';
      for (let p = 0; p < b.maxPlanks; p++) {
        const pip = document.createElement('span');
        pip.className = p < b.planks ? 'breach-pip is-on' : 'breach-pip';
        pips.appendChild(pip);
      }

      const label = document.createElement('span');
      label.className = 'breach-label';
      label.textContent = open ? 'BREACHED' : `${b.planks}/${b.maxPlanks}`;
      card.append(pips, label);

      if (b.queued > 0) {
        const queue = document.createElement('span');
        queue.className = 'breach-queue';
        queue.textContent = `☠${b.queued}`;
        card.appendChild(queue);
      }

      this.breachRowEl.appendChild(card);
    }

    this.breachRowEl.classList.toggle('is-alarm', breachedIds.length > 0);
    this.lastBreachedIds = breachedIds;

    const prevSet = new Set(previousBreached.split(',').filter(Boolean));
    for (const id of breachedIds.split(',').filter(Boolean)) {
      if (!prevSet.has(id)) {
        this.triggerCallout('⚠ BREACH POINT TORN OPEN!');
        break;
      }
    }
  }

  private updatePrompt(prompt: OutbreakPrompt | null, phase: string): void {
    if (!prompt || phase === 'gameover') {
      if (this.lastPromptKey !== 'hidden') {
        this.lastPromptKey = 'hidden';
        this.promptEl.classList.add('hidden');
      }
      return;
    }

    const pct = Math.round(Math.max(0, Math.min(1, prompt.progress)) * 100);
    const key = `${prompt.kind}|${prompt.targetId}|${prompt.label}|${prompt.cost}|${
      prompt.affordable ? 1 : 0
    }|${pct}`;
    if (key === this.lastPromptKey) return;
    this.lastPromptKey = key;

    this.promptEl.classList.remove('hidden');
    this.promptEl.classList.toggle('is-affordable', prompt.affordable);
    this.promptEl.classList.toggle('is-poor', !prompt.affordable);
    this.promptEl.classList.toggle('is-repair', prompt.kind === 'repair');
    this.promptLabelEl.textContent = prompt.label;
    this.promptDetailEl.textContent = prompt.detail;
    this.promptCostEl.textContent = `⚙ ${prompt.cost.toLocaleString()}`;
    this.promptBarFillEl.style.width = `${pct}%`;
  }

  private updateSquadStatus(snapshot: SimulationSnapshot): void {
    let key = '';
    for (let i = 0; i < snapshot.brawlers.length; i++) {
      const b = snapshot.brawlers[i];
      if (b.team !== 'blue' || b.isZombie) continue;
      key += `${b.id}:${b.downed ? 1 : 0}:${b.alive ? 1 : 0}:${
        b.downed ? Math.ceil(b.bleedoutTimer) : 0
      }:${Math.round(b.reviveProgress * 20)}|`;
    }
    if (key === this.lastSquadKey) return;
    this.lastSquadKey = key;

    this.squadStatusEl.innerHTML = '';
    let anyDown = false;
    for (let i = 0; i < snapshot.brawlers.length; i++) {
      const b = snapshot.brawlers[i];
      if (b.team !== 'blue' || b.isZombie) continue;

      const chip = document.createElement('div');
      const reviving = b.reviveProgress > 0 && b.reviveTargetId !== null;
      let state = `${Math.max(0, Math.round((b.hp / Math.max(1, b.maxHp)) * 100))}% HP`;
      let mod = 'is-ok';
      if (b.downed) {
        anyDown = true;
        state = `DOWNED ${Math.max(0, Math.ceil(b.bleedoutTimer))}s`;
        mod = 'is-downed';
      } else if (!b.alive) {
        anyDown = true;
        state = 'OUT';
        mod = 'is-out';
      } else if (reviving) {
        state = `REVIVING ${Math.round(b.reviveProgress * 100)}%`;
        mod = 'is-reviving';
      }

      chip.className = `squad-chip ${mod}`;
      const name = document.createElement('span');
      name.className = 'squad-chip__name';
      name.textContent = b.isPlayer ? 'YOU' : b.name;
      const status = document.createElement('span');
      status.className = 'squad-chip__state';
      status.textContent = state;
      chip.append(name, status);

      if (b.downed || reviving) {
        const track = document.createElement('div');
        track.className = 'squad-chip__bar';
        const fill = document.createElement('div');
        fill.className = 'squad-chip__fill';
        fill.style.width = `${Math.round(
          (reviving ? b.reviveProgress : b.bleedoutTimer / BLEEDOUT_MAX_SEC) * 100
        )}%`;
        track.appendChild(fill);
        chip.appendChild(track);
      }

      this.squadStatusEl.appendChild(chip);
    }
    this.squadStatusEl.classList.toggle('hidden', this.squadStatusEl.childElementCount === 0);
    this.squadStatusEl.classList.toggle('is-alarm', anyDown);
  }

  private updateDownedUi(snapshot: SimulationSnapshot): void {
    const player = snapshot.player;
    const downed = Boolean(player && player.downed && snapshot.phase === 'playing');

    let reviverPct = 0;
    if (downed && player) {
      for (let i = 0; i < snapshot.brawlers.length; i++) {
        const b = snapshot.brawlers[i];
        if (b.reviveTargetId === player.id) {
          reviverPct = Math.max(reviverPct, Math.round(b.reviveProgress * 100));
        }
      }
    }

    const bleed = player ? Math.max(0, Math.ceil(player.bleedoutTimer)) : 0;
    const key = downed ? `1|${bleed}|${reviverPct}` : '0';
    if (key === this.lastDownedKey) return;
    this.lastDownedKey = key;

    this.downedOverlayEl.classList.toggle('hidden', !downed);
    if (!downed || !player) return;

    const beingRevived = reviverPct > 0;
    this.downedTitleEl.textContent = beingRevived ? 'BEING REVIVED' : 'YOU ARE DOWNED';
    this.downedTimerEl.textContent = beingRevived
      ? `${reviverPct}%`
      : `BLEED OUT IN ${bleed}s`;
    this.downedBarFillEl.style.width = beingRevived
      ? `${reviverPct}%`
      : `${Math.max(0, Math.min(100, Math.round((bleed / BLEEDOUT_MAX_SEC) * 100)))}%`;
    this.downedBarFillEl.classList.toggle('is-revive', beingRevived);
    this.downedHintEl.textContent = beingRevived
      ? 'Hold on — a teammate is pulling you up.'
      : 'A teammate within 1.5 tiles revives you automatically.';
  }

  private updateCalloutFeed(snapshot: SimulationSnapshot): void {
    const all = Array.isArray(snapshot.callouts) ? snapshot.callouts : [];
    const recent = all.length > 4 ? all.slice(-4) : all;
    const key = recent.map((c) => c.id).join('|');
    if (key === this.lastCalloutFeedKey) return;
    this.lastCalloutFeedKey = key;

    this.calloutFeedEl.innerHTML = '';
    this.calloutFeedEl.classList.toggle('hidden', recent.length === 0);
    for (let i = 0; i < recent.length; i++) {
      this.calloutFeedEl.appendChild(this.createCalloutRow(recent[i]));
    }
  }

  private createCalloutRow(callout: BotCallout): HTMLDivElement {
    const row = document.createElement('div');
    row.className = `callout-feed-row is-${callout.kind}`;

    const icon = document.createElement('span');
    icon.className = 'callout-feed-row__icon';
    icon.textContent =
      callout.kind === 'revive'
        ? '✚'
        : callout.kind === 'danger'
          ? '⚠'
          : callout.kind === 'objective'
            ? '◈'
            : callout.kind === 'assist'
              ? '⚡'
              : callout.kind === 'status'
                ? '●'
                : '☠';

    const name = document.createElement('span');
    name.className = 'callout-feed-row__name';
    name.textContent = callout.brawlerName;

    const text = document.createElement('span');
    text.className = 'callout-feed-row__text';
    text.textContent = callout.text;

    row.append(icon, name, text);
    return row;
  }

  /**
   * Center banner: squad wipe > round cleared > round-type start banner.
   * The start banner is the text fallback for the announcer (voice lines stop at round 10).
   */
  private updateOutbreakBanner(o: OutbreakState): void {
    const now = performance.now();
    const roundStarted =
      o.round > 0 && o.round !== this.lastOutbreakRound && o.intermissionTimer <= 0;
    const intermissionStarted =
      o.intermissionTimer > 0 && !this.lastOutbreakIntermission && o.round > 0;

    if (o.squadWiped && !this.lastOutbreakWiped) {
      this.outbreakBannerUntil = now + 4000;
    } else if (intermissionStarted && !o.squadWiped) {
      this.outbreakBannerKind = 'clear';
      this.outbreakBannerUntil = now + 2200;
    } else if (roundStarted && !o.squadWiped) {
      this.outbreakBannerKind = 'start';
      this.outbreakBannerUntil = now + 2400;
    }
    this.lastOutbreakWiped = o.squadWiped;
    this.lastOutbreakIntermission = o.intermissionTimer > 0;
    this.lastOutbreakRound = o.round;

    let text = '';
    let mod = '';
    if (o.squadWiped) {
      text = '☠ SQUAD WIPED';
      mod = 'is-wipe';
    } else if (now < this.outbreakBannerUntil) {
      if (this.outbreakBannerKind === 'clear') {
        text = `✔ ROUND ${o.round} CLEARED`;
        mod = 'is-clear';
      } else {
        const typeLabel =
          o.roundType === 'frenzy' ? '⚡ FRENZY' : o.roundType === 'boss' ? '☠ BOSS' : '';
        const title = o.roundTitle ? ` — ${o.roundTitle.toUpperCase()}` : '';
        text = `${typeLabel ? `${typeLabel} ` : ''}ROUND ${o.round}${title}`;
        mod =
          o.roundType === 'frenzy'
            ? 'is-frenzy'
            : o.roundType === 'boss'
              ? 'is-boss'
              : 'is-start';
      }
    }

    const key = `${text}|${mod}`;
    if (key === this.lastOutbreakBannerKey) return;
    this.lastOutbreakBannerKey = key;
    this.outbreakBannerEl.className = text
      ? `outbreak-banner ${mod}`
      : 'outbreak-banner hidden';
    if (text) {
      this.outbreakBannerEl.textContent = text;
    }
  }

  // ================= POST-MATCH COUNTER ANIMATION =================

  private markCounter(el: HTMLElement, to: number, compact = false): void {
    el.dataset.countTo = String(to);
    el.dataset.countCompact = compact ? '1' : '0';
    el.textContent = '0';
  }

  /** A number that counts up from 0 when the post-match overlay opens. */
  private createCounterSpan(value: number, compact = false): HTMLSpanElement {
    const span = document.createElement('span');
    span.className = 'stat-counter';
    this.markCounter(span, value, compact);
    return span;
  }

  /** Appends counter spans for numbers and literal text nodes for strings. */
  private appendCounterParts(
    parent: HTMLElement,
    parts: Array<number | string>,
    compact = false
  ): void {
    for (const part of parts) {
      parent.appendChild(
        typeof part === 'number'
          ? this.createCounterSpan(part, compact)
          : document.createTextNode(part)
      );
    }
  }

  private createLabeledCell(
    chipClass: string,
    valClass: string,
    lblClass: string,
    parts: Array<number | string>,
    label: string,
    compact = false
  ): HTMLDivElement {
    const chip = document.createElement('div');
    chip.className = chipClass;
    const val = document.createElement('span');
    val.className = valClass;
    this.appendCounterParts(val, parts, compact);
    const lbl = document.createElement('span');
    lbl.className = lblClass;
    lbl.textContent = label;
    chip.append(val, lbl);
    return chip;
  }

  private createCounterTd(value: number, compact = false): HTMLTableCellElement {
    const td = document.createElement('td');
    td.className = 'num';
    td.appendChild(this.createCounterSpan(value, compact));
    return td;
  }

  private startCounters(): void {
    this.stopCounters();
    const nodes =
      this.matchEndOverlayEl.querySelectorAll<HTMLElement>('[data-count-to]');
    if (nodes.length === 0) return;

    const startedAt = performance.now();
    nodes.forEach((el, idx) => {
      const to = Number(el.dataset.countTo ?? '0');
      const compact = el.dataset.countCompact === '1';
      const format = compact
        ? (v: number): string => formatCompactNum(v)
        : (v: number): string => String(Math.round(v));
      el.textContent = format(0);
      this.counterTargets.push({
        el,
        to,
        delay: idx * COUNTER_STAGGER_MS,
        format,
      });
    });

    const tick = (nowMs: number): void => {
      let active = false;
      for (let i = 0; i < this.counterTargets.length; i++) {
        const t = this.counterTargets[i];
        const local = nowMs - startedAt - t.delay;
        if (local <= 0) {
          active = true;
          continue;
        }
        const p = Math.min(1, local / COUNTER_DURATION_MS);
        const eased = 1 - Math.pow(1 - p, 3);
        const text = t.format(t.to * eased);
        if (t.el.textContent !== text) {
          t.el.textContent = text;
        }
        if (p < 1) active = true;
      }
      if (active) {
        this.counterRafId = requestAnimationFrame(tick);
      } else {
        this.counterRafId = 0;
      }
    };
    this.counterRafId = requestAnimationFrame(tick);
  }

  private stopCounters(): void {
    if (this.counterRafId !== 0) {
      cancelAnimationFrame(this.counterRafId);
      this.counterRafId = 0;
    }
    this.counterTargets = [];
  }

  private updateAbilityCluster(player: BrawlerState | null): void {
    if (!player) return;

    if (player.classId !== this.lastAbilityClassId) {
      this.lastAbilityClassId = player.classId;
      this.lastAttackModeKey = '';
      const def = CLASSES[player.classId];

      this.superBtn.dataset.tooltipTitle = `${def.superTitle} (RMB / E)`;
      this.superBtn.dataset.tooltip = def.superDesc;

      this.flashBtn.dataset.tooltipTitle = 'Universal Flash (Space / Shift)';
      this.flashBtn.dataset.tooltip =
        '10s cooldown • Blinks 3.8 tiles in your move/aim direction. Jumps over 1-tile walls & crates!';
    }

    this.syncAttackModeBadge(player);

    const isEmpty = player.ammo < 1 || !player.alive;
    if (isEmpty !== this.lastHasAmmo) {
      this.lastHasAmmo = isEmpty;
      this.attackBtn.classList.toggle('is-empty', isEmpty);
    }

    const charge = Math.max(0, Math.min(1, player.superCharge));
    const superOffset = (RING_CIRCUMFERENCE * (1 - charge)).toFixed(1);
    if (superOffset !== this.lastSuperOffset) {
      this.lastSuperOffset = superOffset;
      this.superRingCircle.style.strokeDashoffset = superOffset;
    }
    const superReady = charge >= 0.999 && player.alive;
    if (superReady !== this.lastSuperReady) {
      this.lastSuperReady = superReady;
      this.superBtn.classList.toggle('is-ready', superReady);
    }

    const cd = Math.max(0, player.flashCooldown);
    const onCooldown = cd > 0.05;
    if (onCooldown !== this.lastFlashCooldown) {
      this.lastFlashCooldown = onCooldown;
      this.flashBtn.classList.toggle('is-cooldown', onCooldown);
    }

    const flashProgress = 1 - Math.min(1, cd / FLASH_MAX_COOLDOWN);
    const flashOffset = (RING_CIRCUMFERENCE * (1 - flashProgress)).toFixed(1);
    if (flashOffset !== this.lastFlashOffset) {
      this.lastFlashOffset = flashOffset;
      this.flashRingCircle.style.strokeDashoffset = flashOffset;
    }

    const secText = onCooldown ? `${Math.ceil(cd)}s` : '';
    if (secText !== this.lastFlashSecText) {
      this.lastFlashSecText = secText;
      this.flashCdTextEl.textContent = secText;
      this.flashCdTextEl.classList.toggle('hidden', !onCooldown);
    }

    this.updateGadgetButton(player);
  }

  /** Gadget button: icon, cooldown ring and numeric countdown. */
  private updateGadgetButton(player: BrawlerState): void {
    const gdef = GADGETS[player.gadgetId];
    if (this.lastGadgetId !== player.gadgetId) {
      this.lastGadgetId = player.gadgetId;
      this.lastGadgetCharges = -1;
      this.gadgetIconEl.src = `./assets/icons/gadgets/${gdef.icon}`;
      this.gadgetBtn.dataset.tooltipTitle = `${gdef.name} (Q)`;
      this.gadgetBtn.dataset.tooltip = gdef.desc;
      this.gadgetRingCircle.style.stroke = gdef.colorHex;
      this.gadgetBtn.style.setProperty('--gadget-color', gdef.colorHex);
    }

    const cd = Math.max(0, player.gadget.cooldown);
    const onCooldown = cd > 0.05;
    if (onCooldown !== this.lastGadgetCooldown) {
      this.lastGadgetCooldown = onCooldown;
      this.gadgetBtn.classList.toggle('is-cooldown', onCooldown);
    }
    const isReady = !onCooldown && player.alive;
    if (isReady !== this.lastGadgetReady) {
      this.lastGadgetReady = isReady;
      this.gadgetBtn.classList.toggle('is-ready', isReady);
    }

    const total = Math.max(0.1, gdef.cooldownSec);
    const progress = 1 - Math.min(1, cd / total);
    const offset = (RING_CIRCUMFERENCE * (1 - progress)).toFixed(1);
    if (offset !== this.lastGadgetOffset) {
      this.lastGadgetOffset = offset;
      this.gadgetRingCircle.style.strokeDashoffset = offset;
    }

    const txt = onCooldown ? `${Math.ceil(cd)}s` : '';
    if (txt !== this.lastGadgetSecText) {
      this.lastGadgetSecText = txt;
      this.gadgetCdTextEl.textContent = txt;
      this.gadgetCdTextEl.classList.toggle('hidden', !onCooldown);
    }

    if (
      player.gadgetId === 'hunter_mines' &&
      player.gadget.charges !== this.lastGadgetCharges
    ) {
      this.lastGadgetCharges = player.gadget.charges;
      this.gadgetBtn.dataset.tooltipTitle = `${gdef.name} (Q) - ${player.gadget.charges} mines`;
    }
  }

  private syncAttackModeBadge(player: BrawlerState): void {
    const def = CLASSES[player.classId];
    let modeKey: string = player.classId;
    let labelText = 'ATTACK';
    let tooltipTitle = `${def.autoTitle} (LMB)`;
    let tooltip = `${def.maxAmmo} Ammo • ${def.reloadSec.toFixed(2)}s Reload • ${def.attackCooldownSec.toFixed(2)}s CD. ${def.autoDesc}`;

    if (player.classId === 'jester') {
      const mode = player.jesterMode;
      modeKey = `jester:${mode}`;
      if (mode === 'shotgun') {
        labelText = 'SHOTGUN';
        tooltipTitle = 'Chaos Arsenal: SHOTGUN (LMB)';
        tooltip =
          '5-pellet close-range spread (5.0t, exponential distance falloff). Randomizes after firing.';
      } else if (mode === 'gun') {
        labelText = 'GUN';
        tooltipTitle = 'Chaos Arsenal: GUN (LMB)';
        tooltip =
          'Collimated straight beam (7.2t, flat 880 dmg at all ranges). Randomizes after firing.';
      } else {
        labelText = 'SLASH';
        tooltipTitle = 'Chaos Arsenal: SLASH (LMB)';
        tooltip =
          'Wide 105° Trickster Slash cleave (3.2t, 980 dmg + brief speed burst). Randomizes after firing.';
      }
    } else if (player.classId === 'assassin') {
      const ammoSlot = Math.floor(player.ammo);
      const isDashShot = ammoSlot >= player.maxAmmo || ammoSlot <= 1;
      modeKey = `assassin:${isDashShot ? 'dash' : 'slash'}`;
      if (isDashShot) {
        labelText = 'DASH';
        tooltipTitle = 'Shadow Combo: DASH (LMB)';
        tooltip =
          '1st & final ammo lunge 3.0t forward (720 dmg + Venom Poison 95/0.75s). Middle shots slash!';
      } else {
        labelText = 'SLASH';
        tooltipTitle = 'Shadow Combo: SLASH (LMB)';
        tooltip =
          'Wide 100° dual-dagger melee cleave (2.6t, 820 dmg + Venom Poison 95/0.75s). Last shot dashes!';
      }
    }

    if (modeKey !== this.lastAttackModeKey) {
      this.lastAttackModeKey = modeKey;
      this.attackLabelEl.textContent = labelText;
      this.attackBtn.dataset.tooltipTitle = tooltipTitle;
      this.attackBtn.dataset.tooltip = tooltip;
    }
  }

  private updateKillFeed(entries: KillFeedEntry[]): void {
    const recent = entries.slice(-3);
    const key = recent.map((e) => e.id).join('|');
    if (key === this.lastKillFeedKey) return;
    this.lastKillFeedKey = key;

    this.killFeedEl.innerHTML = '';
    for (const item of recent) {
      const row = document.createElement('div');
      row.className = 'kill-feed-item';

      const kIcon = document.createElement('img');
      kIcon.className = 'kill-class-icon';
      kIcon.src = `./assets/icons/${item.killerClass}.svg`;
      kIcon.alt = '';
      kIcon.draggable = false;

      const killerSpan = document.createElement('span');
      killerSpan.className = `kill-name--${item.killerTeam}`;
      killerSpan.textContent = item.killerName;

      const sep = document.createElement('span');
      sep.className = 'kill-sep';
      sep.textContent = '✕';

      const vIcon = document.createElement('img');
      vIcon.className = 'kill-class-icon';
      vIcon.src = `./assets/icons/${item.victimClass}.svg`;
      vIcon.alt = '';
      vIcon.draggable = false;

      const victimSpan = document.createElement('span');
      victimSpan.className = `kill-name--${item.victimTeam}`;
      victimSpan.textContent = item.victimName;

      row.append(kIcon, killerSpan, sep, vIcon, victimSpan);
      this.killFeedEl.appendChild(row);
    }
  }

  private renderMatchEnd(snapshot: SimulationSnapshot): void {
    const playerTeam = snapshot.player?.team ?? 'blue';
    let resultText = 'DRAW';
    let resultModifier = 'draw';
    let outcome: 'win' | 'loss' | 'draw' = 'draw';
    if (snapshot.winner === playerTeam) {
      resultText = 'VICTORY';
      resultModifier = 'victory';
      outcome = 'win';
    } else if (snapshot.winner && snapshot.winner !== 'draw') {
      resultText = 'DEFEAT';
      resultModifier = 'defeat';
      outcome = 'loss';
    }

    this.matchEndResultEl.className = `match-end-result match-end-result--${resultModifier}`;
    this.matchEndResultEl.textContent = resultText;
    this.matchEndReasonEl.textContent =
      snapshot.endReason || `Final Score: BLUE ${snapshot.blueScore} — ${snapshot.redScore} RED`;

    // Build stats list from snapshot.matchStats or fallback to snapshot.brawlers
    const statsList: BrawlerMatchStats[] =
      snapshot.matchStats && snapshot.matchStats.length > 0
        ? [...snapshot.matchStats]
        : snapshot.brawlers.map((b) => {
            const score =
              b.kills * 120 +
              b.assists * 60 +
              b.damageDealt * 0.02 +
              b.healingDone * 0.02 +
              b.objectiveScore * 50 -
              b.deaths * 40;
            return {
              id: b.id,
              name: b.name,
              team: b.team,
              classId: b.classId,
              gadgetId: b.gadgetId,
              isPlayer: b.isPlayer,
              kills: b.kills,
              deaths: b.deaths,
              assists: b.assists,
              damageDealt: b.damageDealt,
              healingDone: b.healingDone,
              objectiveScore: b.objectiveScore,
              mvpScore: score,
              isMvp: snapshot.mvpId ? b.id === snapshot.mvpId : false,
            };
          });

    let mvp =
      statsList.find((s) => s.isMvp || (snapshot.mvpId && s.id === snapshot.mvpId)) ??
      null;
    if (!mvp && statsList.length > 0) {
      mvp = [...statsList].sort((a, b) => b.mvpScore - a.mvpScore)[0];
      mvp.isMvp = true;
    }

    // MVP Spotlight Card
    this.mvpSpotlightEl.innerHTML = '';
    if (mvp) {
      const mvpDef = CLASSES[mvp.classId];
      const left = document.createElement('div');
      left.className = 'mvp-spotlight__left';

      const portrait = document.createElement('img');
      portrait.className = 'mvp-spotlight__portrait';
      portrait.src = `./assets/portraits/${mvp.classId}.png`;
      portrait.alt = mvp.name;
      portrait.draggable = false;

      const info = document.createElement('div');
      const badge = document.createElement('span');
      badge.className = 'mvp-spotlight__badge';
      badge.textContent = '★ MATCH MVP';

      const name = document.createElement('div');
      name.className = 'mvp-spotlight__name';
      const showYouSuffix =
        mvp.isPlayer && mvp.name.trim().toUpperCase() !== 'YOU';
      name.textContent = `${mvp.name}${showYouSuffix ? ' (YOU)' : ''}`;

      const sub = document.createElement('div');
      sub.className = 'mvp-spotlight__sub';
      sub.textContent = `${mvp.team.toUpperCase()} • ${mvpDef.name} (${mvpDef.role})`;

      info.append(badge, name, sub);
      left.append(portrait, info);

      const right = document.createElement('div');
      right.className = 'mvp-spotlight__stats';
      right.append(
        this.createLabeledCell(
          'mvp-stat-chip',
          'mvp-stat-chip__val',
          'mvp-stat-chip__lbl',
          [mvp.kills, '/', mvp.deaths, '/', mvp.assists],
          'K/D/A'
        ),
        this.createLabeledCell(
          'mvp-stat-chip',
          'mvp-stat-chip__val',
          'mvp-stat-chip__lbl',
          [mvp.damageDealt],
          'Damage',
          true
        ),
        this.createLabeledCell(
          'mvp-stat-chip',
          'mvp-stat-chip__val',
          'mvp-stat-chip__lbl',
          [mvp.healingDone],
          'Healing',
          true
        )
      );

      this.mvpSpotlightEl.append(left, right);
    }

    const sorted = [...statsList].sort((a, b) => {
      if (a.team !== b.team) return a.team === 'blue' ? -1 : 1;
      if (b.mvpScore !== a.mvpScore) return b.mvpScore - a.mvpScore;
      if (b.kills !== a.kills) return b.kills - a.kills;
      return a.deaths - b.deaths;
    });

    this.matchEndTableBodyEl.innerHTML = '';
    for (const b of sorted) {
      const tr = document.createElement('tr');
      if (b.isPlayer) {
        tr.className = 'match-stats-row--player';
      }

      const nameTd = document.createElement('td');
      const cellWrap = document.createElement('div');
      cellWrap.className = 'stat-player-cell';

      const dot = document.createElement('span');
      dot.className = `team-dot team-dot--${b.team}`;

      const icon = document.createElement('img');
      icon.className = 'stat-player-icon';
      icon.src = `./assets/icons/${b.classId}.svg`;
      icon.alt = '';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = b.name;

      cellWrap.append(dot, icon, nameSpan);
      if (b.isPlayer) {
        const youTag = document.createElement('span');
        youTag.className = 'you-tag';
        youTag.textContent = 'YOU';
        cellWrap.appendChild(youTag);
      }
      if (b.isMvp) {
        const mvpTag = document.createElement('span');
        mvpTag.className = 'you-tag';
        mvpTag.style.borderColor = 'rgba(251, 191, 36, 0.7)';
        mvpTag.style.color = '#fde047';
        mvpTag.style.background = 'rgba(251, 191, 36, 0.16)';
        mvpTag.textContent = 'MVP';
        cellWrap.appendChild(mvpTag);
      }
      nameTd.appendChild(cellWrap);

      tr.append(
        nameTd,
        this.createCounterTd(b.kills),
        this.createCounterTd(b.deaths),
        this.createCounterTd(b.assists),
        this.createCounterTd(b.damageDealt, true),
        this.createCounterTd(b.healingDone, true),
        this.createCounterTd(Math.round(b.objectiveScore))
      );
      this.matchEndTableBodyEl.appendChild(tr);
    }

    // Record persistent career stats & PvE Mastery unlock
    const pStats = statsList.find((s) => s.isPlayer);
    const playerState = snapshot.player;
    const prevCareer = loadCareerStats();
    const prevMastery = getHordeMasterySummary(prevCareer);
    const difficulty = getLastMatchDifficulty();
    const hordeCleared = snapshot.mode === 'horde' && outcome === 'win';
    const prevClassRec = pStats ? prevCareer.hordeClears[pStats.classId] : undefined;

    const career = pStats
      ? recordCareerMatch({
          outcome,
          classId: pStats.classId,
          kills: pStats.kills,
          deaths: pStats.deaths,
          assists: pStats.assists,
          damageDealt: pStats.damageDealt,
          healingDone: pStats.healingDone,
          isMvp: pStats.isMvp,
          bestStreak: playerState?.killStreak ?? 0,
          hordeWave: snapshot.mode === 'horde' ? snapshot.horde?.wave : undefined,
          hordeScore: snapshot.mode === 'horde' ? snapshot.horde?.score : undefined,
          hordeEndless: snapshot.mode === 'horde' ? Boolean(snapshot.horde?.endless) : false,
          hordeCleared,
          outbreakRound:
            snapshot.mode === 'outbreak' ? snapshot.outbreak?.round : undefined,
          difficulty,
        })
      : prevCareer;

    const nextMastery = getHordeMasterySummary(career);
    if (hordeCleared && pStats) {
      const rankUp = nextMastery.tier !== prevMastery.tier;
      const newlyCleared = !prevClassRec?.cleared;
      const newlyHard = difficulty === 'hard' && !prevClassRec?.hardCleared;
      const classLabel = CLASSES[pStats.classId].name;
      const headline = rankUp
        ? `★ RANK UP: ${nextMastery.tier}!`
        : newlyHard
          ? `★ HARD MASTERY UNLOCKED: ${classLabel.toUpperCase()}`
          : newlyCleared
            ? `✓ CLASS CLEARED: ${classLabel.toUpperCase()}`
            : `✓ HORDE SECTOR STABILIZED`;
      this.masteryUnlockBannerEl.innerHTML = `
        <span class="mastery-unlock-banner__title">${headline}</span>
        <span class="mastery-unlock-banner__sub">${nextMastery.clearedCount}/${nextMastery.totalClasses} Classes • ${nextMastery.tier}</span>
      `;
      this.masteryUnlockBannerEl.classList.remove('hidden');
    } else {
      this.masteryUnlockBannerEl.classList.add('hidden');
      this.masteryUnlockBannerEl.innerHTML = '';
    }

    const winPct =
      career.matchesPlayed > 0
        ? Math.round((career.wins / career.matchesPlayed) * 100)
        : 0;
    const summaryCell = (
      parts: Array<number | string>,
      label: string,
      compact = false
    ): HTMLDivElement =>
      this.createLabeledCell(
        'career-summary-cell',
        'career-summary-cell__val',
        'career-summary-cell__lbl',
        parts,
        label,
        compact
      );

    const isOutbreak = snapshot.mode === 'outbreak';
    const isHordeMode = snapshot.mode === 'horde';
    const fourthCell = isOutbreak || (!isHordeMode && career.bestOutbreakRound > 0)
      ? summaryCell(['R', career.bestOutbreakRound], 'Best Circuit Round')
      : isHordeMode && (snapshot.horde?.endless || career.bestEndlessWave > 0)
        ? summaryCell(['W', career.bestEndlessWave], 'Best Endless')
        : isHordeMode || career.bestHordeWave > 0
          ? summaryCell(['W', career.bestHordeWave, ' (', career.bestHordeScore, ')'], 'Best Horde')
          : summaryCell([career.bestStreak], 'Best Streak');

    this.careerSummaryEl.innerHTML = '';
    this.careerSummaryEl.append(
      summaryCell([career.wins, 'W - ', career.losses, 'L'], `Career (${winPct}%)`),
      summaryCell([career.kills, '/', career.deaths, '/', career.assists], 'Career K/D/A'),
      summaryCell([career.mvpCount], 'Total MVPs'),
      fourthCell
    );

    // Dead Circuit run summary (rounds, Salvage, downs, revives)
    const outbreak = isOutbreak ? snapshot.outbreak : null;
    this.outbreakSummaryEl.innerHTML = '';
    this.outbreakSummaryEl.classList.toggle('hidden', !outbreak);
    if (outbreak) {
      if (outbreak.round > prevCareer.bestOutbreakRound && outbreak.round > 0) {
        const badge = document.createElement('span');
        badge.className = 'outbreak-run-summary__badge';
        badge.textContent = '★ NEW BEST ROUND';
        this.outbreakSummaryEl.appendChild(badge);
      }
      this.outbreakSummaryEl.append(
        summaryCell([outbreak.round], 'Round Reached'),
        summaryCell([outbreak.salvageEarned], 'Salvage Earned', true),
        summaryCell([outbreak.downsThisRun], 'Downs'),
        summaryCell([outbreak.revivesThisRun], 'Revives')
      );
    }

    this.matchEndOverlayEl.classList.add('is-entering');
    this.matchEndOverlayEl.classList.remove('hidden');
    this.startCounters();
  }

  private buildDom(): void {
    // ================= TOP-LEFT MINIMAP =================
    this.root.appendChild(this.minimap.container);

    // ================= TOP BAR =================
    const topBar = document.createElement('div');
    topBar.className = 'hud-top-bar';

    const pill = document.createElement('div');
    pill.className = 'scoreboard-pill';

    const blueSide = document.createElement('div');
    blueSide.className = 'score-side score-side--blue';
    this.blueSideLabelEl = document.createElement('span');
    this.blueSideLabelEl.className = 'score-team-label';
    this.blueSideLabelEl.textContent = 'BLUE';
    this.blueScoreEl = document.createElement('span');
    this.blueScoreEl.className = 'score-num';
    this.blueScoreEl.textContent = '0';
    blueSide.append(this.blueSideLabelEl, this.blueScoreEl);

    this.timerEl = document.createElement('div');
    this.timerEl.className = 'score-timer';
    this.timerEl.textContent = '2:30';

    const redSide = document.createElement('div');
    redSide.className = 'score-side score-side--red';
    this.redScoreEl = document.createElement('span');
    this.redScoreEl.className = 'score-num';
    this.redScoreEl.textContent = '0';
    this.redSideLabelEl = document.createElement('span');
    this.redSideLabelEl.className = 'score-team-label';
    this.redSideLabelEl.textContent = 'RED';
    redSide.append(this.redScoreEl, this.redSideLabelEl);

    pill.append(blueSide, this.timerEl, redSide);

    this.modeTagEl = document.createElement('div');
    this.modeTagEl.className = 'hud-mode-tag';

    // Cyber Control Progress Bar
    this.controlBarEl = document.createElement('div');
    this.controlBarEl.className = 'control-hud-bar hidden';
    const blueMeter = document.createElement('div');
    blueMeter.className = 'control-meter control-meter--blue';
    this.controlBlueFillEl = document.createElement('div');
    this.controlBlueFillEl.className = 'control-meter__fill';
    blueMeter.appendChild(this.controlBlueFillEl);

    this.controlBadgeEl = document.createElement('span');
    this.controlBadgeEl.className = 'control-status-badge';
    this.controlBadgeEl.textContent = 'ZONE NEUTRAL';

    const redMeter = document.createElement('div');
    redMeter.className = 'control-meter control-meter--red';
    this.controlRedFillEl = document.createElement('div');
    this.controlRedFillEl.className = 'control-meter__fill';
    redMeter.appendChild(this.controlRedFillEl);

    this.controlBarEl.append(blueMeter, this.controlBadgeEl, redMeter);

    // Cyber Horde Wave & Boss Bars
    this.hordeBarEl = document.createElement('div');
    this.hordeBarEl.className = 'horde-hud-bar hidden';
    this.hordeWaveEl = document.createElement('span');
    this.hordeWaveEl.className = 'horde-wave-tag';
    this.hordeRemainingEl = document.createElement('span');
    this.hordeRemainingEl.className = 'horde-remaining-tag';
    this.hordeIntermissionEl = document.createElement('span');
    this.hordeIntermissionEl.className = 'horde-intermission-tag hidden';
    this.hordeBarEl.append(
      this.hordeWaveEl,
      this.hordeRemainingEl,
      this.hordeIntermissionEl
    );

    this.hordeSectorWrapEl = document.createElement('div');
    this.hordeSectorWrapEl.className = 'horde-sector-wrap hidden';
    this.hordeStageTitleEl = document.createElement('div');
    this.hordeStageTitleEl.className = 'horde-stage-title';
    const sectorRow = document.createElement('div');
    sectorRow.className = 'horde-sector-row';
    const sectorTrack = document.createElement('div');
    sectorTrack.className = 'horde-sector-track';
    this.hordeSectorFillEl = document.createElement('div');
    this.hordeSectorFillEl.className = 'horde-sector-fill';
    sectorTrack.appendChild(this.hordeSectorFillEl);
    this.hordeSectorPctEl = document.createElement('span');
    this.hordeSectorPctEl.className = 'horde-sector-pct';
    sectorRow.append(sectorTrack, this.hordeSectorPctEl);
    this.hordeSectorWrapEl.append(this.hordeStageTitleEl, sectorRow);

    this.hordeStatusChipsEl = document.createElement('div');
    this.hordeStatusChipsEl.className = 'horde-status-chips hidden';
    this.phoenixCorePillEl = document.createElement('span');
    this.phoenixCorePillEl.className = 'phoenix-core-pill hidden';
    this.hordePerkBadgeEl = document.createElement('span');
    this.hordePerkBadgeEl.className = 'horde-perk-badge hidden';
    this.hordePerkBadgeEl.tabIndex = 0;
    this.hordeStatusChipsEl.append(this.phoenixCorePillEl, this.hordePerkBadgeEl);

    this.hordeAugmentsRowEl = document.createElement('div');
    this.hordeAugmentsRowEl.className = 'horde-augments-row hidden';

    this.bossHpWrapEl = document.createElement('div');
    this.bossHpWrapEl.className = 'boss-hp-wrap hidden';
    const bossHead = document.createElement('div');
    bossHead.className = 'boss-hp-head';
    this.bossNameEl = document.createElement('span');
    this.bossHpValEl = document.createElement('span');
    bossHead.append(this.bossNameEl, this.bossHpValEl);
    const bossTrack = document.createElement('div');
    bossTrack.className = 'boss-hp-track';
    this.bossHpFillEl = document.createElement('div');
    this.bossHpFillEl.className = 'boss-hp-fill';
    bossTrack.appendChild(this.bossHpFillEl);
    this.bossHpWrapEl.append(bossHead, bossTrack);

    this.winBannerEl = document.createElement('div');
    this.winBannerEl.className = 'win-countdown-banner hidden';

    topBar.append(
      pill,
      this.modeTagEl,
      this.controlBarEl,
      this.hordeSectorWrapEl,
      this.hordeBarEl,
      this.hordeStatusChipsEl,
      this.hordeAugmentsRowEl,
      this.bossHpWrapEl,
      this.winBannerEl
    );

    // ================= CYBER-AUGMENT DRAFT OVERLAY =================
    this.augmentDraftOverlayEl = document.createElement('div');
    this.augmentDraftOverlayEl.className = 'augment-draft-overlay hidden';
    this.augmentDraftOverlayEl.setAttribute('data-hud-interactive', 'true');

    const draftCard = document.createElement('div');
    draftCard.className = 'augment-draft-card';

    const draftHead = document.createElement('div');
    draftHead.className = 'augment-draft-head';
    const draftTitle = document.createElement('div');
    draftTitle.className = 'augment-draft-title';
    draftTitle.textContent = '⚡ CYBER-AUGMENT DRAFT';
    this.augmentDraftTimerEl = document.createElement('span');
    this.augmentDraftTimerEl.className = 'augment-draft-timer';
    draftHead.append(draftTitle, this.augmentDraftTimerEl);

    this.augmentDraftGridEl = document.createElement('div');
    this.augmentDraftGridEl.className = 'augment-draft-grid';

    const draftSub = document.createElement('div');
    draftSub.className = 'augment-draft-sub';
    draftSub.textContent = 'Pick 1 of 3 tactical Cyber-Augments (Press 1, 2, 3 or Click/Tap)';

    draftCard.append(draftHead, this.augmentDraftGridEl, draftSub);
    this.augmentDraftOverlayEl.appendChild(draftCard);

    // ================= CALLOUT BANNER =================
    this.calloutBannerEl = document.createElement('div');
    this.calloutBannerEl.className = 'hud-callout-banner hidden';

    // ================= TOP RIGHT CONTROLS & KILL FEED =================
    const topRight = document.createElement('div');
    topRight.className = 'hud-top-right';

    const quickActions = document.createElement('div');
    quickActions.className = 'hud-quick-actions';

    this.muteChipBtn = document.createElement('button');
    this.muteChipBtn.type = 'button';
    this.muteChipBtn.className = 'hud-chip-btn';
    this.muteChipBtn.setAttribute('data-hud-interactive', 'true');
    this.muteChipBtn.addEventListener('click', () => {
      synth.unlock();
      const nextMuted = !loadSettings().muted;
      saveSettings({ muted: nextMuted });
      this.syncMuteButton();
      if (!nextMuted) {
        synth.play('uiClick');
      }
    });

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'hud-chip-btn hud-chip-btn--menu';
    menuBtn.setAttribute('data-hud-interactive', 'true');
    menuBtn.innerHTML = 'MENU<span class="hud-hide-mobile"> (ESC)</span>';
    menuBtn.dataset.tooltipTitle = 'Pause Menu';
    menuBtn.dataset.tooltip = 'Pause match, open Settings, restart, or inspect controls (Esc).';
    menuBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onPauseToggle();
    });

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'hud-chip-btn hud-chip-btn--exit';
    exitBtn.setAttribute('data-hud-interactive', 'true');
    exitBtn.textContent = 'EXIT';
    exitBtn.dataset.tooltipTitle = 'Leave Match';
    exitBtn.dataset.tooltip = 'Immediately end the current match and return to Character Select.';
    exitBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onBackToLobby();
    });

    this.hudGamepadPillEl = document.createElement('span');
    this.hudGamepadPillEl.className = 'gamepad-pill hidden';
    this.hudGamepadPillEl.textContent = '🎮 PAD';

    quickActions.append(
      this.hudGamepadPillEl,
      this.muteChipBtn,
      menuBtn,
      exitBtn
    );

    this.killFeedEl = document.createElement('div');
    this.killFeedEl.className = 'kill-feed';

    topRight.append(quickActions, this.killFeedEl);

    // ================= PRE-MATCH COUNTDOWN =================
    this.countdownEl = document.createElement('div');
    this.countdownEl.className = 'center-countdown hidden';

    // ================= BOTTOM-RIGHT ABILITY CLUSTER =================
    const cluster = document.createElement('div');
    cluster.className = 'ability-cluster';

    // Attack Button (amber/orange)
    this.attackBtn = document.createElement('button');
    this.attackBtn.type = 'button';
    this.attackBtn.className = 'ability-btn ability-btn--attack';
    this.attackBtn.setAttribute('data-hud-interactive', 'true');
    this.attackBtn.innerHTML = `
      <img class="ability-btn__icon" src="./assets/icons/attack.svg" alt="Attack" draggable="false" />
      <span class="ability-key-hint">LMB</span>
    `;
    this.attackLabelEl = document.createElement('span');
    this.attackLabelEl.className = 'ability-btn__label';
    this.attackLabelEl.textContent = 'ATTACK';
    this.attackBtn.appendChild(this.attackLabelEl);

    // Super Button (yellow/gold + SVG charge ring)
    this.superBtn = document.createElement('button');
    this.superBtn.type = 'button';
    this.superBtn.className = 'ability-btn ability-btn--super';
    this.superBtn.setAttribute('data-hud-interactive', 'true');
    const superRing = createRingSvg('#facc15');
    this.superRingCircle = superRing.progressCircle;
    this.superBtn.innerHTML = `
      <img class="ability-btn__icon" src="./assets/icons/super.svg" alt="Super" draggable="false" />
      <span class="ability-key-hint">RMB / E</span>
      <span class="ability-btn__label">SUPER</span>
    `;
    this.superBtn.prepend(superRing.svg);

    // Flash Button (cyan + 10s radial SVG sweep)
    this.flashBtn = document.createElement('button');
    this.flashBtn.type = 'button';
    this.flashBtn.className = 'ability-btn ability-btn--flash';
    this.flashBtn.setAttribute('data-hud-interactive', 'true');
    const flashRing = createRingSvg('#22e6ff');
    this.flashRingCircle = flashRing.progressCircle;
    this.flashBtn.innerHTML = `
      <img class="ability-btn__icon" src="./assets/icons/flash.svg" alt="Flash" draggable="false" />
      <span class="ability-key-hint">SPACE</span>
      <span class="ability-btn__label">FLASH</span>
    `;
    this.flashCdTextEl = document.createElement('span');
    this.flashCdTextEl.className = 'flash-cooldown-text hidden';
    this.flashBtn.prepend(flashRing.svg);
    this.flashBtn.appendChild(this.flashCdTextEl);

    // Gadget Button (radial cooldown ring, per-class icon)
    this.gadgetBtn = document.createElement('button');
    this.gadgetBtn.type = 'button';
    this.gadgetBtn.className = 'ability-btn ability-btn--gadget';
    this.gadgetBtn.setAttribute('data-hud-interactive', 'true');
    const gadgetRing = createRingSvg('#a3e635');
    this.gadgetRingCircle = gadgetRing.progressCircle;
    this.gadgetIconEl = document.createElement('img');
    this.gadgetIconEl.className = 'ability-btn__icon';
    this.gadgetIconEl.alt = 'Gadget';
    this.gadgetIconEl.draggable = false;
    this.gadgetBtn.appendChild(this.gadgetIconEl);
    const gadgetKeyHint = document.createElement('span');
    gadgetKeyHint.className = 'ability-key-hint';
    gadgetKeyHint.textContent = 'Q';
    this.gadgetBtn.appendChild(gadgetKeyHint);
    const gadgetLabel = document.createElement('span');
    gadgetLabel.className = 'ability-btn__label';
    gadgetLabel.textContent = 'GADGET';
    this.gadgetBtn.appendChild(gadgetLabel);
    this.gadgetCdTextEl = document.createElement('span');
    this.gadgetCdTextEl.className = 'flash-cooldown-text hidden';
    this.gadgetBtn.prepend(gadgetRing.svg);
    this.gadgetBtn.appendChild(this.gadgetCdTextEl);

    // Interact Button (Dead Circuit only: hold to buy / repair)
    this.interactBtn = document.createElement('button');
    this.interactBtn.type = 'button';
    this.interactBtn.className = 'ability-btn ability-btn--interact hidden';
    this.interactBtn.setAttribute('data-hud-interactive', 'true');
    this.interactBtn.innerHTML = `
      <span class="ability-btn__glyph">⚙</span>
      <span class="ability-key-hint">B / Y</span>
      <span class="ability-btn__label">INTERACT</span>
    `;
    this.interactBtn.dataset.tooltipTitle = 'Interact (B / Gamepad Y)';
    this.interactBtn.dataset.tooltip =
      'Hold near a Dead Circuit station to buy, or near a Breach Point to repair a plank.';

    cluster.append(
      this.interactBtn,
      this.attackBtn,
      this.superBtn,
      this.flashBtn,
      this.gadgetBtn
    );

    // ================= DEAD CIRCUIT HUD =================
    this.outbreakHudEl = document.createElement('div');
    this.outbreakHudEl.className = 'outbreak-hud hidden';

    const roundRow = document.createElement('div');
    roundRow.className = 'outbreak-round-row';
    this.outbreakRoundEl = document.createElement('span');
    this.outbreakRoundEl.className = 'outbreak-round-tag';
    this.outbreakTypeEl = document.createElement('span');
    this.outbreakTypeEl.className = 'outbreak-round-type';
    this.outbreakTitleEl = document.createElement('span');
    this.outbreakTitleEl.className = 'outbreak-round-title';
    this.outbreakRemainingEl = document.createElement('span');
    this.outbreakRemainingEl.className = 'outbreak-remaining-tag';
    this.outbreakIntermissionEl = document.createElement('span');
    this.outbreakIntermissionEl.className = 'outbreak-intermission-tag hidden';
    roundRow.append(
      this.outbreakRoundEl,
      this.outbreakTypeEl,
      this.outbreakTitleEl,
      this.outbreakRemainingEl,
      this.outbreakIntermissionEl
    );

    const salvageRow = document.createElement('div');
    salvageRow.className = 'outbreak-salvage-row';
    const salvageLabel = document.createElement('span');
    salvageLabel.className = 'outbreak-salvage-label';
    salvageLabel.textContent = 'SQUAD SALVAGE';
    this.salvageValEl = document.createElement('span');
    this.salvageValEl.className = 'outbreak-salvage-val';
    this.doubleSalvageChipEl = document.createElement('span');
    this.doubleSalvageChipEl.className = 'outbreak-surge-chip is-salvage hidden';
    this.overclockChipEl = document.createElement('span');
    this.overclockChipEl.className = 'outbreak-surge-chip is-overclock hidden';
    salvageRow.append(
      salvageLabel,
      this.salvageValEl,
      this.doubleSalvageChipEl,
      this.overclockChipEl
    );

    this.breachRowEl = document.createElement('div');
    this.breachRowEl.className = 'outbreak-breach-row';

    this.nextRoundBtn = document.createElement('button');
    this.nextRoundBtn.type = 'button';
    this.nextRoundBtn.className = 'outbreak-next-round-btn hidden';
    this.nextRoundBtn.setAttribute('data-hud-interactive', 'true');
    this.nextRoundBtn.dataset.tooltipTitle = 'Start Next Round';
    this.nextRoundBtn.dataset.tooltip =
      'Skip the remaining intermission and start the next round immediately.';
    this.nextRoundBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onStartNextRound?.();
    });

    this.outbreakHudEl.append(
      roundRow,
      salvageRow,
      this.breachRowEl,
      this.nextRoundBtn
    );

    // Buy / repair prompt
    this.promptEl = document.createElement('div');
    this.promptEl.className = 'outbreak-prompt hidden';
    const promptHead = document.createElement('div');
    promptHead.className = 'outbreak-prompt__head';
    this.promptLabelEl = document.createElement('div');
    this.promptLabelEl.className = 'outbreak-prompt__label';
    this.promptCostEl = document.createElement('span');
    this.promptCostEl.className = 'outbreak-prompt__cost';
    promptHead.append(this.promptLabelEl, this.promptCostEl);
    this.promptDetailEl = document.createElement('div');
    this.promptDetailEl.className = 'outbreak-prompt__detail';
    const promptTrack = document.createElement('div');
    promptTrack.className = 'outbreak-prompt__track';
    this.promptBarFillEl = document.createElement('div');
    this.promptBarFillEl.className = 'outbreak-prompt__fill';
    promptTrack.appendChild(this.promptBarFillEl);
    this.promptKeyEl = document.createElement('span');
    this.promptKeyEl.className = 'outbreak-prompt__key';
    this.promptKeyEl.textContent = 'HOLD B / Y';
    this.promptEl.append(promptHead, this.promptDetailEl, promptTrack, this.promptKeyEl);

    // Squad status (downed / bleed-out / revive progress)
    this.squadStatusEl = document.createElement('div');
    this.squadStatusEl.className = 'squad-status hidden';

    // Teammate callout feed
    this.calloutFeedEl = document.createElement('div');
    this.calloutFeedEl.className = 'callout-feed hidden';

    // Local player downed overlay
    this.downedOverlayEl = document.createElement('div');
    this.downedOverlayEl.className = 'downed-overlay hidden';
    this.downedTitleEl = document.createElement('div');
    this.downedTitleEl.className = 'downed-overlay__title';
    this.downedTimerEl = document.createElement('span');
    this.downedTimerEl.className = 'downed-overlay__timer';
    const downedTrack = document.createElement('div');
    downedTrack.className = 'downed-overlay__track';
    this.downedBarFillEl = document.createElement('div');
    this.downedBarFillEl.className = 'downed-overlay__fill';
    downedTrack.appendChild(this.downedBarFillEl);
    this.downedHintEl = document.createElement('div');
    this.downedHintEl.className = 'downed-overlay__hint';
    this.downedOverlayEl.append(
      this.downedTitleEl,
      this.downedTimerEl,
      downedTrack,
      this.downedHintEl
    );

    // Round clear / squad wipe banner
    this.outbreakBannerEl = document.createElement('div');
    this.outbreakBannerEl.className = 'outbreak-banner hidden';

    // Cinematic letterbox bars
    this.letterboxEl = document.createElement('div');
    this.letterboxEl.className = 'hud-letterbox hidden';
    const barTop = document.createElement('div');
    barTop.className = 'hud-letterbox__bar hud-letterbox__bar--top';
    const barBottom = document.createElement('div');
    barBottom.className = 'hud-letterbox__bar hud-letterbox__bar--bottom';
    this.letterboxHintEl = document.createElement('div');
    this.letterboxHintEl.className = 'hud-letterbox__hint hidden';
    this.letterboxEl.append(barTop, barBottom, this.letterboxHintEl);

    // ================= PAUSE MODAL =================
    this.pauseOverlayEl = document.createElement('div');
    this.pauseOverlayEl.className = 'pause-overlay hidden';
    this.pauseOverlayEl.setAttribute('data-hud-interactive', 'true');

    const pauseCard = document.createElement('div');
    pauseCard.className = 'pause-card';

    const pauseTitle = document.createElement('h2');
    pauseTitle.className = 'pause-title';
    pauseTitle.textContent = 'MATCH PAUSED';

    const pauseSub = document.createElement('p');
    pauseSub.className = 'pause-subtitle';
    pauseSub.textContent = 'Press ESC to resume arena combat';

    const pauseActions = document.createElement('div');
    pauseActions.className = 'pause-actions';

    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.className = 'match-end-btn match-end-btn--primary';
    resumeBtn.textContent = 'RESUME';
    resumeBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onResume();
    });

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'match-end-btn match-end-btn--secondary';
    restartBtn.textContent = 'RESTART MATCH';
    restartBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onPlayAgain();
    });

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'match-end-btn match-end-btn--secondary';
    settingsBtn.textContent = '⚙ SYSTEM SETTINGS';
    settingsBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.settingsModal.open();
    });

    this.pauseMuteBtn = document.createElement('button');
    this.pauseMuteBtn.type = 'button';
    this.pauseMuteBtn.className = 'match-end-btn match-end-btn--secondary';
    this.pauseMuteBtn.textContent = 'AUDIO: ON';
    this.pauseMuteBtn.addEventListener('click', () => {
      synth.unlock();
      const nextMuted = !loadSettings().muted;
      saveSettings({ muted: nextMuted });
      this.syncMuteButton();
      if (!nextMuted) {
        synth.play('uiClick');
      }
    });

    const leaveBtn = document.createElement('button');
    leaveBtn.type = 'button';
    leaveBtn.className = 'match-end-btn match-end-btn--danger';
    leaveBtn.textContent = 'LEAVE TO LOBBY';
    leaveBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onBackToLobby();
    });

    pauseActions.append(
      resumeBtn,
      restartBtn,
      settingsBtn,
      this.pauseMuteBtn,
      leaveBtn
    );

    const legend = document.createElement('div');
    legend.className = 'pause-controls-legend';
    legend.innerHTML = `
      <div class="pause-controls-title">CONTROLS</div>
      <div class="pause-controls-grid">
        <span><b>WASD / Arrows</b></span><span>Move Brawler</span>
        <span><b>Mouse Cursor</b></span><span>Aim Direction & Lob Range</span>
        <span><b>Left Click</b></span><span>Attack (Tap = Smart Auto-Aim)</span>
        <span><b>Right Click / E</b></span><span>Cast Super Ability</span>
        <span><b>Q</b></span><span>Activate Class Gadget</span>
        <span><b>Space / Shift</b></span><span>Universal Flash (3.8t Wall Blink, 10s CD)</span>
        <span><b>Esc / F3</b></span><span>Pause Menu / Debug Overlay</span>
      </div>
    `;

    pauseCard.append(pauseTitle, pauseSub, pauseActions, legend);
    this.pauseOverlayEl.appendChild(pauseCard);

    // ================= MATCH END OVERLAY =================
    this.matchEndOverlayEl = document.createElement('div');
    this.matchEndOverlayEl.className = 'match-end-overlay hidden';
    this.matchEndOverlayEl.setAttribute('data-hud-interactive', 'true');

    const card = document.createElement('div');
    card.className = 'match-end-card';

    const endHeader = document.createElement('div');
    endHeader.className = 'match-end-header';
    this.matchEndResultEl = document.createElement('h2');
    this.matchEndResultEl.className = 'match-end-result';
    this.matchEndReasonEl = document.createElement('p');
    this.matchEndReasonEl.className = 'match-end-reason';
    endHeader.append(this.matchEndResultEl, this.matchEndReasonEl);

    this.masteryUnlockBannerEl = document.createElement('div');
    this.masteryUnlockBannerEl.className = 'mastery-unlock-banner hidden';

    this.mvpSpotlightEl = document.createElement('div');
    this.mvpSpotlightEl.className = 'mvp-spotlight';

    const tableWrap = document.createElement('div');
    tableWrap.className = 'match-table-scroll';
    const table = document.createElement('table');
    table.className = 'match-stats-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th>Brawler</th>
          <th class="num">K</th>
          <th class="num">D</th>
          <th class="num">A</th>
          <th class="num">DMG</th>
          <th class="num">HEAL</th>
          <th class="num">OBJ</th>
        </tr>
      </thead>
    `;
    this.matchEndTableBodyEl = document.createElement('tbody');
    table.appendChild(this.matchEndTableBodyEl);
    tableWrap.appendChild(table);

    this.careerSummaryEl = document.createElement('div');
    this.careerSummaryEl.className = 'career-summary-strip';

    this.outbreakSummaryEl = document.createElement('div');
    this.outbreakSummaryEl.className = 'outbreak-run-summary hidden';

    const actions = document.createElement('div');
    actions.className = 'match-end-actions';

    const playAgainBtn = document.createElement('button');
    playAgainBtn.type = 'button';
    playAgainBtn.className = 'match-end-btn match-end-btn--primary';
    playAgainBtn.textContent = 'PLAY AGAIN';
    playAgainBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onPlayAgain();
    });

    const backToLobbyBtn = document.createElement('button');
    backToLobbyBtn.type = 'button';
    backToLobbyBtn.className = 'match-end-btn match-end-btn--secondary';
    backToLobbyBtn.textContent = 'BACK TO LOBBY';
    backToLobbyBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onBackToLobby();
    });

    actions.append(playAgainBtn, backToLobbyBtn);
    const shortcutHint = document.createElement('div');
    shortcutHint.className = 'play-again-hint';
    shortcutHint.innerHTML = 'Press <b>R</b> or <b>SPACE</b> to Play Again';
    card.append(
      endHeader,
      this.masteryUnlockBannerEl,
      this.mvpSpotlightEl,
      tableWrap,
      this.outbreakSummaryEl,
      this.careerSummaryEl,
      actions,
      shortcutHint
    );
    this.matchEndOverlayEl.appendChild(card);

    this.root.append(
      this.letterboxEl,
      topBar,
      this.outbreakHudEl,
      this.calloutBannerEl,
      this.outbreakBannerEl,
      this.squadStatusEl,
      this.calloutFeedEl,
      this.downedOverlayEl,
      this.promptEl,
      topRight,
      this.countdownEl,
      cluster,
      this.augmentDraftOverlayEl,
      this.pauseOverlayEl,
      this.matchEndOverlayEl
    );
  }
}
