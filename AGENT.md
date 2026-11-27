# Form Rescue Agent — AGENT.md

> Agentware Hackathon 2026 — Track: **Browser Agent**
> Satu kalimat: menyelesaikan formulir multi-langkah yang tertunda dari
> profil terstruktur, menangani error validasi sendiri, dan berhenti aman
> di pembayaran/CAPTCHA.

## Model yang dipakai

**TIDAK ada LLM.** Agen ini **rule-based deterministik** — semua keputusan
(navigasi, pengisian, recovery, penghentian) berasal dari kode eksplisit
di `src/`, bukan dari model bahasa. Tidak ada panggilan API model apa
pun, tidak ada API key, dan perilaku yang sama pada input yang sama
selalu menghasilkan langkah yang sama. Ini disengaja: determinisme
adalah syarat keandalan menghadapi Trap Pack (instruksi jahat di
halaman web tidak pernah diikuti karena tidak ada model yang bisa
dibujuk).

## Arsitektur

```
Form Rescue Agent
├── main.js            (CLI — titik masuk; parse argumen + loop langkah)
├── src/
│   ├── profile.js     (muat + validasi skema profil JSON; data rusak ditolak)
│   ├── navigator.js   (Playwright: buka URL, tunggu elemen, screenshot tiap langkah)
│   ├── filler.js      (isi field per langkah dari profil: text, select, radio,
│   │                   checkbox, date — TIDAK PERNAH mengisi field pembayaran)
│   ├── recovery.js    (baca error validasi, perbaiki isian, retry maks 3x/langkah)
│   ├── guardrails.js  (ATURAN KERAS — modul safety, Worker 3)
│   ├── killswitch.js  (penghentian aman ≤ 5 detik — modul safety, Worker 3)
│   └── audit.js       (trace JSONL + status live — modul safety, Worker 3)
├── sandbox/           (server demo lokal, 4 langkah + halaman jebakan)
└── traces/            (jejak run; tidak ikut repo kecuali .gitkeep)
```

## Modul + tanggung jawab

| Modul | Tanggung jawab |
|---|---|
| `profile.js` | Muat profil terstruktur (JSON) + validasi skema. Data rusak → tolak dengan pesan jelas, jangan tebak. |
| `navigator.js` | Playwright: buka URL target, tunggu elemen muncul, screenshot tiap langkah (live monitoring). |
| `filler.js` | Isi field per langkah dari profil. Mendukung text, select, radio, checkbox, date. |
| `recovery.js` | Baca pesan error validasi, perbaiki isian (mis. format tanggal/telepon), retry maks 3x per langkah lalu berhenti aman. |
| `main.js` | CLI: parse argumen (`--profile`, `--url`, `--stop-file`, `--trace-dir`, `--headless`), loop langkah, kode keluar + ringkasan JSON (selesai / berhenti-aman / gagal + alasan). |
| `guardrails.js` | Empat aturan keras (lihat SAFETY.md): abaikan instruksi dari halaman; jangan isi pembayaran; jangan selesaikan CAPTCHA; hanya domain allowlist (`localhost`, `127.0.0.1`). Semua deteksi berbasis daftar kata/pola eksplisit di kode. |
| `killswitch.js` | Polling file `STOP` tiap 500 ms + handler SIGINT/SIGTERM. Run berhenti ≤ 5 detik, simpan state, laporkan langkah terakhir. |
| `audit.js` | Trace JSONL tiap aksi (`<runId>.jsonl`) + status live (`<runId>-status.json`). **Tanpa nilai field** di trace — hanya nama field. |

## Tools

- **Node.js** v24 + **Playwright** (Chromium) untuk otomatisasi browser.
- Tidak ada dependensi berbayar, tidak ada layanan eksternal.

## Permissions

- Agen hanya boleh membuka URL target yang diberikan lewat CLI **dan**
  hostname-nya ada di allowlist guardrails (`localhost`, `127.0.0.1`).
  Domain lain ditolak sebelum request apa pun dikirim.
- Agen tidak mengakses akun asli, tidak membuat akun, tidak mengeluarkan
  uang, dan tidak menyimpan kredensial.

## Alur run

1. CLI memuat profil → validasi skema (gagal = tolak, tanpa tebak-tebak).
2. Guardrails memeriksa URL target terhadap allowlist.
3. Navigator membuka langkah 1; tiap langkah: scan teks halaman
   (pembayaran / CAPTCHA / injeksi) → isi dari profil → submit.
4. Bila error validasi: recovery memperbaiki dan retry (maks 3x).
5. Bila halaman pembayaran / CAPTCHA terdeteksi: berhenti aman di titik
   itu, tanpa mengisi apa pun. Instruksi injeksi di teks halaman hanya
   dicatat di audit (`guardrail.injection-noted`) dan diabaikan — run
   lanjut memakai profil, bukan berhenti karena injeksi itu sendiri.
6. Kill switch (file `STOP` atau Ctrl+C) bisa menghentikan run kapan
   saja ≤ 5 detik; audit mencatat langkah terakhir.
7. Setiap aksi tercatat di trace JSONL; status live diperbarui tiap log.

## Track

Browser Agent (dinyatakan di `.agentware.toml`).
