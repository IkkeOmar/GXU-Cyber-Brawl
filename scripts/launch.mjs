#!/usr/bin/env node
/**
 * GXU Cyber Brawl // Neon Arena — one-click launcher.
 *
 * What it does, in order:
 *   1. Verifies the Node.js version (>= 18, required by Vite 6).
 *   2. Verifies npm is available.
 *   3. Checks whether the installed dependency tree matches package-lock.json.
 *   4. Runs `npm install` — but only when something is actually missing or stale.
 *   5. Starts the Vite dev server (`npm run dev`) and opens the browser.
 *
 * If `npm install` cannot reach the registry, it falls back to serving the
 * pre-built `dist/` bundle with a dependency-free static server, so the game
 * is still playable offline.
 *
 * Flags:
 *   --check       run all checks, print a report, exit (no install, no server)
 *   --setup-only  check + install, then exit (no dev server)
 *   --skip-install  never run npm install
 *   --no-browser  do not open a browser window
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serveDist } from './serve-dist.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIN_NODE_MAJOR = 18;
const IS_WINDOWS = process.platform === 'win32';

const argv = process.argv.slice(2);
const CHECK_ONLY = argv.includes('--check');
const SETUP_ONLY = argv.includes('--setup-only');
const SKIP_INSTALL = argv.includes('--skip-install');
const NO_BROWSER = argv.includes('--no-browser');

/* ------------------------------------------------------------------ output */

const useColor =
  Boolean(process.stdout.isTTY) &&
  (!IS_WINDOWS || process.env.WT_SESSION || process.env.TERM_PROGRAM);
const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (t) => paint('1', t);
const green = (t) => paint('32', t);
const yellow = (t) => paint('33', t);
const red = (t) => paint('31', t);
const cyan = (t) => paint('36', t);

const say = (msg = '') => console.log(msg);
const step = (msg) => console.log(`${cyan('==>')} ${msg}`);
const ok = (msg) => console.log(`  ${green('OK')}  ${msg}`);
const warn = (msg) => console.log(`  ${yellow('!!')}  ${msg}`);
const fail = (msg) => console.log(`  ${red('XX')}  ${msg}`);

function banner() {
  say();
  say(bold('  GXU Cyber Brawl // Neon Arena'));
  say(bold('  one-click launcher'));
  say();
}

/* ------------------------------------------------------------------ checks */

function nodeMajor() {
  return Number.parseInt(process.versions.node.split('.')[0], 10);
}

function checkNode() {
  const major = nodeMajor();
  if (!Number.isFinite(major)) {
    fail('Could not determine the Node.js version.');
    return false;
  }
  if (major < MIN_NODE_MAJOR) {
    fail(
      `Node.js ${process.versions.node} is too old — this project needs Node ${MIN_NODE_MAJOR} or newer.`
    );
    return false;
  }
  ok(`Node.js v${process.versions.node}`);
  return true;
}

const NPM = IS_WINDOWS ? 'npm.cmd' : 'npm';

function capture(cmd, args) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: IS_WINDOWS,
    windowsHide: true,
  });
  return {
    code: result.status ?? 1,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
  };
}

function checkNpm() {
  const probe = capture(NPM, ['--version']);
  if (probe.code !== 0 || !probe.stdout) {
    fail('npm was not found. It ships with Node.js — reinstall Node.js and try again.');
    return false;
  }
  ok(`npm ${probe.stdout}`);
  return true;
}

/**
 * Decides whether `npm install` has to run.
 * Returns a human-readable reason, or null when the tree is already good.
 */
function installReason() {
  const nodeModules = join(ROOT, 'node_modules');
  if (!existsSync(nodeModules)) {
    return 'node_modules/ is missing';
  }

  const stamp = join(nodeModules, '.package-lock.json');
  if (!existsSync(stamp)) {
    return 'the installed dependency tree is incomplete';
  }

  const lock = join(ROOT, 'package-lock.json');
  if (existsSync(lock) && statSync(lock).mtimeMs > statSync(stamp).mtimeMs) {
    return 'package-lock.json changed since the last install';
  }

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const required = Object.keys(pkg.dependencies || {});
  for (const dep of required) {
    if (!existsSync(join(nodeModules, dep, 'package.json'))) {
      return `dependency "${dep}" is missing`;
    }
  }

  return null;
}

/* ----------------------------------------------------------------- install */

function runInstall() {
  step('Installing dependencies with npm (first run takes a minute)…');
  const child = spawn(NPM, ['install', '--no-fund', '--no-audit'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: IS_WINDOWS,
  });

  return new Promise((resolvePromise) => {
    child.on('error', (err) => resolvePromise({ code: 1, error: err }));
    child.on('exit', (code) => resolvePromise({ code: code ?? 1, error: null }));
  });
}

/* ------------------------------------------------- offline fallback server */

async function startOfflineFallback(port) {
  const server = await serveDist(port);
  const address = server.address();
  const url = `http://localhost:${address.port}/`;

  say();
  ok(`Offline build served at ${bold(url)}`);
  say(`  ${yellow('note')} npm install could not run, so this is the pre-built bundle.`);
  say(`  ${yellow('note')} Re-run the launcher with internet access for live-reload editing.`);
  say();
  say('  Press Ctrl+C to stop.');
  if (!NO_BROWSER) openBrowser(url);

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

/* ---------------------------------------------------------------- browser */

function openBrowser(url) {
  try {
    if (IS_WINDOWS) {
      spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* opening a browser is a nicety, never a hard failure */
  }
}

/* ------------------------------------------------------------------- main */

async function main() {
  banner();

  step('Checking your setup');
  if (!checkNode()) return 1;
  if (!checkNpm()) return 1;

  const reason = installReason();
  if (reason) {
    warn(`Dependencies need installing — ${reason}.`);
  } else {
    ok('All dependencies are installed and up to date.');
  }

  if (CHECK_ONLY) {
    say();
    say(bold('  Check complete.'));
    say(reason ? '  Run the launcher again to install and start.' : '  Nothing to do.');
    say();
    return 0;
  }

  if (SKIP_INSTALL) {
    say();
    warn('Skipping npm install (--skip-install).');
  } else if (reason) {
    const result = await runInstall();
    if (result.code !== 0) {
      fail('npm install failed.');
      if (result.error) console.log(`  ${result.error.message}`);
      const stillMissing = installReason();
      if (stillMissing) {
        console.log(`  ${yellow('note')} ${stillMissing}`);
      }
      if (existsSync(join(ROOT, 'dist', 'index.html'))) {
        warn('Falling back to the pre-built offline bundle.');
        await startOfflineFallback(5173);
        return 0;
      }
      say();
      say('  Fix the error above and run the launcher again.');
      return 1;
    }
    ok('Dependencies installed.');
    const after = installReason();
    if (after) {
      warn(`Install finished but ${after}.`);
    }
  }

  if (SETUP_ONLY) {
    say();
    ok('Setup complete — dependencies are ready.');
    say();
    return 0;
  }

  step('Starting the game');
  say('  Keep this window open while you play. Press Ctrl+C to stop the server.');
  say();

  // Vite opens the browser itself so it can follow the port when 5173 is busy.
  const viteArgs = NO_BROWSER ? ['run', 'dev'] : ['run', 'dev', '--', '--open'];
  const child = spawn(NPM, viteArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: IS_WINDOWS,
  });

  const forward = (signal) => {
    if (!child.killed) child.kill(signal);
  };
  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));

  const code = await new Promise((resolvePromise) => {
    child.on('error', (err) => {
      fail(`Could not start the dev server: ${err.message}`);
      resolvePromise(1);
    });
    child.on('exit', (exitCode) => resolvePromise(exitCode ?? 0));
  });

  say();
  say(bold('  Server stopped.'));
  say();
  return code;
}

main().then((code) => {
  process.exitCode = code;
});
