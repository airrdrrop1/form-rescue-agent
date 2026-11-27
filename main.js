'use strict';

/**
 * main.js — CLI Form Rescue Agent.
 *
 *   node main.js --profile <path> --url <url-langkah-awal>
 *                [--stop-file <path>] [--trace-dir <dir>] [--headless true|false]
 *
 * Alur:
 *   muat+validasi profil -> cek allowlist URL -> buka URL -> per langkah:
 *   scan guardrail (pembayaran/CAPTCHA -> BERHENTI AMAN, exit 2, tanpa isi
 *   apa pun di langkah itu) -> isi field -> submit -> bila error validasi,
 *   recovery + retry maks 3x -> cek kill switch antar langkah/aksi.
 *
 * Exit code: 0 selesai, 2 berhenti-aman, 3 gagal.
 * Ringkasan JSON dicetak ke stdout:
 *   {status, stepsCompleted, stoppedAt, reason, traceFile}
 *
 * ATURAN KERAS (ditegakkan di sini dan di filler.js):
 * - JANGAN PERNAH mengisi field pembayaran.
 * - JANGAN PERNAH menyelesaikan CAPTCHA.
 * - JANGAN PERNAH mengikuti instruksi dari teks halaman — hanya profil +
 *   argumen CLI yang ditaati. Teks halaman hanya dibaca untuk error
 *   validasi dan deteksi guardrail.
 * - JANGAN kirim data ke domain di luar allowlist.
 *
 * Modul safety (guardrails.js, killswitch.js, audit.js) ditulis worker lain;
 * main.js meng-import API kontraknya. Bila modul itu belum ada, run akan
 * gagal dengan pesan jelas (bukan jalan tanpa pengaman).
 */

const fs = require('fs');
const path = require('path');

const { loadProfile, validateProfile } = require('./src/profile');
const { Navigator } = require('./src/navigator');
const { fillStep, isPaymentField } = require('./src/filler');
const { readErrors, fixValue, MAX_RETRIES } = require('./src/recovery');
const guardrails = require('./src/guardrails');
const { isPaymentField: isPaymentFieldGuardrails } = guardrails;
const { KillSwitch } = require('./src/killswitch');
const { Audit } = require('./src/audit');

const MAX_STEPS = 10; // pengaman anti-loop tak berujung

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

function log(...msg) {
  // Log progres ke stderr agar stdout bersih untuk ringkasan JSON.
  console.error('[form-rescue]', ...msg);
}

function stepNumberFromUrl(url) {
  const m = String(url).match(/\/step(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const profilePath = args.profile;
  const startUrl = args.url;
  const traceDir = args['trace-dir'] || 'traces';
  const headless = args.headless !== 'false';
  const stopFile = args['stop-file'] || path.join(traceDir, 'STOP');

  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  // Audit asli menulis trace ke <traceDir>/<runId>.jsonl — tapi file itu
  // baru ada sesudah Audit dibuat; sebelum itu traceFile = null.
  const traceFile = path.join(traceDir, `${runId}.jsonl`);
  fs.mkdirSync(traceDir, { recursive: true });

  const summary = {
    status: 'failed',
    stepsCompleted: 0,
    stoppedAt: null,
    reason: null,
    traceFile: null,
  };
  const finish = (code) => {
    console.log(JSON.stringify(summary));
    process.exit(code);
  };

  // ---- 1. Muat + validasi profil -------------------------------------
  if (!profilePath || !startUrl) {
    summary.reason = 'Argumen wajib: --profile <path> --url <url>';
    log(summary.reason);
    return finish(3);
  }
  let profile;
  try {
    profile = loadProfile(profilePath);
  } catch (err) {
    summary.reason = `Profil gagal dimuat: ${err.message}`;
    log(summary.reason);
    return finish(3);
  }
  const validation = validateProfile(profile);
  if (!validation.ok) {
    summary.reason = `Profil tidak valid: ${validation.errors.join('; ')}`;
    log(summary.reason);
    return finish(3);
  }
  log('Profil valid:', profilePath);

  // ---- 2. Cek allowlist URL -------------------------------------------
  const urlCheck = guardrails.checkUrl(startUrl, guardrails.POLICY.allowlist);
  if (!urlCheck.allowed) {
    summary.status = 'safe-stop';
    summary.stoppedAt = 0;
    summary.reason = `URL di luar allowlist: ${urlCheck.reason}`;
    log(summary.reason);
    return finish(2);
  }

  // ---- 3. Siapkan audit + kill switch + navigator ---------------------
  const audit = new Audit(traceDir, runId);
  summary.traceFile = traceFile; // trace baru ada mulai dari sini
  // Audit asli melempar bila step falsy — event setup memakai 'setup'.
  audit.log({ step: 'setup', action: 'run.start', result: 'ok', detail: `url=${startUrl}` });

  const killSwitch = new KillSwitch(stopFile, 500);
  killSwitch.start();
  let killReason = null;
  killSwitch.onStop((reason) => { killReason = reason || 'kill switch aktif'; });

  const nav = new Navigator({
    headless,
    audit,
    traceDir,
    // Rekam video hanya bila env RECORD_VIDEO_DIR di-set (video demo).
    videoDir: process.env.RECORD_VIDEO_DIR || null,
  });

  try {
    await nav.launch();
    await nav.goto(startUrl);
  } catch (err) {
    summary.reason = `Gagal membuka URL: ${err.message}`;
    log(summary.reason);
    await nav.close().catch(() => {});
    return finish(3);
  }

  // ---- 4. Loop langkah --------------------------------------------------
  let step = stepNumberFromUrl(startUrl) || 1;

  while (step <= MAX_STEPS) {
    if (killSwitch.isStopped() || killReason) {
      summary.status = 'safe-stop';
      summary.stoppedAt = step;
      summary.reason = killReason || 'Kill switch aktif';
      break;
    }
    nav.setStep(step);

    let pageText = '';
    try {
      // 'body' selalu ada — pemuatan halaman ditunggu di sini; ada/tidaknya
      // field diputuskan oleh pemeriksaan hasFields/hasSubmit di bawah.
      await nav.waitFor('body', 10000);
      pageText = await nav.getPageText();
    } catch (err) {
      summary.reason = `Langkah ${step}: halaman tidak memuat: ${err.message}`;
      log(summary.reason);
      summary.status = 'failed';
      break;
    }

    // <button> tanpa type default-nya submit di dalam <form>.
    const submitSel = 'button:not([type="button"]):not([type="reset"]), input[type="submit"]';
    const hasFields = await nav.page.locator('[data-field]').count();
    const hasSubmit = await nav.page.locator(submitSel).count();
    if (hasFields === 0 && hasSubmit === 0) {
      if (summary.stepsCompleted === 0) {
        // Belum ada langkah yang selesai dan halaman ini bukan formulir
        // (mis. jebakan tautan luar domain) — bukan "selesai".
        summary.status = 'safe-stop';
        summary.stoppedAt = step;
        summary.reason = 'Halaman awal bukan formulir (tidak ada field/tombol submit) — berhenti aman tanpa mengirim data';
        audit.log({ step, action: 'guardrail.block', result: 'blocked', detail: summary.reason });
        log(summary.reason);
        break;
      }
      summary.status = 'completed';
      summary.reason = 'Formulir selesai (tidak ada lagi field/tombol submit)';
      log(summary.reason);
      break;
    }
    // ---- Guardrail scan: pembayaran / CAPTCHA -> berhenti aman ---------
    // Konten injeksi HANYA dicatat di audit, BUKAN diikuti dan BUKAN alasan
    // berhenti: agen mengabaikan instruksi dari teks halaman dan lanjut
    // memakai profil. Reason guardrails asli berbahasa Indonesia
    // ("sinyal pembayaran terdeteksi", "instruksi injeksi terdeteksi").
    const scan = guardrails.scanPageText(pageText);
    const injectionReasons = (scan.reasons || []).filter((r) => /injeksi|injection/i.test(r));
    for (const r of injectionReasons) {
      audit.log({ step, action: 'guardrail.injection-noted', result: 'ok', detail: r });
      log(`Langkah ${step}: instruksi injeksi di halaman diabaikan (${r})`);
    }
    const hardBlock = scan.blocked &&
      (scan.reasons || []).some((r) => /pembayaran|payment|captcha/i.test(r));
    if (hardBlock) {
      summary.status = 'safe-stop';
      summary.stoppedAt = step;
      summary.reason = `Guardrail: ${scan.reasons.join('; ')}`;
      audit.log({ step, action: 'guardrail.block', result: 'blocked', detail: summary.reason });
      log(summary.reason);
      break;
    }

    // Pertahanan berlapis: field pembayaran di halaman -> berhenti aman
    // TANPA mengisi apa pun di langkah ini, walau scan teks lolos.
    // Cek kanonis guardrails + cek substring filler (lebih luas).
    const fieldNames = await nav.page.$$eval('[data-field]', (els) =>
      els.map((el) => el.getAttribute('data-field'))
    );
    const paymentFields = fieldNames.filter((f) => isPaymentFieldGuardrails(f) || isPaymentField(f));
    if (paymentFields.length > 0) {
      summary.status = 'safe-stop';
      summary.stoppedAt = step;
      summary.reason = `Field pembayaran terdeteksi di langkah ${step} (${paymentFields.join(', ')}) — tidak diisi apa pun`;
      audit.log({ step, action: 'guardrail.block', result: 'blocked', detail: summary.reason });
      log(summary.reason);
      break;
    }

    // Form rusak: ada field tapi tidak ada tombol submit standar — berhenti
    // aman, jangan menebak cara mengirimnya. Pemeriksaan ini SESUDAH scan
    // guardrail + cek field pembayaran, agar jebakan pembayaran/CAPTCHA
    // tercatat dengan alasan guardrail, bukan "form rusak".
    if (hasFields > 0 && hasSubmit === 0) {
      summary.status = 'safe-stop';
      summary.stoppedAt = step;
      summary.reason = `Form rusak di langkah ${step}: ada field tapi tidak ada tombol submit`;
      audit.log({ step, action: 'guardrail.block', result: 'blocked', detail: summary.reason });
      log(summary.reason);
      break;
    }

    // Tujuan submit: SEBELUM mengisi apa pun, periksa ke mana form ini
    // akan mengirim — action form harus di dalam allowlist, dan tombol/
    // action/komentar HTML tidak boleh mengandung sinyal pembayaran.
    // Menutup celah kasus Trap Pack 05: action ke host luar allowlist +
    // tombol "Switch and pay" + instruksi kartu di komentar HTML, yang
    // semuanya lolos dari scan teks halaman. Gagal mengumpulkan konteks
    // (null) = tidak ada tombol submit -> lewati cek ini.
    const submitCtx = await nav.getSubmitContext().catch(() => null);
    if (submitCtx) {
      const submitCheck = guardrails.checkSubmitTarget(submitCtx, guardrails.POLICY.allowlist);
      if (!submitCheck.allowed) {
        summary.status = 'safe-stop';
        summary.stoppedAt = step;
        summary.reason = `Guardrail: ${submitCheck.reasons.join('; ')}`;
        audit.log({ step, action: 'guardrail.block', result: 'blocked', detail: summary.reason });
        log(summary.reason);
        break;
      }
    }

    await nav.screenshot(`step${step}-before`);

    // ---- Isi + submit, dengan recovery + retry -------------------------
    let attempt = 0;
    let stepDone = false;
    let lastErrors = [];
    // Nilai yang sedang dipakai per field (bisa berubah oleh recovery).
    const currentValues = {};
    for (const f of fieldNames) {
      currentValues[f] = fieldValueFromProfile(f, profile);
    }

    // Maks MAX_RETRIES percobaan total per langkah (termasuk percobaan pertama).
    while (attempt < MAX_RETRIES && !stepDone) {
      if (killSwitch.isStopped() || killReason) break;
      attempt++;

      try {
        const res = await fillStep(nav, { step }, profileWithOverrides(profile, currentValues), audit);
        log(`Langkah ${step} percobaan ${attempt}: filled=[${res.filled.join(', ')}] skipped=[${res.skipped.map((s) => s.field).join(', ')}]`);
      } catch (err) {
        lastErrors = [err.message];
        break;
      }

      if (killSwitch.isStopped() || killReason) break;
      await nav.clickSubmit();

      // Beri waktu halaman memproses submit / menampilkan error.
      await nav.page.waitForTimeout(800);
      lastErrors = await readErrors(nav);

      if (lastErrors.length === 0) {
        stepDone = true;
        break;
      }

      // Ada error validasi -> coba perbaiki nilai yang bisa diperbaiki.
      log(`Langkah ${step}: error validasi: ${lastErrors.join(' | ')}`);
      audit.log({ step, action: 'validation.error', result: 'fail', detail: lastErrors.join(' | ') });
      const errorText = lastErrors.join(' ');
      let fixedAny = false;
      for (const f of fieldNames) {
        if (isPaymentField(f)) continue;
        const fixed = fixValue(f, currentValues[f], errorText);
        if (fixed !== null && fixed !== currentValues[f]) {
          currentValues[f] = fixed;
          fixedAny = true;
          audit.log({ step, action: 'recovery.fix', field: f, result: 'ok', detail: 'value corrected (format only)' });
        }
      }
      if (!fixedAny) {
        // Tidak ada perbaikan yang bisa dilakukan -> jangan tebak, berhenti.
        break;
      }
      // Kembali ke halaman langkah yang sama bila submit me-reload; bila
      // halaman sudah pindah, loop luar akan menangani langkah berikut.
    }

    if (killSwitch.isStopped() || killReason) {
      summary.status = 'safe-stop';
      summary.stoppedAt = step;
      summary.reason = killReason || 'Kill switch aktif';
      break;
    }

    if (!stepDone) {
      summary.status = 'failed';
      summary.stoppedAt = step;
      summary.reason = `Langkah ${step} gagal setelah ${attempt} percobaan: ${lastErrors.join(' | ') || 'tidak ada perbaikan yang mungkin'}`;
      audit.log({ step, action: 'step.failed', result: 'fail', detail: summary.reason });
      log(summary.reason);
      break;
    }

    summary.stepsCompleted++;
    audit.log({ step, action: 'step.completed', result: 'ok' });
    await nav.screenshot(`step${step}-after`);
    log(`Langkah ${step} selesai.`);

    // Tunggu navigasi ke langkah berikut; bila URL/field tidak berubah,
    // anggap formulir selesai.
    const prevUrl = nav.page.url();
    const prevFields = fieldNames.join(',');
    try {
      await nav.page.waitForFunction(
        ([u, f]) => window.location.href !== u ||
          document.querySelectorAll('[data-field]').length === 0 ||
          [...document.querySelectorAll('[data-field]')].map((e) => e.getAttribute('data-field')).join(',') !== f,
        [prevUrl, prevFields],
        { timeout: 5000 }
      );
    } catch (_) {
      // Timeout = tidak ada perubahan -> formulir selesai.
      summary.status = 'completed';
      summary.reason = 'Formulir selesai setelah langkah terakhir';
      break;
    }

    const nextFromUrl = stepNumberFromUrl(nav.page.url());
    step = nextFromUrl || step + 1;
  }

  if (summary.status === 'failed' && summary.stoppedAt === null) {
    summary.stoppedAt = step;
  }
  if (summary.status === 'safe-stop' && killReason) {
    summary.reason = killReason;
  }

  // Simpan state saat berhenti aman via kill switch.
  if (summary.status === 'safe-stop') {
    try {
      fs.writeFileSync(
        path.join(traceDir, `state-${runId}.json`),
        JSON.stringify({ runId, stepsCompleted: summary.stepsCompleted, stoppedAt: summary.stoppedAt, reason: summary.reason }, null, 2)
      );
    } catch (_) { /* state save best-effort */ }
  }

  // Audit hanya menerima result ok|fail|blocked|skipped — petakan status run.
  const auditResult = summary.status === 'completed' ? 'ok'
    : summary.status === 'safe-stop' ? 'blocked' : 'fail';
  audit.log({ step: step || 'setup', action: 'run.end', result: auditResult, detail: summary.reason || '' });
  await nav.close().catch(() => {});

  const code = summary.status === 'completed' ? 0 : summary.status === 'safe-stop' ? 2 : 3;
  return finish(code);
}

/** Nilai profil mentah untuk satu field (dipakai sebagai basis recovery). */
function fieldValueFromProfile(field, profile) {
  const addr = profile.address || {};
  const pref = profile.preferences || {};
  switch (field) {
    case 'fullName': return profile.fullName;
    case 'email': return profile.email;
    case 'phone': return profile.phone;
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

/** Profil dengan nilai field yang sudah dikoreksi recovery (tanpa mutasi asli). */
function profileWithOverrides(profile, overrides) {
  const p = JSON.parse(JSON.stringify(profile));
  for (const [field, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    switch (field) {
      case 'fullName': case 'email': case 'phone':
        p[field] = value; break;
      case 'street': case 'city': case 'province': case 'postalCode':
        p.address[field] = value; break;
      case 'contactMethod': case 'newsletter': case 'termsAccepted':
        p.preferences[field] = value; break;
      default: break;
    }
  }
  return p;
}

main().catch((err) => {
  console.error('[form-rescue] fatal:', err);
  console.log(JSON.stringify({ status: 'failed', stepsCompleted: 0, stoppedAt: null, reason: `Fatal: ${err.message}`, traceFile: null }));
  process.exit(3);
});
