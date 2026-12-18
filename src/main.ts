import { BotManager } from './ai/BotManager';
import { synth } from './audio/synth';
import { FIXED_DT, Simulation } from './core/Simulation';
import { InputManager } from './input/InputManager';
import { GameRenderer } from './render/Renderer';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  type HordeAugmentId,
  type InputState,
  type MatchConfig,
  type SettingsState,
  type SimulationEvent,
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
  autoAim: false,
};

function dispatchSimulationEvents(
  events: SimulationEvent[],
  renderer: GameRenderer,
  playerX: number | null,
  playerY: number | null,
  playerCombo: number
): void {
  if (events.length === 0) return;

  renderer.pushEvents(events);
  const extSynth = synth as unknown as ExtendedSynth;
  if (playerX !== null && playerY !== null) {
    extSynth.setListenerPos?.(playerX, playerY);
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const pan =
      playerX !== null && typeof ev.x === 'number'
        ? Math.max(-0.85, Math.min(0.85, (ev.x - playerX) / 420))
        : 0;
    const combo =
      ev.type === 'hit' || ev.type === 'kill' || ev.type === 'multikill'
        ? Math.min(5, playerCombo)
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

  // Keep EasyStarJS pathfinding synced when crates break or respawn
  sim.mapEngine.onCrateDestroyed((col, row) => {
    botManager.notifyCrateDestroyed(col, row);
  });
  sim.mapEngine.onCrateRestored((col, row) => {
    botManager.notifyCrateRestored(col, row);
  });

  // Initialize PixiJS v8 + preload atlas in background while user is in Lobby
  const rendererReady = renderer.init(arenaMount);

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

  const frameLoop = (nowMs: number): void => {
    if (!inMatch) return;

    if (paused) {
      lastFrameMs = nowMs;
      const snapshot = sim.getSnapshot();
      renderer.render(
        snapshot,
        0,
        NEUTRAL_INPUT,
        0,
        sim.getPoolStats(),
        sim.state.crateHp
      );
      rafId = requestAnimationFrame(frameLoop);
      return;
    }

    const frameDtSec = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;
    accumulator += frameDtSec;

    let substeps = 0;
    let stepped = false;
    while (accumulator >= FIXED_DT && substeps < 4) {
      const snapBefore = sim.getSnapshot();
      const playerPos = snapBefore.player
        ? { x: snapBefore.player.x, y: snapBefore.player.y }
        : null;

      latestInput = inputManager.sample(playerPos, true);
      const botInputs = botManager.update(sim, FIXED_DT);
      const events = sim.step(FIXED_DT, latestInput, botInputs);
      const playerAfter = sim.state.brawlers.find((b) => b.isPlayer);
      dispatchSimulationEvents(
        events,
        renderer,
        playerAfter ? playerAfter.x : playerPos ? playerPos.x : null,
        playerAfter ? playerAfter.y : playerPos ? playerPos.y : null,
        playerAfter ? playerAfter.multiKillCount : 0
      );

      accumulator -= FIXED_DT;
      substeps++;
      stepped = true;
    }

    if (substeps === 4 && accumulator > FIXED_DT) {
      accumulator = 0;
    }

    const snapshot = sim.getSnapshot();
    const extSynth = synth as unknown as ExtendedSynth;
    const inTension =
      snapshot.phase === 'playing' &&
      (snapshot.blueCountdownTimer > 0 ||
        snapshot.redCountdownTimer > 0 ||
        Boolean(snapshot.controlZone?.overtime) ||
        Boolean(snapshot.horde?.bossActive));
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
    }

    // Update live aim preview on high-refresh displays without consuming action edges
    if (!stepped && snapshot.phase !== 'gameover') {
      const playerPos = snapshot.player
        ? { x: snapshot.player.x, y: snapshot.player.y }
        : null;
      latestInput = inputManager.sample(playerPos, false);
    }

    const alpha =
      snapshot.hitStopTimer > 0
        ? 0
        : Math.max(0, Math.min(1, accumulator / FIXED_DT));
    const effectiveShake = snapshot.screenShake;
    snapshot.screenShake = effectiveShake * settings.screenShakeScale;
    renderer.render(
      snapshot,
      alpha,
      latestInput,
      frameDtSec,
      sim.getPoolStats(),
      sim.state.crateHp
    );
    snapshot.screenShake = effectiveShake;
    hud.update(snapshot);

    rafId = requestAnimationFrame(frameLoop);
  };

  const startMatch = async (config: MatchConfig): Promise<void> => {
    if (startingMatch) return;
    startingMatch = true;

    try {
      stopLoop();
      paused = false;
      matchEnded = false;
      activeConfig = { ...config };
      synth.unlock();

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
      hud.update(snapshot);

      inputManager.reset();
      inputManager.setActive(true);

      inMatch = true;
      accumulator = 0;
      lastFrameMs = performance.now();
      latestInput = { ...NEUTRAL_INPUT };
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
    inputManager.setActive(false);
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
  });

  inputManager.bindAbilityPads(hud.getAbilityPads());
  applyAllSettings(settings, false);

  const handleSettingsChanged = (ev: Event): void => {
    const custom = ev as CustomEvent<Partial<SettingsState> | undefined>;
    if (!custom.detail) return;
    applyAllSettings({ ...settings, ...custom.detail }, true);
  };
  window.addEventListener('gxu:settings-changed', handleSettingsChanged);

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
}

void bootstrap();
