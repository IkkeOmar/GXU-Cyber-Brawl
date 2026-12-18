import { synth } from '../audio/synth';
import {
  type GameSettings,
  getDefaultSettings,
  loadSettings,
  onSettingsChange,
  saveSettings,
} from './uiState';

export interface SettingsModalOptions {
  parent: HTMLElement;
  onClose?: () => void;
}

/**
 * Shared cyberpunk Settings Modal used by both the Lobby and the In-Match Pause Menu.
 * Persists changes to localStorage and notifies listeners (synth, renderer, HUD).
 */
export class SettingsModal {
  private readonly root: HTMLDivElement;
  private readonly onClose?: () => void;
  private readonly unsubscribe: () => void;

  private muteBtn!: HTMLButtonElement;
  private musicToggleBtn!: HTMLButtonElement;
  private announcerBtn!: HTMLButtonElement;
  private masterRange!: HTMLInputElement;
  private masterValEl!: HTMLSpanElement;
  private sfxRange!: HTMLInputElement;
  private sfxValEl!: HTMLSpanElement;
  private musicRange!: HTMLInputElement;
  private musicValEl!: HTMLSpanElement;

  private qualityLowBtn!: HTMLButtonElement;
  private qualityHighBtn!: HTMLButtonElement;
  private qualityBalBtn!: HTMLButtonElement;
  private shakeRange!: HTMLInputElement;
  private shakeValEl!: HTMLSpanElement;
  private minimapBtn!: HTMLButtonElement;

  constructor(options: SettingsModalOptions) {
    this.onClose = options.onClose;
    this.root = document.createElement('div');
    this.root.className = 'settings-modal-overlay hidden';
    this.root.setAttribute('data-hud-interactive', 'true');
    this.buildDom();
    options.parent.appendChild(this.root);

    this.sync(loadSettings());
    this.unsubscribe = onSettingsChange((s) => this.sync(s));
  }

  public open(): void {
    this.sync(loadSettings());
    this.root.classList.remove('hidden');
  }

  public close(): void {
    this.root.classList.add('hidden');
    this.onClose?.();
  }

  public isOpen(): boolean {
    return !this.root.classList.contains('hidden');
  }

  public destroy(): void {
    this.unsubscribe();
    this.root.remove();
  }

  private buildDom(): void {
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) {
        synth.play('uiClick');
        this.close();
      }
    });

    const card = document.createElement('div');
    card.className = 'settings-modal-card';

    const header = document.createElement('div');
    header.className = 'settings-modal-header';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h2');
    title.className = 'settings-modal-title';
    title.textContent = 'SYSTEM SETTINGS';
    const sub = document.createElement('div');
    sub.className = 'settings-modal-sub';
    sub.textContent = 'Audio • Graphics • Tactical HUD';
    titleWrap.append(title, sub);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'settings-close-btn';
    closeBtn.textContent = '✕';
    closeBtn.ariaLabel = 'Close Settings';
    closeBtn.addEventListener('click', () => {
      synth.play('uiClick');
      this.close();
    });

    header.append(titleWrap, closeBtn);

    const body = document.createElement('div');
    body.className = 'settings-modal-body';

    // ---- AUDIO SECTION ----
    const audioSection = document.createElement('div');
    audioSection.className = 'settings-section';
    const audioHeading = document.createElement('div');
    audioHeading.className = 'settings-section-title';
    audioHeading.textContent = 'PROCEDURAL AUDIO SYNTH';

    const audioToggleRow = document.createElement('div');
    audioToggleRow.className = 'settings-toggle-grid';

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'settings-toggle-btn';
    this.muteBtn.addEventListener('click', () => {
      synth.unlock();
      const nextMuted = !loadSettings().muted;
      saveSettings({ muted: nextMuted });
      if (!nextMuted) synth.play('uiClick');
    });

    this.musicToggleBtn = document.createElement('button');
    this.musicToggleBtn.type = 'button';
    this.musicToggleBtn.className = 'settings-toggle-btn';
    this.musicToggleBtn.addEventListener('click', () => {
      synth.unlock();
      const nextMusic = !loadSettings().musicEnabled;
      saveSettings({ musicEnabled: nextMusic });
      synth.play('uiClick');
    });

    this.announcerBtn = document.createElement('button');
    this.announcerBtn.type = 'button';
    this.announcerBtn.className = 'settings-toggle-btn settings-toggle-btn--wide';
    this.announcerBtn.dataset.tooltipTitle = 'Announcer Voice';
    this.announcerBtn.dataset.tooltip =
      'Spoken callouts for rounds, multi-kills and match results. Music ducks under each line.';
    this.announcerBtn.addEventListener('click', () => {
      synth.unlock();
      saveSettings({ announcer: !loadSettings().announcer });
      synth.play('uiClick');
    });

    audioToggleRow.append(this.muteBtn, this.musicToggleBtn, this.announcerBtn);

    const masterRow = this.createSliderRow('Master Volume', 0, 100, 1, (pct) => {
      saveSettings({ masterVolume: pct / 100 });
    });
    this.masterRange = masterRow.input;
    this.masterValEl = masterRow.valEl;

    const sfxRow = this.createSliderRow('SFX Volume', 0, 100, 1, (pct) => {
      saveSettings({ sfxVolume: pct / 100 });
    });
    this.sfxRange = sfxRow.input;
    this.sfxValEl = sfxRow.valEl;

    const musicRow = this.createSliderRow('Combat Synth Music', 0, 100, 1, (pct) => {
      saveSettings({ musicVolume: pct / 100 });
    });
    this.musicRange = musicRow.input;
    this.musicValEl = musicRow.valEl;

    audioSection.append(
      audioHeading,
      audioToggleRow,
      masterRow.row,
      sfxRow.row,
      musicRow.row
    );

    // ---- GRAPHICS & HUD SECTION ----
    const gfxSection = document.createElement('div');
    gfxSection.className = 'settings-section';
    const gfxHeading = document.createElement('div');
    gfxHeading.className = 'settings-section-title';
    gfxHeading.textContent = 'GRAPHICS & TACTICAL HUD';

    const qualityRow = document.createElement('div');
    qualityRow.className = 'settings-row';
    const qualityLabel = document.createElement('span');
    qualityLabel.className = 'settings-row-label';
    qualityLabel.textContent = 'Graphics Quality';

    const qualityGroup = document.createElement('div');
    qualityGroup.className = 'settings-seg-group';

    this.qualityLowBtn = document.createElement('button');
    this.qualityLowBtn.type = 'button';
    this.qualityLowBtn.className = 'settings-seg-btn';
    this.qualityLowBtn.textContent = 'Low (No GPU)';
    this.qualityLowBtn.addEventListener('click', () => {
      synth.play('uiClick');
      saveSettings({ graphicsQuality: 'low' });
    });

    this.qualityBalBtn = document.createElement('button');
    this.qualityBalBtn.type = 'button';
    this.qualityBalBtn.className = 'settings-seg-btn';
    this.qualityBalBtn.textContent = 'Balanced';
    this.qualityBalBtn.addEventListener('click', () => {
      synth.play('uiClick');
      saveSettings({ graphicsQuality: 'balanced' });
    });

    this.qualityHighBtn = document.createElement('button');
    this.qualityHighBtn.type = 'button';
    this.qualityHighBtn.className = 'settings-seg-btn';
    this.qualityHighBtn.textContent = 'High';
    this.qualityHighBtn.addEventListener('click', () => {
      synth.play('uiClick');
      saveSettings({ graphicsQuality: 'high' });
    });

    qualityGroup.append(this.qualityLowBtn, this.qualityBalBtn, this.qualityHighBtn);
    qualityRow.append(qualityLabel, qualityGroup);

    const shakeRow = this.createSliderRow('Screen Shake Scale', 0, 150, 5, (pct) => {
      saveSettings({ screenShakeScale: pct / 100 });
    });
    this.shakeRange = shakeRow.input;
    this.shakeValEl = shakeRow.valEl;

    const minimapRow = document.createElement('div');
    minimapRow.className = 'settings-row';
    const minimapLabel = document.createElement('span');
    minimapLabel.className = 'settings-row-label';
    minimapLabel.textContent = 'Tactical Minimap';

    this.minimapBtn = document.createElement('button');
    this.minimapBtn.type = 'button';
    this.minimapBtn.className = 'settings-seg-btn';
    this.minimapBtn.addEventListener('click', () => {
      synth.play('uiClick');
      saveSettings({ showMinimap: !loadSettings().showMinimap });
    });
    minimapRow.append(minimapLabel, this.minimapBtn);

    gfxSection.append(gfxHeading, qualityRow, shakeRow.row, minimapRow);

    // ---- CONTROLS SECTION ----
    const controlsSection = document.createElement('div');
    controlsSection.className = 'settings-section';
    const controlsHeading = document.createElement('div');
    controlsHeading.className = 'settings-section-title';
    controlsHeading.textContent = 'CONTROLS';

    const controlsGrid = document.createElement('div');
    controlsGrid.className = 'settings-controls-grid';
    controlsGrid.innerHTML = `
      <span><b>WASD / Arrows</b></span><span>Move (Touch: Left Stick)</span>
      <span><b>Mouse Cursor</b></span><span>Aim & Lob Target (Touch: Drag Attack/Super)</span>
      <span><b>LMB</b></span><span>Auto-Attack (Tap = Smart Auto-Aim)</span>
      <span><b>RMB / E</b></span><span>Super Ability</span>
      <span><b>Q</b></span><span>Class Gadget</span>
      <span><b>B</b></span><span>Interact — Dead Circuit buy / repair (Gamepad: Y)</span>
      <span><b>Space / Shift</b></span><span>Universal Flash (3.8t Blink)</span>
      <span><b>Esc / F3</b></span><span>Pause Menu / Performance Debug</span>
    `;
    controlsSection.append(controlsHeading, controlsGrid);

    body.append(audioSection, gfxSection, controlsSection);

    const footer = document.createElement('div');
    footer.className = 'settings-modal-footer';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'settings-footer-btn settings-footer-btn--ghost';
    resetBtn.textContent = 'RESET DEFAULTS';
    resetBtn.addEventListener('click', () => {
      synth.play('uiClick');
      saveSettings(getDefaultSettings());
    });

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'settings-footer-btn settings-footer-btn--primary';
    doneBtn.textContent = 'APPLY & CLOSE';
    doneBtn.addEventListener('click', () => {
      synth.play('uiClick');
      this.close();
    });

    footer.append(resetBtn, doneBtn);
    card.append(header, body, footer);
    this.root.appendChild(card);
  }

  private createSliderRow(
    label: string,
    min: number,
    max: number,
    step: number,
    onChange: (value: number) => void
  ): { row: HTMLDivElement; input: HTMLInputElement; valEl: HTMLSpanElement } {
    const row = document.createElement('div');
    row.className = 'settings-slider-row';

    const head = document.createElement('div');
    head.className = 'settings-slider-head';

    const labelEl = document.createElement('span');
    labelEl.className = 'settings-row-label';
    labelEl.textContent = label;

    const valEl = document.createElement('span');
    valEl.className = 'settings-slider-val';

    head.append(labelEl, valEl);

    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'cyber-range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.addEventListener('input', () => {
      synth.unlock();
      onChange(Number(input.value));
    });

    row.append(head, input);
    return { row, input, valEl };
  }

  private sync(s: GameSettings): void {
    this.muteBtn.classList.toggle('is-active', !s.muted);
    this.muteBtn.classList.toggle('is-off', s.muted);
    this.muteBtn.textContent = s.muted ? 'AUDIO: MUTED' : 'AUDIO: ACTIVE';

    this.musicToggleBtn.classList.toggle('is-active', s.musicEnabled);
    this.musicToggleBtn.classList.toggle('is-off', !s.musicEnabled);
    this.musicToggleBtn.textContent = s.musicEnabled
      ? 'SYNTH LOOP: ON'
      : 'SYNTH LOOP: OFF';

    this.announcerBtn.classList.toggle('is-active', s.announcer);
    this.announcerBtn.classList.toggle('is-off', !s.announcer);
    this.announcerBtn.textContent = s.announcer
      ? 'ANNOUNCER: ON'
      : 'ANNOUNCER: OFF';

    const masterPct = Math.round(s.masterVolume * 100);
    this.masterRange.value = String(masterPct);
    this.masterValEl.textContent = `${masterPct}%`;

    const sfxPct = Math.round(s.sfxVolume * 100);
    this.sfxRange.value = String(sfxPct);
    this.sfxValEl.textContent = `${sfxPct}%`;

    const musicPct = Math.round(s.musicVolume * 100);
    this.musicRange.value = String(musicPct);
    this.musicValEl.textContent = `${musicPct}%`;

    this.qualityLowBtn.classList.toggle('is-selected', s.graphicsQuality === 'low');
    this.qualityHighBtn.classList.toggle('is-selected', s.graphicsQuality === 'high');
    this.qualityBalBtn.classList.toggle('is-selected', s.graphicsQuality === 'balanced');

    const shakePct = Math.round(s.screenShakeScale * 100);
    this.shakeRange.value = String(shakePct);
    this.shakeValEl.textContent = `${shakePct}%`;

    this.minimapBtn.classList.toggle('is-selected', s.showMinimap);
    this.minimapBtn.textContent = s.showMinimap ? 'ENABLED' : 'HIDDEN';
  }
}
