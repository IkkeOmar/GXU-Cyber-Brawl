import { synth } from './synth';

/** Announcer voice line ids — keys of `public/assets/voice/manifest.json`. */
export type AnnouncerLineId =
  | 'round_1'
  | 'round_2'
  | 'round_3'
  | 'round_4'
  | 'round_5'
  | 'round_6'
  | 'round_7'
  | 'round_8'
  | 'round_9'
  | 'round_10'
  | 'double_kill'
  | 'triple_kill'
  | 'rampage'
  | 'special_round'
  | 'surge'
  | 'squad_wiped'
  | 'final_kill'
  | 'victory'
  | 'defeat'
  | 'mission_complete';

export const ANNOUNCER_LINE_IDS: readonly AnnouncerLineId[] = [
  'round_1',
  'round_2',
  'round_3',
  'round_4',
  'round_5',
  'round_6',
  'round_7',
  'round_8',
  'round_9',
  'round_10',
  'double_kill',
  'triple_kill',
  'rampage',
  'special_round',
  'surge',
  'squad_wiped',
  'final_kill',
  'victory',
  'defeat',
  'mission_complete',
];

interface VoiceManifestEntry {
  file: string;
  text?: string;
  bytes?: number;
}

interface VoiceManifest {
  version: number;
  lines: Record<string, VoiceManifestEntry>;
}

interface QueuedLine {
  id: AnnouncerLineId;
  priority: number;
  queuedAt: number;
}

const VOICE_BASE = './assets/voice/';
const MAX_QUEUE = 4;
/** Silence between two lines so back-to-back callouts stay readable. */
const LINE_GAP_MS = 380;
/** A queued line older than this is stale (the moment has passed) and dropped. */
const STALE_MS = 2600;
/** Identical line re-requested within this window is ignored. */
const DEDUPE_MS = 1200;
const LOAD_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, LOAD_TIMEOUT_MS);
    promise
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

/**
 * Announcer voice lines (pre-rendered MiniMax TTS MP3s under `public/assets/voice/`).
 *
 * One line at a time, priority queue, short cooldown between lines. Every failure path
 * (missing manifest, missing file, undecodable audio, locked AudioContext) is silent, so
 * the game keeps working with zero audio assets.
 */
export class Announcer {
  private enabled = true;
  private manifest: VoiceManifest | null = null;
  private manifestLoad: Promise<void> | null = null;
  private readonly rawCache = new Map<AnnouncerLineId, Promise<ArrayBuffer | null>>();
  private readonly bufferCache = new Map<AnnouncerLineId, AudioBuffer | null>();
  private readonly decoding = new Map<AnnouncerLineId, Promise<AudioBuffer | null>>();
  private queue: QueuedLine[] = [];
  private busy = false;
  private nextAllowedAt = 0;
  private lastLineId: AnnouncerLineId | null = null;
  private lastLineAt = 0;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.queue = [];
    }
  }

  /** Fetches the manifest in the background; never throws. */
  public preload(): Promise<void> {
    if (!this.manifestLoad) {
      this.manifestLoad = withTimeout(this.loadManifest(), undefined).then(() => undefined);
    }
    return this.manifestLoad;
  }

  /** Clears the queue (match start / match end). A line already playing finishes. */
  public reset(): void {
    this.queue = [];
    this.busy = false;
    this.nextAllowedAt = 0;
    this.lastLineId = null;
    this.lastLineAt = 0;
  }

  public announce(id: AnnouncerLineId, priority = 50): void {
    if (!this.enabled) return;
    if (!this.manifest) {
      // Manifest not loaded yet (or absent): keep the request out of the queue.
      void this.preload();
      return;
    }
    const now = performance.now();
    if (this.lastLineId === id && now - this.lastLineAt < DEDUPE_MS) return;
    if (this.queue.some((q) => q.id === id)) return;

    if (this.queue.length >= MAX_QUEUE) {
      let lowestIdx = 0;
      for (let i = 1; i < this.queue.length; i++) {
        if (this.queue[i].priority < this.queue[lowestIdx].priority) lowestIdx = i;
      }
      if (this.queue[lowestIdx].priority > priority) return;
      this.queue.splice(lowestIdx, 1);
    }

    this.queue.push({ id, priority, queuedAt: now });
    this.pump();
  }

  /** Round callouts exist for rounds 1-10; later rounds stay silent. */
  public announceRound(round: number, priority = 70): void {
    if (!Number.isFinite(round) || round < 1 || round > 10) return;
    this.announce(`round_${Math.floor(round)}` as AnnouncerLineId, priority);
  }

  /** Call once per frame; starts the next queued line when the cooldown has elapsed. */
  public update(): void {
    this.pump();
  }

  public isBusy(): boolean {
    return this.busy || this.queue.length > 0;
  }

  private pump(): void {
    if (!this.enabled || this.busy) return;
    const now = performance.now();
    if (this.queue.length === 0) return;

    this.queue = this.queue.filter((q) => now - q.queuedAt < STALE_MS);
    if (this.queue.length === 0) return;
    if (now < this.nextAllowedAt) return;
    if (!synth.isAudioRunning()) return;

    let bestIdx = 0;
    for (let i = 1; i < this.queue.length; i++) {
      if (this.queue[i].priority > this.queue[bestIdx].priority) bestIdx = i;
    }
    const line = this.queue.splice(bestIdx, 1)[0];

    this.busy = true;
    this.lastLineId = line.id;
    this.lastLineAt = now;
    void this.playLine(line.id).finally(() => {
      this.busy = false;
      this.pump();
    });
  }

  private async playLine(id: AnnouncerLineId): Promise<void> {
    const buffer = await this.getBuffer(id);
    if (!buffer) return;
    const durationSec = synth.playVoiceBuffer(buffer, 1);
    if (durationSec <= 0) return;
    this.nextAllowedAt =
      performance.now() + durationSec * 1000 + LINE_GAP_MS;
  }

  private async loadManifest(): Promise<void> {
    if (typeof fetch !== 'function') return;
    try {
      const res = await fetch(`${VOICE_BASE}manifest.json`, { cache: 'default' });
      if (!res.ok) return;
      const parsed = (await res.json()) as Partial<VoiceManifest> | null;
      if (!parsed || typeof parsed !== 'object' || !parsed.lines) return;
      this.manifest = { version: parsed.version ?? 1, lines: parsed.lines };
    } catch {
      // No voice assets deployed — the announcer simply stays silent.
    }
  }

  private getManifestEntry(id: AnnouncerLineId): VoiceManifestEntry | null {
    if (!this.manifest) return null;
    const entry = this.manifest.lines[id];
    if (!entry || typeof entry.file !== 'string' || entry.file.length === 0) return null;
    return entry;
  }

  private getBuffer(id: AnnouncerLineId): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(id);
    if (cached !== undefined) return Promise.resolve(cached);

    const pending = this.decoding.get(id);
    if (pending) return pending;

    const entry = this.getManifestEntry(id);
    if (!entry) return Promise.resolve(null);

    const job = (async (): Promise<AudioBuffer | null> => {
      const raw = await this.getRaw(id, entry.file);
      if (!raw) {
        this.decoding.delete(id);
        return null;
      }
      const decoded = await withTimeout(synth.decodeVoiceData(raw), null);
      this.bufferCache.set(id, decoded);
      this.decoding.delete(id);
      return decoded;
    })();

    this.decoding.set(id, job);
    return job;
  }

  private getRaw(id: AnnouncerLineId, file: string): Promise<ArrayBuffer | null> {
    const cached = this.rawCache.get(id);
    if (cached) return cached;

    const job = (async (): Promise<ArrayBuffer | null> => {
      try {
        const res = await fetch(`${VOICE_BASE}${file}`, { cache: 'default' });
        if (!res.ok) return null;
        return await res.arrayBuffer();
      } catch {
        return null;
      }
    })();

    this.rawCache.set(id, job);
    return job;
  }
}

export const announcer = new Announcer();
