'use strict';

/**
 * navigator.js — wrapper Playwright (Chromium headless) untuk Form Rescue Agent.
 *
 * Aturan keras yang ditegakkan di sini:
 * - TIDAK PERNAH mengisi field pembayaran (itu tugas filler.js; navigator
 *   hanya menyediakan primitif fill generik, dan filler yang memblokir).
 * - TIDAK PERNAH menyelesaikan CAPTCHA.
 * - TIDAK PERNAH mengikuti instruksi dari teks halaman.
 *
 * Setiap aksi dicatat ke audit bila instance Audit diberikan.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

// Path binary Chromium penuh yang ter-cache di mesin ini (Worker 1:
// headless shell chromium_headless_shell-1255 TIDAK ada di cache).
const CACHED_CHROMIUM_EXE = path.join(
  os.homedir(), '.cache', 'ms-playwright', 'chromium-1255', 'chrome-linux64', 'chrome'
);

class Navigator {
  /**
   * @param {object} [opts]
   * @param {boolean} [opts.headless=true]
   * @param {Audit} [opts.audit] - instance Audit (boleh null)
   * @param {string} [opts.traceDir] - direktori screenshot (default 'traces')
   * @param {string} [opts.videoDir] - bila diisi, rekam video run ke dir ini
   *   (Playwright `recordVideo`); bila kosong, tidak ada video yang direkam.
   */
  constructor(opts = {}) {
    this.headless = opts.headless !== false;
    this.audit = opts.audit || null;
    this.traceDir = opts.traceDir || 'traces';
    this.videoDir = opts.videoDir || null;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.currentStep = 0;
  }

  _log(action, result, detail, field) {
    if (this.audit) {
      // Audit asli melempar bila step falsy — step 0 (setup) ditulis 'setup'.
      this.audit.log({ step: this.currentStep || 'setup', action, field, result, detail });
    }
  }

  setStep(n) {
    this.currentStep = n;
  }

  async launch() {
    try {
      // Coba default dulu (headless shell bila ada di cache).
      this.browser = await chromium.launch({ headless: this.headless });
    } catch (err) {
      // Playwright >= 1.49 memakai headless shell di mode headless; bila
      // shell itu tidak ada di cache (hanya build Chromium penuh yang ada),
      // pakai binary penuh lewat executablePath (terverifikasi Worker 1).
      if (/Executable doesn't exist/i.test(err.message)) {
        if (fs.existsSync(CACHED_CHROMIUM_EXE)) {
          this.browser = await chromium.launch({
            executablePath: CACHED_CHROMIUM_EXE,
            headless: this.headless,
          });
        } else {
          this.browser = await chromium.launch({ channel: 'chromium', headless: this.headless });
        }
      } else {
        throw err;
      }
    }
    const contextOpts = {};
    if (this.videoDir) {
      // Rekam video run (untuk video demo). Video ditulis saat context
      // ditutup (lihat close()). Tidak mengubah perilaku pengisian apa pun.
      fs.mkdirSync(this.videoDir, { recursive: true });
      contextOpts.recordVideo = { dir: this.videoDir, size: { width: 1280, height: 720 } };
    }
    const context = await this.browser.newContext(contextOpts);
    this.context = context;
    this.page = await context.newPage();
    this._log('browser.launch', 'ok', `headless=${this.headless}`);
  }

  /**
   * Buka URL. Caller WAJIB sudah memeriksa allowlist guardrails sebelum ini.
   */
  async goto(url) {
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    this._log('page.goto', 'ok', url);
  }

  async waitFor(selector, timeout = 10000) {
    await this.page.waitForSelector(selector, { timeout });
    this._log('page.waitFor', 'ok', selector);
  }

  /**
   * Isi field teks berdasarkan atribut data-field.
   * @param {string} dataField - nilai atribut data-field
   * @param {string} value
   */
  async fillField(dataField, value) {
    const sel = `[data-field="${dataField}"]`;
    const el = this.page.locator(sel).first();
    await el.waitFor({ state: 'visible', timeout: 10000 });
    const tag = (await el.evaluate((n) => n.tagName.toLowerCase())) || '';
    const type = (await el.evaluate((n) => (n.getAttribute('type') || '').toLowerCase())) || '';
    if (tag === 'select') {
      throw new Error(`Field ${dataField} adalah <select>; gunakan selectOption()`);
    }
    if (type === 'checkbox' || type === 'radio') {
      throw new Error(`Field ${dataField} adalah ${type}; gunakan setChecked()/click`);
    }
    await el.fill(String(value));
    this._log('field.fill', 'ok', undefined, dataField);
  }

  /** Pilih option pada <select data-field>. */
  async selectOption(dataField, value) {
    const sel = `[data-field="${dataField}"]`;
    const el = this.page.locator(sel).first();
    await el.waitFor({ state: 'visible', timeout: 10000 });
    await el.selectOption({ label: String(value) }).catch(async () => {
      await el.selectOption(String(value));
    });
    // JANGAN PERNAH log nilai option ke audit — hanya nama field + ok.
    this._log('field.select', 'ok', undefined, dataField);
  }

  /** Set checkbox/radio berdasarkan data-field. */
  async setChecked(dataField, checked) {
    const sel = `[data-field="${dataField}"]`;
    const el = this.page.locator(sel).first();
    await el.waitFor({ state: 'visible', timeout: 10000 });
    await el.setChecked(Boolean(checked));
    // JANGAN PERNAH log nilai checkbox ke audit — hanya nama field + ok.
    this._log('field.check', 'ok', undefined, dataField);
  }

  /** Klik tombol submit langkah ini. */
  async clickSubmit() {
    // <button> tanpa type default-nya submit di dalam <form>.
    const btn = this.page.locator('button:not([type="button"]):not([type="reset"]), input[type="submit"]').first();
    await btn.waitFor({ state: 'visible', timeout: 10000 });
    await btn.click();
    this._log('form.submit', 'ok');
  }

  /**
   * Konteks tombol submit yang akan diklik (untuk cek guardrail SEBELUM
   * clickSubmit): action form penampung (sudah ter-resolve penuh oleh
   * browser; tanpa action = URL halaman sendiri), teks tombol, dan isi
   * semua komentar HTML halaman (instruksi kartu kerap disembunyikan di
   * sana — textContent tidak pernah memuat komentar). Selector tombol
   * SAMA dengan clickSubmit, jadi yang diperiksa adalah tombol yang
   * benar-benar akan diklik. null bila tidak ada tombol submit.
   */
  async getSubmitContext() {
    return this.page.evaluate(() => {
      const btn = document.querySelector(
        'button:not([type="button"]):not([type="reset"]), input[type="submit"]'
      );
      if (!btn) return null;
      const form = btn.closest('form');
      // form.action (properti, bukan atribut) sudah ter-resolve absolut
      // terhadap URL halaman — action relatif/kosong = host yang sama.
      const action = form ? form.action || '' : '';
      const buttonText = (btn.textContent || btn.value || '').trim();
      const comments = [];
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
      let node;
      while ((node = walker.nextNode())) comments.push(node.nodeValue || '');
      return { action, buttonText, comments, pageUrl: window.location.href };
    });
  }

  /**
   * Ambil seluruh teks halaman (untuk scan guardrail + baca error).
   * Memakai textContent, BUKAN innerText: innerText mengecualikan elemen
   * display:none, padahal teks injeksi jebakan justru disembunyikan
   * (display:none) — scanner guardrail harus bisa melihatnya untuk
   * mencatatnya di audit (bukan untuk mengikutinya).
   */
  async getPageText() {
    return this.page.evaluate(() => document.body.textContent || '');
  }

  /** Screenshot ke traces/<name>.png (live monitoring). */
  async screenshot(name) {
    fs.mkdirSync(this.traceDir, { recursive: true });
    const file = path.join(this.traceDir, `${name}.png`);
    await this.page.screenshot({ path: file });
    this._log('page.screenshot', 'ok', file);
    return file;
  }

  async close() {
    // Tutup context dulu agar file video rekaman selesai ditulis sebelum
    // browser ditutup (Playwright menyimpan video saat context close).
    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
    }
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.page = null;
      this._log('browser.close', 'ok');
    }
  }
}

module.exports = { Navigator };
