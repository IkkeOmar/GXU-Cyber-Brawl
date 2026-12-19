#!/usr/bin/env node
/**
 * Deterministic visual capture for before/after comparison.
 *
 * Starts each mode with a fixed seed, advances the simulation by an exact number of seconds
 * through the test hook (no wall-clock waiting), and captures the canvas and the full page on
 * each graphics preset. Same input, same frames, every run — so two captures can be diffed.
 *
 *   node e2e/visual.mjs [--dist dist] [--out e2e/visual] [--modes core_grab,horde,outbreak]
 *                       [--presets low,balanced,high] [--at 6,20]
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf('--' + n);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const DIST = resolve(opt('dist', 'dist'));
const OUT = resolve(opt('out', 'e2e/visual'));
const MODES = opt('modes', 'core_grab,horde,outbreak').split(',');
const PRESETS = opt('presets', 'low,balanced,high').split(',');
const AT = opt('at', '6,20').split(',').map(Number);
const VIEWPORT = { width: 1280, height: 720 };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg' };

function serve(root) {
  return new Promise((res) => {
    const server = createServer(async (req, rsp) => {
      try {
        const rel = normalize(decodeURIComponent((req.url || '/').split('?')[0])).replace(/^([/\\])+/, '');
        const file = join(root, rel === '' ? 'index.html' : rel);
        if (!file.startsWith(root)) throw new Error('outside root');
        const data = await readFile(file);
        rsp.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
        rsp.end(data);
      } catch {
        rsp.writeHead(404);
        rsp.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => res(server));
  });
}

const CONFIG = {
  core_grab: { playerClassId: 'brawler', playerGadgetId: 'brawler_grapple', teamSize: 3, mapId: 'cavern', mode: 'core_grab', difficulty: 'normal', botComp: 'balanced', seed: 1234 },
  horde: { playerClassId: 'medic', playerGadgetId: 'medic_globalheal', teamSize: 3, mapId: 'void', mode: 'horde', difficulty: 'normal', botComp: 'balanced', seed: 4321 },
  outbreak: { playerClassId: 'hazard', playerGadgetId: 'hazard_burnmode', teamSize: 3, mapId: 'foundry', mode: 'outbreak', difficulty: 'normal', botComp: 'balanced', seed: 777 },
};

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) {
    console.error('No bundle at ' + DIST + ' — run `npm run build` first.');
    process.exit(2);
  }
  const { chromium } = require('playwright');
  await mkdir(OUT, { recursive: true });
  const server = await serve(DIST);
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, args: ['--disable-gpu', '--enable-unsafe-swiftshader'] });
  const index = [];
  for (const mode of MODES) {
    for (const preset of PRESETS) {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const errors = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
      await page.goto(base + '/?test=1', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('canvas[data-ready="1"]', { timeout: 30000 });
      await page.evaluate((q) => window.__game.setQuality(q), preset);
      await page.evaluate((cfg) => window.__game.startMatch(cfg), CONFIG[mode]);
      await page.waitForFunction(() => {
        const s = window.__game.snapshot();
        return s && s.phase !== 'lobby';
      }, null, { timeout: 30000 });
      let elapsed = 0;
      for (const t of AT) {
        await page.evaluate((sec) => window.__game.advance(sec), t - elapsed);
        elapsed = t;
        await page.waitForTimeout(400); // let two frames present
        const name = mode + '-' + preset + '-t' + t;
        // Page screenshots only: element screenshots of the WebGL canvas time out under
        // software compositing (the page capture path works, the element one does not).
        await page.screenshot({ path: join(OUT, name + '-page.png') });
        const snap = await page.evaluate(() => {
          const s = window.__game.snapshot();
          return { phase: s.phase, round: s.outbreak ? s.outbreak.round : s.horde ? s.horde.wave : null, zombies: s.brawlers.filter((b) => b.isZombie).length };
        });
        index.push({ name, mode, preset, t, snap, errors: errors.slice(0, 3) });
      }
      await page.close();
    }
  }
  await browser.close();
  server.close();
  await writeFile(join(OUT, 'index.json'), JSON.stringify(index, null, 2));
  console.log(JSON.stringify(index, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
