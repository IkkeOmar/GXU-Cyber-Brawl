import { announcer } from '../audio/announcer';
import { synth } from '../audio/synth';
import {
  type BotDifficulty,
  type ClassId,
  DEFAULT_SETTINGS,
  type GraphicsQuality,
  SETTINGS_STORAGE_KEY,
  type SettingsState,
} from '../types';

export interface GameSettings extends SettingsState {
  musicEnabled: boolean;
}

export type MasteryRankTier =
  | 'RECRUIT'
  | 'OPERATIVE'
  | 'VANGUARD'
  | 'CYBER LEGEND';

export interface HordeClassClearRecord {
  cleared: boolean;
  hardCleared: boolean;
}

export interface HordeMasterySummary {
  clearedCount: number;
  hardClearedCount: number;
  totalClasses: number;
  tier: MasteryRankTier;
}

export interface CareerStats {
  matchesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
  kills: number;
  deaths: number;
  assists: number;
  totalDamage: number;
  totalHealing: number;
  mvpCount: number;
  bestStreak: number;
  bestHordeWave: number;
  bestHordeScore: number;
  bestEndlessWave: number;
  /** Best Dead Circuit (outbreak) round reached. */
  bestOutbreakRound: number;
  classPlays: Partial<Record<ClassId, number>>;
  hordeClears: Partial<Record<ClassId, HordeClassClearRecord>>;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const CAREER_KEY = 'gxu_cyber_brawl_career_v1';
const MUSIC_ENABLED_KEY = 'gxu_cyber_brawl_music_enabled_v1';
let lastMatchDifficulty: BotDifficulty = 'normal';

export function setLastMatchDifficulty(diff: BotDifficulty): void {
  lastMatchDifficulty = diff;
}

export function getLastMatchDifficulty(): BotDifficulty {
  return lastMatchDifficulty;
}

function detectDefaultGraphicsQuality(): GraphicsQuality {
  if (typeof window === 'undefined') return 'balanced';
  try {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowCores =
      typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4;
    const lowRam = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;

    let softwareGpu = false;
    try {
      const canvas = document.createElement('canvas');
      const gl =
        canvas.getContext('webgl') ||
        (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
      if (!gl) {
        softwareGpu = true;
      } else {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const rendererStr = dbg
          ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '')
          : String(gl.getParameter(gl.RENDERER) || '');
        if (/swiftshader|llvmpipe|softpipe|microsoft basic render|mesa offscreen/i.test(rendererStr)) {
          softwareGpu = true;
        }
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch {
      // Fall back to CPU/RAM heuristics
    }

    if (softwareGpu || (lowCores && lowRam)) return 'low';
    if (lowCores || lowRam || window.innerWidth <= 860) return 'balanced';
    return 'high';
  } catch {
    return 'balanced';
  }
}

export function getDefaultSettings(): GameSettings {
  return {
    ...DEFAULT_SETTINGS,
    graphicsQuality: detectDefaultGraphicsQuality(),
    musicEnabled: true,
  };
}

let cachedSettings: GameSettings | null = null;
const settingsListeners = new Set<(settings: GameSettings) => void>();

export function loadSettings(): GameSettings {
  if (cachedSettings) return { ...cachedSettings };
  const defaults = getDefaultSettings();
  let musicEnabled = defaults.musicEnabled;
  try {
    const musicRaw = window.localStorage.getItem(MUSIC_ENABLED_KEY);
    if (musicRaw !== null) {
      musicEnabled = musicRaw !== 'false';
    }
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GameSettings>;
      cachedSettings = {
        masterVolume:
          typeof parsed.masterVolume === 'number'
            ? Math.max(0, Math.min(1, parsed.masterVolume))
            : defaults.masterVolume,
        sfxVolume:
          typeof parsed.sfxVolume === 'number'
            ? Math.max(0, Math.min(1, parsed.sfxVolume))
            : defaults.sfxVolume,
        musicVolume:
          typeof parsed.musicVolume === 'number'
            ? Math.max(0, Math.min(1, parsed.musicVolume))
            : defaults.musicVolume,
        muted: typeof parsed.muted === 'boolean' ? parsed.muted : defaults.muted,
        musicEnabled:
          typeof parsed.musicEnabled === 'boolean' ? parsed.musicEnabled : musicEnabled,
        graphicsQuality:
          parsed.graphicsQuality === 'low' ||
          parsed.graphicsQuality === 'balanced' ||
          parsed.graphicsQuality === 'high'
            ? parsed.graphicsQuality
            : defaults.graphicsQuality,
        screenShakeScale:
          typeof parsed.screenShakeScale === 'number'
            ? Math.max(0, Math.min(1.5, parsed.screenShakeScale))
            : defaults.screenShakeScale,
        showMinimap:
          typeof parsed.showMinimap === 'boolean'
            ? parsed.showMinimap
            : defaults.showMinimap,
        announcer:
          typeof parsed.announcer === 'boolean'
            ? parsed.announcer
            : defaults.announcer,
      };
    } else {
      cachedSettings = { ...defaults, musicEnabled };
    }
  } catch {
    cachedSettings = defaults;
  }
  applySettingsToSynth(cachedSettings);
  return { ...cachedSettings };
}

/** Syncs settings pushed from main.ts without re-dispatching gxu:settings-changed. */
export function syncExternalSettings(external: SettingsState): GameSettings {
  const current = loadSettings();
  const next: GameSettings = {
    ...current,
    ...external,
  };
  cachedSettings = next;
  applySettingsToSynth(next);
  for (const cb of settingsListeners) {
    cb({ ...next });
  }
  return { ...next };
}

export function saveSettings(partial: Partial<GameSettings>): GameSettings {
  const current = loadSettings();
  const next: GameSettings = {
    ...current,
    ...partial,
  };
  cachedSettings = next;
  applySettingsToSynth(next);
  try {
    const coreSettings: SettingsState = {
      masterVolume: next.masterVolume,
      sfxVolume: next.sfxVolume,
      musicVolume: next.musicVolume,
      muted: next.muted,
      graphicsQuality: next.graphicsQuality,
      screenShakeScale: next.screenShakeScale,
      showMinimap: next.showMinimap,
      announcer: next.announcer,
    };
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(coreSettings));
    window.localStorage.setItem(MUSIC_ENABLED_KEY, String(next.musicEnabled));
  } catch {
    // Ignore private mode / quota errors
  }
  for (const cb of settingsListeners) {
    cb({ ...next });
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<Partial<SettingsState>>('gxu:settings-changed', {
        detail: {
          masterVolume: next.masterVolume,
          sfxVolume: next.sfxVolume,
          musicVolume: next.musicVolume,
          muted: next.muted,
          graphicsQuality: next.graphicsQuality,
          screenShakeScale: next.screenShakeScale,
          showMinimap: next.showMinimap,
          announcer: next.announcer,
        },
      })
    );
  }
  return { ...next };
}

export function applySettingsToSynth(settings: GameSettings): void {
  synth.applyConfig({
    masterVolume: settings.masterVolume,
    sfxVolume: settings.sfxVolume,
    musicVolume: settings.musicVolume,
    muted: settings.muted,
    musicEnabled: settings.musicEnabled,
  });
  announcer.setEnabled(settings.announcer);
}

export function onSettingsChange(cb: (settings: GameSettings) => void): () => void {
  settingsListeners.add(cb);
  return () => {
    settingsListeners.delete(cb);
  };
}

export function getDefaultCareerStats(): CareerStats {
  return {
    matchesPlayed: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    kills: 0,
    deaths: 0,
    assists: 0,
    totalDamage: 0,
    totalHealing: 0,
    mvpCount: 0,
    bestStreak: 0,
    bestHordeWave: 0,
    bestHordeScore: 0,
    bestEndlessWave: 0,
    bestOutbreakRound: 0,
    classPlays: {},
    hordeClears: {},
  };
}

export function loadCareerStats(): CareerStats {
  const defaults = getDefaultCareerStats();
  try {
    const raw = window.localStorage.getItem(CAREER_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<CareerStats>;
    return {
      matchesPlayed: Math.max(0, Number(parsed.matchesPlayed) || 0),
      wins: Math.max(0, Number(parsed.wins) || 0),
      losses: Math.max(0, Number(parsed.losses) || 0),
      draws: Math.max(0, Number(parsed.draws) || 0),
      kills: Math.max(0, Number(parsed.kills) || 0),
      deaths: Math.max(0, Number(parsed.deaths) || 0),
      assists: Math.max(0, Number(parsed.assists) || 0),
      totalDamage: Math.max(0, Number(parsed.totalDamage) || 0),
      totalHealing: Math.max(0, Number(parsed.totalHealing) || 0),
      mvpCount: Math.max(0, Number(parsed.mvpCount) || 0),
      bestStreak: Math.max(0, Number(parsed.bestStreak) || 0),
      bestHordeWave: Math.max(0, Number(parsed.bestHordeWave) || 0),
      bestHordeScore: Math.max(0, Number(parsed.bestHordeScore) || 0),
      bestEndlessWave: Math.max(0, Number(parsed.bestEndlessWave) || 0),
      bestOutbreakRound: Math.max(0, Number(parsed.bestOutbreakRound) || 0),
      classPlays:
        parsed.classPlays && typeof parsed.classPlays === 'object'
          ? { ...parsed.classPlays }
          : {},
      hordeClears:
        parsed.hordeClears && typeof parsed.hordeClears === 'object'
          ? { ...parsed.hordeClears }
          : {},
    };
  } catch {
    return defaults;
  }
}

export function recordCareerMatch(entry: {
  outcome: 'win' | 'loss' | 'draw';
  classId: ClassId;
  kills: number;
  deaths: number;
  assists: number;
  damageDealt: number;
  healingDone: number;
  isMvp: boolean;
  bestStreak?: number;
  hordeWave?: number;
  hordeScore?: number;
  hordeEndless?: boolean;
  hordeCleared?: boolean;
  /** Dead Circuit round reached this match. */
  outbreakRound?: number;
  difficulty?: BotDifficulty;
}): CareerStats {
  const stats = loadCareerStats();
  stats.matchesPlayed += 1;
  if (entry.outcome === 'win') stats.wins += 1;
  else if (entry.outcome === 'loss') stats.losses += 1;
  else stats.draws += 1;
  stats.kills += Math.max(0, entry.kills);
  stats.deaths += Math.max(0, entry.deaths);
  stats.assists += Math.max(0, entry.assists);
  stats.totalDamage += Math.max(0, Math.round(entry.damageDealt));
  stats.totalHealing += Math.max(0, Math.round(entry.healingDone));
  if (entry.isMvp) stats.mvpCount += 1;
  if (entry.bestStreak && entry.bestStreak > stats.bestStreak) {
    stats.bestStreak = entry.bestStreak;
  }
  if (entry.hordeWave && entry.hordeWave > stats.bestHordeWave) {
    stats.bestHordeWave = entry.hordeWave;
  }
  if (entry.hordeScore && entry.hordeScore > stats.bestHordeScore) {
    stats.bestHordeScore = entry.hordeScore;
  }
  if (entry.hordeEndless && entry.hordeWave && entry.hordeWave > stats.bestEndlessWave) {
    stats.bestEndlessWave = entry.hordeWave;
  }
  if (entry.outbreakRound && entry.outbreakRound > stats.bestOutbreakRound) {
    stats.bestOutbreakRound = entry.outbreakRound;
  }
  if (entry.hordeCleared) {
    const prev = stats.hordeClears[entry.classId] ?? {
      cleared: false,
      hardCleared: false,
    };
    stats.hordeClears[entry.classId] = {
      cleared: true,
      hardCleared: prev.hardCleared || entry.difficulty === 'hard',
    };
  }
  stats.classPlays[entry.classId] = (stats.classPlays[entry.classId] ?? 0) + 1;

  try {
    window.localStorage.setItem(CAREER_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage errors
  }
  return stats;
}

export function getMasteryTier(clearedCount: number): MasteryRankTier {
  if (clearedCount >= 8) return 'CYBER LEGEND';
  if (clearedCount >= 5) return 'VANGUARD';
  if (clearedCount >= 2) return 'OPERATIVE';
  return 'RECRUIT';
}

export function getHordeMasterySummary(
  stats: CareerStats = loadCareerStats()
): HordeMasterySummary {
  let clearedCount = 0;
  let hardClearedCount = 0;
  for (const rec of Object.values(stats.hordeClears)) {
    if (rec?.cleared) clearedCount += 1;
    if (rec?.hardCleared) hardClearedCount += 1;
  }
  return {
    clearedCount: Math.min(8, clearedCount),
    hardClearedCount: Math.min(8, hardClearedCount),
    totalClasses: 8,
    tier: getMasteryTier(clearedCount),
  };
}

export function getFavoriteClass(stats: CareerStats): ClassId | null {
  let best: ClassId | null = null;
  let max = 0;
  for (const [cid, count] of Object.entries(stats.classPlays)) {
    if (typeof count === 'number' && count > max) {
      max = count;
      best = cid as ClassId;
    }
  }
  return best;
}

// -------------------- PWA 1-CLICK INSTALL STATE --------------------

export type PwaInstallState =
  | 'prompt-ready'
  | 'ios-hint'
  | 'installed'
  | 'unavailable';

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let pwaInitialized = false;
let pwaInstalled = false;
const pwaListeners = new Set<(state: PwaInstallState) => void>();

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    pwaInstalled ||
    nav.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

export function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  const isIos = /iphone|ipad|ipod/.test(ua);
  const isSafari = /safari/.test(ua) && !/crios|fxios|edgios|opios/.test(ua);
  return isIos && isSafari;
}

export function getPwaInstallState(): PwaInstallState {
  if (isStandalonePwa()) return 'installed';
  if (deferredPrompt) return 'prompt-ready';
  if (isIosSafari()) return 'ios-hint';
  return 'unavailable';
}

function notifyPwaListeners(): void {
  const state = getPwaInstallState();
  for (const cb of pwaListeners) {
    cb(state);
  }
}

export function initPwaInstall(): void {
  if (pwaInitialized || typeof window === 'undefined') return;
  pwaInitialized = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    notifyPwaListeners();
  });

  window.addEventListener('appinstalled', () => {
    pwaInstalled = true;
    deferredPrompt = null;
    notifyPwaListeners();
  });
}

export function onPwaInstallStateChange(
  cb: (state: PwaInstallState) => void
): () => void {
  initPwaInstall();
  pwaListeners.add(cb);
  cb(getPwaInstallState());
  return () => {
    pwaListeners.delete(cb);
  };
}

export async function triggerPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  const promptEvt = deferredPrompt;
  deferredPrompt = null;
  try {
    await promptEvt.prompt();
    const choice = await promptEvt.userChoice;
    if (choice.outcome === 'accepted') {
      pwaInstalled = true;
    }
    notifyPwaListeners();
    return choice.outcome;
  } catch {
    notifyPwaListeners();
    return 'unavailable';
  }
}

// -------------------- GAMEPAD STATUS TRACKING --------------------

let gamepadInitialized = false;
let gamepadExternalActive = false;
const gamepadListeners = new Set<(connected: boolean) => void>();

export function isGamepadConnected(): boolean {
  if (gamepadExternalActive) return true;
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
    return false;
  }
  try {
    const pads = navigator.getGamepads();
    for (let i = 0; i < pads.length; i++) {
      if (pads[i] && pads[i]!.connected) return true;
    }
  } catch {
    // Ignore permission errors in restricted frames
  }
  return false;
}

function notifyGamepadListeners(): void {
  const connected = isGamepadConnected();
  for (const cb of gamepadListeners) {
    cb(connected);
  }
}

export function onGamepadStateChange(
  cb: (connected: boolean) => void
): () => void {
  if (!gamepadInitialized && typeof window !== 'undefined') {
    gamepadInitialized = true;
    window.addEventListener('gamepadconnected', notifyGamepadListeners);
    window.addEventListener('gamepaddisconnected', notifyGamepadListeners);
    window.addEventListener('gxu:gamepad-active', (ev: Event) => {
      const detail = (ev as CustomEvent<{ active?: boolean } | undefined>).detail;
      gamepadExternalActive = Boolean(detail?.active ?? true);
      notifyGamepadListeners();
    });
    window.addEventListener('gxu:gamepad-status', (ev: Event) => {
      const detail = (ev as CustomEvent<{ connected?: boolean } | undefined>).detail;
      gamepadExternalActive = Boolean(detail?.connected);
      notifyGamepadListeners();
    });
  }
  gamepadListeners.add(cb);
  cb(isGamepadConnected());
  return () => {
    gamepadListeners.delete(cb);
  };
}
