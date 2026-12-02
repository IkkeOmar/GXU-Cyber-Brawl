import { synth } from '../audio/synth';
import { CLASSES } from '../data/classes';
import { GADGETS } from '../data/gadgets';
import type { AbilityPadElements } from '../input/InputManager';
import type {
  BrawlerState,
  ClassId,
  GadgetId,
  KillFeedEntry,
  SimulationSnapshot,
} from '../types';
import { hideTooltip, initCyberTooltips } from './tooltip';
import './ui.css';

export interface HudOptions {
  parent: HTMLElement;
  onPauseToggle: () => void;
  onResume: () => void;
  onPlayAgain: () => void;
  onBackToLobby: () => void;
}

const FLASH_MAX_COOLDOWN = 10;
const RING_RADIUS = 46;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function formatTimer(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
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

  // Top scoreboard
  private blueScoreEl!: HTMLSpanElement;
  private redScoreEl!: HTMLSpanElement;
  private timerEl!: HTMLSpanElement;
  private winBannerEl!: HTMLDivElement;
  private countdownEl!: HTMLDivElement;
  private muteChipBtn!: HTMLButtonElement;
  private killFeedEl!: HTMLDivElement;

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
  private matchEndTableBodyEl!: HTMLTableSectionElement;

  // Diff caches to avoid DOM churn every frame
  private lastBlueScore = -1;
  private lastRedScore = -1;
  private lastTimerText = '';
  private lastBannerKey = '';
  private lastCountdownText = '';
  private lastKillFeedKey = '';
  private lastFlashSecText = '';
  private lastGadgetSecText = '';
  private lastGadgetId: GadgetId | null = null;
  private lastAbilityClassId: ClassId | null = null;
  private lastAttackModeKey = '';
  private gameOverRendered = false;

  constructor(options: HudOptions) {
    initCyberTooltips();
    this.onPauseToggle = options.onPauseToggle;
    this.onResume = options.onResume;
    this.onPlayAgain = options.onPlayAgain;
    this.onBackToLobby = options.onBackToLobby;

    this.root = document.createElement('div');
    this.root.className = 'hud-layer hidden';
    this.buildDom();
    options.parent.appendChild(this.root);
  }

  public show(): void {
    this.root.classList.remove('hidden');
    this.gameOverRendered = false;
    this.matchEndOverlayEl.classList.add('hidden');
    this.pauseOverlayEl.classList.add('hidden');
    this.syncMuteButton();
  }

  public hide(): void {
    hideTooltip();
    this.root.classList.add('hidden');
    this.matchEndOverlayEl.classList.add('hidden');
    this.pauseOverlayEl.classList.add('hidden');
    this.gameOverRendered = false;
  }

  public setPaused(paused: boolean): void {
    hideTooltip();
    this.pauseOverlayEl.classList.toggle('hidden', !paused);
    this.syncMuteButton();
  }

  public getAbilityPads(): AbilityPadElements {
    return {
      attackEl: this.attackBtn,
      superEl: this.superBtn,
      flashEl: this.flashBtn,
      gadgetEl: this.gadgetBtn,
    };
  }

  public syncMuteButton(): void {
    const muted = synth.isMuted();
    this.muteChipBtn.textContent = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
    this.pauseMuteBtn.textContent = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
    this.pauseMuteBtn.classList.toggle('is-muted', muted);
  }

  public update(snapshot: SimulationSnapshot): void {
    // 1. Scoreboard
    if (snapshot.blueScore !== this.lastBlueScore) {
      this.lastBlueScore = snapshot.blueScore;
      this.blueScoreEl.textContent = String(snapshot.blueScore);
    }
    if (snapshot.redScore !== this.lastRedScore) {
      this.lastRedScore = snapshot.redScore;
      this.redScoreEl.textContent = String(snapshot.redScore);
    }

    const timerText = formatTimer(snapshot.matchTimeRemaining);
    if (timerText !== this.lastTimerText) {
      this.lastTimerText = timerText;
      this.timerEl.textContent = timerText;
    }

    // 2. Core Grab 15s win-countdown banner
    let bannerKey = '';
    if (snapshot.blueCountdownTimer > 0 && snapshot.redCountdownTimer <= 0) {
      bannerKey = `blue:${snapshot.blueCountdownTimer.toFixed(1)}`;
      this.winBannerEl.className =
        'win-countdown-banner win-countdown-banner--blue';
      this.winBannerEl.textContent = `BLUE TEAM COUNTDOWN: ${snapshot.blueCountdownTimer.toFixed(1)}s`;
    } else if (
      snapshot.redCountdownTimer > 0 &&
      snapshot.blueCountdownTimer <= 0
    ) {
      bannerKey = `red:${snapshot.redCountdownTimer.toFixed(1)}`;
      this.winBannerEl.className =
        'win-countdown-banner win-countdown-banner--red';
      this.winBannerEl.textContent = `RED TEAM COUNTDOWN: ${snapshot.redCountdownTimer.toFixed(1)}s`;
    } else if (
      snapshot.blueCountdownTimer > 0 &&
      snapshot.redCountdownTimer > 0
    ) {
      bannerKey = 'tie';
      this.winBannerEl.className =
        'win-countdown-banner win-countdown-banner--blue';
      this.winBannerEl.textContent = 'OVERTIME TIE — CONTESTING CORES!';
    }

    if (bannerKey !== this.lastBannerKey) {
      this.lastBannerKey = bannerKey;
      if (!bannerKey) {
        this.winBannerEl.className = 'win-countdown-banner hidden';
      }
    }

    // 3. Pre-match 3-2-1 countdown
    let cdText = '';
    if (snapshot.phase === 'countdown') {
      const ceilSec = Math.ceil(snapshot.countdownTimer);
      cdText = ceilSec > 0 ? String(ceilSec) : 'BRAWL!';
    }
    if (cdText !== this.lastCountdownText) {
      this.lastCountdownText = cdText;
      this.countdownEl.textContent = cdText;
      this.countdownEl.classList.toggle('hidden', cdText.length === 0);
    }

    // 4. Kill feed (last 3 entries)
    this.updateKillFeed(snapshot.killFeed);

    // 5. Player Ability Cluster & Tooltips
    this.updateAbilityCluster(snapshot.player);

    // 6. Match End Overlay
    if (snapshot.phase === 'gameover') {
      if (!this.gameOverRendered) {
        this.gameOverRendered = true;
        this.pauseOverlayEl.classList.add('hidden');
        this.renderMatchEnd(snapshot);
      }
    } else if (this.gameOverRendered) {
      this.gameOverRendered = false;
      this.matchEndOverlayEl.classList.add('hidden');
    }
  }

  public destroy(): void {
    this.root.remove();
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

    const hasAmmo = player.ammo >= 1;
    this.attackBtn.classList.toggle('is-empty', !hasAmmo || !player.alive);

    const charge = Math.max(0, Math.min(1, player.superCharge));
    const superOffset = RING_CIRCUMFERENCE * (1 - charge);
    this.superRingCircle.style.strokeDashoffset = superOffset.toFixed(2);
    this.superBtn.classList.toggle('is-ready', charge >= 0.999 && player.alive);

    const cd = Math.max(0, player.flashCooldown);
    const onCooldown = cd > 0.05;
    this.flashBtn.classList.toggle('is-cooldown', onCooldown);

    const flashProgress = 1 - Math.min(1, cd / FLASH_MAX_COOLDOWN);
    const flashOffset = RING_CIRCUMFERENCE * (1 - flashProgress);
    this.flashRingCircle.style.strokeDashoffset = flashOffset.toFixed(2);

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
      this.gadgetIconEl.src = `/assets/icons/gadgets/${gdef.icon}`;
      this.gadgetBtn.dataset.tooltipTitle = `${gdef.name} (Q)`;
      this.gadgetBtn.dataset.tooltip = gdef.desc;
      this.gadgetRingCircle.style.stroke = gdef.colorHex;
      this.gadgetBtn.style.setProperty('--gadget-color', gdef.colorHex);
    }

    const cd = Math.max(0, player.gadget.cooldown);
    const onCooldown = cd > 0.05;
    this.gadgetBtn.classList.toggle('is-cooldown', onCooldown);
    this.gadgetBtn.classList.toggle('is-ready', !onCooldown && player.alive);

    const total = Math.max(0.1, gdef.cooldownSec);
    const progress = 1 - Math.min(1, cd / total);
    const offset = RING_CIRCUMFERENCE * (1 - progress);
    this.gadgetRingCircle.style.strokeDashoffset = offset.toFixed(2);

    const txt = onCooldown ? `${Math.ceil(cd)}s` : '';
    if (txt !== this.lastGadgetSecText) {
      this.lastGadgetSecText = txt;
      this.gadgetCdTextEl.textContent = txt;
      this.gadgetCdTextEl.classList.toggle('hidden', !onCooldown);
    }

    // Sniper mines show their remaining charges.
    if (player.gadgetId === 'hunter_mines') {
      const charges = player.gadget.charges;
      this.gadgetBtn.dataset.tooltipTitle = `${gdef.name} (Q) - ${charges} mines`;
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

      const killerSpan = document.createElement('span');
      killerSpan.className = `kill-name--${item.killerTeam}`;
      killerSpan.textContent = item.killerName;

      const sep = document.createElement('span');
      sep.className = 'kill-sep';
      sep.textContent = '✕';

      const victimSpan = document.createElement('span');
      victimSpan.className = `kill-name--${item.victimTeam}`;
      victimSpan.textContent = item.victimName;

      row.append(killerSpan, sep, victimSpan);
      this.killFeedEl.appendChild(row);
    }
  }

  private renderMatchEnd(snapshot: SimulationSnapshot): void {
    const playerTeam = snapshot.player?.team ?? 'blue';
    let resultText = 'DRAW';
    let resultModifier = 'draw';
    if (snapshot.winner === playerTeam) {
      resultText = 'VICTORY';
      resultModifier = 'victory';
    } else if (snapshot.winner && snapshot.winner !== 'draw') {
      resultText = 'DEFEAT';
      resultModifier = 'defeat';
    }

    this.matchEndResultEl.className = `match-end-result match-end-result--${resultModifier}`;
    this.matchEndResultEl.textContent = resultText;
    this.matchEndReasonEl.textContent =
      snapshot.endReason || `Final Score: BLUE ${snapshot.blueScore} — ${snapshot.redScore} RED`;

    const sorted = [...snapshot.brawlers].sort((a, b) => {
      if (a.team !== b.team) return a.team === 'blue' ? -1 : 1;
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
      icon.src = `/assets/icons/${b.classId}.svg`;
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
      nameTd.appendChild(cellWrap);

      const killsTd = document.createElement('td');
      killsTd.className = 'num';
      killsTd.textContent = String(b.kills);

      const deathsTd = document.createElement('td');
      deathsTd.className = 'num';
      deathsTd.textContent = String(b.deaths);

      const coresTd = document.createElement('td');
      coresTd.className = 'num';
      coresTd.textContent = String(b.coresHeld);

      tr.append(nameTd, killsTd, deathsTd, coresTd);
      this.matchEndTableBodyEl.appendChild(tr);
    }

    this.matchEndOverlayEl.classList.remove('hidden');
  }

  private buildDom(): void {
    // ================= TOP BAR =================
    const topBar = document.createElement('div');
    topBar.className = 'hud-top-bar';

    const pill = document.createElement('div');
    pill.className = 'scoreboard-pill';

    const blueSide = document.createElement('div');
    blueSide.className = 'score-side score-side--blue';
    const blueLabel = document.createElement('span');
    blueLabel.className = 'score-team-label';
    blueLabel.textContent = 'BLUE';
    this.blueScoreEl = document.createElement('span');
    this.blueScoreEl.className = 'score-num';
    this.blueScoreEl.textContent = '0';
    blueSide.append(blueLabel, this.blueScoreEl);

    this.timerEl = document.createElement('div');
    this.timerEl.className = 'score-timer';
    this.timerEl.textContent = '2:30';

    const redSide = document.createElement('div');
    redSide.className = 'score-side score-side--red';
    this.redScoreEl = document.createElement('span');
    this.redScoreEl.className = 'score-num';
    this.redScoreEl.textContent = '0';
    const redLabel = document.createElement('span');
    redLabel.className = 'score-team-label';
    redLabel.textContent = 'RED';
    redSide.append(this.redScoreEl, redLabel);

    pill.append(blueSide, this.timerEl, redSide);

    this.winBannerEl = document.createElement('div');
    this.winBannerEl.className = 'win-countdown-banner hidden';

    topBar.append(pill, this.winBannerEl);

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
      synth.toggleMute();
      this.syncMuteButton();
      if (!synth.isMuted()) {
        synth.play('uiClick');
      }
    });

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'hud-chip-btn hud-chip-btn--menu';
    menuBtn.setAttribute('data-hud-interactive', 'true');
    menuBtn.textContent = 'MENU (ESC)';
    menuBtn.dataset.tooltipTitle = 'Pause Menu';
    menuBtn.dataset.tooltip = 'Pause match, toggle audio, restart, or inspect controls (Esc).';
    menuBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onPauseToggle();
    });

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'hud-chip-btn hud-chip-btn--exit';
    exitBtn.setAttribute('data-hud-interactive', 'true');
    exitBtn.textContent = 'EXIT TO LOBBY';
    exitBtn.dataset.tooltipTitle = 'Leave Match';
    exitBtn.dataset.tooltip = 'Immediately end the current match and return to Character Select.';
    exitBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.onBackToLobby();
    });

    quickActions.append(this.muteChipBtn, menuBtn, exitBtn);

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
      <img class="ability-btn__icon" src="/assets/icons/attack.svg" alt="Attack" draggable="false" />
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
      <img class="ability-btn__icon" src="/assets/icons/super.svg" alt="Super" draggable="false" />
      <span class="ability-key-hint">RMB / E</span>
      <span class="ability-btn__label">SUPER</span>
    `;
    this.superBtn.prepend(superRing.svg);

    // Flash Button (cyan + 16s radial SVG sweep)
    this.flashBtn = document.createElement('button');
    this.flashBtn.type = 'button';
    this.flashBtn.className = 'ability-btn ability-btn--flash';
    this.flashBtn.setAttribute('data-hud-interactive', 'true');
    const flashRing = createRingSvg('#22e6ff');
    this.flashRingCircle = flashRing.progressCircle;
    this.flashBtn.innerHTML = `
      <img class="ability-btn__icon" src="/assets/icons/flash.svg" alt="Flash" draggable="false" />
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

    cluster.append(this.attackBtn, this.superBtn, this.flashBtn, this.gadgetBtn);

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

    this.pauseMuteBtn = document.createElement('button');
    this.pauseMuteBtn.type = 'button';
    this.pauseMuteBtn.className = 'match-end-btn match-end-btn--secondary';
    this.pauseMuteBtn.textContent = 'AUDIO: ON';
    this.pauseMuteBtn.addEventListener('click', () => {
      synth.unlock();
      synth.toggleMute();
      this.syncMuteButton();
      if (!synth.isMuted()) {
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

    pauseActions.append(resumeBtn, restartBtn, this.pauseMuteBtn, leaveBtn);

    const legend = document.createElement('div');
    legend.className = 'pause-controls-legend';
    legend.innerHTML = `
      <div class="pause-controls-title">CONTROLS</div>
      <div class="pause-controls-grid">
        <span><b>WASD / Arrows</b></span><span>Move Brawler</span>
        <span><b>Mouse Cursor</b></span><span>Aim Direction & Lob Range</span>
        <span><b>Left Click</b></span><span>Attack (Tap = Smart Auto-Aim)</span>
        <span><b>Right Click / E</b></span><span>Cast Super Ability</span>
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

    const table = document.createElement('table');
    table.className = 'match-stats-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th>Brawler</th>
          <th class="num">Kills</th>
          <th class="num">Deaths</th>
          <th class="num">Cores</th>
        </tr>
      </thead>
    `;
    this.matchEndTableBodyEl = document.createElement('tbody');
    table.appendChild(this.matchEndTableBodyEl);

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
    card.append(endHeader, table, actions);
    this.matchEndOverlayEl.appendChild(card);

    this.root.append(
      topBar,
      topRight,
      this.countdownEl,
      cluster,
      this.pauseOverlayEl,
      this.matchEndOverlayEl
    );
  }
}
