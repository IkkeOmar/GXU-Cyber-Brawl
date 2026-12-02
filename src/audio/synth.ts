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
  | 'countdown'
  | 'victory'
  | 'defeat';

/**
 * Procedural Web Audio synthesizer (ZzFX-inspired zero-asset SFX).
 * Handles browser autoplay unlocking gracefully and supports mute toggling.
 */
class CyberSynthAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private volume = 0.35;
  private lastPlayedAt: Partial<Record<SynthSoundId, number>> = {};

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        muted ? 0 : this.volume,
        this.ctx.currentTime,
        0.015
      );
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  public unlock(): void {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore autoplay lock errors before user interaction
      });
    }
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
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this.buildNoiseBuffer(this.ctx);
    }
    return this.ctx;
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private playTone(
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
    delay = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), t0);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(gain);
    gain.connect(this.masterGain);

    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  private playNoise(
    duration: number,
    filterType: BiquadFilterType,
    startCutoff: number,
    endCutoff: number,
    gainPeak: number,
    delay = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) return;

    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(startCutoff, t0);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(40, endCutoff),
      t0 + duration
    );

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }

  public play(sound: SynthSoundId): void {
    if (this.muted) return;
    const nowMs = performance.now();
    const minIntervalMs = sound === 'hit' || sound === 'heal' ? 45 : 25;
    const prev = this.lastPlayedAt[sound] ?? 0;
    if (nowMs - prev < minIntervalMs) return;
    this.lastPlayedAt[sound] = nowMs;

    this.unlock();
    if (!this.ctx || !this.masterGain) return;

    switch (sound) {
      case 'melee': {
        this.playNoise(0.11, 'bandpass', 1800, 320, 0.35);
        this.playTone('sawtooth', 260, 85, 0.12, 0.25);
        break;
      }
      case 'laser': {
        this.playTone('sawtooth', 1280, 210, 0.16, 0.22);
        this.playTone('sine', 1760, 420, 0.13, 0.16);
        break;
      }
      case 'bomb': {
        this.playNoise(0.28, 'lowpass', 950, 75, 0.52);
        this.playTone('triangle', 165, 38, 0.26, 0.45);
        break;
      }
      case 'hit': {
        this.playNoise(0.06, 'highpass', 900, 300, 0.22);
        this.playTone('square', 240, 95, 0.07, 0.22);
        break;
      }
      case 'heal': {
        this.playTone('sine', 520, 780, 0.12, 0.18);
        this.playTone('triangle', 780, 1040, 0.14, 0.14, 0.05);
        break;
      }
      case 'flash': {
        this.playTone('sine', 420, 1650, 0.14, 0.24);
        this.playNoise(0.12, 'highpass', 1600, 4800, 0.2);
        break;
      }
      case 'super': {
        this.playTone('sawtooth', 220, 880, 0.22, 0.24);
        this.playTone('square', 440, 1180, 0.25, 0.18, 0.05);
        this.playNoise(0.22, 'bandpass', 1400, 3200, 0.22, 0.02);
        break;
      }
      case 'corePickup': {
        this.playTone('sine', 660, 880, 0.1, 0.24);
        this.playTone('sine', 990, 1320, 0.15, 0.22, 0.07);
        break;
      }
      case 'uiClick': {
        this.playTone('triangle', 720, 960, 0.045, 0.16);
        break;
      }
      case 'countdown': {
        this.playTone('square', 540, 540, 0.09, 0.18);
        break;
      }
      case 'victory': {
        this.playTone('triangle', 523.25, 523.25, 0.14, 0.24, 0);
        this.playTone('triangle', 659.25, 659.25, 0.14, 0.24, 0.11);
        this.playTone('triangle', 783.99, 783.99, 0.16, 0.25, 0.22);
        this.playTone('sine', 1046.5, 1046.5, 0.36, 0.28, 0.34);
        break;
      }
      case 'defeat': {
        this.playTone('sawtooth', 392, 349.23, 0.18, 0.2, 0);
        this.playTone('sawtooth', 349.23, 293.66, 0.2, 0.2, 0.16);
        this.playTone('triangle', 261.63, 174.61, 0.4, 0.24, 0.34);
        break;
      }
    }
  }
}

export const synth = new CyberSynthAudio();
