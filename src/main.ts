import { BotManager } from './ai/BotManager';
import { announcer, type AnnouncerLineId } from './audio/announcer';
import { synth } from './audio/synth';
import { FIXED_DT, Simulation } from './core/Simulation';
import { InputManager } from './input/InputManager';
import { GameRenderer } from './render/Renderer';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  type GameMode,
  type GraphicsQuality,
  type HordeAugmentId,
  type InputState,
  type MatchConfig,
  type SettingsState,
  type SimulationEvent,
  type SimulationSnapshot,
} from './types';
import { Hud } from './ui/Hud';
import { Lobby } from './ui/Lobby';

interface SettingsConsumer {
  applySettings?: (settings: SettingsState) => void;
}

interface ExtendedSynth extends SettingsConsumer {
  play: (sound: string, pan?: number, combo?: number) => void;
  playAt?: (sound: string, x?: number, y?: number) => void;
  setListenerPos?: (x: number, y: number) => void;
  setVolume: (vol: number) => void;
  setMuted: (muted: boolean) => void;
  setMasterVolume?: (vol: number) => void;
  setSfxVolume?: (vol: number) => void;
  setMusicVolume?: (vol: number) => void;
  setMusicPlaying?: (playing: boolean) => void;
  setMusicTension?: (highTension: boolean) => void;
  setTension?: (tension: number) => void;
}

/**
 * Renderer ceremony API from docs/UPGRADE_PLAN.md. Optional so the game keeps booting
 * if the renderer has not shipped the intro / time-scale hooks yet.
 */
interface CeremonyRenderer {
  startIntro?(opts?: { durationSec?: number }): void;
  readonly introActive?: boolean;
  skipIntro?(): void;
  setTimeScale?(scale: number): void;
}

/** Dead Circuit engine hook (ISimulationEngine.skipOutbreakIntermission). */
interface OutbreakEngine {
  skipOutbreakIntermission?(): boolean;
}

/** Headless QA hook (e2e/run.mjs, e2e/visual.mjs). Only installed with ?test=1. */
interface GameTestHook {
  ready: boolean;
  startMatch(config: MatchConfig): Promise<void>;
  sim: Simulation;
  snapshot(): SimulationSnapshot;
  setQuality(q: GraphicsQuality): void;
  advance(seconds: number): void;
}

declare global {
  interface Window {
    __game?: GameTestHook;
  }
}

const TEST_MODE =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('test') === '1';

// Final-kill slow motion: 1 -> 0.25 in ~80 ms, hold ~1 s, ease back.
const SLOWMO_MIN_SCALE = 0.25;
const SLOWMO_IN_SEC = 0.08;
const SLOWMO_HOLD_SEC = 1.0;
const SLOWMO_OUT_SEC = 0.5;
const SLOWMO_TOTAL_SEC = SLOWMO_IN_SEC + SLOWMO_HOLD_SEC + SLOWMO_OUT_SEC;

/** Intro flyover length; roughly the 3-2-1 countdown so the match starts as it ends. */
const INTRO_DURATION_SEC = 3.4;

/**
 * With ?test=1 the simulation is held for this long after startMatch so a harness that
 * drives the game through advance() always starts from tick 0 (deterministic captures).
 * A harness that never calls advance() (wall-clock QA) simply starts this much later.
 */
const TEST_HOLD_MS = 1200;

function slowMoScaleAt(elapsedSec: number): number {
  if (elapsedSec < 0) return 1;
  if (elapsedSec < SLOWMO_IN_SEC) {
    const p = elapsedSec / SLOWMO_IN_SEC;
    return 1 - (1 - SLOWMO_MIN_SCALE) * p;
  }
  if (elapsedSec < SLOWMO_IN_SEC + SLOWMO_HOLD_SEC) return SLOWMO_MIN_SCALE;
  const p = (elapsedSec - SLOWMO_IN_SEC - SLOWMO_HOLD_SEC) / SLOWMO_OUT_SEC;
  if (p >= 1) return 1;
  const eased = p * p * (3 - 2 * p);
  return SLOWMO_MIN_SCALE + (1 - SLOWMO_MIN_SCALE) * eased;
}

function detectDefaultGraphicsQuality(): SettingsState['graphicsQuality'] {
  if (typeof window === 'undefined') return 'balanced';
  try {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowCores =
      typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4;
    const lowRam = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;

    // Probe WebGL renderer string for software/no-GPU rasterizers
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
        if (/swiftshader|llvmpipe|softpipe|microsoft basic render|mesa offscreen|angle \(.*swiftshader/i.test(rendererStr)) {
          softwareGpu = true;
        }
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch {
      // Fall back to hardware heuristics
    }

    if (softwareGpu || (lowCores && lowRam)) return 'low';
    if (lowCores || lowRam || window.innerWidth <= 860) return 'balanced';
    return 'high';
  } catch {
    return 'balanced';
  }
}

function loadSettings(): SettingsState {
  const autoQuality = detectDefaultGraphicsQuality();
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, graphicsQuality: autoQuality };
    const parsed = JSON.parse(raw) as Partial<SettingsState>;
    return {
      masterVolume: clampUnit(parsed.masterVolume, DEFAULT_SETTINGS.masterVolume),
      sfxVolume: clampUnit(parsed.sfxVolume, DEFAULT_SETTINGS.sfxVolume),
      musicVolume: clampUnit(parsed.musicVolume, DEFAULT_SETTINGS.musicVolume),
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : DEFAULT_SETTINGS.muted,
      graphicsQuality:
        parsed.graphicsQuality === 'low' ||
        parsed.graphicsQuality === 'balanced' ||
        parsed.graphicsQuality === 'high'
          ? parsed.graphicsQuality
          : autoQuality,
      screenShakeScale:
        typeof parsed.screenShakeScale === 'number' && Number.isFinite(parsed.screenShakeScale)
          ? Math.max(0, Math.min(1.5, parsed.screenShakeScale))
          : DEFAULT_SETTINGS.screenShakeScale,
      showMinimap:
        typeof parsed.showMinimap === 'boolean'
          ? parsed.showMinimap
          : DEFAULT_SETTINGS.showMinimap,
      announcer:
        typeof parsed.announcer === 'boolean'
          ? parsed.announcer
          : DEFAULT_SETTINGS.announcer,
    };
  } catch {
    return { ...DEFAULT_SETTINGS, graphicsQuality: autoQuality };
  }
}

function saveSettings(settings: SettingsState): void {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function clampUnit(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

const NEUTRAL_INPUT: InputState = {
  moveX: 0,
  moveY: 0,
  aimX: 0,
  aimY: -1,
  aimAngle: -Math.PI * 0.5,
  isAiming: false,
  attackPressed: false,
  attackJustPressed: false,
  superPressed: false,
  superJustPressed: false,
  flashJustPressed: false,
  gadgetJustPressed: false,
  interactPressed: false,
  interactJustPressed: false,
  autoAim: false,
};

interface EventDispatchContext {
  playerX: number | null;
  playerY: number | null;
  playerId: string | null;
  playerCombo: number;
  mode: GameMode;
  outbreakRound: number;
  onFinalKill: () => void;
  onResult: (line: AnnouncerLineId) => void;
}

function dispatchSimulationEvents(
  events: SimulationEvent[],
  renderer: GameRenderer,
  ctx: EventDispatchContext
): void {
  if (events.length === 0) return;

  renderer.pushEvents(events);
  const extSynth = synth as unknown as ExtendedSynth;
  if (ctx.playerX !== null && ctx.playerY !== null) {
    extSynth.setListenerPos?.(ctx.playerX, ctx.playerY);
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const pan =
      ctx.playerX !== null && typeof ev.x === 'number'
        ? Math.max(-0.85, Math.min(0.85, (ev.x - ctx.playerX) / 420))
        : 0;
    const combo =
      ev.type === 'hit' || ev.type === 'kill' || ev.type === 'multikill'
        ? Math.min(5, ctx.playerCombo)
        : 0;

    switch (ev.type) {
      case 'melee':
      case 'laser':
      case 'bomb':
      case 'hit':
      case 'heal':
      case 'flash':
      case 'super':
      case 'corePickup':
      case 'countdown':
      case 'victory':
      case 'defeat':
      case 'jumpPad':
      case 'overcharge':
      case 'controlCapture':
      case 'multikill':
      case 'gadget':
      case 'kill':
      case 'crateBreak':
      case 'waveStart':
      case 'waveClear':
      case 'bossSpawn':
      case 'bossSlam':
      case 'supplyPickup':
      case 'hyperSurge':
      case 'bountyClaimed':
      case 'augmentPick':
      case 'chainLightning':
      case 'thorns':
      case 'phoenixRevive':
      // Dead Circuit + ceremony
      case 'roundStart':
      case 'roundClear':
      case 'specialRound':
      case 'salvage':
      case 'buy':
      case 'buyFail':
      case 'downed':
      case 'revived':
      case 'bleedout':
      case 'breachTear':
      case 'breachRepair':
      case 'breachOpen':
      case 'surge':
      case 'emp':
      case 'squadWipe':
      case 'finalKill':
      case 'callout':
        if (extSynth.playAt && typeof ev.x === 'number' && typeof ev.y === 'number') {
          extSynth.playAt(ev.type, ev.x, ev.y);
        } else {
          extSynth.play(ev.type, pan, combo);
        }
        break;
      case 'hitstop':
      case 'crate_respawn':
      default:
        break;
    }

    // Announcer voice lines (one at a time, priority queue inside the announcer)
    switch (ev.type) {
      case 'roundStart':
        announcer.announceRound(ctx.outbreakRound, 70);
        break;
      case 'specialRound':
        announcer.announce('special_round', 80);
        break;
      case 'surge':
        announcer.announce('surge', 60);
        break;
      case 'squadWipe':
        announcer.announce('squad_wiped', 95);
        break;
      case 'finalKill':
        announcer.announce('final_kill', 90);
        ctx.onFinalKill();
        break;
      case 'multikill': {
        if (!ctx.playerId || ev.brawlerId !== ctx.playerId) break;
        const count = typeof ev.value === 'number' ? ev.value : 0;
        if (count === 2) announcer.announce('double_kill', 55);
        else if (count === 3) announcer.announce('triple_kill', 60);
        else if (count >= 4) announcer.announce('rampage', 65);
        break;
      }
      case 'victory':
        ctx.onResult(ctx.mode === 'horde' ? 'mission_complete' : 'victory');
        break;
      case 'defeat':
        ctx.onResult('defeat');
        break;
      default:
        break;
    }
  }
}

async function bootstrap(): Promise<void> {
  const appRoot = document.getElementById('app');
  if (!appRoot) {
    throw new Error('Missing #app root element');
  }

  // Dedicated full-viewport mount for the PixiJS arena canvas
  const arenaMount = document.createElement('div');
  arenaMount.style.position = 'absolute';
  arenaMount.style.inset = '0';
  arenaMount.style.overflow = 'hidden';
  appRoot.appendChild(arenaMount);

  const sim = new Simulation();
  const botManager = new BotManager();
  const renderer = new GameRenderer();
  const ceremony = renderer as unknown as CeremonyRenderer;
  const outbreakEngine = sim as unknown as OutbreakEngine;

  // Keep EasyStarJS pathfinding synced when crates break or respawn
  sim.mapEngine.onCrateDestroyed((col, row) => {
    botManager.notifyCrateDestroyed(col, row);
  });
  sim.mapEngine.onCrateRestored((col, row) => {
    botManager.notifyCrateRestored(col, row);
  });

  // Initialize PixiJS v8 + preload atlas in background while user is in Lobby
  const rendererReady = renderer.init(arenaMount);
  // Voice manifest fetch is fire-and-forget; missing assets only silence the announcer.
  void announcer.preload();

  let activeConfig: MatchConfig | null = null;
  let settings: SettingsState = loadSettings();
  let inMatch = false;
  let paused = false;
  let matchEnded = false;
  let startingMatch = false;
  let rafId = 0;
  let lastFrameMs = 0;
  let accumulator = 0;
  let latestInput: InputState = { ...NEUTRAL_INPUT };
  /** Seconds into the final-kill slow motion; negative while inactive. */
  let slowmoElapsed = -1;
  let resultAnnounced = false;
  /** Test hook: advance() took over the clock (real-time stepping is off). */
  let manualClock = false;
  let testHoldUntilMs = 0;

  const applyAllSettings = (next: SettingsState, persist = true): void => {
    settings = { ...next };
    if (persist) {
      saveSettings(settings);
    }
    const extSynth = synth as unknown as ExtendedSynth;
    if (extSynth.applySettings) {
      extSynth.applySettings(settings);
    } else {
      extSynth.setMasterVolume?.(settings.masterVolume);
      extSynth.setSfxVolume?.(settings.sfxVolume);
      extSynth.setMusicVolume?.(settings.musicVolume);
      synth.setVolume(settings.masterVolume * settings.sfxVolume * 0.55);
      synth.setMuted(settings.muted);
    }
    announcer.setEnabled(settings.announcer);
    (renderer as unknown as SettingsConsumer).applySettings?.(settings);
    (hud as unknown as SettingsConsumer).applySettings?.(settings);
    (lobby as unknown as SettingsConsumer).applySettings?.(settings);
  };

  const setPaused = (nextPaused: boolean): void => {
    if (!inMatch) return;
    const snap = sim.getSnapshot();
    if (snap.phase === 'gameover') return;

    paused = nextPaused;
    hud.setPaused(paused);
    inputManager.setActive(!paused);
    if (!paused) {
      accumulator = 0;
      lastFrameMs = performance.now();
    }
  };

  const inputManager = new InputManager({
    rootElement: appRoot,
    getCanvasElement: () => (renderer.isReady ? renderer.canvas : null),
    screenToWorld: (sx, sy) => renderer.screenToWorld(sx, sy),
    onToggleDebug: () => {
      if (inMatch && renderer.isReady) {
        renderer.toggleDebug();
      }
    },
    onTogglePause: () => {
      if (inMatch) {
        setPaused(!paused);
      }
    },
  });

  const stopLoop = (): void => {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const announceResult = (line: AnnouncerLineId): void => {
    resultAnnounced = true;
    announcer.announce(line, 100);
  };

  const startSlowMo = (): void => {
    if (slowmoElapsed >= 0) return;
    slowmoElapsed = 0;
    // Keep the post-match overlay hidden until the slow motion has played out.
    hud.setMatchEndHold(true);
  };

  /** One authoritative fixed tick: sample input, update bots, step, fan out events. */
  const stepOnce = (): void => {
    const snapBefore = sim.getSnapshot();
    const playerPos = snapBefore.player
      ? { x: snapBefore.player.x, y: snapBefore.player.y }
      : null;

    latestInput = inputManager.sample(playerPos, true);
    const botInputs = botManager.update(sim, FIXED_DT);
    const events = sim.step(FIXED_DT, latestInput, botInputs);
    const playerAfter = sim.state.brawlers.find((b) => b.isPlayer);
    dispatchSimulationEvents(events, renderer, {
      playerX: playerAfter ? playerAfter.x : playerPos ? playerPos.x : null,
      playerY: playerAfter ? playerAfter.y : playerPos ? playerPos.y : null,
      playerId: playerAfter ? playerAfter.id : null,
      playerCombo: playerAfter ? playerAfter.multiKillCount : 0,
      mode: sim.state.config.mode,
      outbreakRound: sim.state.outbreak?.round ?? 0,
      onFinalKill: startSlowMo,
      onResult: announceResult,
    });
  };

  const renderFrame = (
    alpha: number,
    frameDtSec: number,
    input: InputState,
    stepped: boolean
  ): void => {
    const snapshot = sim.getSnapshot();
    const extSynth = synth as unknown as ExtendedSynth;
    const inTension =
      snapshot.phase === 'playing' &&
      (snapshot.blueCountdownTimer > 0 ||
        snapshot.redCountdownTimer > 0 ||
        Boolean(snapshot.controlZone?.overtime) ||
        Boolean(snapshot.horde?.bossActive) ||
        Boolean(snapshot.outbreak?.roundType === 'boss'));
    extSynth.setMusicTension?.(inTension);
    extSynth.setTension?.(inTension ? 1 : 0);

    if (snapshot.phase === 'gameover' && !matchEnded) {
      matchEnded = true;
      paused = false;
      hud.setPaused(false);
      inputManager.setActive(false);
      extSynth.setMusicTension?.(false);
      extSynth.setTension?.(0);
      extSynth.setMusicPlaying?.(false);

      if (!resultAnnounced) {
        const playerTeam = snapshot.player?.team ?? 'blue';
        if (snapshot.winner === playerTeam) {
          announceResult(snapshot.mode === 'horde' ? 'mission_complete' : 'victory');
        } else if (snapshot.winner && snapshot.winner !== 'draw') {
          announceResult('defeat');
        }
      }
    }

    // Update live aim preview on high-refresh displays without consuming action edges
    if (!stepped && snapshot.phase !== 'gameover') {
      const playerPos = snapshot.player
        ? { x: snapshot.player.x, y: snapshot.player.y }
        : null;
      latestInput = inputManager.sample(playerPos, false);
    }

    const effectiveShake = snapshot.screenShake;
    snapshot.screenShake = effectiveShake * settings.screenShakeScale;
    renderer.render(
      snapshot,
      alpha,
      input,
      frameDtSec,
      sim.getPoolStats(),
      sim.state.crateHp
    );
    snapshot.screenShake = effectiveShake;
    hud.update(snapshot);
    announcer.update();
  };

  const frameLoop = (nowMs: number): void => {
    if (!inMatch) return;

    if (paused) {
      lastFrameMs = nowMs;
      renderFrame(0, 0, NEUTRAL_INPUT, false);
      rafId = requestAnimationFrame(frameLoop);
      return;
    }

    const frameDtSec = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;

    // Final-kill slow motion feeds both the simulation accumulator and the renderer.
    let timeScale = 1;
    if (slowmoElapsed >= 0) {
      slowmoElapsed += frameDtSec;
      timeScale = slowMoScaleAt(slowmoElapsed);
      if (slowmoElapsed >= SLOWMO_TOTAL_SEC) {
        slowmoElapsed = -1;
        timeScale = 1;
        hud.setMatchEndHold(false);
      }
    }
    ceremony.setTimeScale?.(timeScale);

    // ?test=1: advance() owns the clock; until then the sim waits out the hold window.
    const manual = TEST_MODE && (manualClock || nowMs < testHoldUntilMs);

    let substeps = 0;
    let stepped = false;
    if (!manual) {
      accumulator += frameDtSec * timeScale;
      while (accumulator >= FIXED_DT && substeps < 4) {
        stepOnce();
        accumulator -= FIXED_DT;
        substeps++;
        stepped = true;
      }

      if (substeps === 4 && accumulator > FIXED_DT) {
        accumulator = 0;
      }
    }

    // Letterbox: intro flyover (skippable) takes priority over the slow-motion bars.
    if (ceremony.introActive === true) {
      hud.setLetterbox(true, 'PRESS ANY KEY TO SKIP');
    } else {
      hud.setLetterbox(slowmoElapsed >= 0);
    }

    // Hit-stop freezes interpolation; the manual clock renders the exact sim state.
    const alpha =
      manual || sim.state.hitStopTimer > 0
        ? 0
        : Math.max(0, Math.min(1, accumulator / FIXED_DT));
    renderFrame(alpha, manual ? 0 : frameDtSec, latestInput, stepped);

    rafId = requestAnimationFrame(frameLoop);
  };

  const startMatch = async (config: MatchConfig): Promise<void> => {
    if (startingMatch) return;
    startingMatch = true;

    try {
      stopLoop();
      paused = false;
      matchEnded = false;
      resultAnnounced = false;
      slowmoElapsed = -1;
      manualClock = false;
      testHoldUntilMs = performance.now() + TEST_HOLD_MS;
      ceremony.setTimeScale?.(1);
      activeConfig = { ...config };
      synth.unlock();
      announcer.reset();

      lobby.hide();
      await rendererReady;
      await renderer.ensureAssetsLoaded();
      applyAllSettings(settings, false);
      (synth as unknown as ExtendedSynth).setMusicPlaying?.(true);

      sim.startMatch(activeConfig);
      botManager.reset(sim);
      renderer.setMap(activeConfig.mapId, sim.state.grid);

      const snapshot = sim.getSnapshot();
      if (snapshot.player) {
        renderer.resetCamera(snapshot.player.x, snapshot.player.y);
      }
      renderer.resize();

      hud.show();
      hud.setPaused(false);
      hud.setMatchEndHold(false);
      hud.update(snapshot);

      inputManager.reset();
      inputManager.setActive(true);

      inMatch = true;
      accumulator = 0;
      lastFrameMs = performance.now();
      latestInput = { ...NEUTRAL_INPUT };

      // Camera flyover + letterbox; any key or tap skips it. Tests skip it for determinism.
      ceremony.startIntro?.({ durationSec: INTRO_DURATION_SEC });
      if (TEST_MODE) {
        ceremony.skipIntro?.();
      }

      rafId = requestAnimationFrame(frameLoop);
    } finally {
      startingMatch = false;
    }
  };

  const backToLobby = (): void => {
    stopLoop();
    paused = false;
    matchEnded = false;
    inMatch = false;
    slowmoElapsed = -1;
    manualClock = false;
    ceremony.setTimeScale?.(1);
    ceremony.skipIntro?.();
    inputManager.setActive(false);
    hud.setMatchEndHold(false);
    hud.setPaused(false);
    hud.hide();
    (synth as unknown as ExtendedSynth).setMusicPlaying?.(false);
    sim.resetToLobby();
    lobby.show();
  };

  const lobby = new Lobby({
    parent: appRoot,
    onPlay: (config) => {
      void startMatch(config);
    },
  });

  const hud = new Hud({
    parent: appRoot,
    onPauseToggle: () => {
      setPaused(!paused);
    },
    onResume: () => {
      setPaused(false);
    },
    onPlayAgain: () => {
      if (activeConfig) {
        void startMatch(activeConfig);
      }
    },
    onBackToLobby: () => {
      backToLobby();
    },
    onStartNextRound: () => {
      if (!inMatch || matchEnded || paused) return;
      outbreakEngine.skipOutbreakIntermission?.();
    },
  });

  inputManager.bindAbilityPads(hud.getAbilityPads());
  applyAllSettings(settings, false);

  const handleSettingsChanged = (ev: Event): void => {
    const custom = ev as CustomEvent<Partial<SettingsState> | undefined>;
    if (!custom.detail) return;
    applyAllSettings({ ...settings, ...custom.detail }, true);
  };
  window.addEventListener('gxu:settings-changed', handleSettingsChanged);

  // Intro flyover: any key or pointer press skips it.
  const skipIntro = (): void => {
    if (inMatch && ceremony.introActive === true) {
      ceremony.skipIntro?.();
    }
  };
  window.addEventListener('keydown', skipIntro);
  window.addEventListener('pointerdown', skipIntro);

  // Quick-restart shortcut (R or Space on post-match screen) & Horde Augment Draft keys (1/2/3)
  const handleMatchShortcuts = (e: KeyboardEvent): void => {
    if (!inMatch || e.repeat) return;

    if (matchEnded && activeConfig && (e.code === 'KeyR' || e.code === 'Space')) {
      e.preventDefault();
      void startMatch(activeConfig);
      return;
    }

    if (!paused && !matchEnded && sim.state.horde?.augmentDraftActive) {
      const choices = sim.state.horde.augmentChoices;
      let idx = -1;
      if (e.code === 'Digit1' || e.code === 'Numpad1') idx = 0;
      else if (e.code === 'Digit2' || e.code === 'Numpad2') idx = 1;
      else if (e.code === 'Digit3' || e.code === 'Numpad3') idx = 2;
      if (idx >= 0 && idx < choices.length) {
        e.preventDefault();
        sim.selectHordeAugment(choices[idx]);
      }
    }
  };
  window.addEventListener('keydown', handleMatchShortcuts);

  const handlePickAugmentEvent = (ev: Event): void => {
    const custom = ev as CustomEvent<{ id?: HordeAugmentId } | HordeAugmentId | undefined>;
    const detail = custom.detail;
    const id = typeof detail === 'string' ? detail : detail?.id;
    if (id && inMatch && !matchEnded) {
      sim.selectHordeAugment(id);
    }
  };
  window.addEventListener('gxu:pick-augment', handlePickAugmentEvent);

  const handleResize = (): void => {
    if (renderer.isReady) {
      renderer.resize();
    }
  };
  window.addEventListener('resize', handleResize);
  window.visualViewport?.addEventListener('resize', handleResize);

  if (TEST_MODE) {
    const hook: GameTestHook = {
      ready: false,
      startMatch: (config: MatchConfig) => startMatch(config),
      sim,
      snapshot: () => sim.getSnapshot(),
      setQuality: (q: GraphicsQuality) => {
        applyAllSettings({ ...settings, graphicsQuality: q }, false);
      },
      // Deterministic stepping: exactly round(seconds / FIXED_DT) fixed ticks with bots
      // updated, then a single render with the camera snapped to the player.
      advance: (seconds: number) => {
        if (!inMatch || !Number.isFinite(seconds) || seconds <= 0) return;
        manualClock = true;
        const ticks = Math.round(seconds / FIXED_DT);
        for (let i = 0; i < ticks; i++) {
          stepOnce();
        }
        accumulator = 0;
        const snap = sim.getSnapshot();
        if (snap.player) {
          renderer.resetCamera(snap.player.x, snap.player.y);
        }
        renderFrame(0, 0, latestInput, true);
      },
    };
    window.__game = hook;

    void rendererReady
      .then(() => renderer.ensureAssetsLoaded())
      .then(() => {
        // First rendered frame, then signal readiness on the canvas.
        renderFrame(0, 0, NEUTRAL_INPUT, true);
        requestAnimationFrame(() => {
          renderer.canvas.dataset.ready = '1';
          hook.ready = true;
        });
      })
      .catch(() => {
        // Renderer failed to boot: leave data-ready unset so the harness reports it.
      });
  }
}

void bootstrap();
