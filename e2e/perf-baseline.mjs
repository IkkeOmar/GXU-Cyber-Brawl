#!/usr/bin/env node
/**
 * Measures frame-time percentiles on a build that has no test hook, by clicking through the lobby.
 * Used once on the pre-upgrade bundle to produce e2e/baseline-perf.json for the regression gate.
 *
 *   node e2e/perf-baseline.mjs --dist /workspace/baseline-dist --out e2e/baseline-perf.json
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf('--' + n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const DIST = resolve(opt('dist', 'dist'));
const OUT = resolve(opt('out', 'e2e/baseline-perf.json'));
const SECONDS = Number(opt('seconds', '10'));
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

/**
 * Measures two things per frame: the wall-clock interval between animation frames (which headless
 * Chromium throttles) and the time spent inside the game's rAF callback (simulation + PixiJS
 * submission). The callback time is the number the regression gate uses.
 */
async function sample(page, seconds) {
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

async function main() {
  const { chromium } = require('playwright');
  const server = await serve(DIST);
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const out = { when: new Date().toISOString(), dist: DIST, note: 'headless Chromium, SwiftShader software GL, 1280x720', perf: {} };
  for (const [mode, label] of [['core_grab', null], ['horde', 'Cyber Horde']]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    await page.goto(base + '/', { waitUntil: 'load' });
    await page.waitForSelector('.play-cta-btn', { timeout: 20000 });
    if (label) await page.click('text=' + label).catch(() => {});
    await page.click('.play-cta-btn');
    await page.waitForTimeout(6000);
    out.perf[mode] = await sample(page, SECONDS);
    await page.close();
  }
  await browser.close();
  server.close();
  await writeFile(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
