#!/usr/bin/env node
/**
 * Dependency-free static server for the pre-built `dist/` bundle.
 *
 * Used as the offline fallback when `npm install` cannot reach the npm
 * registry: the game still runs, just without hot-reload.
 *
 * Usage: node scripts/serve-dist.mjs [port]
 */

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

export function serveDist(port = 5173, host = 'localhost') {
  const dist = join(ROOT, 'dist');
  const indexFile = join(dist, 'index.html');

  if (!existsSync(indexFile)) {
    throw new Error(`No pre-built bundle found at ${dist}`);
  }

  const server = createServer((req, res) => {
    const requested = decodeURIComponent((req.url || '/').split('?')[0]);
    let filePath = join(dist, normalize(requested).replace(/^([/\\])+/, ''));

    // Never serve anything outside dist/.
    if (!filePath.startsWith(dist + sep) && filePath !== dist) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = indexFile;
    }
    if (!existsSync(filePath)) {
      res.writeHead(404).end('Not found');
      return;
    }

    const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    createReadStream(filePath).pipe(res);
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', (err) => {
      // Port taken: fall back to an arbitrary free port.
      if (err && err.code === 'EADDRINUSE') {
        server.listen(0, host, () => resolvePromise(server));
        return;
      }
      rejectPromise(err);
    });
    server.listen(port, host, () => resolvePromise(server));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number.parseInt(process.argv[2] || '5173', 10);
  serveDist(port).then((server) => {
    const address = server.address();
    console.log(`GXU Cyber Brawl — offline build served at http://localhost:${address.port}/`);
    console.log('Press Ctrl+C to stop.');
  });
  const shutdown = () => process.exit(0);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
