'use strict';

/**
 * killswitch.js — Kill Switch Form Rescue Agent.
 *
 * Cara kerja:
 *   - start() mulai polling file STOP setiap `pollMs` (default 500 ms)
 *     dan memasang handler SIGINT/SIGTERM (Ctrl+C).
 *   - Bila file STOP muncul (dibuat via createStopFile() atau manual
 *     `touch STOP`), atau sinyal diterima, flag berhenti diset dan
 *     callback onStop dipanggil. Run harus bisa berhenti ≤ 5 detik
 *     (polling 500 ms + pemeriksaan flag di tiap langkah agen).
 *   - isStopped() dibaca oleh loop utama agen sebelum setiap langkah.
 */

const fs = require('fs');
const path = require('path');

class KillSwitch {
  /**
   * @param {string} stopFilePath - path file STOP yang dipantau.
   * @param {number} [pollMs=500] - interval polling (ms).
   */
  constructor(stopFilePath, pollMs = 500) {
    this.stopFilePath = stopFilePath || path.resolve('STOP');
    this.pollMs = pollMs;
    this._stopped = false;
    this._reason = null;
    this._callbacks = [];
    this._timer = null;
    this._handlersInstalled = false;
    this._onSigint = () => this.stop('SIGINT (Ctrl+C)');
    this._onSigterm = () => this.stop('SIGTERM');
  }

  start() {
    if (this._timer) return; // sudah jalan
    // Cek langsung sekali saat start (file STOP mungkin sudah ada).
    this._check();
    this._timer = setInterval(() => this._check(), this.pollMs);
    if (typeof this._timer.unref === 'function') this._timer.unref();
    if (!this._handlersInstalled) {
      process.on('SIGINT', this._onSigint);
      process.on('SIGTERM', this._onSigterm);
      this._handlersInstalled = true;
    }
  }

  _check() {
    if (this._stopped) return;
    try {
      if (fs.existsSync(this.stopFilePath)) {
        this.stop('file STOP terdeteksi: ' + this.stopFilePath);
      }
    } catch {
      // Gagal membaca file: abaikan, polling berikutnya mencoba lagi.
    }
  }

  isStopped() {
    return this._stopped;
  }

  get reason() {
    return this._reason;
  }

  /**
   * Set flag berhenti dan panggil semua callback onStop.
   * @param {string} [reason]
   */
  stop(reason) {
    if (this._stopped) return;
    this._stopped = true;
    this._reason = reason || 'stop dipanggil';
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    for (const cb of this._callbacks) {
      try {
        cb(this._reason);
      } catch {
        // Callback yang gagal tidak boleh menggagalkan penghentian.
      }
    }
  }

  /**
   * Daftarkan callback yang dipanggil sekali saat run berhenti.
   * @param {function(string):void} cb
   */
  onStop(cb) {
    if (typeof cb === 'function') this._callbacks.push(cb);
  }
}

/**
 * createStopFile(path) — tulis file STOP (cara manual memicu kill switch).
 * Isi file: alasan + timestamp, agar jejaknya jelas di audit.
 */
function createStopFile(stopPath) {
  const target = stopPath || path.resolve('STOP');
  fs.writeFileSync(
    target,
    'STOP requested at ' + new Date().toISOString() + '\n',
    'utf8'
  );
  return target;
}

module.exports = { KillSwitch, createStopFile };
