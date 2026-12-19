import { synth } from '../audio/synth';
import { CLASS_ORDER, CLASSES } from '../data/classes';
import { DEFAULT_GADGET_BY_CLASS, GADGETS, GADGETS_BY_CLASS } from '../data/gadgets';
import { MAP_ORDER, MAPS } from '../data/maps';
import type {
  BotComp,
  BotDifficulty,
  ClassId,
  GadgetId,
  GameMode,
  MapId,
  MatchConfig,
  SettingsState,
  TeamSize,
} from '../types';
import { AbilityPreview } from './AbilityPreview';
import { SettingsModal } from './SettingsModal';
import { hideTooltip, initCyberTooltips } from './tooltip';
import {
  getFavoriteClass,
  getHordeMasterySummary,
  loadCareerStats,
  loadSettings,
  onGamepadStateChange,
  onPwaInstallStateChange,
  onSettingsChange,
  saveSettings,
  setLastMatchDifficulty,
  syncExternalSettings,
  triggerPwaInstall,
} from './uiState';
import './ui.css';

export interface LobbyOptions {
  parent: HTMLElement;
  initialConfig?: Partial<MatchConfig>;
  onPlay: (config: MatchConfig) => void;
}

const MAX_HP_REF = 7000;
const MAX_DMG_REF = 1950;
const MAX_RANGE_REF = 10.0;
const MIN_RELOAD_REF = 0.85;
const MAX_RELOAD_REF = 2.1;
const MAX_AMMO_REF = 5;
const MIN_FIRE_CD_REF = 0.18;
const MAX_FIRE_CD_REF = 0.85;

const MODE_TOOLTIPS: Record<GameMode, { title: string; desc: string }> = {
  core_grab: {
    title: 'Core Grab',
    desc: 'Collect Energy Cores spawning at the center every 7s. Hold 10+ cores for 15s (or lead when time expires) to win. Eliminated carriers drop all held cores.',
  },
  bounty: {
    title: 'Star-Bounty',
    desc: 'High-tempo hunt: eliminations award the victim\'s ★ 2–7 bounty (first to 25 stars or lead at 2:00 wins). Fast 3s respawns & +15% Super charge!',
  },
  control: {
    title: 'Cyber Control',
    desc: 'King of the Hill: hold the central Cyber Control zone uncontested to capture 0→100%. Contested zones pause; 99% contested triggers Overtime!',
  },
  horde: {
    title: 'Cyber Horde (PvE mission)',
    desc: 'A round-limited mission with a goal: clear 5 escalating waves (Apex Bosses on Waves 3 & 5) and stabilize the sector to 100%. Want endless survival with Salvage, Breach Points and revives instead? Play Dead Circuit.',
  },
  outbreak: {
    title: 'Dead Circuit (PvE survival)',
    desc: 'Endless survival rounds, not a mission: earn squad Salvage, hold the barricaded Breach Points, buy Rig Mods at stations, revive downed teammates and ride the Surge drops until the squad wipes. Cyber Horde is the 5-wave mission; Dead Circuit never ends.',
  },
};

const DIFFICULTY_TOOLTIPS: Record<BotDifficulty, { title: string; desc: string }> = {
  easy: {
    title: 'Easy Bots',
    desc: 'Relaxed reaction speed, basic aiming, and infrequent AOE dodging or Flash usage.',
  },
  normal: {
    title: 'Normal Bots',
    desc: 'Balanced tactical AI with steady EasyStar A* pathing, bush ambushes, and reactive Supers.',
  },
  hard: {
    title: 'Hard Bots',
    desc: 'Fast reactions, predictive target-lead aiming, active AOE dodging, and aggressive Flash/Super plays.',
  },
};

const COMP_TOOLTIPS: Record<BotComp, { title: string; desc: string }> = {
  balanced: {
    title: 'Balanced Comp',
    desc: 'Builds well-rounded teams with Frontline (Tank/Fighter), Support/Disruptor, and Damage/Sniper roles.',
  },
  random: {
    title: 'Random Comp',
    desc: 'Assigns varied random brawler classes to allied and enemy bots for unpredictable matchups.',
  },
};

function speakerIconSvg(muted: boolean): string {
  if (muted) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
}

export class Lobby {
  private readonly root: HTMLDivElement;
  private readonly onPlay: (config: MatchConfig) => void;
  private readonly abilityPreview: AbilityPreview;
  private readonly settingsModal: SettingsModal;
  private readonly unsubSettings: () => void;
  private readonly unsubPwa: () => void;
  private readonly unsubGamepad: () => void;

  private config: MatchConfig;

  // Dynamic elements
  private classCards = new Map<ClassId, HTMLButtonElement>();
  private classClearBadges = new Map<ClassId, HTMLSpanElement>();
  private pveMasteryBarEl!: HTMLDivElement;
  private pveMasteryTextEl!: HTMLSpanElement;
  private pveMasteryTierEl!: HTMLSpanElement;
  private pveCyberModCardEl!: HTMLDivElement;
  private pveCyberModTitleEl!: HTMLDivElement;
  private pveCyberModDescEl!: HTMLDivElement;
  private previewGlowEl!: HTMLDivElement;
  private previewImgEl!: HTMLImageElement;
  private previewRoleEl!: HTMLSpanElement;
  private previewNameEl!: HTMLSpanElement;
  private previewBadgeEl!: HTMLImageElement;

  private statHpValEl!: HTMLSpanElement;
  private statHpBarEl!: HTMLDivElement;
  private statDmgValEl!: HTMLSpanElement;
  private statDmgBarEl!: HTMLDivElement;
  private statRangeValEl!: HTMLSpanElement;
  private statRangeBarEl!: HTMLDivElement;
  private statReloadValEl!: HTMLSpanElement;
  private statReloadBarEl!: HTMLDivElement;
  private statAmmoValEl!: HTMLSpanElement;
  private statAmmoBarEl!: HTMLDivElement;
  private statFireRateValEl!: HTMLSpanElement;
  private statFireRateBarEl!: HTMLDivElement;

  private autoTitleEl!: HTMLDivElement;
  private autoDescEl!: HTMLDivElement;
  private superTitleEl!: HTMLDivElement;
  private superDescEl!: HTMLDivElement;

  private teamButtons = new Map<TeamSize, HTMLButtonElement>();
  private mapButtons = new Map<MapId, HTMLButtonElement>();
  private mapPreviewImgEl!: HTMLImageElement;
  private mapBadgesEl!: HTMLDivElement;
  private mapSubtitleEl!: HTMLDivElement;
  private mapDescEl!: HTMLDivElement;
  private modeButtons = new Map<GameMode, HTMLButtonElement>();
  private hordeVariantRowEl!: HTMLDivElement;
  private hordeStdBtn!: HTMLButtonElement;
  private hordeEndlessBtn!: HTMLButtonElement;
  private difficultyButtons = new Map<BotDifficulty, HTMLButtonElement>();
  private compButtons = new Map<BotComp, HTMLButtonElement>();

  private muteBtn!: HTMLButtonElement;
  private careerPillEl!: HTMLDivElement;
  private gamepadPillEl!: HTMLSpanElement;
  private installBtn!: HTMLButtonElement;
  private iosHintEl!: HTMLSpanElement;

  private gadgetButtons = new Map<GadgetId, HTMLButtonElement>();
  private gadgetTitleEl!: HTMLDivElement;
  private gadgetDescEl!: HTMLDivElement;
  private gadgetCooldownEl!: HTMLSpanElement;

  constructor(options: LobbyOptions) {
    initCyberTooltips();
    loadSettings();
    this.onPlay = options.onPlay;
    this.config = {
      playerClassId: options.initialConfig?.playerClassId ?? 'hunter',
      playerGadgetId:
        options.initialConfig?.playerGadgetId ??
        DEFAULT_GADGET_BY_CLASS[options.initialConfig?.playerClassId ?? 'hunter'],
      teamSize: options.initialConfig?.teamSize ?? 3,
      mapId: options.initialConfig?.mapId ?? 'cavern',
      mode: options.initialConfig?.mode ?? 'core_grab',
      difficulty: options.initialConfig?.difficulty ?? 'normal',
      botComp: options.initialConfig?.botComp ?? 'balanced',
      playerName: options.initialConfig?.playerName ?? 'YOU',
      hordeEndless: options.initialConfig?.hordeEndless ?? false,
    };

    this.root = document.createElement('div');
    this.root.className = 'lobby-screen';
    this.abilityPreview = new AbilityPreview();
    this.buildDom();
    options.parent.appendChild(this.root);

    this.settingsModal = new SettingsModal({ parent: this.root });

    this.unsubSettings = onSettingsChange(() => {
      this.syncMuteButton();
    });

    this.unsubPwa = onPwaInstallStateChange((pwaState) => {
      this.installBtn.classList.toggle('hidden', pwaState !== 'prompt-ready');
      this.iosHintEl.classList.toggle('hidden', pwaState !== 'ios-hint');
    });

    this.unsubGamepad = onGamepadStateChange((connected) => {
      this.gamepadPillEl.classList.toggle('hidden', !connected);
    });

    this.syncAll();
  }

  public applySettings(settings: SettingsState): void {
    syncExternalSettings(settings);
    this.syncMuteButton();
  }

  public show(): void {
    this.root.classList.remove('hidden');
    this.abilityPreview.setVisible(true);
    this.syncMuteButton();
    this.syncCareerPill();
    this.syncPveMastery();
    this.syncMatchOptions();
  }

  public hide(): void {
    hideTooltip();
    this.abilityPreview.setVisible(false);
    this.settingsModal.close();
    this.root.classList.add('hidden');
  }

  public getConfig(): MatchConfig {
    return { ...this.config };
  }

  public syncMuteButton(): void {
    const muted = synth.isMuted();
    this.muteBtn.classList.toggle('is-muted', muted);
    this.muteBtn.innerHTML = `${speakerIconSvg(muted)}<span>${muted ? 'Muted' : 'Audio'}</span>`;
  }

  public destroy(): void {
    this.unsubSettings();
    this.unsubPwa();
    this.unsubGamepad();
    this.abilityPreview.destroy();
    this.settingsModal.destroy();
    this.root.remove();
  }

  private buildDom(): void {
    const frame = document.createElement('div');
    frame.className = 'lobby-frame';

    const shell = document.createElement('div');
    shell.className = 'lobby-shell';

    // ================= LEFT: CHARACTER SELECT =================
    const charPanel = document.createElement('section');
    charPanel.className = 'lobby-panel lobby-char-panel';

    const header = document.createElement('header');
    header.className = 'lobby-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'lobby-title-wrap';

    const title = document.createElement('h1');
    title.className = 'lobby-title';
    title.textContent = 'CHARACTER SELECT';

    const subtitle = document.createElement('span');
    subtitle.className = 'lobby-subtitle';
    subtitle.textContent = 'GXU CYBER BRAWL';

    titleWrap.append(title, subtitle);

    const headerActions = document.createElement('div');
    headerActions.className = 'lobby-header-actions';

    // Persistent Career Stats Pill
    this.careerPillEl = document.createElement('div');
    this.careerPillEl.className = 'career-pill';
    this.careerPillEl.tabIndex = 0;

    // Gamepad Connected Pill
    this.gamepadPillEl = document.createElement('span');
    this.gamepadPillEl.className = 'gamepad-pill hidden';
    this.gamepadPillEl.textContent = '🎮 GAMEPAD';
    this.gamepadPillEl.dataset.tooltipTitle = 'Controller Connected';
    this.gamepadPillEl.dataset.tooltip =
      'Left Stick: Move • Right Stick: Aim • RT/RB: Attack • LT: Super • A/LB: Flash • X/B: Gadget • Start: Pause';

    // 1-Click PWA Install Button + iOS Hint
    this.installBtn = document.createElement('button');
    this.installBtn.type = 'button';
    this.installBtn.className = 'install-pwa-btn hidden';
    this.installBtn.textContent = '⬇ INSTALL GAME';
    this.installBtn.dataset.tooltipTitle = 'Install Desktop / Mobile App';
    this.installBtn.dataset.tooltip =
      'Install GXU Cyber Brawl as a standalone offline-ready app with one click.';
    this.installBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      void triggerPwaInstall();
    });

    this.iosHintEl = document.createElement('span');
    this.iosHintEl.className = 'ios-install-hint hidden';
    this.iosHintEl.textContent = 'iOS: Share → Add to Home Screen';

    // Settings Modal Trigger
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'settings-icon-btn';
    settingsBtn.textContent = '⚙ Settings';
    settingsBtn.dataset.tooltipTitle = 'System Settings';
    settingsBtn.dataset.tooltip =
      'Adjust Master/SFX/Music audio, Graphics Quality (Low/Balanced/High), Screen Shake, and Minimap.';
    settingsBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.settingsModal.open();
    });

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'mute-btn';
    this.muteBtn.title = 'Toggle Audio';
    this.muteBtn.dataset.tooltipTitle = 'Audio Synth';
    this.muteBtn.dataset.tooltip = 'Mute or unmute procedural cyber sound effects.';
    this.muteBtn.addEventListener('click', () => {
      synth.unlock();
      const nextMuted = !loadSettings().muted;
      saveSettings({ muted: nextMuted });
      this.syncMuteButton();
      if (!nextMuted) {
        synth.play('uiClick');
      }
    });

    headerActions.append(
      this.careerPillEl,
      this.gamepadPillEl,
      this.installBtn,
      this.iosHintEl,
      settingsBtn,
      this.muteBtn
    );
    header.append(titleWrap, headerActions);

    const charBody = document.createElement('div');
    charBody.className = 'lobby-char-body';

    // 2x4 Class Grid
    const grid = document.createElement('div');
    grid.className = 'class-grid';

    for (const classId of CLASS_ORDER) {
      const def = CLASSES[classId];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'class-card';
      card.dataset.classId = classId;

      const portrait = document.createElement('img');
      portrait.className = 'class-card__portrait';
      portrait.src = `./assets/portraits/${classId}.png`;
      portrait.alt = def.name;
      portrait.draggable = false;

      const scrim = document.createElement('div');
      scrim.className = 'class-card__scrim';

      const icon = document.createElement('img');
      icon.className = 'class-card__icon';
      icon.src = `./assets/icons/${classId}.svg`;
      icon.alt = '';
      icon.draggable = false;

      const meta = document.createElement('div');
      meta.className = 'class-card__meta';

      const roleSpan = document.createElement('span');
      roleSpan.className = 'class-card__role';
      roleSpan.textContent = def.role;

      const nameSpan = document.createElement('span');
      nameSpan.className = 'class-card__name';
      nameSpan.textContent = def.name;

      const clearBadge = document.createElement('span');
      clearBadge.className = 'class-card__clear-badge hidden';

      meta.append(roleSpan, nameSpan);
      card.append(portrait, scrim, icon, clearBadge, meta);

      card.addEventListener('pointerenter', () => {
        synth.play('uiHover');
      });
      card.addEventListener('click', () => {
        synth.unlock();
        synth.play('uiClick');
        this.config.playerClassId = classId;
        if (!GADGETS_BY_CLASS[classId].includes(this.config.playerGadgetId)) {
          this.config.playerGadgetId = DEFAULT_GADGET_BY_CLASS[classId];
        }
        this.syncClassSelection();
        this.syncGadgetSelection();
      });

      this.classCards.set(classId, card);
      this.classClearBadges.set(classId, clearBadge);
      grid.appendChild(card);
    }

    // ---- PvE Mastery Progress Bar (shown when Cyber Horde is active) ----
    this.pveMasteryBarEl = document.createElement('div');
    this.pveMasteryBarEl.className = 'pve-mastery-bar hidden';
    this.pveMasteryTextEl = document.createElement('span');
    this.pveMasteryTierEl = document.createElement('span');
    this.pveMasteryTierEl.className = 'pve-mastery-tier';
    this.pveMasteryBarEl.append(this.pveMasteryTextEl, this.pveMasteryTierEl);

    // ---- Gadget Picker (choose 1 of 3 for the selected class) ----
    const gadgetSection = document.createElement('div');
    gadgetSection.className = 'gadget-section';

    const gadgetHead = document.createElement('div');
    gadgetHead.className = 'gadget-section__head';

    const gadgetTitle = document.createElement('div');
    gadgetTitle.className = 'gadget-section__title';
    gadgetTitle.textContent = 'GADGET';
    gadgetHead.appendChild(gadgetTitle);

    this.gadgetCooldownEl = document.createElement('span');
    this.gadgetCooldownEl.className = 'gadget-section__cooldown';
    gadgetHead.appendChild(this.gadgetCooldownEl);

    const gadgetRow = document.createElement('div');
    gadgetRow.className = 'gadget-row';

    for (const gadgetId of Object.keys(GADGETS) as GadgetId[]) {
      const gdef = GADGETS[gadgetId];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gadget-card';
      btn.dataset.gadgetId = gadgetId;
      btn.style.setProperty('--gadget-color', gdef.colorHex);

      const icon = document.createElement('img');
      icon.className = 'gadget-card__icon';
      icon.src = `./assets/icons/gadgets/${gdef.icon}`;
      icon.alt = gdef.name;
      icon.draggable = false;

      const name = document.createElement('div');
      name.className = 'gadget-card__name';
      name.textContent = gdef.name;

      const short = document.createElement('div');
      short.className = 'gadget-card__short';
      short.textContent = gdef.shortDesc;

      btn.append(icon, name, short);
      btn.addEventListener('pointerenter', () => {
        synth.play('uiHover');
        this.abilityPreview.setSelection(this.config.playerClassId, gadgetId);
        this.abilityPreview.setTab('gadget');
      });
      btn.addEventListener('click', () => {
        synth.unlock();
        synth.play('uiClick');
        this.config.playerGadgetId = gadgetId;
        this.syncGadgetSelection();
        this.abilityPreview.setTab('gadget');
      });

      this.gadgetButtons.set(gadgetId, btn);
      gadgetRow.appendChild(btn);
    }
    gadgetRow.addEventListener('pointerleave', () => {
      this.abilityPreview.setSelection(
        this.config.playerClassId,
        this.config.playerGadgetId
      );
    });

    const gadgetInfo = document.createElement('div');
    gadgetInfo.className = 'gadget-info';
    this.gadgetTitleEl = document.createElement('div');
    this.gadgetTitleEl.className = 'gadget-info__title';
    this.gadgetDescEl = document.createElement('div');
    this.gadgetDescEl.className = 'gadget-info__desc';
    gadgetInfo.append(this.gadgetTitleEl, this.gadgetDescEl);

    gadgetSection.append(gadgetHead, gadgetRow, gadgetInfo);

    // Selected Character Preview Panel
    const preview = document.createElement('div');
    preview.className = 'preview-panel';

    const hero = document.createElement('div');
    hero.className = 'preview-hero';

    this.previewGlowEl = document.createElement('div');
    this.previewGlowEl.className = 'preview-hero__glow';

    this.previewImgEl = document.createElement('img');
    this.previewImgEl.className = 'preview-hero__img';
    this.previewImgEl.alt = 'Selected Brawler';
    this.previewImgEl.draggable = false;

    const banner = document.createElement('div');
    banner.className = 'preview-hero__banner';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'preview-hero__title-group';

    this.previewRoleEl = document.createElement('span');
    this.previewRoleEl.className = 'preview-hero__role';

    this.previewNameEl = document.createElement('span');
    this.previewNameEl.className = 'preview-hero__name';

    titleGroup.append(this.previewRoleEl, this.previewNameEl);

    this.previewBadgeEl = document.createElement('img');
    this.previewBadgeEl.className = 'preview-hero__badge';
    this.previewBadgeEl.alt = '';
    this.previewBadgeEl.draggable = false;

    banner.append(titleGroup, this.previewBadgeEl);
    hero.append(this.previewGlowEl, this.previewImgEl, banner);

    // 6 Stat Bars (HP, Damage, Range, Reload, Ammo Slots, Fire Rate)
    const statsGrid = document.createElement('div');
    statsGrid.className = 'preview-stats';

    const hpStat = this.createStatRow(
      'HP',
      '#22f59a',
      'Max Health',
      'Maximum hit points. Higher HP tanks more burst damage before respawning.'
    );
    this.statHpValEl = hpStat.valEl;
    this.statHpBarEl = hpStat.fillEl;

    const dmgStat = this.createStatRow(
      'DAMAGE',
      '#ff7b29',
      'Attack Damage',
      'Base auto-attack damage per shot or melee strike at Level 1.'
    );
    this.statDmgValEl = dmgStat.valEl;
    this.statDmgBarEl = dmgStat.fillEl;

    const rangeStat = this.createStatRow(
      'RANGE',
      '#22e6ff',
      'Attack Range',
      'Maximum effective reach in arena tiles (1 tile = 48px).'
    );
    this.statRangeValEl = rangeStat.valEl;
    this.statRangeBarEl = rangeStat.fillEl;

    const reloadStat = this.createStatRow(
      'RELOAD',
      '#fbbf24',
      'Reload Time',
      'Seconds required to regenerate 1 ammo charge.'
    );
    this.statReloadValEl = reloadStat.valEl;
    this.statReloadBarEl = reloadStat.fillEl;

    const ammoStat = this.createStatRow(
      'AMMO',
      '#a855f7',
      'Ammo Slots',
      'Maximum stored ammo charges (1–5) available for burst combos.'
    );
    this.statAmmoValEl = ammoStat.valEl;
    this.statAmmoBarEl = ammoStat.fillEl;

    const fireRateStat = this.createStatRow(
      'FIRE RATE',
      '#f472b6',
      'Fire Cooldown',
      'Minimum cooldown delay (attackCooldownSec) between consecutive attacks.'
    );
    this.statFireRateValEl = fireRateStat.valEl;
    this.statFireRateBarEl = fireRateStat.fillEl;

    statsGrid.append(
      hpStat.rowEl,
      dmgStat.rowEl,
      rangeStat.rowEl,
      reloadStat.rowEl,
      ammoStat.rowEl,
      fireRateStat.rowEl
    );

    // Abilities (Auto-Attack & Super)
    const abilities = document.createElement('div');
    abilities.className = 'preview-abilities';

    const autoBox = document.createElement('div');
    autoBox.className = 'ability-info ability-info--auto';
    const autoTag = document.createElement('div');
    autoTag.className = 'ability-info__tag';
    autoTag.textContent = 'AUTO-ATTACK';
    this.autoTitleEl = document.createElement('div');
    this.autoTitleEl.className = 'ability-info__title';
    this.autoDescEl = document.createElement('div');
    this.autoDescEl.className = 'ability-info__desc';
    autoBox.append(autoTag, this.autoTitleEl, this.autoDescEl);
    autoBox.addEventListener('pointerenter', () => this.abilityPreview.setTab('auto'));
    autoBox.addEventListener('click', () => {
      synth.play('uiClick');
      this.abilityPreview.setTab('auto');
    });

    const superBox = document.createElement('div');
    superBox.className = 'ability-info ability-info--super';
    const superTag = document.createElement('div');
    superTag.className = 'ability-info__tag';
    superTag.textContent = 'SUPER ABILITY';
    this.superTitleEl = document.createElement('div');
    this.superTitleEl.className = 'ability-info__title';
    this.superDescEl = document.createElement('div');
    this.superDescEl.className = 'ability-info__desc';
    superBox.append(superTag, this.superTitleEl, this.superDescEl);
    superBox.addEventListener('pointerenter', () => this.abilityPreview.setTab('super'));
    superBox.addEventListener('click', () => {
      synth.play('uiClick');
      this.abilityPreview.setTab('super');
    });

    abilities.append(autoBox, superBox);

    // PvE Cyber-Mod Card (shown when Cyber Horde mode is selected)
    this.pveCyberModCardEl = document.createElement('div');
    this.pveCyberModCardEl.className = 'pve-cybermod-card hidden';
    const modTag = document.createElement('div');
    modTag.className = 'pve-cybermod-card__tag';
    modTag.textContent = 'CYBER HORDE PVE MOD';
    this.pveCyberModTitleEl = document.createElement('div');
    this.pveCyberModTitleEl.className = 'pve-cybermod-card__title';
    this.pveCyberModDescEl = document.createElement('div');
    this.pveCyberModDescEl.className = 'pve-cybermod-card__desc';
    this.pveCyberModCardEl.append(modTag, this.pveCyberModTitleEl, this.pveCyberModDescEl);
    this.pveCyberModCardEl.addEventListener('pointerenter', () =>
      this.abilityPreview.setTab('pve')
    );
    this.pveCyberModCardEl.addEventListener('click', () => {
      synth.play('uiClick');
      this.abilityPreview.setTab('pve');
    });

    preview.append(
      hero,
      statsGrid,
      abilities,
      this.pveCyberModCardEl,
      this.abilityPreview.root
    );
    charBody.append(grid, preview);
    charPanel.append(header, this.pveMasteryBarEl, gadgetSection, charBody);

    // ================= RIGHT: MATCH CONFIG & PLAY =================
    const configCol = document.createElement('aside');
    configCol.className = 'lobby-config-col';

    // 1. Team Size Card
    const teamCard = this.createConfigCard('TEAM SIZE', './assets/icons/team.svg');
    const teamPills = document.createElement('div');
    teamPills.className = 'pill-group';
    for (const size of [1, 2, 3] as TeamSize[]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-btn';
      btn.textContent = `${size}v${size}`;
      btn.dataset.tooltipTitle = `${size}v${size} Arena`;
      btn.dataset.tooltip =
        size === 1
          ? '1v1 Solo duel against an AI rival.'
          : `Team skirmish with ${size} brawlers per side (you + ${size - 1} allied bot${size > 2 ? 's' : ''}).`;
      btn.addEventListener('click', () => {
        synth.unlock();
        synth.play('uiClick');
        this.config.teamSize = size;
        this.syncMatchOptions();
      });
      this.teamButtons.set(size, btn);
      teamPills.appendChild(btn);
    }
    teamCard.appendChild(teamPills);

    // 2. Map Select Card (all 4 maps + feature badges)
    const mapCard = this.createConfigCard('MAP SELECT', './assets/icons/map.svg');
    const mapPills = document.createElement('div');
    mapPills.className = 'pill-group pill-group--maps';
    for (const mapId of MAP_ORDER) {
      const mapDef = MAPS[mapId];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-btn';
      btn.textContent = mapDef.name;
      btn.dataset.tooltipTitle = mapDef.name;
      btn.dataset.tooltip = mapDef.description;
      btn.addEventListener('click', () => {
        synth.unlock();
        synth.play('uiClick');
        this.config.mapId = mapId;
        this.syncMatchOptions();
      });
      this.mapButtons.set(mapId, btn);
      mapPills.appendChild(btn);
    }
    const mapFrame = document.createElement('div');
    mapFrame.className = 'map-preview-frame';
    this.mapPreviewImgEl = document.createElement('img');
    this.mapPreviewImgEl.alt = 'Map Preview';
    this.mapPreviewImgEl.draggable = false;
    this.mapBadgesEl = document.createElement('div');
    this.mapBadgesEl.className = 'map-feature-badges';
    const mapMetaOverlay = document.createElement('div');
    mapMetaOverlay.className = 'map-preview-caption';
    this.mapSubtitleEl = document.createElement('div');
    this.mapSubtitleEl.className = 'map-preview-subtitle';
    this.mapDescEl = document.createElement('div');
    this.mapDescEl.className = 'map-preview-desc';
    mapMetaOverlay.append(this.mapSubtitleEl, this.mapDescEl);
    mapFrame.append(this.mapPreviewImgEl, this.mapBadgesEl, mapMetaOverlay);
    mapCard.append(mapPills, mapFrame);

    // 3. Mode Card (5 modes: Core Grab, Bounty, Cyber Control, Cyber Horde PvE, Dead Circuit PvE)
    const modeCard = this.createConfigCard('GAME MODE', './assets/icons/mode.svg');
    const modePills = document.createElement('div');
    modePills.className = 'pill-group pill-group--modes';
    const modes: Array<{
      id: GameMode;
      label: string;
      tag: string;
      pve?: boolean;
      wide?: boolean;
    }> = [
      { id: 'core_grab', label: 'Core Grab', tag: 'EXTRACTION' },
      { id: 'bounty', label: 'Bounty', tag: 'STAR HUNT' },
      { id: 'control', label: 'Cyber Control', tag: 'KING OF THE HILL' },
      { id: 'horde', label: 'Cyber Horde', tag: 'PVE MISSION • 5 WAVES', pve: true },
      { id: 'outbreak', label: 'Dead Circuit', tag: 'PVE SURVIVAL • ENDLESS ROUNDS', pve: true, wide: true },
    ];
    for (const m of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = m.wide
        ? 'pill-btn mode-pill-btn mode-pill-btn--wide'
        : 'pill-btn mode-pill-btn';
      btn.innerHTML = m.pve
        ? `<span class="mode-pill-title">${m.label}<span class="mode-pve-tag">PvE</span></span><span class="mode-identity-tag">${m.tag}</span>`
        : `<span class="mode-pill-title">${m.label}</span><span class="mode-identity-tag">${m.tag}</span>`;
      btn.dataset.tooltipTitle = MODE_TOOLTIPS[m.id].title;
      btn.dataset.tooltip = MODE_TOOLTIPS[m.id].desc;
      btn.addEventListener('click', () => {
        synth.unlock();
        synth.play('uiClick');
        this.config.mode = m.id;
        this.syncMatchOptions();
      });
      this.modeButtons.set(m.id, btn);
      modePills.appendChild(btn);
    }

    this.hordeVariantRowEl = document.createElement('div');
    this.hordeVariantRowEl.className = 'horde-variant-row hidden';

    this.hordeStdBtn = document.createElement('button');
    this.hordeStdBtn.type = 'button';
    this.hordeStdBtn.className = 'horde-variant-btn';
    this.hordeStdBtn.textContent = 'STANDARD (5 WAVES)';
    this.hordeStdBtn.dataset.tooltipTitle = 'Standard Sector Run';
    this.hordeStdBtn.dataset.tooltip =
      'Clear 5 handcrafted stages culminating in Wave 5 Omega Abomination for PvE Mastery.';
    this.hordeStdBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.config.hordeEndless = false;
      this.syncMatchOptions();
    });

    this.hordeEndlessBtn = document.createElement('button');
    this.hordeEndlessBtn.type = 'button';
    this.hordeEndlessBtn.className = 'horde-variant-btn is-endless';
    this.hordeEndlessBtn.textContent = 'ENDLESS (WAVE 6+)';
    this.hordeEndlessBtn.dataset.tooltipTitle = 'Endless Overdrive';
    this.hordeEndlessBtn.dataset.tooltip =
      'Continue infinitely past Wave 5 into Wave 6+ Overdrive Swarms with Apex Bosses every 3 waves!';
    this.hordeEndlessBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      this.config.hordeEndless = true;
      this.syncMatchOptions();
    });

    this.hordeVariantRowEl.append(this.hordeStdBtn, this.hordeEndlessBtn);
    modeCard.append(modePills, this.hordeVariantRowEl);

    // 4. Bot Difficulty & Bot Comp Card
    const botCard = this.createConfigCard(
      'BOT SETTINGS',
      './assets/icons/difficulty.svg'
    );

    const diffRow = document.createElement('div');
    diffRow.className = 'sub-row';
    const diffLabel = document.createElement('span');
    diffLabel.className = 'sub-row__label';
    diffLabel.textContent = 'DIFFICULTY';
    const diffPills = document.createElement('div');
    diffPills.className = 'pill-group';
    for (const diff of ['easy', 'normal', 'hard'] as BotDifficulty[]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-btn';
      btn.textContent = diff.charAt(0).toUpperCase() + diff.slice(1);
      btn.dataset.tooltipTitle = DIFFICULTY_TOOLTIPS[diff].title;
      btn.dataset.tooltip = DIFFICULTY_TOOLTIPS[diff].desc;
      btn.addEventListener('click', () => {
        synth.unlock();
        synth.play('uiClick');
        this.config.difficulty = diff;
        this.syncMatchOptions();
      });
      this.difficultyButtons.set(diff, btn);
      diffPills.appendChild(btn);
    }
    diffRow.append(diffLabel, diffPills);

    const compRow = document.createElement('div');
    compRow.className = 'sub-row';
    const compLabel = document.createElement('span');
    compLabel.className = 'sub-row__label';
    compLabel.textContent = 'BOT COMP';
    const compPills = document.createElement('div');
    compPills.className = 'pill-group';
    for (const comp of ['balanced', 'random'] as BotComp[]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-btn';
      btn.textContent = comp === 'balanced' ? 'Balanced' : 'Random';
      btn.dataset.tooltipTitle = COMP_TOOLTIPS[comp].title;
      btn.dataset.tooltip = COMP_TOOLTIPS[comp].desc;
      btn.addEventListener('click', () => {
        synth.unlock();
        synth.play('uiClick');
        this.config.botComp = comp;
        this.syncMatchOptions();
      });
      this.compButtons.set(comp, btn);
      compPills.appendChild(btn);
    }
    compRow.append(compLabel, compPills);

    botCard.append(diffRow, compRow);

    // 5. PLAY CTA
    const playWrap = document.createElement('div');
    playWrap.className = 'play-cta-wrap';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'play-cta-btn';
    playBtn.innerHTML = `<span class="play-cta-chevrons">«</span><span>PLAY</span><span class="play-cta-chevrons">»</span>`;
    playBtn.addEventListener('click', () => {
      synth.unlock();
      synth.play('uiClick');
      setLastMatchDifficulty(this.config.difficulty);
      this.onPlay({ ...this.config });
    });

    playWrap.appendChild(playBtn);

    configCol.append(teamCard, mapCard, modeCard, botCard, playWrap);
    shell.append(charPanel, configCol);

    // Bottom Controls Strip
    const controlsBar = document.createElement('footer');
    controlsBar.className = 'lobby-controls-bar';
    controlsBar.innerHTML = [
      '<span><b>WASD</b> Move</span>',
      '<span><b>Mouse</b> Aim</span>',
      '<span><b>LMB</b> Attack (Tap = Auto-Aim)</span>',
      '<span><b>RMB / E</b> Super</span>',
      '<span><b>Q</b> Gadget</span>',
      '<span><b>Space / Shift</b> Flash</span>',
      '<span><b>Esc</b> Menu</span>',
      '<span><b>F3</b> Debug</span>',
    ].join('<span class="controls-dot">•</span>');

    frame.append(shell, controlsBar);
    this.root.appendChild(frame);
  }

  private createStatRow(
    label: string,
    color: string,
    tooltipTitle: string,
    tooltipDesc: string
  ): {
    rowEl: HTMLDivElement;
    valEl: HTMLSpanElement;
    fillEl: HTMLDivElement;
  } {
    const rowEl = document.createElement('div');
    rowEl.className = 'stat-row';
    rowEl.tabIndex = 0;
    rowEl.dataset.tooltipTitle = tooltipTitle;
    rowEl.dataset.tooltip = tooltipDesc;

    const head = document.createElement('div');
    head.className = 'stat-row__head';

    const labelEl = document.createElement('span');
    labelEl.textContent = label;

    const valEl = document.createElement('span');
    valEl.className = 'stat-row__val';

    head.append(labelEl, valEl);

    const bar = document.createElement('div');
    bar.className = 'stat-bar';

    const fillEl = document.createElement('div');
    fillEl.className = 'stat-bar__fill';
    fillEl.style.background = `linear-gradient(90deg, ${color}, #ffffff)`;
    fillEl.style.boxShadow = `0 0 10px ${color}`;

    bar.appendChild(fillEl);
    rowEl.append(head, bar);

    return { rowEl, valEl, fillEl };
  }

  private createConfigCard(title: string, iconSrc: string): HTMLElement {
    const card = document.createElement('section');
    card.className = 'lobby-panel config-card';

    const head = document.createElement('div');
    head.className = 'config-card__head';

    const label = document.createElement('div');
    label.className = 'config-card__label';

    const icon = document.createElement('img');
    icon.className = 'config-card__icon';
    icon.src = iconSrc;
    icon.alt = '';
    icon.draggable = false;

    const span = document.createElement('span');
    span.textContent = title;

    label.append(icon, span);
    head.appendChild(label);
    card.appendChild(head);

    return card;
  }

  private syncAll(): void {
    this.syncClassSelection();
    this.syncGadgetSelection();
    this.syncMatchOptions();
    this.syncMuteButton();
    this.syncCareerPill();
    this.syncPveMastery();
  }

  private syncPveMastery(): void {
    const isHorde = this.config.mode === 'horde';
    this.pveMasteryBarEl.classList.toggle('hidden', !isHorde);
    this.pveCyberModCardEl.classList.toggle('hidden', !isHorde);

    const stats = loadCareerStats();
    const mastery = getHordeMasterySummary(stats);
    const hardNote =
      mastery.hardClearedCount > 0 ? ` (${mastery.hardClearedCount} ★ HARD)` : '';
    const endlessNote =
      stats.bestEndlessWave > 0 ? ` • ENDLESS BEST: W${stats.bestEndlessWave}` : '';
    this.pveMasteryTextEl.textContent = `PVE MASTERY: ${mastery.clearedCount}/${mastery.totalClasses} CLASSES${hardNote}${endlessNote}`;
    this.pveMasteryTierEl.textContent = mastery.tier;

    for (const classId of CLASS_ORDER) {
      const badge = this.classClearBadges.get(classId);
      if (!badge) continue;
      const rec = stats.hordeClears[classId];
      if (!isHorde || !rec?.cleared) {
        badge.classList.add('hidden');
        badge.classList.remove('is-hard');
      } else if (rec.hardCleared) {
        badge.textContent = '★ HARD';
        badge.classList.remove('hidden');
        badge.classList.add('is-hard');
      } else {
        badge.textContent = '✓ CLEAR';
        badge.classList.remove('hidden', 'is-hard');
      }
    }
  }

  private syncCareerPill(): void {
    const stats = loadCareerStats();
    const winPct =
      stats.matchesPlayed > 0
        ? Math.round((stats.wins / stats.matchesPlayed) * 100)
        : 0;
    const fav = getFavoriteClass(stats);
    const favName = fav ? CLASSES[fav].name : 'None';

    if (stats.matchesPlayed === 0) {
      this.careerPillEl.innerHTML = `<span class="career-pill__tag">CAREER</span><span class="career-pill__stat">0 MATCHES</span>`;
      this.careerPillEl.dataset.tooltipTitle = 'Career Record';
      this.careerPillEl.dataset.tooltip =
        'Play your first match to track Wins, K/D/A, Horde Best Wave, Dead Circuit Best Round, Damage, Healing, and MVP awards.';
    } else {
      const hordeNote =
        stats.bestEndlessWave > 0
          ? ` • ENDLESS W${stats.bestEndlessWave}`
          : stats.bestHordeWave > 0
            ? ` • W${stats.bestHordeWave}`
            : '';
      const circuitNote =
        stats.bestOutbreakRound > 0 ? ` • CIRCUIT R${stats.bestOutbreakRound}` : '';
      this.careerPillEl.innerHTML = `<span class="career-pill__tag">CAREER</span><span class="career-pill__stat">${stats.wins}W-${stats.losses}L (${winPct}%) • ${stats.mvpCount} MVP${hordeNote}${circuitNote}</span>`;
      this.careerPillEl.dataset.tooltipTitle = `Career Stats (${stats.matchesPlayed} Matches)`;
      this.careerPillEl.dataset.tooltip = `K/D/A: ${stats.kills}/${stats.deaths}/${stats.assists} • Best Streak: ${stats.bestStreak} • Main: ${favName} • Horde Best: Wave ${stats.bestHordeWave} (${stats.bestHordeScore} pts) • Endless Best: W${stats.bestEndlessWave} • Dead Circuit Best: Round ${stats.bestOutbreakRound} • DMG: ${stats.totalDamage.toLocaleString()}`;
    }
  }

  /** Highlights the equipped gadget and shows its description. */
  private syncGadgetSelection(): void {
    const selected = this.config.playerGadgetId;
    const def = GADGETS[selected];

    for (const [id, btn] of this.gadgetButtons.entries()) {
      const isSel = id === selected;
      btn.classList.toggle('is-selected', isSel);
      btn.classList.toggle(
        'is-hidden',
        !GADGETS_BY_CLASS[this.config.playerClassId].includes(id)
      );
    }

    this.gadgetTitleEl.textContent = def.name;
    this.gadgetDescEl.textContent = def.desc;
    this.gadgetCooldownEl.textContent = `${def.cooldownSec}s COOLDOWN`;
    this.abilityPreview.setSelection(this.config.playerClassId, selected);
  }

  private syncClassSelection(): void {
    const selectedId = this.config.playerClassId;
    const def = CLASSES[selectedId];

    for (const [id, btn] of this.classCards.entries()) {
      btn.classList.toggle('is-selected', id === selectedId);
    }

    this.previewGlowEl.style.background = `radial-gradient(circle at 50% 40%, ${def.colorHex}, transparent 70%)`;
    this.previewImgEl.src = `./assets/portraits/${selectedId}.png`;
    this.previewImgEl.alt = def.name;
    this.previewRoleEl.textContent = `${def.role}:`;
    this.previewRoleEl.style.color = def.colorHex;
    this.previewNameEl.textContent = def.name;
    this.previewBadgeEl.src = `./assets/icons/${selectedId}.svg`;

    const hpPct = Math.round((def.hp / MAX_HP_REF) * 100);
    const dmgPct = Math.round((def.baseDmg / MAX_DMG_REF) * 100);
    const rangePct = Math.round((def.rangeTiles / MAX_RANGE_REF) * 100);
    const reloadSpeedRatio =
      1 -
      (def.reloadSec - MIN_RELOAD_REF) /
        Math.max(0.2, MAX_RELOAD_REF - MIN_RELOAD_REF);
    const reloadPct = Math.max(18, Math.min(100, Math.round(reloadSpeedRatio * 100)));
    const ammoPct = Math.max(
      20,
      Math.min(100, Math.round((def.maxAmmo / MAX_AMMO_REF) * 100))
    );
    const fireRateRatio =
      1 -
      (def.attackCooldownSec - MIN_FIRE_CD_REF) /
        Math.max(0.2, MAX_FIRE_CD_REF - MIN_FIRE_CD_REF);
    const fireRatePct = Math.max(
      18,
      Math.min(100, Math.round(fireRateRatio * 100))
    );

    this.statHpValEl.textContent = `${def.hp}`;
    this.statHpBarEl.style.width = `${Math.min(100, hpPct)}%`;

    this.statDmgValEl.textContent = `${def.baseDmg}`;
    this.statDmgBarEl.style.width = `${Math.min(100, dmgPct)}%`;

    this.statRangeValEl.textContent = `${def.rangeTiles.toFixed(1)}t`;
    this.statRangeBarEl.style.width = `${Math.min(100, rangePct)}%`;

    this.statReloadValEl.textContent = `${def.reloadSec.toFixed(2)}s`;
    this.statReloadBarEl.style.width = `${reloadPct}%`;

    this.statAmmoValEl.textContent = `${def.maxAmmo}`;
    this.statAmmoBarEl.style.width = `${ammoPct}%`;

    this.statFireRateValEl.textContent = `${def.attackCooldownSec.toFixed(2)}s`;
    this.statFireRateBarEl.style.width = `${fireRatePct}%`;

    this.autoTitleEl.textContent = `${def.autoTitle} (${def.maxAmmo} Ammo • ${def.attackCooldownSec.toFixed(2)}s CD)`;
    this.autoDescEl.textContent = def.autoDesc;
    this.superTitleEl.textContent = def.superTitle;
    this.superDescEl.textContent = def.superDesc;

    if (def.hordePerk) {
      this.pveCyberModTitleEl.textContent = def.hordePerk.title;
      this.pveCyberModDescEl.textContent = def.hordePerk.summary;
      this.pveCyberModCardEl.style.borderColor = def.hordePerk.colorHex;
    }
    this.abilityPreview.setSelection(selectedId, this.config.playerGadgetId);
  }

  private syncMatchOptions(): void {
    for (const [size, btn] of this.teamButtons.entries()) {
      btn.classList.toggle('is-active--magenta', size === this.config.teamSize);
    }

    for (const [mapId, btn] of this.mapButtons.entries()) {
      btn.classList.toggle('is-active--cyan', mapId === this.config.mapId);
    }
    const mapDef = MAPS[this.config.mapId];
    this.mapPreviewImgEl.src = `./assets/maps/${this.config.mapId}_preview.png`;
    this.mapSubtitleEl.textContent = mapDef.subtitle;
    this.mapDescEl.textContent = mapDef.description;

    // Map Feature Badges (Jump Pads, Overcharge, Control Zone)
    const padCount = mapDef.jumpPads?.length ?? 0;
    const nodeCount = mapDef.overchargeNodes?.length ?? 0;
    const hasControl = Boolean(mapDef.controlZone) || this.config.mode === 'control';
    const badges: string[] = [];
    if (padCount > 0) {
      badges.push(`<span class="map-badge">⚡ ${padCount} Jump Pads</span>`);
    }
    if (nodeCount > 0) {
      badges.push(
        `<span class="map-badge map-badge--overcharge">★ ${nodeCount} Overcharge</span>`
      );
    }
    if (hasControl) {
      badges.push(`<span class="map-badge map-badge--control">◈ Control Zone</span>`);
    }
    if (badges.length === 0) {
      badges.push(`<span class="map-badge">⚡ Jump Pads</span>`);
      badges.push(`<span class="map-badge map-badge--overcharge">★ Overcharge</span>`);
    }
    this.mapBadgesEl.innerHTML = badges.join('');

    for (const [mode, btn] of this.modeButtons.entries()) {
      btn.classList.toggle('is-active--cyan', mode === this.config.mode);
    }

    const isHorde = this.config.mode === 'horde';
    this.hordeVariantRowEl.classList.toggle('hidden', !isHorde);
    this.hordeStdBtn.classList.toggle('is-active', !this.config.hordeEndless);
    this.hordeEndlessBtn.classList.toggle('is-active', Boolean(this.config.hordeEndless));

    for (const [diff, btn] of this.difficultyButtons.entries()) {
      btn.classList.toggle('is-active--gold', diff === this.config.difficulty);
    }

    for (const [comp, btn] of this.compButtons.entries()) {
      btn.classList.toggle('is-active--magenta', comp === this.config.botComp);
    }

    this.syncPveMastery();
  }
}
