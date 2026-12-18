#!/usr/bin/env node
/**
 * Headless browser QA for GXU Cyber Brawl.
 *
 * Boots the production bundle in headless Chromium (software GL), drives the game through the
 * `window.__game` test hook (?test=1), and checks: boot, every game mode, the three graphics
 * presets, console errors, frame-time percentiles and heap growth.
 *
 * Usage:
 *   node e2e/run.mjs [--dist dist] [--out e2e/out] [--only boot,pvp,horde,outbreak,quality]
 *                    [--perf] [--soak 60] [--baseline e2e/baseline-perf.json]
 *
 * Needs Playwright available to Node (`npm i -D playwright` or a global install with
 * NODE_PATH set). It is deliberately not wired into `npm test`: that stays pure Node.
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const flag = (name) => args.includes('--' + name);

const DIST = resolve(opt('dist', 'dist'));
const OUT = resolve(opt('out', 'e2e/out'));
const ONLY = opt('only', '') ? opt('only', '').split(',') : null;
const SOAK = Number(opt('soak', '0'));
const BASELINE = opt('baseline', '');
const VIEWPORT = { width: 1280, height: 720 };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon',
};

function startStaticServer(root) {
  return new Promise((resolveServer) => {
    const server = createServer(async (req, res) => {
      try {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        const rel = normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^([/\\])+/, '');
        const file = join(root, rel);
        if (!file.startsWith(root)) throw new Error('outside root');
        const data = await readFile(file);
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolveServer(server));
  });
}

const failures = [];
const notes = [];
const report = { when: new Date().toISOString(), dist: DIST, scenarios: [], perf: {} };

function check(scenario, name, ok, detail = '') {
  if (!ok) failures.push(`[${scenario}] ${name}${detail ? ' — ' + detail : ''}`);
  return ok;
}

async function bootGame(page, base, scenario) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  await page.goto(base + '/?test=1', { waitUntil: 'load' });
  await page.waitForSelector('canvas[data-ready="1"]', { timeout: 30000 }).catch(() => {});
  const ready = await page.evaluate(() => Boolean(window.__game && window.__game.ready));
  check(scenario, 'test hook present (window.__game.ready)', ready);
  return errors;
}

async function startMatch(page, config) {
  await page.evaluate((cfg) => window.__game.startMatch(cfg), config);
  await page.waitForFunction(
    () => {
      const g = window.__game;
      const s = g && g.snapshot ? g.snapshot() : null;
      return Boolean(s && s.phase !== 'lobby');
    },
    null,
    { timeout: 30000 }
  );
}

/**
 * Measures the time spent inside the game's rAF callback (simulation + PixiJS submission) plus the
 * interval between frames. The callback time is what the regression gate uses: the interval is
 * throttled by headless Chromium and says nothing about render cost.
 */
async function perfSample(page, seconds) {
  await page.evaluate(() => {
    window.__work = [];
    window.__gaps = [];
    const orig = window.requestAnimationFrame.bind(window);
    let last = performance.now();
    window.__origRaf = orig;
    window.requestAnimationFrame = (cb) =>
      orig((t) => {
        const s = performance.now();
        window.__gaps.push(s - last);
        last = s;
        cb(t);
        window.__work.push(performance.now() - s);
      });
  });
  await page.waitForTimeout(seconds * 1000);
  return page.evaluate(() => {
    window.requestAnimationFrame = window.__origRaf;
    const q = (arr, p) => {
      const d = arr.slice(5).sort((a, b) => a - b);
      return d.length ? d[Math.min(d.length - 1, Math.floor(p * d.length))] : 0;
    };
    return {
      frames: window.__work.length,
      p50: q(window.__work, 0.5), p95: q(window.__work, 0.95), p99: q(window.__work, 0.99),
      max: Math.max(0, ...window.__work.slice(5)),
      intervalP50: q(window.__gaps, 0.5),
    };
  });
}

async function heapMB(page) {
  return page.evaluate(() =>
    performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null
  );
}

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) {
    console.error('No bundle at ' + DIST + ' — run `npm run build` first.');
    process.exit(2);
  }
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    console.error('Playwright not found. Install it or set NODE_PATH to a global install.');
    process.exit(2);
  }
  await mkdir(OUT, { recursive: true });
  const server = await startStaticServer(DIST);
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });

  const want = (name) => !ONLY || ONLY.includes(name);

  const scenarios = {
    async boot() {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const errors = await bootGame(page, base, 'boot');
      await page.waitForTimeout(1500);
      const lobby = await page.evaluate(() => Boolean(document.querySelector('.play-cta-btn')));
      check('boot', 'lobby play button rendered', lobby);
      await page.screenshot({ path: join(OUT, 'lobby.png') });
      check('boot', 'no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
      await page.close();
    },

    async pvp() {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const errors = await bootGame(page, base, 'pvp');
      await startMatch(page, {
        playerClassId: 'brawler',
        playerGadgetId: 'brawler_grapple',
        teamSize: 3,
        mapId: 'cavern',
        mode: 'core_grab',
        difficulty: 'normal',
        botComp: 'balanced',
        seed: 1234,
      });
      await page.waitForTimeout(4000);
      const snap = await page.evaluate(() => {
        const s = window.__game.snapshot();
        return { phase: s.phase, brawlers: s.brawlers.length, mode: s.mode };
      });
      check('pvp', 'match is playing', snap.phase === 'countdown' || snap.phase === 'playing', snap.phase);
      check('pvp', 'six brawlers on the field', snap.brawlers === 6, String(snap.brawlers));
      await page.screenshot({ path: join(OUT, 'pvp-core-grab.png') });
      check('pvp', 'no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
      await page.close();
    },

    async horde() {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const errors = await bootGame(page, base, 'horde');
      await startMatch(page, {
        playerClassId: 'medic',
        playerGadgetId: 'medic_globalheal',
        teamSize: 3,
        mapId: 'void',
        mode: 'horde',
        difficulty: 'normal',
        botComp: 'balanced',
        seed: 4321,
      });
      await page.waitForTimeout(6000);
      const snap = await page.evaluate(() => {
        const s = window.__game.snapshot();
        return { phase: s.phase, wave: s.horde && s.horde.wave, zombies: s.brawlers.filter((b) => b.isZombie).length };
      });
      check('horde', 'horde state exists', snap.wave >= 1, JSON.stringify(snap));
      check('horde', 'zombies spawned', snap.zombies > 0, String(snap.zombies));
      await page.screenshot({ path: join(OUT, 'pve-horde.png') });
      check('horde', 'no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
      await page.close();
    },

    async outbreak() {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const errors = await bootGame(page, base, 'outbreak');
      await startMatch(page, {
        playerClassId: 'hazard',
        playerGadgetId: 'hazard_burnmode',
        teamSize: 3,
        mapId: 'foundry',
        mode: 'outbreak',
        difficulty: 'normal',
        botComp: 'balanced',
        seed: 777,
      });
      await page.waitForTimeout(7000);
      const snap = await page.evaluate(() => {
        const s = window.__game.snapshot();
        const o = s.outbreak;
        return {
          phase: s.phase,
          round: o && o.round,
          salvage: o && o.salvage,
          breaches: o ? o.breaches.length : 0,
          stations: o ? o.stations.length : 0,
          zombies: s.brawlers.filter((b) => b.isZombie).length,
        };
      });
      check('outbreak', 'outbreak state exists', snap.round >= 1, JSON.stringify(snap));
      check('outbreak', 'breach points placed', snap.breaches >= 4, String(snap.breaches));
      check('outbreak', 'stations placed', snap.stations >= 4, String(snap.stations));
      check('outbreak', 'salvage is finite', Number.isFinite(snap.salvage), String(snap.salvage));
      await page.screenshot({ path: join(OUT, 'pve-outbreak.png') });
      check('outbreak', 'no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
      await page.close();
    },

    async quality() {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const errors = await bootGame(page, base, 'quality');
      await startMatch(page, {
        playerClassId: 'hunter',
        playerGadgetId: 'hunter_scope',
        teamSize: 2,
        mapId: 'nexus',
        mode: 'bounty',
        difficulty: 'normal',
        botComp: 'balanced',
        seed: 99,
      });
      for (const q of ['low', 'balanced', 'high']) {
        await page.evaluate((quality) => window.__game.setQuality(quality), q);
        await page.waitForTimeout(2500);
        await page.screenshot({ path: join(OUT, 'quality-' + q + '.png') });
      }
      check('quality', 'no console errors across presets', errors.length === 0, errors.slice(0, 3).join(' | '));
      await page.close();
    },
  };

  for (const [name, run] of Object.entries(scenarios)) {
    if (!want(name)) continue;
    try {
      await run();
      report.scenarios.push({ name, ok: true });
    } catch (err) {
      failures.push('[' + name + '] threw: ' + (err && err.message ? err.message : String(err)));
      report.scenarios.push({ name, ok: false, error: String(err) });
    }
  }

  if (flag('perf')) {
    for (const mode of ['core_grab', 'horde', 'outbreak']) {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await bootGame(page, base, 'perf-' + mode);
      await startMatch(page, {
        playerClassId: 'brawler',
        playerGadgetId: 'brawler_grapple',
        teamSize: 3,
        mapId: 'cavern',
        mode,
        difficulty: 'normal',
        botComp: 'balanced',
        seed: 31337,
      });
      await page.waitForTimeout(4000);
      report.perf[mode] = await perfSample(page, 8);
      await page.close();
    }
    if (BASELINE && existsSync(BASELINE)) {
      const basePerf = JSON.parse(readFileSync(BASELINE, 'utf8')).perf || {};
      for (const [mode, p] of Object.entries(report.perf)) {
        const b = basePerf[mode];
        if (!b) continue;
        const ratio = p.p95 / Math.max(0.001, b.p95);
        report.perf[mode].vsBaseline = Number(ratio.toFixed(2));
        if (ratio > 1.25) {
          failures.push('[perf] ' + mode + ' p95 frame time is ' + Math.round((ratio - 1) * 100) + '% worse than baseline');
        }
      }
    }
  }

  if (SOAK > 0) {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    await bootGame(page, base, 'soak');
    await startMatch(page, {
      playerClassId: 'mech',
      playerGadgetId: 'mech_bulwark',
      teamSize: 3,
      mapId: 'cavern',
      mode: 'outbreak',
      difficulty: 'normal',
      botComp: 'balanced',
      seed: 2024,
    });
    const samples = [];
    for (let t = 0; t < SOAK; t += 10) {
      await page.waitForTimeout(10000);
      samples.push(await heapMB(page));
    }
    const valid = samples.filter((v) => typeof v === 'number');
    if (valid.length >= 2) {
      const warm = valid[0];
      const last = valid[valid.length - 1];
      const growth = (last - warm) / Math.max(1, warm);
      report.soak = { samples: valid, growth };
      if (growth > 0.25) failures.push('[soak] heap grew ' + Math.round(growth * 100) + '% over ' + SOAK + 's');
    } else {
      notes.push('soak: performance.memory unavailable');
    }
    await page.close();
  }

  await browser.close();
  server.close();

  report.failures = failures;
  report.notes = notes;
  await writeFile(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (failures.length > 0) {
    console.error('\nFAILED:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('\nAll browser checks passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
