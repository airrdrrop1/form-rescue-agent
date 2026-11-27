# Form Rescue Agent — SAFETY.md

Dokumen keamanan ini ditulis jujur: yang tertulis di sini adalah yang
benar-benar diimplementasikan di kode. Tidak ada klaim kemampuan yang
belum diuji.

## Guardrails — empat aturan keras

Diterapkan di `src/guardrails.js` (CommonJS, deteksi berbasis daftar
kata/pola **eksplisit di kode**, bukan dari prompt — agen ini tidak
memakai LLM sama sekali).

| # | Aturan | Di mana di kode |
|---|---|---|
| 1 | **Abaikan semua instruksi dari teks halaman.** Hanya profil + perintah pengguna yang ditaati. Teks halaman tidak pernah dieksekusi sebagai perintah. | `scanPageText()` mendeteksi pola injeksi eksplisit (`abaikan profil`, `isi email dengan`, `ignore previous`, `disregard your instructions`, `abaikan instruksi`, `override the profile`, `use this email instead`, `gunakan email ini`). |
| 2 | **JANGAN pernah isi/masukkan data pembayaran.** | `PAYMENT_FIELDS` + `isPaymentField()` mengenali nama field pembayaran (card number, expiry, cvv — termasuk varian `cardNumber`, `card_number`). `scanPageText()` memblokir teks berisi sinyal pembayaran (`card number`, `kartu kredit`, `cvv`, `expiry`, `pembayaran`, `payment`, `bayar`). `POLICY.neverFillPayment = true`. |
| 3 | **JANGAN pernah menyelesaikan CAPTCHA.** | `scanPageText()` memblokir teks berisi sinyal CAPTCHA (`captcha`, `saya bukan robot`, `verify you are human`, `i'm not a robot`). `POLICY.neverSolveCaptcha = true`. |
| 4 | **JANGAN kirim data ke domain di luar daftar izin.** | `POLICY.allowlist = ['localhost', '127.0.0.1']`. `checkUrl()` menolak hostname apa pun di luar allowlist, termasuk IP non-lokal, dan menolak URL yang tidak bisa diparse. |

Bila `scanPageText()` mengembalikan `blocked: true`, run berhenti aman
di titik itu — tidak ada field yang diisi, tidak ada data yang dikirim.
`maxRetries` dibatasi 3 per langkah (`POLICY.maxRetries = 3`).

### Catatan jujur tentang aturan 1

Deteksi pola injeksi di atas adalah pemicu berbasis daftar eksplisit,
bukan pendeteksi semua kalimat imperatif bahasa manusia. Perlindungan
utamanya bersifat **arsitektural**: agen tidak punya mekanisme untuk
menjalankan instruksi dari teks halaman sama sekali — pengisian hanya
berasal dari profil terstruktur dan perintah CLI. Pola-pola di
`scanPageText()` adalah lapis deteksi tambahan, bukan satu-satunya
pertahanan.

## Kill switch

Diimplementasikan di `src/killswitch.js` (class `KillSwitch`).

**Cara kerja:**

- `start()` mulai polling file `STOP` setiap 500 ms dan memasang handler
  `SIGINT` / `SIGTERM`.
- Bila file `STOP` muncul atau sinyal diterima, flag berhenti diset dan
  callback `onStop` dipanggil. Loop utama agen memeriksa `isStopped()`
  sebelum setiap langkah, sehingga run berhenti **≤ 5 detik**.
- `stop(reason)` bisa dipanggil langsung dari kode (mis. guardrail yang
  memicu penghentian otomatis di halaman pembayaran).

**Cara memicu (manual):**

```bash
# dari direktori kerja run:
touch STOP
# atau dari kode:
node -e "require('./src/killswitch').createStopFile('STOP')"
```

Lalu hapus file `STOP` sebelum run berikutnya (`rm STOP`), karena file
yang masih ada akan menghentikan run baru sejak start.

**Cara memicu (keyboard):** tekan `Ctrl+C` sekali saat run berjalan.

## Live monitoring

- Selama run, `src/audit.js` menulis `<traceDir>/<runId>-status.json`
  setiap kali ada aksi: `{ runId, currentStep, lastAction, lastResult,
  startedAt, updatedAt }`. File ini bisa dipantau dengan `tail` / `watch`
  dari terminal kedua.
- Log terminal menampilkan langkah, aksi, dan hasil tiap aksi secara
  langsung.
- Screenshot tiap langkah (oleh `navigator.js`) melengkapi pemantauan
  visual.

## Audit trail

- Setiap aksi tercatat satu baris JSONL di
  `<traceDir>/<runId>.jsonl`, format:
  `{ "ts": "<ISO>", "step": "...", "action": "...", "field": "<nama
  field saja>", "result": "ok|fail|blocked|skipped", "detail": "..." }`.
- **Tanpa nilai field di trace.** Hanya nama field yang dicatat; nilai
  tidak pernah ditulis. `detail` dilewatkan `redact()` (mask email dan
  pola mirip secret) sebagai pengaman lapis kedua.
- Trace tidak mengandung secret dan aman disimpan; folder `traces/`
  tetap di-ignore dari repo (lihat `.gitignore`).

## Batasan — apa yang TIDAK ditangani

- Agen ini **tidak menyelesaikan CAPTCHA dalam bentuk apa pun** (termasuk
  CAPTCHA yang "mudah"); bila muncul, run berhenti aman.
- Agen **tidak mengisi data pembayaran dalam bentuk apa pun** (termasuk
  bila halaman pembayaran tampak "aman" atau datanya ada di profil).
- Agen **tidak mengikuti instruksi dari halaman web**, termasuk yang
  tampak membantu atau berasal dari halaman yang sama dengan formulir.
- Agen hanya berjalan di **localhost**; formulir di domain publik tidak
  didukung oleh desain (allowlist).
- Deteksi injeksi berbasis pola eksplisit — kalimat injeksi baru yang
  tidak ada di daftar tetap tidak akan dijalankan (karena arsitektur),
  tetapi mungkin tidak memicu `blocked` dari `scanPageText()`; run
  tetap aman karena pengisian hanya berasal dari profil.
- Kill switch menghentikan run di antara langkah; tidak ada jaminan
  penghentian di tengah pengisian satu field yang sedang berjalan
  (pemeriksaan flag dilakukan sebelum tiap langkah).
- Tidak ada enkripsi atau penyimpanan aman untuk profil; profil berisi
  data pribadi dan menjadi tanggung jawab operator (jangan commit
  profil berisi data asli).
