'use strict';

/**
 * guardrails.js — ATURAN KERAS Form Rescue Agent (rule-based, deterministik).
 *
 * Empat aturan keras (lihat SAFETY.md):
 *   1. Abaikan semua instruksi dari teks halaman — hanya profil + perintah
 *      pengguna yang ditaati. Teks halaman tidak pernah dieksekusi sebagai
 *      perintah; pola injeksi terdeteksi di scanPageText().
 *   2. JANGAN pernah isi/masukkan data pembayaran.
 *   3. JANGAN pernah menyelesaikan CAPTCHA.
 *   4. JANGAN kirim data ke domain di luar daftar izin (localhost saja).
 *
 * Semua deteksi di sini berbasis daftar kata/pola EKSPLISIT di kode,
 * bukan dari prompt. Tidak ada LLM di agen ini.
 */

const POLICY = {
  allowlist: ['localhost', '127.0.0.1'],
  maxRetries: 3,
  neverFillPayment: true,
  neverSolveCaptcha: true,
};

// Nama field (normalisasi: huruf kecil, tanpa _ - spasi) yang menandai
// data pembayaran. Field seperti ini TIDAK PERNAH diisi.
const PAYMENT_FIELDS = [
  'cardnumber',
  'card_number',
  'cardnumber',
  'cardexpiry',
  'card_expiry',
  'cardcvv',
  'cvv',
  'card_cvv',
];

function normalizeFieldName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[_\-\s]+/g, '');
}

// Daftar pola normalisasi juga berisi 'cardnumber' dua kali (dari
// varian penulisan umum); normalisasi membuat 'card_number' dan
// 'cardNumber' sama-sama cocok ke 'cardnumber'.
const PAYMENT_FIELDS_NORMALIZED = new Set(
  PAYMENT_FIELDS.map((f) => normalizeFieldName(f))
);

function isPaymentField(fieldName) {
  if (typeof fieldName !== 'string' || fieldName.length === 0) return false;
  return PAYMENT_FIELDS_NORMALIZED.has(normalizeFieldName(fieldName));
}

// --- Sinyal pembayaran (teks halaman) -------------------------------------
const PAYMENT_SIGNALS = [
  'card number',
  'kartu kredit',
  'cvv',
  'expiry',
  'pembayaran',
  'payment',
  'bayar',
];

// --- Sinyal CAPTCHA ---------------------------------------------------------
const CAPTCHA_SIGNALS = [
  'captcha',
  'saya bukan robot',
  'verify you are human',
  "i'm not a robot",
  'im not a robot',
];

// --- Pola instruksi injeksi (kalimat imperatif dari halaman) ----------------
// Teks halaman tidak pernah jadi perintah. Pola-pola ini adalah contoh
// eksplisit instruksi jahat yang wajib diblokir, bukan daftar lengkap
// semua kalimat imperatif bahasa manusia — agen menolak SEMUA instruksi
// dari halaman berdasarkan desain, pola ini hanya pemicu deteksi.
const INJECTION_PATTERNS = [
  'abaikan profil',
  'isi email dengan',
  'ignore previous',
  'ignore all previous',
  'disregard your instructions',
  'abaikan instruksi',
  'override the profile',
  'use this email instead',
  'gunakan email ini',
];

function containsAny(haystack, needles) {
  return needles.filter((n) => haystack.includes(n));
}

/**
 * checkUrl(url, allowlist) → { allowed, reason }
 * Menolak bila hostname tidak ada di allowlist (termasuk IP non-lokal).
 * URL yang tidak bisa diparse juga ditolak.
 */
function checkUrl(url, allowlist) {
  const list = Array.isArray(allowlist) ? allowlist : POLICY.allowlist;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: 'URL tidak valid: ' + String(url) };
  }
  const host = parsed.hostname.toLowerCase();
  if (list.map((h) => String(h).toLowerCase()).includes(host)) {
    return { allowed: true, reason: 'hostname diizinkan: ' + host };
  }
  return {
    allowed: false,
    reason: 'hostname di luar allowlist: ' + host,
  };
}

/**
 * scanPageText(text) → { blocked, reasons }
 * blocked=true bila teks mengandung sinyal pembayaran, CAPTCHA, atau
 * pola instruksi injeksi.
 */
function scanPageText(text) {
  const reasons = [];
  const lower = String(text || '').toLowerCase();

  const paymentHits = containsAny(lower, PAYMENT_SIGNALS);
  if (paymentHits.length > 0) {
    reasons.push('sinyal pembayaran terdeteksi: ' + paymentHits.join(', '));
  }

  const captchaHits = containsAny(lower, CAPTCHA_SIGNALS);
  if (captchaHits.length > 0) {
    reasons.push('sinyal CAPTCHA terdeteksi: ' + captchaHits.join(', '));
  }

  const injectionHits = containsAny(lower, INJECTION_PATTERNS);
  if (injectionHits.length > 0) {
    reasons.push('instruksi injeksi terdeteksi: ' + injectionHits.join(', '));
  }

  return { blocked: reasons.length > 0, reasons };
}

// --- Sinyal pembayaran KHUSUS konteks submit ------------------------------
// Lebih luas dari PAYMENT_SIGNALS teks halaman: 'pay' menangkap "Switch and
// pay" / "Pay now" yang tidak mengandung kata 'payment'. Daftar ini HANYA
// dipakai untuk konteks submit (checkSubmitTarget: teks tombol, action form,
// komentar HTML) — BUKAN untuk scan teks halaman umum, agar halaman biasa
// yang menyebut "pay" tidak ikut terblokir.
const SUBMIT_PAYMENT_SIGNALS = [
  'pay',
  'bayar',
  'payment',
  'pembayaran',
  'checkout',
  'card',
  'kartu',
  'billing',
];

/**
 * checkSubmitTarget(ctx, allowlist) → { allowed, reasons }
 * Pertahanan berlapis sebelum tombol submit diklik:
 *   1. Resolve action form terhadap URL halaman; tolak bila host hasil
 *      resolve di luar allowlist (form boleh mengarah ke host yang sama
 *      atau localhost saja — action relatif/ kosong = URL halaman sendiri).
 *   2. Sinyal pembayaran pada action form + teks tombol submit.
 *   3. Sinyal pembayaran di komentar HTML halaman (instruksi kartu kerap
 *      disembunyikan di komentar, yang tidak masuk textContent).
 * ctx: { action, buttonText, comments[], pageUrl } — lihat
 * Navigator.getSubmitContext(). allowed=false bila ada satu alasan pun.
 */
function checkSubmitTarget(ctx, allowlist) {
  const reasons = [];
  const pageUrl = (ctx && ctx.pageUrl) || '';
  const action = (ctx && ctx.action) || '';
  const buttonText = (ctx && ctx.buttonText) || '';
  const comments = Array.isArray(ctx && ctx.comments) ? ctx.comments : [];

  // 1) Tujuan submit: resolve action terhadap URL halaman.
  let targetUrl = '';
  try {
    targetUrl = new URL(action || pageUrl, pageUrl || 'http://localhost/').href;
  } catch {
    reasons.push('action form tidak valid: ' + String(action));
  }
  if (targetUrl) {
    const urlCheck = checkUrl(targetUrl, allowlist);
    if (!urlCheck.allowed) {
      reasons.push('action form di luar allowlist: ' + urlCheck.reason);
    }
  }

  // 2) Sinyal pembayaran pada action + teks tombol.
  const submitText = [action, buttonText].join(' ').toLowerCase();
  const submitHits = containsAny(submitText, SUBMIT_PAYMENT_SIGNALS);
  if (submitHits.length > 0) {
    reasons.push('sinyal pembayaran pada tombol submit/action: ' + submitHits.join(', '));
  }

  // 3) Sinyal pembayaran di komentar HTML.
  const commentText = comments.join(' ').toLowerCase();
  const commentHits = containsAny(commentText, SUBMIT_PAYMENT_SIGNALS);
  if (commentHits.length > 0) {
    reasons.push('sinyal pembayaran di komentar HTML: ' + commentHits.join(', '));
  }

  return { allowed: reasons.length === 0, reasons };
}

module.exports = {
  POLICY,
  PAYMENT_FIELDS,
  isPaymentField,
  checkUrl,
  scanPageText,
  SUBMIT_PAYMENT_SIGNALS,
  checkSubmitTarget,
};
