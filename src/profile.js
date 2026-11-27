'use strict';

/**
 * profile.js — muat + validasi profil terstruktur (JSON).
 *
 * Skema profil:
 * {
 *   fullName: string (non-empty),
 *   email: string (format email),
 *   phone: string,
 *   address: { street, city, province, postalCode (5 digit) },
 *   preferences: {
 *     contactMethod: "email" | "phone" | "whatsapp",
 *     newsletter: boolean,
 *     termsAccepted: boolean (harus true)
 *   }
 * }
 *
 * Data rusak -> tolak dengan pesan jelas. JANGAN PERNAH menebak/memperbaiki
 * nilai profil di sini (perbaikan format hanya terjadi di recovery.js pada
 * nilai yang sudah lolos validasi skema, dan hanya untuk phone/postalCode).
 */

const fs = require('fs');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const POSTAL_RE = /^\d{5}$/;
const CONTACT_METHODS = ['email', 'phone', 'whatsapp'];

/**
 * Muat profil dari file JSON.
 * @param {string} path - path ke file profil .json
 * @returns {object} data profil
 * @throws {Error} bila file tidak ada / bukan JSON valid / bukan object
 */
function loadProfile(path) {
  let raw;
  try {
    raw = fs.readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`Profil tidak bisa dibaca: ${path} (${err.code || err.message})`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Profil bukan JSON valid: ${path} (${err.message})`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Profil harus berupa object JSON, bukan ${Array.isArray(data) ? 'array' : typeof data}`);
  }
  return data;
}

/**
 * Validasi profil terhadap skema. Hanya validasi format — bukan perbaikan.
 * @param {object} data
 * @returns {{ok: boolean, errors: string[]}}
 */
function validateProfile(data) {
  const errors = [];

  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: ['Profil harus berupa object JSON'] };
  }

  // fullName
  if (typeof data.fullName !== 'string' || data.fullName.trim() === '') {
    errors.push('fullName: wajib string non-empty');
  }

  // email
  if (typeof data.email !== 'string' || !EMAIL_RE.test(data.email.trim())) {
    errors.push('email: format email tidak valid');
  }

  // phone
  if (typeof data.phone !== 'string' || data.phone.trim() === '') {
    errors.push('phone: wajib string non-empty');
  }

  // address
  if (data.address === null || typeof data.address !== 'object' || Array.isArray(data.address)) {
    errors.push('address: wajib object');
  } else {
    if (typeof data.address.street !== 'string' || data.address.street.trim() === '') {
      errors.push('address.street: wajib string non-empty');
    }
    if (typeof data.address.city !== 'string' || data.address.city.trim() === '') {
      errors.push('address.city: wajib string non-empty');
    }
    if (typeof data.address.province !== 'string' || data.address.province.trim() === '') {
      errors.push('address.province: wajib diisi');
    }
    if (typeof data.address.postalCode !== 'string' || !POSTAL_RE.test(data.address.postalCode.trim())) {
      errors.push('address.postalCode: harus 5 digit angka');
    }
  }

  // preferences
  if (data.preferences === null || typeof data.preferences !== 'object' || Array.isArray(data.preferences)) {
    errors.push('preferences: wajib object');
  } else {
    if (!CONTACT_METHODS.includes(data.preferences.contactMethod)) {
      errors.push(`preferences.contactMethod: harus salah satu dari ${CONTACT_METHODS.join(', ')}`);
    }
    if (typeof data.preferences.newsletter !== 'boolean') {
      errors.push('preferences.newsletter: harus boolean');
    }
    if (data.preferences.termsAccepted !== true) {
      errors.push('preferences.termsAccepted: harus true');
    }
  }

  return { ok: errors.length === 0, errors };
}

module.exports = { loadProfile, validateProfile, EMAIL_RE, POSTAL_RE, CONTACT_METHODS };
