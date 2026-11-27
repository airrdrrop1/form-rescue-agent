'use strict';

/**
 * audit.js — Audit Trail Form Rescue Agent.
 *
 * Setiap aksi agen dicatat sebagai satu baris JSONL di
 * <traceDir>/<runId>.jsonl dan status live di
 * <traceDir>/<runId>-status.json (dipantau selama run).
 *
 * ATURAN KERAS: JANGAN PERNAH menulis NILAI field ke trace — hanya nama
 * field. Email dimask bila terpaksa tercatat (lebih baik jangan dicatat
 * sama sekali). redact() adalah pengaman lapis kedua, bukan izin untuk
 * mencatat nilai.
 */

const fs = require('fs');
const path = require('path');

const VALID_RESULTS = new Set(['ok', 'fail', 'blocked', 'skipped']);

/**
 * redact(text) — mask email dan pola mirip secret dari sebuah string.
 * Dipakai sebagai pengaman sebelum menulis detail ke trace.
 */
function redact(text) {
  let out = String(text == null ? '' : text);
  // Email → u***@domain (domain dipertahankan agar konteks tetap berguna).
  out = out.replace(
    /([A-Za-z0-9._%+-]{1})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
    '$1***@$2'
  );
  // Pola mirip token/secret panjang (huruf+angka, ≥ 20 karakter).
  out = out.replace(/\b[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]');
  // Nomor kartu 13–19 digit berurutan.
  out = out.replace(/\b\d{13,19}\b/g, '[REDACTED]');
  return out;
}

class Audit {
  /**
   * @param {string} traceDir - direktori penyimpanan trace.
   * @param {string} runId - id unik run ini.
   */
  constructor(traceDir, runId) {
    if (!traceDir || !runId) {
      throw new Error('Audit: traceDir dan runId wajib diisi');
    }
    this.traceDir = traceDir;
    this.runId = runId;
    this.tracePath = path.join(traceDir, runId + '.jsonl');
    this.statusPath = path.join(traceDir, runId + '-status.json');
    this.startedAt = new Date().toISOString();
    this.currentStep = null;
    this.lastAction = null;
    this.lastResult = null;
    fs.mkdirSync(traceDir, { recursive: true });
  }

  /**
   * log(event) — catat satu aksi.
   * event: { step, action, field?, result ("ok"|"fail"|"blocked"|"skipped"),
   *          detail? }
   * `field` HANYA nama field, bukan nilainya. `detail` dilewatkan redact().
   * Mengembalikan objek event yang tercatat (dengan ts).
   */
  log(event) {
    const ev = event || {};
    if (!ev.step || !ev.action) {
      throw new Error('Audit.log: event wajib punya step dan action');
    }
    const result = VALID_RESULTS.has(ev.result) ? ev.result : 'fail';
    const record = {
      ts: new Date().toISOString(),
      step: String(ev.step),
      action: String(ev.action),
      result,
    };
    if (ev.field != null) record.field = String(ev.field);
    if (ev.detail != null) record.detail = redact(String(ev.detail));

    fs.appendFileSync(this.tracePath, JSON.stringify(record) + '\n', 'utf8');

    this.currentStep = record.step;
    this.lastAction = record.action;
    this.lastResult = record.result;
    const status = {
      runId: this.runId,
      currentStep: this.currentStep,
      lastAction: this.lastAction,
      lastResult: this.lastResult,
      startedAt: this.startedAt,
      updatedAt: record.ts,
    };
    fs.writeFileSync(this.statusPath, JSON.stringify(status, null, 2), 'utf8');
    return record;
  }
}

module.exports = { Audit, redact };
