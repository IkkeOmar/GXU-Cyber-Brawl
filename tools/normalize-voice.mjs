#!/usr/bin/env node
/**
 * Evens out the announcer clips: every line gets the same mean loudness and a safe peak, so
 * "Round two" does not boom over "Round five". Idempotent — clips already at target are skipped.
 *
 *   node tools/normalize-voice.mjs [--dir public/assets/voice] [--mean -17] [--peak -1.5] [--dry]
 *
 * Needs ffmpeg/ffprobe on PATH. Uses measured mean/peak volume per file, applies one gain.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf('--' + n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const DIR = resolve(opt('dir', 'public/assets/voice'));
const TARGET_MEAN = Number(opt('mean', '-17'));
const MAX_PEAK = Number(opt('peak', '-1.5'));
const DRY = args.includes('--dry');
const MEAN_RE = new RegExp('mean_volume: (-?[0-9.]+) dB');
const PEAK_RE = new RegExp('max_volume: (-?[0-9.]+) dB');

function measure(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  const mean = MEAN_RE.exec(r.stderr);
  const peak = PEAK_RE.exec(r.stderr);
  if (!mean || !peak) throw new Error('could not measure ' + file + ': ' + r.stderr.slice(-200));
  return { mean: Number(mean[1]), peak: Number(peak[1]) };
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.mp3')).sort();
const changed = [];
for (const f of files) {
  const src = join(DIR, f);
  const { mean, peak } = measure(src);
  let gain = TARGET_MEAN - mean;
  if (peak + gain > MAX_PEAK) gain = MAX_PEAK - peak;
  if (Math.abs(gain) < 1.0) {
    console.log(f.padEnd(22) + ' mean ' + mean.toFixed(1) + ' dB  peak ' + peak.toFixed(1) + ' dB  keep');
    continue;
  }
  if (DRY) {
    console.log(f.padEnd(22) + ' mean ' + mean.toFixed(1) + ' dB  peak ' + peak.toFixed(1) + ' dB  would apply ' + gain.toFixed(1) + ' dB');
    continue;
  }
  const tmp = mkdtempSync(join(tmpdir(), 'voice-'));
  const out = join(tmp, f);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-af', 'volume=' + gain.toFixed(2) + 'dB', '-c:a', 'libmp3lame', '-b:a', '48k', '-ar', '24000', '-ac', '1', out]);
  const after = measure(out);
  if (Math.abs(after.mean - TARGET_MEAN) > 1.2 || after.peak > MAX_PEAK + 0.6) {
    console.log(f.padEnd(22) + ' SKIP (re-measure off: mean ' + after.mean.toFixed(1) + ', peak ' + after.peak.toFixed(1) + ')');
    continue;
  }
  copyFileSync(out, src);
  changed.push(f);
  console.log(f.padEnd(22) + ' mean ' + mean.toFixed(1) + ' -> ' + after.mean.toFixed(1) + ' dB  peak ' + peak.toFixed(1) + ' -> ' + after.peak.toFixed(1) + ' dB');
}
console.log('');
console.log(changed.length + ' of ' + files.length + ' clips changed' + (DRY ? ' (dry run)' : ''));
