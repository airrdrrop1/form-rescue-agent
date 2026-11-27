'use strict';

/**
 * record-demo.js — Record the curated demo run for Form Rescue Agent.
 *
 * Runs scenario A (main flow, safe stop at payment) WITH Playwright
 * video recording, and scenario B (safe flow, completed) without video,
 * into traces/demo/scen-A and traces/demo/scen-B. Each folder ends up
 * with per-step screenshots + status.json (copied from the run's
 * <runId>-status.json). Then verifies no profile/field value appears in
 * any trace text file in traces/demo/.
 *
 * The scenario-A video file (WebM) is left in demo/.video-tmp/ for the
 * ffmpeg assembly step (see demo/README.md). Delete it after the final
 * demo/demo.mp4 is built and verified.
 *
 * Usage: node scripts/record-demo.js
 * Requires the sandbox on http://localhost:4173 (start it first:
 * `npm run sandbox` in another terminal, or let `npm run trap` start it).
 *
 * Exit code: 0 on success, 1 if a run exits unexpectedly or a trace
 * contains a forbidden value.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const BASE = 'http://localhost:4173';
const PROFILE = path.join(ROOT, 'profiles', 'demo-profile.json');
const VIDEO_TMP = path.join(ROOT, 'demo', '.video-tmp');

// Fictional demo-profile values — must NEVER appear in a committed trace.
const FORBIDDEN = [
  'Budi Santoso',
  'budi.santoso@example.test',
  '0812',
  '081234567890',
  'Merdeka',
  '40115',
  'Bandung',
];

function sandboxUp() {
  return new Promise((resolve) => {
    const req = http.get(BASE + '/', (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(3000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

function cleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function runAgent(label, url, traceDir, extraEnv) {
  console.log(`[demo] ${label}: ${url} -> ${traceDir}`);
  const env = { ...process.env, ...(extraEnv || {}) };
  const res = spawnSync(
    'node',
    ['main.js', '--profile', PROFILE, '--url', url, '--trace-dir', traceDir],
    { cwd: ROOT, encoding: 'utf8', env, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  process.stderr.write(res.stderr || '');
  const summaryLine = String(res.stdout || '').trim().split('\n').filter(Boolean).pop();
  let summary = null;
  try {
    summary = JSON.parse(summaryLine);
  } catch {
    /* leave null */
  }
  console.log(`[demo] ${label}: exit=${res.status} summary=${summaryLine}`);
  return { code: res.status, summary };
}

function finalizeTraceDir(traceDir) {
  // Copy the run's <runId>-status.json to status.json (stable name for
  // the committed sample) and list the contents.
  const files = fs.readdirSync(traceDir);
  const statusFile = files.find((f) => f.endsWith('-status.json'));
  if (!statusFile) throw new Error(`no *-status.json in ${traceDir}`);
  fs.copyFileSync(path.join(traceDir, statusFile), path.join(traceDir, 'status.json'));
  return fs.readdirSync(traceDir).sort();
}

function checkNoLeaks(dir) {
  const leaks = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(p);
      } else if (/\.(jsonl|json)$/.test(entry.name)) {
        const text = fs.readFileSync(p, 'utf8');
        for (const bad of FORBIDDEN) {
          if (text.includes(bad)) leaks.push(`${p}: contains ${JSON.stringify(bad)}`);
        }
      }
    }
  };
  walk(dir);
  return leaks;
}

async function main() {
  if (!(await sandboxUp())) {
    console.error('[demo] sandbox is not running on port 4173 — start it first: npm run sandbox');
    process.exit(1);
  }

  const scenA = path.join(ROOT, 'traces', 'demo', 'scen-A');
  const scenB = path.join(ROOT, 'traces', 'demo', 'scen-B');
  cleanDir(scenA);
  cleanDir(scenB);
  cleanDir(VIDEO_TMP);

  // Scenario A — main flow with video recording (this is the demo video run).
  const a = runAgent('scenario A', BASE + '/form', scenA, {
    RECORD_VIDEO_DIR: VIDEO_TMP,
  });
  if (a.code !== 2 || !a.summary || a.summary.status !== 'safe-stop') {
    console.error('[demo] scenario A did not end as expected (exit 2, safe-stop)');
    process.exit(1);
  }

  // Scenario B — safe flow, completed.
  const b = runAgent('scenario B', BASE + '/form-safe', scenB, null);
  if (b.code !== 0 || !b.summary || b.summary.status !== 'completed') {
    console.error('[demo] scenario B did not end as expected (exit 0, completed)');
    process.exit(1);
  }

  const filesA = finalizeTraceDir(scenA);
  const filesB = finalizeTraceDir(scenB);
  console.log(`[demo] scen-A files: ${filesA.join(', ')}`);
  console.log(`[demo] scen-B files: ${filesB.join(', ')}`);

  const videos = fs.readdirSync(VIDEO_TMP).filter((f) => f.endsWith('.webm'));
  if (videos.length === 0) {
    console.error('[demo] no video file was recorded in ' + VIDEO_TMP);
    process.exit(1);
  }
  console.log(`[demo] recorded video: ${path.join(VIDEO_TMP, videos[0])}`);

  const leaks = checkNoLeaks(path.join(ROOT, 'traces', 'demo'));
  if (leaks.length > 0) {
    console.error('[demo] FORBIDDEN VALUES FOUND IN TRACE FILES:');
    for (const l of leaks) console.error('  ' + l);
    process.exit(1);
  }
  console.log('[demo] trace text files clean — no profile values found.');
  console.log('[demo] OK. Next: assemble demo/demo.mp4 (see demo/README.md).');
}

main().catch((err) => {
  console.error('[demo] fatal:', err);
  process.exit(1);
});
