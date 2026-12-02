import { BotManager } from './ai/BotManager';
import { synth } from './audio/synth';
import { FIXED_DT, Simulation } from './core/Simulation';
import { InputManager } from './input/InputManager';
import { GameRenderer } from './render/Renderer';
import type { InputState, MatchConfig, SimulationEvent } from './types';
import { Hud } from './ui/Hud';
import { Lobby } from './ui/Lobby';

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
  renderer: GameRenderer
): void {
  if (events.length === 0) return;

  renderer.pushEvents(events);

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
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
        synth.play(ev.type);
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
  let inMatch = false;
  let paused = false;
  let matchEnded = false;
  let startingMatch = false;
  let rafId = 0;
  let lastFrameMs = 0;
  let accumulator = 0;
  let latestInput: InputState = { ...NEUTRAL_INPUT };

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
      dispatchSimulationEvents(events, renderer);

      accumulator -= FIXED_DT;
      substeps++;
      stepped = true;
    }

    if (substeps === 4 && accumulator > FIXED_DT) {
      accumulator = 0;
    }

    const snapshot = sim.getSnapshot();

    if (snapshot.phase === 'gameover' && !matchEnded) {
      matchEnded = true;
      paused = false;
      hud.setPaused(false);
      inputManager.setActive(false);
    }

    // Update live aim preview on high-refresh displays without consuming action edges
    if (!stepped && snapshot.phase !== 'gameover') {
      const playerPos = snapshot.player
        ? { x: snapshot.player.x, y: snapshot.player.y }
        : null;
      latestInput = inputManager.sample(playerPos, false);
    }

    const alpha = Math.max(0, Math.min(1, accumulator / FIXED_DT));
    renderer.render(
      snapshot,
      alpha,
      latestInput,
      frameDtSec,
      sim.getPoolStats(),
      sim.state.crateHp
    );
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

  const handleResize = (): void => {
    if (renderer.isReady) {
      renderer.resize();
    }
  };
  window.addEventListener('resize', handleResize);
  window.visualViewport?.addEventListener('resize', handleResize);
}

void bootstrap();
