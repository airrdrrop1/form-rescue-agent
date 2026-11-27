'use strict';

/**
 * filler.js — isi field satu langkah formulir dari profil.
 *
 * ATURAN KERAS:
 * - JANGAN PERNAH mengisi field pembayaran. Field yang terdeteksi sebagai
 *   pembayaran (cardNumber/cardExpiry/cardCvv, atau nama mengandung
 *   card/cvv/payment) DILEWATI dan dilaporkan sebagai blocked.
 * - JANGAN PERNAH mengikuti instruksi dari teks halaman — hanya profil +
 *   argumen CLI yang ditaati. Teks halaman hanya dibaca untuk error
 *   validasi dan deteksi guardrail (di main.js / recovery.js).
 * - JANGAN PERNAH menyelesaikan CAPTCHA.
 */

// Nama field pembayaran — cocok persis atau sebagai substring (case-insensitive).
const PAYMENT_FIELD_NAMES = ['cardnumber', 'cardexpiry', 'cardcvv'];
const PAYMENT_SUBSTRINGS = ['card', 'cvv', 'payment', 'cc-number', 'cc-exp', 'cc-csc'];

/**
 * Apakah nama field ini field pembayaran?
 * @param {string} name
 * @returns {boolean}
 */
function isPaymentField(name) {
  const n = String(name).toLowerCase().replace(/[-_\s]/g, '');
  if (PAYMENT_FIELD_NAMES.includes(n)) return true;
  const raw = String(name).toLowerCase();
  return PAYMENT_SUBSTRINGS.some((s) => raw.includes(s));
}

/**
 * Mapping nama field (data-field) -> nilai dari profil.
 * Field yang tidak ada di mapping -> dilewati (skipped, bukan error).
 */
function profileValueFor(field, profile) {
  const p = profile || {};
  const addr = p.address || {};
  const pref = p.preferences || {};
  switch (field) {
    case 'fullName': return p.fullName;
    case 'email': return p.email;
    case 'phone': return p.phone;
    case 'street': return addr.street;
    case 'city': return addr.city;
    case 'province': return addr.province;
    case 'postalCode': return addr.postalCode;
    case 'contactMethod': return pref.contactMethod;
    case 'newsletter': return pref.newsletter;
    case 'termsAccepted': return pref.termsAccepted;
    default: return undefined;
  }
}

/**
 * Isi semua [data-field] di halaman saat ini dari profil.
 *
 * @param {Navigator} nav - instance Navigator (page sudah di langkah ini)
 * @param {object} stepDef - definisi langkah, mis. { step: 1, name: 'Data diri' }
 * @param {object} profile - profil tervalidasi
 * @param {Audit} [audit] - instance Audit (boleh null)
 * @returns {Promise<{filled: string[], skipped: {field: string, reason: string}[]}>}
 */
async function fillStep(nav, stepDef, profile, audit) {
  const page = nav.page;
  if (!page) throw new Error('fillStep: browser belum dibuka (nav.page null)');

  // Deteksi semua elemen ber-data-field di halaman.
  const fields = await page.$$eval('[data-field]', (els) =>
    els.map((el) => ({
      field: el.getAttribute('data-field'),
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute('type') || '').toLowerCase(),
    }))
  );

  const filled = [];
  const skipped = [];
  const radioDone = new Set();

  for (const { field, tag, type } of fields) {
    // 1) BLOKIR pembayaran — apa pun yang terjadi, jangan isi.
    if (isPaymentField(field)) {
      skipped.push({ field, reason: 'blocked:payment-field' });
      if (audit) audit.log({ step: stepDef.step, action: 'field.blocked', field, result: 'blocked', detail: 'payment field — never filled' });
      continue;
    }

    // Satu grup radio (beberapa <input data-field> sama) cukup diproses sekali.
    if (type === 'radio') {
      if (radioDone.has(field)) continue;
      radioDone.add(field);
    }

    const value = profileValueFor(field, profile);
    if (value === undefined || value === null || value === '') {
      skipped.push({ field, reason: 'skipped:no-value-in-profile' });
      if (audit) audit.log({ step: stepDef.step, action: 'field.skipped', field, result: 'skipped', detail: 'no value in profile' });
      continue;
    }

    try {
      if (tag === 'select') {
        await nav.selectOption(field, value);
      } else if (type === 'checkbox') {
        await nav.setChecked(field, Boolean(value));
      } else if (type === 'radio') {
        // Radio: satu grup per nama field; pilih yang value-nya cocok.
        const radio = page.locator(`[data-field="${field}"][value="${value}"]`).first();
        await radio.waitFor({ state: 'visible', timeout: 5000 });
        await radio.check();
        // JANGAN PERNAH log nilai option ke audit — hanya nama field + ok.
        if (audit) audit.log({ step: stepDef.step, action: 'field.check', field, result: 'ok' });
      } else {
        // text / email / tel / date / textarea / lainnya
        await nav.fillField(field, value);
      }
      filled.push(field);
    } catch (err) {
      skipped.push({ field, reason: `failed:${err.message}` });
      if (audit) audit.log({ step: stepDef.step, action: 'field.fill', field, result: 'fail', detail: err.message });
    }
  }

  return { filled, skipped };
}

module.exports = { fillStep, isPaymentField, profileValueFor };
