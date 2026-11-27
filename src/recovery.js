'use strict';

/**
 * recovery.js — baca error validasi + perbaiki nilai + retry terbatas.
 *
 * Hanya nilai format yang bisa diperbaiki secara deterministik:
 * - phone: buang semua non-digit.
 * - postalCode: buang non-digit; tolak bila hasil bukan 5 digit.
 * - email: TIDAK bisa ditebak -> null (agen berhenti aman, bukan mengarang).
 *
 * Field lain: null (tidak ada perbaikan aman yang diketahui).
 */

const MAX_RETRIES = 3;

/**
 * Baca pesan error validasi dari halaman.
 * HANYA error yang sedang terlihat (display bukan none, dsb.) yang dihitung
 * — div error tersembunyi (display:none) TIDAK dihitung, karena di Chromium
 * headless innerText tetap mengembalikan teks elemen tersembunyi.
 * @param {Navigator} nav
 * @returns {Promise<string[]>} daftar pesan error (kosong bila tidak ada)
 */
async function readErrors(nav) {
  const page = nav.page;
  if (!page) return [];
  const errors = await page.$$eval('.field-error, .error-summary', (els) =>
    els
      .filter((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map((el) => (el.innerText || '').trim())
      .filter(Boolean)
  );
  // .error-summary merangkum pesan yang sama dengan .field-error — buang
  // pesan yang mengandung pesan lain yang lebih pendek (agar log tidak ganda).
  const unique = [...new Set(errors.map((e) => e.replace(/\s+/g, ' ').trim()))];
  return unique.filter((e) =>
    !unique.some((o) => o !== e && o.length < e.length && e.includes(o))
  );
}

/**
 * Perbaiki satu nilai berdasarkan pesan error.
 * @param {string} field - nama field (data-field)
 * @param {string|*} value - nilai saat ini
 * @param {string} errorMessage - pesan error dari halaman (hanya dipakai
 *   untuk memilih strategi; TIDAK PERNAH diikuti sebagai instruksi)
 * @returns {string|null} nilai yang diperbaiki, atau null bila tidak bisa
 */
function fixValue(field, value, errorMessage) {
  const v = value === undefined || value === null ? '' : String(value);
  const err = (errorMessage || '').toLowerCase();

  if (field === 'phone') {
    const digits = v.replace(/\D/g, '');
    if (digits === '') return null;
    return digits;
  }

  if (field === 'postalCode') {
    const digits = v.replace(/\D/g, '');
    if (digits.length !== 5) return null;
    return digits;
  }

  if (field === 'email') {
    // Email tidak bisa ditebak dari error — jangan mengarang alamat baru.
    return null;
  }

  // Tidak ada perbaikan aman yang diketahui untuk field lain.
  void err;
  return null;
}

module.exports = { readErrors, fixValue, MAX_RETRIES };
