import type { SettingsState } from '../types';

export type SynthSoundId =
  | 'melee'
  | 'laser'
  | 'bomb'
  | 'hit'
  | 'heal'
  | 'flash'
  | 'super'
  | 'corePickup'
  | 'uiClick'
  | 'uiHover'
  | 'countdown'
  | 'kill'
  | 'crateBreak'
  | 'gadget'
  | 'jumpPad'
  | 'overcharge'
  | 'controlCapture'
  | 'multikill'
  | 'waveStart'
  | 'waveClear'
  | 'bossSpawn'
  | 'bossSlam'
  | 'supplyPickup'
  | 'hyperSurge'
  | 'bountyClaimed'
  | 'augmentPick'
  | 'chainLightning'
  | 'thorns'
  | 'phoenixRevive'
  | 'victory'
  | 'defeat'
  // Dead Circuit (outbreak) + ceremony
  | 'roundStart'
  | 'roundClear'
  | 'specialRound'
  | 'salvage'
  | 'buy'
  | 'buyFail'
  | 'downed'
  | 'revived'
  | 'bleedout'
  | 'breachTear'
  | 'breachRepair'
  | 'breachOpen'
  | 'surge'
  | 'emp'
  | 'squadWipe'
  | 'finalKill'
  | 'callout';

/** Sounds routed to the UI bus instead of the positional SFX bus. */
const UI_BUS_SOUNDS: ReadonlySet<SynthSoundId> = new Set<SynthSoundId>([
  'uiClick',
  'uiHover',
  'countdown',
  'callout',
]);

/** Music attenuation under an announcer voice line: -8 dB. */
const MUSIC_DUCK_GAIN = Math.pow(10, -8 / 20);
const DUCK_ATTACK_SEC = 0.02;
const DUCK_RELEASE_SEC = 0.4;

export interface SynthAudioConfig {
  masterVolume: number;
  sfxVolume: number;
  musicVolume: number;
  muted: boolean;
  musicEnabled?: boolean;
}

const BASE_BPM = 126;
const TENSION_BPM = 138;
// D Dorian / Minor cyberpunk bass & arp sequence (Hz)
const BASS_PATTERN = [
  73.42, 0, 73.42, 73.42, 87.31, 0, 73.42, 0,
  65.41, 0, 65.41, 82.41, 98.0, 0, 87.31, 82.41,
];
const ARP_PATTERN = [
  293.66, 349.23, 440.0, 523.25, 440.0, 349.23, 392.0, 440.0,
  261.63, 329.63, 392.0, 523.25, 392.0, 329.63, 349.23, 440.0,
];

/**
 * Procedural Web Audio synthesizer (100% Web Audio API, zero external audio files).
 * Features stereo directional panning, combo pitch escalation, Music / SFX / Voice / UI
 * buses into a DynamicsCompressor limiter, music ducking under announcer voice lines,
 * and an adaptive procedural dark-synth combat loop.
 */
class CyberSynthAudio {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private uiGain: GainNode | null = null;
  private voiceGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private musicDuckGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private activeBus: 'sfx' | 'ui' = 'sfx';

  private muted = false;
  private masterVolume = 0.65;
  private sfxVolume = 0.8;
  private musicVolume = 0.35;
  private musicEnabled = true;
  private musicRunning = false;
  private musicIntensity = 0.75;
  private musicHighTension = false;
  private musicStep = 0;
  private nextNoteTime = 0;
  private musicTimerId: number | null = null;

  private listenerX = 504;
  private listenerY = 792;
  private hitCombo = 0;
  private hitComboExpiresAt = 0;

  private lastPlayedAt: Partial<Record<SynthSoundId, number>> = {};

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this.pauseMusicScheduler();
        } else if (this.musicRunning && this.musicEnabled && !this.muted) {
          this.resumeMusicScheduler();
        }
      });
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGains();
    if (muted) {
      this.pauseMusicScheduler();
    } else if (this.musicRunning && this.musicEnabled) {
      this.resumeMusicScheduler();
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Legacy alias for master volume */
  public setVolume(vol: number): void {
    this.setMasterVolume(vol);
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    this.applyGains();
  }

  public getSfxVolume(): number {
    return this.sfxVolume;
  }

  public setSfxVolume(vol: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, vol));
    this.applyGains();
  }

  public getMusicVolume(): number {
    return this.musicVolume;
  }

  public setMusicVolume(vol: number): void {
    this.musicVolume = Math.max(0, Math.min(1, vol));
    this.applyGains();
  }

  public isMusicEnabled(): boolean {
    return this.musicEnabled;
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.applyGains();
    if (!enabled) {
      this.pauseMusicScheduler();
    } else if (this.musicRunning && !this.muted) {
      this.resumeMusicScheduler();
    }
  }

  public toggleMusic(): boolean {
    this.setMusicEnabled(!this.musicEnabled);
    return this.musicEnabled;
  }

  public setMusicPlaying(playing: boolean): void {
    if (playing) {
      this.startMusic();
    } else {
      this.stopMusic();
    }
  }

  public setListenerPos(x: number, y: number): void {
    if (Number.isFinite(x)) this.listenerX = x;
    if (Number.isFinite(y)) this.listenerY = y;
  }

  public setMusicTension(highTension: boolean): void {
    this.musicHighTension = highTension;
    this.musicIntensity = highTension ? 1.12 : 0.78;
  }

  public applySettings(settings: SettingsState): void {
    this.applyConfig({
      masterVolume: settings.masterVolume,
      sfxVolume: settings.sfxVolume,
      musicVolume: settings.musicVolume,
      muted: settings.muted,
    });
  }

  public applyConfig(cfg: Partial<SynthAudioConfig>): void {
    if (typeof cfg.masterVolume === 'number') {
      this.masterVolume = Math.max(0, Math.min(1, cfg.masterVolume));
    }
    if (typeof cfg.sfxVolume === 'number') {
      this.sfxVolume = Math.max(0, Math.min(1, cfg.sfxVolume));
    }
    if (typeof cfg.musicVolume === 'number') {
      this.musicVolume = Math.max(0, Math.min(1, cfg.musicVolume));
    }
    if (typeof cfg.muted === 'boolean') {
      this.muted = cfg.muted;
    }
    if (typeof cfg.musicEnabled === 'boolean') {
      this.musicEnabled = cfg.musicEnabled;
    }
    this.applyGains();
    if (this.muted || !this.musicEnabled) {
      this.pauseMusicScheduler();
    } else if (this.musicRunning) {
      this.resumeMusicScheduler();
    }
  }

  public setMusicIntensity(intensity: number): void {
    this.musicIntensity = Math.max(0.2, Math.min(1.2, intensity));
  }

  public startMusic(): void {
    this.musicRunning = true;
    this.musicHighTension = false;
    this.musicIntensity = 0.78;
    this.unlock();
    if (!this.muted && this.musicEnabled) {
      this.resumeMusicScheduler();
    }
  }

  public stopMusic(): void {
    this.musicRunning = false;
    this.musicHighTension = false;
    this.pauseMusicScheduler();
  }

  public unlock(): void {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore autoplay lock errors before user interaction
      });
    }
  }

  private applyGains(): void {
    if (
      !this.ctx ||
      !this.masterGain ||
      !this.sfxGain ||
      !this.uiGain ||
      !this.voiceGain ||
      !this.musicGain
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(
      this.muted ? 0 : this.masterVolume * 0.65,
      now,
      0.015
    );
    this.sfxGain.gain.setTargetAtTime(this.sfxVolume, now, 0.015);
    this.uiGain.gain.setTargetAtTime(this.sfxVolume, now, 0.015);
    this.voiceGain.gain.setTargetAtTime(
      this.muted ? 0 : Math.min(1.2, this.sfxVolume * 1.15),
      now,
      0.015
    );
    this.musicGain.gain.setTargetAtTime(
      this.musicEnabled ? this.musicVolume * 0.42 : 0,
      now,
      0.03
    );
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.14;
      this.compressor.connect(this.ctx.destination);

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume * 0.65;
      this.masterGain.connect(this.compressor);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxVolume;
      this.sfxGain.connect(this.masterGain);

      this.uiGain = this.ctx.createGain();
      this.uiGain.gain.value = this.sfxVolume;
      this.uiGain.connect(this.masterGain);

      this.voiceGain = this.ctx.createGain();
      this.voiceGain.gain.value = this.muted
        ? 0
        : Math.min(1.2, this.sfxVolume * 1.15);
      this.voiceGain.connect(this.masterGain);

      // Music runs through a duck gain so announcer lines can dip it by 8 dB.
      this.musicDuckGain = this.ctx.createGain();
      this.musicDuckGain.gain.value = 1;
      this.musicDuckGain.connect(this.masterGain);

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicEnabled ? this.musicVolume * 0.42 : 0;
      this.musicGain.connect(this.musicDuckGain);

      this.noiseBuffer = this.buildNoiseBuffer(this.ctx);
    }
    return this.ctx;
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.75);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private resumeMusicScheduler(): void {
    if (typeof window === 'undefined') return;
    if (this.musicTimerId !== null) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.nextNoteTime = ctx.currentTime + 0.05;
    this.musicTimerId = window.setInterval(() => this.tickMusic(), 70);
  }

  private pauseMusicScheduler(): void {
    if (typeof window === 'undefined') return;
    if (this.musicTimerId !== null) {
      window.clearInterval(this.musicTimerId);
      this.musicTimerId = null;
    }
  }

  private tickMusic(): void {
    if (!this.musicRunning || !this.musicEnabled || this.muted || this.musicVolume <= 0.01) {
      return;
    }
    const ctx = this.ctx;
    if (!ctx || !this.musicGain || ctx.state !== 'running') return;

    const bpm = this.musicHighTension ? TENSION_BPM : BASE_BPM;
    const stepSec = 60 / bpm / 4;
    const lookAhead = 0.2;
    if (this.nextNoteTime < ctx.currentTime - 0.15) {
      this.nextNoteTime = ctx.currentTime + 0.02;
    }

    while (this.nextNoteTime < ctx.currentTime + lookAhead) {
      this.scheduleMusicStep(this.musicStep, this.nextNoteTime, stepSec);
      this.nextNoteTime += stepSec;
      this.musicStep = (this.musicStep + 1) % 16;
    }
  }

  private scheduleMusicStep(step: number, t0: number, stepSec: number): void {
    if (!this.ctx || !this.musicGain) return;
    const ctx = this.ctx;
    const bus = this.musicGain;

    // 1. Cyber kick on beats 0, 4, 8, 12
    if (step % 4 === 0) {
      const kick = ctx.createOscillator();
      const kGain = ctx.createGain();
      kick.type = 'sine';
      kick.frequency.setValueAtTime(118, t0);
      kick.frequency.exponentialRampToValueAtTime(38, t0 + 0.11);
      kGain.gain.setValueAtTime(0.0001, t0);
      kGain.gain.linearRampToValueAtTime(0.32 * this.musicIntensity, t0 + 0.005);
      kGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      kick.connect(kGain);
      kGain.connect(bus);
      kick.onended = () => {
        kick.disconnect();
        kGain.disconnect();
      };
      kick.start(t0);
      kick.stop(t0 + 0.16);
    }

    // 2. Crisp off-beat hi-hat (or 16th-note pulse in high tension)
    if (
      this.noiseBuffer &&
      ((step % 4 === 2 && this.musicIntensity > 0.45) ||
        (this.musicHighTension && step % 2 === 1))
    ) {
      const hat = ctx.createBufferSource();
      hat.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(this.musicHighTension ? 7200 : 6200, t0);
      const hGain = ctx.createGain();
      hGain.gain.setValueAtTime(0.0001, t0);
      hGain.gain.linearRampToValueAtTime(0.065 * this.musicIntensity, t0 + 0.003);
      hGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.042);
      hat.connect(hp);
      hp.connect(hGain);
      hGain.connect(bus);
      hat.onended = () => {
        hat.disconnect();
        hp.disconnect();
        hGain.disconnect();
      };
      hat.start(t0);
      hat.stop(t0 + 0.052);
    }

    // 3. Driving synthwave bass (octave accent during tension)
    const bassFreq = BASS_PATTERN[step];
    if (bassFreq > 0) {
      const bass = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const bGain = ctx.createGain();
      bass.type = 'sawtooth';
      const fMul = this.musicHighTension && step % 4 === 3 ? 2 : 1;
      bass.frequency.setValueAtTime(bassFreq * fMul, t0);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(420 * this.musicIntensity, t0);
      filter.frequency.exponentialRampToValueAtTime(160, t0 + stepSec * 0.9);
      bGain.gain.setValueAtTime(0.0001, t0);
      bGain.gain.linearRampToValueAtTime(0.22, t0 + 0.008);
      bGain.gain.exponentialRampToValueAtTime(0.0001, t0 + stepSec * 0.95);
      bass.connect(filter);
      filter.connect(bGain);
      bGain.connect(bus);
      bass.onended = () => {
        bass.disconnect();
        filter.disconnect();
        bGain.disconnect();
      };
      bass.start(t0);
      bass.stop(t0 + stepSec + 0.02);
    }

    // 4. Plucky cyber arp
    if (
      (this.musicIntensity >= 0.6 && step % 2 === 1) ||
      (this.musicHighTension && step % 2 === 0)
    ) {
      const arpFreq = ARP_PATTERN[step] * (this.musicHighTension ? 1.5 : 1);
      const arp = ctx.createOscillator();
      const aGain = ctx.createGain();
      arp.type = 'triangle';
      arp.frequency.setValueAtTime(arpFreq, t0);
      aGain.gain.setValueAtTime(0.0001, t0);
      aGain.gain.linearRampToValueAtTime(0.072 * this.musicIntensity, t0 + 0.006);
      aGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.105);
      arp.connect(aGain);
      aGain.connect(bus);
      arp.onended = () => {
        arp.disconnect();
        aGain.disconnect();
      };
      arp.start(t0);
      arp.stop(t0 + 0.125);
    }
  }

  private getSfxTarget(pan: number): {
    node: AudioNode;
    panner: StereoPannerNode | null;
  } {
    const ctx = this.ctx!;
    const bus = this.activeBus === 'ui' ? this.uiGain! : this.sfxGain!;
    if (Math.abs(pan) >= 0.04 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, pan));
      panner.connect(bus);
      return { node: panner, panner };
    }
    return { node: bus, panner: null };
  }

  private playTone(
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
    delay = 0,
    pan = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxGain) return;

    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const { node, panner } = this.getSfxTarget(pan);

    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), t0);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(gain);
    gain.connect(node);

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
      panner?.disconnect();
    };
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  private playNoise(
    duration: number,
    filterType: BiquadFilterType,
    startCutoff: number,
    endCutoff: number,
    gainPeak: number,
    delay = 0,
    q = 1,
    pan = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxGain || !this.noiseBuffer) return;

    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, t0);
    filter.frequency.setValueAtTime(Math.max(40, startCutoff), t0);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(40, endCutoff),
      t0 + duration
    );

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    const { node, panner } = this.getSfxTarget(pan);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(node);

    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
      panner?.disconnect();
    };
    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }

  /** Lazily created AudioContext (may still be locked before a user gesture). */
  public getAudioContext(): AudioContext | null {
    return this.ensureContext();
  }

  public isAudioRunning(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  /** Decodes an announcer MP3; resolves to null when the browser cannot decode it. */
  public async decodeVoiceData(data: ArrayBuffer): Promise<AudioBuffer | null> {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    try {
      return await ctx.decodeAudioData(data.slice(0));
    } catch {
      return null;
    }
  }

  /**
   * Plays a decoded announcer line on the voice bus and ducks the music under it.
   * Returns the played duration in seconds, or 0 when nothing was played.
   */
  public playVoiceBuffer(buffer: AudioBuffer, gain = 1): number {
    const ctx = this.ensureContext();
    if (!ctx || !this.voiceGain || this.muted || ctx.state !== 'running') return 0;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const voiceGain = ctx.createGain();
    voiceGain.gain.value = Math.max(0.05, Math.min(1.5, gain));
    src.connect(voiceGain);
    voiceGain.connect(this.voiceGain);
    src.onended = () => {
      src.disconnect();
      voiceGain.disconnect();
    };
    src.start(ctx.currentTime + 0.02);
    this.duckMusic(buffer.duration + 0.02);
    return buffer.duration;
  }

  private duckMusic(durationSec: number): void {
    const ctx = this.ctx;
    const duck = this.musicDuckGain;
    if (!ctx || !duck) return;
    const now = ctx.currentTime;
    const hold = Math.max(DUCK_ATTACK_SEC, durationSec);
    const gain = duck.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(MUSIC_DUCK_GAIN, now + DUCK_ATTACK_SEC);
    gain.setValueAtTime(MUSIC_DUCK_GAIN, now + hold);
    gain.linearRampToValueAtTime(1, now + hold + DUCK_RELEASE_SEC);
  }

  public playAt(sound: SynthSoundId, worldX?: number, worldY?: number): void {
    let pan = 0;
    let distAtten = 1;
    if (typeof worldX === 'number' && Number.isFinite(worldX)) {
      const dx = worldX - this.listenerX;
      const dy =
        typeof worldY === 'number' && Number.isFinite(worldY)
          ? worldY - this.listenerY
          : 0;
      pan = Math.max(-0.85, Math.min(0.85, dx / 440));
      const dist = Math.hypot(dx, dy);
      if (dist > 650) {
        distAtten = Math.max(0.45, 1 - (dist - 650) / 1400);
      }
    }
    this.play(sound, pan, distAtten);
  }

  public play(sound: SynthSoundId, pan = 0, gainScale = 1): void {
    if (this.muted) return;
    const nowMs = performance.now();
    const minIntervalMs =
      sound === 'hit' || sound === 'heal'
        ? 42
        : sound === 'uiHover'
          ? 55
          : sound === 'salvage' || sound === 'callout'
            ? 70
            : sound === 'breachTear' || sound === 'breachRepair'
              ? 90
              : 22;
    const prev = this.lastPlayedAt[sound] ?? 0;
    if (nowMs - prev < minIntervalMs) return;
    this.lastPlayedAt[sound] = nowMs;

    this.unlock();
    if (!this.ctx || !this.sfxGain || !this.uiGain) return;
    this.activeBus = UI_BUS_SOUNDS.has(sound) ? 'ui' : 'sfx';

    const jitter = 0.96 + Math.random() * 0.08;
    const g = Math.max(0.25, Math.min(1.2, gainScale));

    // Combo pitch escalation for rapid hits & kills
    let comboPitch = 1;
    if (sound === 'hit' || sound === 'kill') {
      if (nowMs < this.hitComboExpiresAt) {
        this.hitCombo = Math.min(8, this.hitCombo + 1);
      } else {
        this.hitCombo = 0;
      }
      this.hitComboExpiresAt = nowMs + 1400;
      comboPitch = 1 + this.hitCombo * 0.045;
    }

    switch (sound) {
      case 'melee': {
        this.playNoise(0.12, 'bandpass', 2200 * jitter, 340, 0.34 * g, 0, 2.2, pan);
        this.playTone('sawtooth', 290 * jitter, 78, 0.12, 0.24 * g, 0, pan);
        this.playTone('triangle', 140, 52, 0.09, 0.22 * g, 0, pan);
        break;
      }
      case 'laser': {
        this.playTone('sawtooth', 1420 * jitter, 195, 0.16, 0.21 * g, 0, pan);
        this.playTone('sine', 2100 * jitter, 460, 0.13, 0.15 * g, 0, pan);
        this.playNoise(0.05, 'highpass', 3200, 1400, 0.12 * g, 0, 1, pan);
        break;
      }
      case 'bomb': {
        this.playNoise(0.32, 'lowpass', 1200, 65, 0.52 * g, 0, 1.4, pan);
        this.playTone('triangle', 175 * jitter, 34, 0.28, 0.45 * g, 0, pan);
        this.playTone('sawtooth', 95, 32, 0.24, 0.2 * g, 0, pan);
        break;
      }
      case 'hit': {
        this.playNoise(
          0.06,
          'bandpass',
          1400 * jitter * comboPitch,
          420,
          0.24 * g,
          0,
          1.6,
          pan
        );
        this.playTone(
          'square',
          255 * jitter * comboPitch,
          92 * comboPitch,
          0.07,
          0.21 * g,
          0,
          pan
        );
        break;
      }
      case 'heal': {
        this.playTone('sine', 523.25, 783.99, 0.12, 0.17 * g, 0, pan);
        this.playTone('triangle', 783.99, 1046.5, 0.14, 0.14 * g, 0.045, pan);
        this.playTone('sine', 1046.5, 1318.5, 0.14, 0.09 * g, 0.085, pan);
        break;
      }
      case 'flash': {
        this.playTone('sine', 420, 1860, 0.14, 0.24 * g, 0, pan);
        this.playTone('triangle', 840, 2480, 0.11, 0.14 * g, 0.02, pan);
        this.playNoise(0.13, 'highpass', 1800, 5200, 0.22 * g, 0, 1, pan);
        break;
      }
      case 'super': {
        this.playTone('sawtooth', 196, 880, 0.24, 0.24 * g, 0, pan);
        this.playTone('square', 392, 1174.66, 0.25, 0.16 * g, 0.04, pan);
        this.playTone('sine', 110, 55, 0.22, 0.28 * g, 0, pan);
        this.playNoise(0.24, 'bandpass', 1300, 3600, 0.24 * g, 0.02, 1.8, pan);
        break;
      }
      case 'corePickup': {
        this.playTone('sine', 659.25, 880, 0.1, 0.22 * g, 0, pan);
        this.playTone('triangle', 987.77, 1318.51, 0.16, 0.2 * g, 0.06, pan);
        break;
      }
      case 'jumpPad': {
        this.playTone('sine', 180, 920, 0.22, 0.26 * g, 0, pan);
        this.playTone('sawtooth', 260, 1240, 0.2, 0.14 * g, 0.03, pan);
        this.playNoise(0.24, 'bandpass', 600, 3400, 0.22 * g, 0.02, 2.0, pan);
        break;
      }
      case 'overcharge': {
        this.playTone('sawtooth', 330, 1320, 0.22, 0.2 * g, 0, pan);
        this.playTone('sine', 495, 1980, 0.24, 0.18 * g, 0.05, pan);
        this.playTone('triangle', 660, 2640, 0.22, 0.14 * g, 0.1, pan);
        this.playNoise(0.18, 'highpass', 2200, 6200, 0.16 * g, 0.04, 1, pan);
        break;
      }
      case 'controlCapture': {
        this.playTone('triangle', 392, 392, 0.14, 0.22, 0);
        this.playTone('triangle', 587.33, 587.33, 0.16, 0.22, 0.08);
        this.playTone('sine', 783.99, 1174.66, 0.26, 0.24, 0.16);
        break;
      }
      case 'multikill': {
        this.playTone('sawtooth', 440, 440, 0.1, 0.2, 0);
        this.playTone('sawtooth', 554.37, 554.37, 0.1, 0.2, 0.07);
        this.playTone('sawtooth', 659.25, 659.25, 0.12, 0.22, 0.14);
        this.playTone('triangle', 880, 1046.5, 0.28, 0.26, 0.21);
        this.playNoise(0.18, 'highpass', 2800, 5600, 0.15, 0.21);
        break;
      }
      case 'waveStart': {
        this.playTone('sawtooth', 146.83, 293.66, 0.28, 0.22, 0);
        this.playTone('triangle', 220, 440, 0.26, 0.18, 0.08);
        this.playNoise(0.24, 'bandpass', 700, 2200, 0.16, 0.02, 2.0);
        break;
      }
      case 'waveClear': {
        this.playTone('triangle', 440, 440, 0.12, 0.2, 0);
        this.playTone('triangle', 554.37, 554.37, 0.12, 0.2, 0.08);
        this.playTone('sine', 659.25, 880, 0.28, 0.24, 0.16);
        break;
      }
      case 'bossSpawn': {
        this.playTone('sawtooth', 98, 55, 0.55, 0.3, 0);
        this.playTone('sawtooth', 103, 58, 0.55, 0.26, 0.02);
        this.playTone('square', 220, 110, 0.35, 0.16, 0.14);
        this.playNoise(0.45, 'lowpass', 950, 140, 0.34, 0.04, 1.5);
        break;
      }
      case 'bossSlam': {
        this.playNoise(0.36, 'lowpass', 1100, 58, 0.55 * g, 0, 1.3, pan);
        this.playTone('triangle', 140, 32, 0.32, 0.48 * g, 0, pan);
        this.playTone('sawtooth', 82, 28, 0.28, 0.25 * g, 0, pan);
        break;
      }
      case 'supplyPickup': {
        this.playTone('sine', 587.33, 880, 0.1, 0.2 * g, 0, pan);
        this.playTone('triangle', 880, 1318.51, 0.14, 0.18 * g, 0.05, pan);
        break;
      }
      case 'hyperSurge': {
        this.playTone('sawtooth', 330, 990, 0.26, 0.22, 0);
        this.playTone('triangle', 495, 1485, 0.26, 0.18, 0.06);
        this.playNoise(0.22, 'bandpass', 1200, 4200, 0.2, 0.04, 1.8);
        break;
      }
      case 'bountyClaimed': {
        this.playTone('triangle', 659.25, 987.77, 0.12, 0.22 * g, 0, pan);
        this.playTone('sine', 987.77, 1567.98, 0.2, 0.24 * g, 0.07, pan);
        break;
      }
      case 'augmentPick': {
        this.playTone('triangle', 523.25, 783.99, 0.12, 0.22, 0);
        this.playTone('sine', 783.99, 1046.5, 0.14, 0.2, 0.05);
        this.playTone('sine', 1046.5, 1567.98, 0.22, 0.22, 0.11);
        this.playNoise(0.14, 'highpass', 2400, 6200, 0.12, 0.04);
        break;
      }
      case 'chainLightning': {
        this.playNoise(0.11, 'bandpass', 3600 * jitter, 1100, 0.24 * g, 0, 3.0, pan);
        this.playTone('sawtooth', 1680 * jitter, 420, 0.09, 0.15 * g, 0, pan);
        this.playTone('square', 960 * jitter, 280, 0.08, 0.11 * g, 0.02, pan);
        break;
      }
      case 'thorns': {
        this.playTone('triangle', 320 * jitter, 640, 0.08, 0.16 * g, 0, pan);
        this.playNoise(0.07, 'highpass', 1800, 4200, 0.14 * g, 0, 1.5, pan);
        break;
      }
      case 'phoenixRevive': {
        this.playTone('sine', 165, 48, 0.36, 0.34 * g, 0, pan);
        this.playNoise(0.28, 'bandpass', 600, 4600, 0.28 * g, 0.02, 1.8, pan);
        this.playTone('sawtooth', 293.66, 587.33, 0.26, 0.22 * g, 0.04, pan);
        this.playTone('triangle', 440, 880, 0.28, 0.22 * g, 0.1, pan);
        this.playTone('sine', 587.33, 1174.66, 0.36, 0.24 * g, 0.16, pan);
        break;
      }
      case 'kill': {
        this.playTone('triangle', 620 * comboPitch, 1180 * comboPitch, 0.11, 0.2 * g, 0, pan);
        this.playTone('sine', 160, 58, 0.14, 0.22 * g, 0.02, pan);
        break;
      }
      case 'crateBreak': {
        this.playNoise(0.14, 'bandpass', 1600, 380, 0.28 * g, 0, 1.2, pan);
        this.playTone('square', 220 * jitter, 75, 0.1, 0.18 * g, 0, pan);
        break;
      }
      case 'gadget': {
        this.playTone('triangle', 540, 1080, 0.11, 0.2 * g, 0, pan);
        this.playTone('sine', 810, 1620, 0.12, 0.14 * g, 0.04, pan);
        break;
      }
      case 'uiClick': {
        this.playTone('triangle', 740, 1020, 0.042, 0.15);
        this.playTone('sine', 1480, 1120, 0.03, 0.08, 0.01);
        break;
      }
      case 'uiHover': {
        this.playTone('sine', 1240, 1460, 0.024, 0.055);
        break;
      }
      case 'countdown': {
        this.playTone('square', 540, 540, 0.085, 0.17);
        this.playTone('sine', 1080, 1080, 0.06, 0.09);
        break;
      }
      case 'victory': {
        this.playTone('triangle', 523.25, 523.25, 0.14, 0.24, 0);
        this.playTone('triangle', 659.25, 659.25, 0.14, 0.24, 0.11);
        this.playTone('triangle', 783.99, 783.99, 0.16, 0.25, 0.22);
        this.playTone('sine', 1046.5, 1046.5, 0.42, 0.28, 0.34);
        this.playTone('triangle', 523.25, 523.25, 0.42, 0.16, 0.34);
        break;
      }
      case 'defeat': {
        this.playTone('sawtooth', 392, 349.23, 0.18, 0.2, 0);
        this.playTone('sawtooth', 349.23, 293.66, 0.2, 0.2, 0.16);
        this.playTone('triangle', 261.63, 174.61, 0.42, 0.24, 0.34);
        break;
      }
      case 'roundStart': {
        this.playTone('sawtooth', 110, 220, 0.34, 0.2, 0);
        this.playTone('sawtooth', 146.83, 293.66, 0.36, 0.16, 0.06);
        this.playNoise(0.3, 'bandpass', 500, 2600, 0.16, 0.02, 2.0);
        break;
      }
      case 'roundClear': {
        this.playTone('triangle', 392, 392, 0.12, 0.2, 0);
        this.playTone('triangle', 523.25, 523.25, 0.12, 0.2, 0.09);
        this.playTone('sine', 659.25, 987.77, 0.34, 0.24, 0.18);
        break;
      }
      case 'specialRound': {
        this.playTone('square', 220, 440, 0.16, 0.16, 0);
        this.playTone('square', 220, 440, 0.16, 0.16, 0.2);
        this.playTone('sawtooth', 110, 55, 0.5, 0.24, 0.4);
        this.playNoise(0.4, 'bandpass', 900, 200, 0.2, 0.4, 1.6);
        break;
      }
      case 'salvage': {
        this.playTone('sine', 1320 * jitter, 1760, 0.05, 0.07 * g, 0, pan);
        break;
      }
      case 'buy': {
        this.playTone('triangle', 659.25, 659.25, 0.07, 0.2, 0);
        this.playTone('triangle', 987.77, 987.77, 0.08, 0.2, 0.06);
        this.playTone('sine', 1318.51, 1318.51, 0.18, 0.22, 0.12);
        this.playNoise(0.08, 'highpass', 3000, 5200, 0.1, 0.02);
        break;
      }
      case 'buyFail': {
        this.playTone('square', 160, 120, 0.12, 0.16, 0);
        this.playTone('square', 130, 96, 0.14, 0.16, 0.1);
        break;
      }
      case 'downed': {
        this.playTone('sawtooth', 330, 82, 0.42, 0.24, 0);
        this.playTone('sine', 165, 41, 0.46, 0.26, 0.04);
        this.playNoise(0.3, 'lowpass', 900, 120, 0.2, 0.02, 1.2);
        break;
      }
      case 'revived': {
        this.playTone('sine', 261.63, 523.25, 0.18, 0.22, 0);
        this.playTone('triangle', 392, 783.99, 0.2, 0.2, 0.08);
        this.playTone('sine', 523.25, 1046.5, 0.3, 0.22, 0.16);
        break;
      }
      case 'bleedout': {
        this.playTone('sawtooth', 110, 55, 0.6, 0.22, 0);
        this.playTone('sine', 82.41, 41, 0.62, 0.24, 0.05);
        break;
      }
      case 'breachTear': {
        this.playNoise(0.16, 'bandpass', 1800 * jitter, 420, 0.3 * g, 0, 1.4, pan);
        this.playTone('square', 180 * jitter, 70, 0.12, 0.2 * g, 0, pan);
        break;
      }
      case 'breachRepair': {
        this.playNoise(0.06, 'bandpass', 2400, 900, 0.22 * g, 0, 2.0, pan);
        this.playTone('triangle', 420 * jitter, 260, 0.09, 0.22 * g, 0.02, pan);
        this.playTone('sine', 880, 1174.66, 0.1, 0.14 * g, 0.07, pan);
        break;
      }
      case 'breachOpen': {
        this.playNoise(0.42, 'lowpass', 1400, 80, 0.5, 0, 1.3);
        this.playTone('sawtooth', 196, 98, 0.36, 0.24, 0);
        this.playTone('square', 392, 392, 0.1, 0.14, 0.16);
        this.playTone('square', 392, 392, 0.1, 0.14, 0.32);
        break;
      }
      case 'surge': {
        this.playTone('sawtooth', 293.66, 1174.66, 0.3, 0.2, 0);
        this.playTone('sine', 587.33, 1760, 0.32, 0.18, 0.05);
        this.playNoise(0.26, 'bandpass', 1400, 5200, 0.18, 0.03, 1.8);
        break;
      }
      case 'emp': {
        this.playNoise(0.5, 'bandpass', 5200, 220, 0.42, 0, 2.4);
        this.playTone('sawtooth', 1800, 60, 0.42, 0.26, 0);
        this.playTone('sine', 90, 30, 0.5, 0.34, 0.03);
        break;
      }
      case 'squadWipe': {
        this.playTone('sawtooth', 220, 110, 0.3, 0.24, 0);
        this.playTone('sawtooth', 174.61, 87.31, 0.34, 0.24, 0.24);
        this.playTone('triangle', 130.81, 65.41, 0.6, 0.28, 0.48);
        break;
      }
      case 'finalKill': {
        this.playNoise(0.5, 'lowpass', 1600, 60, 0.5, 0, 1.2);
        this.playTone('triangle', 220, 44, 0.5, 0.42, 0);
        this.playTone('sawtooth', 880, 220, 0.4, 0.16, 0.02);
        break;
      }
      case 'callout': {
        this.playTone('sine', 1480, 1660, 0.03, 0.06);
        break;
      }
    }
  }
}

export const synth = new CyberSynthAudio();
