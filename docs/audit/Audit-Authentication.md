# Audit Keamanan Autentikasi — Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 1 — Autentikasi |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran alur route → controller → use case → repository → middleware, `npm audit --omit=dev`, dan Jest |
| Cakupan | `authRoutes`, `authController`, `AuthUseCases`, `PrismaAuthRepository`, `authMiddleware`, CSRF, rate limit, OAuth, cookie, schema, dan konfigurasi deployment yang memengaruhi auth |
| Di luar cakupan | Modul dokumen, signing worker, storage, admin, frontend, uji penetrasi dinamis, dan audit infrastruktur cloud |

> Dokumen ini adalah hasil Tahap 1. Modul lain akan diaudit pada tahap berikutnya.

---

## 1. Ringkasan Eksekutif

Autentikasi Backend-DigiSign sudah memiliki banyak kontrol yang benar: password di-hash dengan bcrypt, token verifikasi memakai HMAC dengan pepper dan single-use, refresh token memakai rotasi + deteksi reuse, OAuth memakai state cookie, sesi memakai HttpOnly cookie, dan `authMiddleware` sudah menolak user yang di-soft-delete.

Namun, ada beberapa jalur yang membatalkan kontrol tersebut. Lima prioritas utama:

1. **K-02 — Reset password tidak mencabut refresh token di PostgreSQL.** Penyerang yang memiliki refresh token tetap dapat memperpanjang sesi hingga 7 hari setelah korban mengganti password.
2. **K-03 — OAuth auto-link ke akun lokal yang belum terverifikasi.** Penyerang dapat mendaftarkan email korban lebih dulu, lalu korban login dengan Google; akun ter-link dan password penyerang tetap aktif.
3. **K-01 / K-05 — Kegagalan manajemen secret.** Nilai `REFRESH_TOKEN_SECRET` yang efektif hanya 10 karakter, dan kredensial sensitif serta private signing key berada di disk.
4. **H-01 / H-02 — Refresh rotation dapat di-race dan token disimpan plaintext.** Dua request refresh paralel dapat sama-sama berhasil, sehingga reuse detection terlewati.
5. **K-04 — Konflik `NODE_ENV=production` dengan `setPrisma()`.** Production gagal boot, atau aplikasi berjalan sebagai development dengan cookie tidak `Secure`.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 5 | K-01, K-02, K-03, K-04, K-05 |
| Tinggi | 7 | H-01, H-02, H-03, H-04, H-05, H-06, H-07 |
| Sedang | 10 | M-01 s.d. M-10 |
| Rendah | 8 | L-01 s.d. L-08 |

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai autentikasi dibaca, termasuk pemanggilan lintas layer dan konfigurasi di `app.js`, `server.js`, `container.js`, serta `prisma/schema.prisma`.
- **Targeted unit test:** menjalankan test autentikasi yang sudah ada untuk memverifikasi kondisi awal.
- **Dependency audit:** `npm audit --omit=dev` untuk dependensi produksi.
- **Verifikasi konfigurasi:** memeriksa perilaku `dotenv` terhadap key duplikat dan memeriksa apakah file sensitif tercatat di git.

### 2.2 Perintah yang Dijalankan

```bash
npx jest --coverage=false --runInBand --forceExit \
  __test__/unit/application/auth \
  __test__/unit/repository/PrismaAuthRepositoryEmail.test.js \
  __test__/unit/controllers/authMiddleware.softDelete.test.js

npm audit --omit=dev
```

### 2.3 Catatan

- Audit ini **bukan penetration test**. Temuan race condition, cache, dan konfigurasi perlu direproduksi di staging.
- Nomor baris mengacu pada working tree saat audit dan dapat bergeser setelah perubahan kode.
- Nilai secret/kredensial tidak ditampilkan di dokumen ini.

---

## 3. Temuan Kritis

### K-01 — Refresh token secret efektif hanya 10 karakter

**Kategori:** Manajemen secret / konfigurasi  
**Komponen:** `.env`, `src/repository/prisma/PrismaAuthRepository.js`

**Bukti:**

- `.env:17-18` mendefinisikan `REFRESH_TOKEN_SECRET` dua kali. Baris pertama berisi nilai panjang; baris kedua berisi string pendek 10 karakter.
- `dotenv` memakai nilai terakhir untuk key duplikat. Hasil parse `.env` menunjukkan nilai efektif berasal dari baris kedua dan hanya 10 karakter. Jika deployment menetapkan `REFRESH_TOKEN_SECRET` secara eksplisit di process environment, `dotenv` tidak menimpanya; namun konfigurasi repo saat ini tetap menggunakan nilai baris kedua.
- `PrismaAuthRepository.js:14-21` (`validateAuthSecrets`) hanya memeriksa bahwa variabel “ada”, tidak memeriksa panjang atau entropi.

**Dampak:**

Penyerang yang mengetahui secret dapat memalsukan JWT refresh. Saat ini dampaknya dibatasi karena alur refresh tetap mencari token yang persis sama di tabel `refresh_tokens` (`PrismaAuthRepository.js:372-384`), sehingga JWT hasil forgery belum otomatis menjadi sesi. Meskipun demikian, ini adalah kegagalan kontrol kritis:

- Secret hanya 10 karakter dan berada di file yang sama dengan kredensial lain.
- Jika ada perubahan yang menghapus lookup database, memindahkan verifikasi ke klaim JWT, atau memigrasikan token ke bentuk hash, forged token langsung menjadi session.
- Jika penyerang mendapatkan akses tulis ke database melalui bug lain, ia dapat menyisipkan token yang cocok dengan JWT forgery.

**Perbaikan:**

- Hapus duplikasi `REFRESH_TOKEN_SECRET`.
- Rotasi `ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET`, dan `VERIFICATION_TOKEN_PEPPER`.
- Validasi startup: minimal 32 byte acak/256-bit, bukan sekadar non-empty.
- Simpan secret di secret manager, bukan `.env` yang ikut tersalin ke deployment/backup.
- Invalidasi semua sesi setelah rotasi (lihat K-02).

**Verifikasi perbaikan:**

```powershell
node -e "const d=require('dotenv').parse(require('fs').readFileSync('.env')); console.log('length:', d.REFRESH_TOKEN_SECRET.length)"
```

Nilai harus ≥ 32 dan hanya ada satu definisi key.

---

### K-02 — Reset password tidak mencabut refresh token di database

**Kategori:** Manajemen sesi  
**Komponen:** `src/repository/prisma/PrismaAuthRepository.js`

**Bukti:**

- `PrismaAuthRepository.js:672-678`: `resetPassword` mengubah password, lalu memanggil `_revokeAllUserTokens(user.id)`.
- `PrismaAuthRepository.js:135-144`: `_revokeAllUserTokens` hanya menghapus key di Redis.
- `PrismaAuthRepository.js:330-344`: validasi refresh membaca tabel PostgreSQL melalui `_findStoredRefreshToken`.
- `PrismaAuthRepository.js:463-467`: komentar kode sendiri menyatakan PostgreSQL adalah source of truth untuk reuse detection.

**Dampak:**

Refresh token lama tetap memiliki `isRevoked = false` di PostgreSQL dan tetap dapat dipakai untuk rotasi hingga 7 hari setelah korban reset password. Ini membatalkan jalur pemulihan akun. Access token lama juga tetap valid sampai 15 menit.

**Perbaikan:**

- Dalam satu `$transaction`: update password + cabut semua refresh token user:
  ```js
  await tx.refreshToken.updateMany({
    where: { userId, isRevoked: false },
    data: { isRevoked: true, revokedAt: new Date() },
  });
  ```
- Tambahkan `User.tokenVersion` (atau `passwordChangedAt`) yang dimasukkan ke access token dan dicek di `authMiddleware`; naikkan nilainya saat reset password/logout-all.
- Redis revocation cukup best-effort setelah commit database.
- Tambahkan regression test: reset password → refresh token lama harus gagal.

---

### K-03 — OAuth pre-hijacking pada akun lokal yang belum terverifikasi

**Kategori:** OAuth / account takeover  
**Komponen:** `src/repository/prisma/PrismaAuthRepository.js`

**Bukti:**

`PrismaAuthRepository.js:761-785`: jika email sudah terdaftar sebagai akun lokal, `handleGoogleAuth` langsung:

- mengikat `googleId`,
- mengubah `authProvider` menjadi `google`,
- menetapkan `isVerified: true`,
- tetapi **tidak menghapus `password`** dan tidak meminta bukti kepemilikan akun lokal.

**Skenario serangan:**

1. Penyerang mendaftar `victim@example.com` dengan password miliknya. Akun berstatus belum terverifikasi.
2. Korban login memakai tombol Google dengan email yang sama.
3. Akun otomatis ter-link dan menjadi terverifikasi; password yang dipasang penyerang tetap ada.
4. Penyerang login dengan email + password tersebut.

**Dampak:** Account takeover. Penyerang mempertahankan akses bahkan setelah korban menghubungkan akun Google.

**Perbaikan:**

- Auto-link hanya jika akun lokal yang ditemukan sudah `isVerified === true`.
- Jika akun lokal belum terverifikasi: jangan link otomatis; kirim konfirmasi ke email, atau minta password akun lokal.
- Saat linking, paksa reset password atau hapus password lokal.
- Catat event linking di audit log.

---

### K-04 — `NODE_ENV=production` tidak bisa boot, atau aplikasi berjalan sebagai development

**Kategori:** Konfigurasi deployment  
**Komponen:** `src/app.js`, `src/config/prismaClient.js`, `.env`, `src/utils/authCookieHelper.js`

**Bukti:**

- `app.js:104-105` selalu memanggil `setPrisma(effectivePrisma)` saat `createApp`.
- `prismaClient.js:19-22` melempar error jika `NODE_ENV === "production"`.
- `.env:12` berisi `NODE_ENV=development`.
- `authCookieHelper.js:19` menetapkan `secure: process.env.NODE_ENV === "production"`.

**Dampak:**

Ada dua kemungkinan, keduanya buruk:

1. **Production gagal boot** karena `setPrisma` melempar error.
2. **Deployment memakai `NODE_ENV=development`** agar boot, sehingga:
   - cookie sesi tidak memiliki atribut `Secure`,
   - stack trace/dev CSP dapat aktif,
   - origin localhost tetap diizinkan,
   - perilaku keamanan berbeda dari production.

**Perbaikan:**

- Hapus ketergantungan pada global setter; inject Prisma lewat container/DI.
- `setPrisma` hanya untuk test; di production cukup gunakan instance yang sudah dibuat.
- Tegakkan `NODE_ENV=production` di deployment dan gagalkan startup jika tidak.
- Set cookie `Secure` tanpa bergantung pada `NODE_ENV` (selalu di belakang HTTPS), gunakan prefix `__Host-`.
- Pisahkan konfigurasi development/production; jangan memakai `.env` yang sama.

---

### K-05 — Private signing key dan kredensial sensitif ada di disk

**Kategori:** Manajemen secret / signing  
**Komponen:** `.env`, `.env.example`, `signer_cert.p12.base64.txt`

**Bukti:**

- `.env` berisi kredensial yang tampak live: database, Supabase, Resend, Google OAuth, dan password sertifikat.
- `.env.example` berisi nilai yang tampak nyata, termasuk `CERT_BASE64`, bukan placeholder.
- `signer_cert.p12.base64.txt` berukuran 7.090 byte di root proyek — PKCS#12 untuk signing.

**Dampak:**

Untuk layanan tanda tangan digital, kompromi private key berarti penyerang dapat membuat tanda tangan yang tampak sah. Kredensial live juga membuka akses ke email, storage, dan database. File-file ini tidak tercatat di history git (sudah dicek dengan `git log --all`), tetapi tetap ada di disk, backup, dan kemungkinan artefak deployment. Anggap sudah bocor.

**Perbaikan:**

- Rotasi semua kredensial dan regenerasi sertifikat signing.
- Pindahkan private key ke KMS/HSM/secret manager; password terpisah.
- Bersihkan dari backup/artefak; batasi permission file.
- Tambahkan secret scanning (gitleaks) di pre-commit/CI.
- `.env.example` harus berisi placeholder, dan sebaiknya di-track (saat ini `.gitignore:9` mengabaikannya — terbalik).

---

## 4. Temuan Tinggi

### H-01 — Race condition pada refresh rotation membatalkan reuse detection

**Kategori:** Manajemen sesi / concurrency  
**Komponen:** `src/repository/prisma/PrismaAuthRepository.js`

**Bukti:**

- `PrismaAuthRepository.js:336-344`: `storedToken` dibaca dan `isRevoked` dicek di luar transaksi.
- `PrismaAuthRepository.js:474-495`: `_rotateRefreshToken` membuat token baru, lalu me-revoke token lama dengan `update({ where: { id } })`, tanpa kondisi `isRevoked: false`.

**Dampak:**

Dua request refresh bersamaan (korban + penyerang, atau dua tab) sama-sama melihat `isRevoked = false`, sama-sama membuat token baru, dan sama-sama berhasil. Reuse detection tidak pernah melihat token yang sudah revoked, sehingga penyerang mendapat rantai token valid yang terpisah.

**Perbaikan:**

- Klaim token lama secara atomik di dalam transaksi:
  ```js
  const claimed = await tx.refreshToken.updateMany({
    where: { id: storedToken.id, isRevoked: false },
    data: { isRevoked: true, revokedAt: new Date(), replacedById: newRow.id },
  });
  if (claimed.count !== 1) throw AuthError.InvalidToken("Token sudah dipakai.");
  ```
- Buat token baru hanya setelah klaim berhasil, atau gunakan `SELECT ... FOR UPDATE`.
- Tambahkan test konkurensi dengan dua request paralel.

---

### H-02 — Refresh token disimpan plaintext dan grace period 10 detik terlalu longgar

**Kategori:** Penyimpanan token  
**Komponen:** `prisma/schema.prisma`, `src/repository/prisma/PrismaAuthRepository.js`

**Bukti:**

- `prisma/schema.prisma:118-127`: `RefreshToken.token String @unique` menyimpan token apa adanya.
- `PrismaAuthRepository.js:294-304` dan `:476-484`: JWT refresh ditulis mentah ke database.
- `PrismaAuthRepository.js:403-424`: `_tryBuildReplacementRefreshSession` mengembalikan token pengganti berdasarkan `replacedById` tanpa membandingkan IP/User-Agent, dengan grace period 10 detik (`REFRESH_REUSE_GRACE_SECONDS`).

**Dampak:**

Kebocoran database/backup langsung menjadi session hijacking. Penyerang yang mencuri token dan memakainya dalam 10 detik setelah rotasi korban bisa mendapat sesi pengganti tanpa memicu revocation.

**Perbaikan:**

- Simpan hash token (SHA-256/HMAC dengan pepper), lookup berdasarkan hash; JWT cukup membawa `jti`.
- Kurangi grace period menjadi 0–2 detik atau hapus; kalau perlu, bind ke hash User-Agent/IP.
- Terapkan “token family” dan cabut seluruh family saat reuse terdeteksi.

---

### H-03 — Kegagalan Redis setelah perubahan state membuat sesi tidak konsisten

**Kategori:** Reliability / session consistency  
**Komponen:** `src/repository/prisma/PrismaAuthRepository.js`

**Bukti:**

- `_saveRefreshTokenToRedis` (`:88-104`) tidak memiliki `try/catch`.
- Login memasukkannya ke `Promise.all` (`:306,315`).
- Refresh menunggunya setelah transaksi commit (`:500-501`).
- Reset password menunggu `_revokeAllUserTokens` setelah password diubah (`:678`).

**Dampak:**

- Redis client sudah terbentuk tetapi command gagal/timeout saat login → response 500, padahal row refresh token sudah dibuat.
- Redis client gagal saat refresh → rotasi database sudah commit, tetapi client menerima “sesi berakhir” dan kehilangan token baru.
- Redis client gagal saat reset password → password sudah berubah, tetapi client melihat error “token tidak valid”.

**Perbaikan:**

- Bungkus semua operasi Redis dengan `try/catch` + log; jadikan benar-benar best-effort.
- Lakukan perubahan database lebih dulu, lalu Redis; jangan menggagalkan response karena Redis.
- Untuk reset password, revoke database di dalam transaksi, baru Redis setelah commit.
- Tambahkan timeout/circuit breaker.

---

### H-04 — User suspended masih bisa refresh token dan tetap terhubung ke Socket.IO

**Kategori:** Otorisasi / real-time  
**Komponen:** `src/repository/prisma/PrismaAuthRepository.js`, `src/socket/socketHandler.js`

**Bukti:**

- `_findStoredRefreshToken` hanya memeriksa `deletedAt` (`:380`), bukan `userStatus`.
- `_rotateRefreshToken` tidak memeriksa status user.
- `socketHandler.js:142-153` hanya mengambil `id`, `name`, `email`, `isSuperAdmin`, dan `profilePictureUrl`; tidak ada `userStatus`/`deletedAt`.
- JWT hanya diverifikasi saat handshake; tidak ada revalidasi periodik.

**Dampak:**

User yang di-suspend masih bisa memperpanjang sesi tanpa batas. Socket yang sudah terhubung tetap hidup karena suspend tidak memutus koneksi. Ini membocorkan notifikasi/real-time data.

**Perbaikan:**

- Tambahkan `userStatus`/`deletedAt` ke query refresh dan tolak status non-`ACTIVE`/`FREE`.
- Di handshake socket, ambil dan validasi `userStatus` + `deletedAt`.
- Saat admin suspend/delete: naikkan `tokenVersion`, revoke refresh token, dan putuskan socket di room `user:{id}`.
- Pertimbangkan revalidasi periodik atau token socket berumur pendek.

---

### H-05 — Rate limit dan lockout bisa di-bypass lewat header IP yang dapat dipalsukan

**Kategori:** Brute-force protection  
**Komponen:** `src/utils/requestHelper.js`, `src/middleware/rateLimitMiddleware.js`, `src/app.js`

**Bukti:**

- `requestHelper.js:17-33` memprioritaskan `cf-connecting-ip`, `x-real-ip`, lalu `x-forwarded-for` tanpa memverifikasi peer/proxy.
- `authRateLimiter` dan `refreshTokenRateLimiter` memakai fungsi itu (`rateLimitMiddleware.js:105,153`).
- `app.js:126` menyetel `trust proxy` menjadi `1`.

**Dampak:**

Jika origin bisa diakses langsung atau proxy tidak menormalkan header, penyerang cukup merotasi header untuk mendapatkan jatah 5 percobaan/15 menit dan 10 refresh/menit baru. Lockout per-email tetap ada, tetapi brute force terdistribusi menjadi lebih mudah.

**Perbaikan:**

- Gunakan `req.ip` dengan konfigurasi `trust proxy` yang benar.
- Jika di belakang Cloudflare: batasi origin hanya ke IP Cloudflare dan percaya `CF-Connecting-IP` hanya bila peer adalah Cloudflare.
- Strip header klien di edge; upgrade Express/`proxy-addr` (lihat H-07).

---

### H-06 — Token tetap dikembalikan di body JSON meskipun sudah memakai HttpOnly cookie

**Kategori:** Perlindungan token / XSS  
**Komponen:** `src/controllers/authController.js`

**Bukti:**

- `authController.js:51-56`: login mengembalikan `token` dan `refresh_token` di body.
- `authController.js:76-81`: refresh mengembalikan keduanya di body.
- `setSessionCookies` juga dipanggil (`:49,74`), sehingga token tersedia di dua tempat.

**Dampak:**

Jika frontend menyimpan token dari body (localStorage/sessionStorage), XSS dapat mencuri refresh token 7 hari. Ini membatalkan manfaat HttpOnly cookie yang sudah dirancang.

**Perbaikan:**

- Untuk client web: kembalikan hanya `user` dan `expires_in`; token hanya lewat cookie HttpOnly/Secure/SameSite.
- Untuk mobile/CLI: sediakan endpoint/audience terpisah dengan Authorization header dan penyimpanan aman.
- Tambahkan `Cache-Control: no-store` pada response login/refresh/me.

---

### H-07 — 19 kerentanan dependensi produksi (6 kritis, 12 tinggi, 1 sedang)

**Kategori:** Supply chain  
**Komponen:** `package.json`, `package-lock.json`

**Bukti:**

`npm audit --omit=dev` pada 487 dependensi produksi menghasilkan:

| Severitas | Jumlah |
|---|---:|
| Kritis | 6 |
| Tinggi | 12 |
| Sedang | 1 |
| **Total** | **19** |

Paket utama:

| Paket | Severitas | Catatan | Fix tersedia |
|---|---|---|---|
| `@signpdf/placeholder-plain` | Kritis | Transitive `crypto-js`/`pdfkit`: PBKDF2 lemah/entropi | Tidak |
| `@signpdf/signer-p12` | Tinggi | Transitive `node-forge` | Tidak |
| `proxy-addr` | Kritis | IP spoofing (dipakai Express) | Ya, upgrade |
| `multer` | Tinggi | DoS | Ya |
| `body-parser` | Tinggi | DoS | Ya |
| `sharp` | Tinggi | High severity | Ya, major |
| `pdfjs-dist` | Tinggi | High severity | Ya |
| `prisma` | Tinggi | Memerlukan upgrade major | Ya, v7 |

**Dampak:**

`proxy-addr` memperkuat H-05. `body-parser`/`multer` memperbesar risiko DoS. `@signpdf` tanpa fix berarti risiko signing harus dikompensasi di arsitektur.

**Perbaikan:**

- Upgrade Express/`proxy-addr`, `multer`, `body-parser`, `sharp`, `pdfjs-dist`; rencanakan upgrade Prisma.
- Untuk `@signpdf`: jalankan signing di worker terisolasi dengan limit CPU/memori/waktu, validasi struktur PDF, dan jangan memproses PDF tidak tepercaya tanpa sandbox.
- Jalankan audit ini di CI secara berkala; `npm audit` hanya snapshot.

---

## 5. Temuan Sedang

### M-01 — CSRF binding tidak pernah berjalan; rotasi token terbalik

**Bukti:** `app.js:175` memasang `csrfValidation` global sebelum route `/api/auth` (`:194`) dan sebelum `authMiddleware` level route (`authRoutes.js:43-44`). Akibatnya `req.user` selalu `undefined` saat `csrfMiddleware.js:60-61,168-171` mengecek binding. Kondisi rotasi di `:121,126` memakai `>` sehingga dalam 1 menit pertama setiap `/me` membuat token baru, lalu setelah 1 menit token tidak pernah dirotasi selama 24 jam.

**Dampak:** Token CSRF menjadi shared secret per user, bukan per sesi; token user A bisa dipakai dengan sesi user B. Custom header + CORS masih menaikkan hambatan, tetapi defense-in-depth rusak. Pembuatan token berulang dapat membengkakkan Redis/memory.

**Perbaikan:** Jalankan CSRF setelah autentikasi (router-level) atau decode access token di middleware CSRF; gunakan `<` untuk window reuse; invalidasi token lama saat rotasi; tambahkan test dengan dua user.

---

### M-02 — Account enumeration

**Bukti:** Register mengembalikan “Email sudah terdaftar” (`PrismaAuthRepository.js:168`); login membedakan akun Google (`:257`); forgot-password generik tetapi timing-nya berbeda karena hanya akun yang ada yang membuat token dan mengirim email.

**Dampak:** Penyerang dapat memetakan email terdaftar dan penyedia autentikasi akun.

**Perbaikan:** Pesan generik, alur email asinkron, dan rate limit yang konsisten.

---

### M-03 — Registrasi tidak transaksional; tidak ada resend verifikasi/cleanup token

**Bukti:** User dibuat (`:173-184`), lalu token verifikasi dan email dikerjakan di luar transaksi (`:187-202`). Jika email gagal, user tetap ada tetapi tidak bisa verifikasi dan tidak ada endpoint resend (`authRoutes.js:22` hanya verify-email). Tidak ditemukan cron cleanup untuk refresh/verification token.

**Dampak:** User terkunci dalam status unverified, token menumpuk, dan database membengkak.

**Perbaikan:** Transaksi user+token, outbox/retry email, endpoint resend ber-rate-limit, cron hapus token kedaluwarsa.

---

### M-04 — Cache auth 5 menit: lag suspend dan projection `deletedAt` tidak konsisten

**Bukti:** `authMiddleware` memakai key `user:profile:{id}` selama 5 menit (`:76-96`), sedangkan `getMyProfile` memakai key yang sama (`UserQueryUseCases.js:36-50`) tetapi `PrismaUserRepository.findById` tidak mengambil `deletedAt` (`:48-64`).

**Dampak:** Jika cache diisi oleh `getMyProfile`, guard soft-delete di `authMiddleware:106-108` tidak melihat `deletedAt` sampai TTL habis. Perubahan status di luar jalur admin juga bisa terlambat hingga 5 menit.

**Perbaikan:** Satu projection auth kanonik yang selalu menyertakan `deletedAt,userStatus,isSuperAdmin`; pisahkan key cache profil vs auth; invalidasi pada event keamanan.

---

### M-05 — Hardening JWT dan password hashing

**Bukti:** `jwt.sign` 15 menit/7 hari (`:59-75`); `jwt.verify` tanpa `algorithms`, `issuer`, `audience` (`authMiddleware.js:71`); rantai refresh bisa diperpanjang tanpa batas; bcrypt cost 10 (`:171,670`).

**Dampak:** Tidak ada batas absolut sesi; token dapat terus diperpanjang. Cost bcrypt 10 berada di bawah rekomendasi saat ini untuk sistem baru.

**Perbaikan:** `algorithms:["HS256"]`, `iss/aud`, bcrypt 12, absolute session lifetime + idle timeout.

---

### M-06 — Tidak ada audit log peristiwa autentikasi

**Bukti:** `trafficLogger` hanya request log; tidak ada catatan login sukses/gagal, lockout, reset password, OAuth linking, atau token reuse. `errorHandler` justru menekan error auth yang expected.

**Dampak:** Insiden keamanan sulit dideteksi dan diinvestigasi.

**Perbaikan:** Tabel audit auth (event, userId/email hash, IP, UA, requestId, outcome), alert untuk reuse/lockout.

---

### M-07 — `verify-email` tanpa validator dan error internal bocor ke client

**Bukti:** Route `authRoutes.js:22` tidak memakai validator; `resetPassword`/`verifyEmail` melempar `error.message` mentah (`PrismaAuthRepository.js:686,714`).

**Dampak:** Input tidak tervalidasi dan detail internal/database dapat terlihat oleh client.

**Perbaikan:** Validasi token (wajib, panjang/format hex), pesan client generik, detail internal hanya di log.

---

### M-08 — Login CSRF karena `urlencoded` diterima dan login dikecualikan dari CSRF

**Bukti:** `app.js:161` mengaktifkan `express.urlencoded`, dan `csrfMiddleware.js:13-20` mengecualikan login/register/forgot/reset.

**Dampak:** Form HTML lintas situs bisa POST kredensial ke `/api/auth/login`; response men-set cookie sehingga korban masuk ke akun penyerang. Jika korban mengunggah dokumen, dokumen masuk ke akun penyerang.

**Perbaikan:** Hanya terima `application/json` untuk endpoint auth, cek `Origin`/`Referer`, atau sediakan pre-auth CSRF token.

---

### M-09 — CORS allowlist hard-coded dengan origin lama dan `credentials: true`

**Bukti:** `app.js:48-57` memuat `moodvis.my.id`, Vercel preview, dan localhost; `:74` mengaktifkan credentials.

**Dampak:** Jika domain tersebut tidak lagi dikendalikan proyek, ada risiko credentialed read (tergantung SameSite).

**Perbaikan:** Allowlist dari env per environment, hapus origin lama/localhost di production, validasi skema/host.

---

### M-10 — Lockout per email bisa dipakai untuk DoS akun

**Bukti:** `PrismaAuthRepository.js:216-233,250-270` mengunci berdasarkan email setelah 5 kegagalan; jika Redis down, lockout diam-diam nonaktif.

**Dampak:** Penyerang dapat mengunci akun korban dengan 5 password salah; brute force terdistribusi tetap mungkin.

**Perbaikan:** Progressive delay/CAPTCHA, key email+IP, notifikasi user, fallback counter lokal.

---

## 6. Temuan Rendah

| ID | Temuan | Bukti | Perbaikan |
|---|---|---|---|
| L-01 | `setInterval` tidak `.unref()`; Jest tidak exit | `csrfMiddleware.js:24-34` | Tambahkan `.unref()` atau hentikan interval saat shutdown |
| L-02 | Dead code dan pelanggaran layer | `_getRefreshTokenFromRedis`, `_isTokenRevoked`, `handleOAuthCallback` duplikat; `LogoutUser` mengimpor helper middleware | Hapus dead code; pindahkan cache invalidation ke layer yang sesuai |
| L-03 | Kredensial default di docker-compose | `docker-compose.yml:6-8,22-30` | Gunakan env/secret; jangan ekspos pgAdmin di production |
| L-04 | `.env.example` di-ignore dan berisi nilai nyata | `.gitignore:9`, `.env.example` | Track example dengan placeholder |
| L-05 | Fingerprint tidak konsisten dan tidak dipakai | `requestUtils.js:12-16` | Satukan helper IP; bandingkan fingerprint saat refresh bila diinginkan |
| L-06 | Swagger publik | `app.js:179-191` | Matikan di production atau lindungi dengan admin auth |
| L-07 | Default Prisma export vs `getPrisma()` | `prismaClient.js:15,26`; `socketHandler.js:1`; `trafficLogger.js:23` | Hapus default export atau terapkan extension sebelum export |
| L-08 | Tidak ada `Cache-Control: no-store` pada response token | `authController.js:51-56,76-81` | Tambahkan header no-store |

---

## 7. Kontrol Keamanan yang Sudah Baik

- Password di-hash bcrypt; dummy compare untuk mencegah user enumeration berbasis timing (`PrismaAuthRepository.js:239-270`).
- Token verifikasi memakai HMAC + pepper, single-use atomik (`updateMany` dengan `isUsed:false`), dan token lama diinvalidasi (`:23-26,556-574,592-599`).
- Refresh rotation + reuse detection + `replacedById` + grace period (`:330-350,442-507`).
- OAuth state 32 byte di cookie HttpOnly, divalidasi, plus `Cache-Control: no-store` dan `Referrer-Policy: no-referrer` (`authController.js:150-226`).
- Email Google dicek `email_verified` sebelum provisioning (`HandleGoogleCallback.js:56-58`).
- Cookie sesi HttpOnly + SameSite=Lax; access token 15 menit (`authCookieHelper.js`).
- Soft-delete dan status guard di `authMiddleware` (`:103-113`).
- Respons forgot-password generik (`PrismaAuthRepository.js:650`).
- CORS allowlist (dengan catatan M-09).
- Error handler terstruktur dan menekan error auth yang expected (`errorHandler.js:18-23`).
- Rate limit auth + refresh, serta lockout per email (dengan catatan H-05/M-10).
- Fail-fast untuk keberadaan secret (`PrismaAuthRepository.js:14-21`, `authMiddleware.js:10-12`).
- Logout me-revoke refresh token di database (`:509-521`).
- Tidak ada password yang dikembalikan di response.

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```bash
npx jest --coverage=false --runInBand --forceExit \
  __test__/unit/application/auth \
  __test__/unit/repository/PrismaAuthRepositoryEmail.test.js \
  __test__/unit/controllers/authMiddleware.softDelete.test.js
```

Hasil:

```text
Test Suites: 4 passed, 4 total
Tests:       22 passed, 22 total
Snapshots:   0 total
Time:        3.421 s
```

Suite yang lulus:

- `AuthUseCases.test.js`
- `EmailNormalization.test.js`
- `PrismaAuthRepositoryEmail.test.js`
- `authMiddleware.softDelete.test.js`

### 8.2 Catatan Open Handle

Tanpa `--forceExit`, Jest tidak exit karena open handle. Kandidat utama adalah `setInterval` di `csrfMiddleware.js:24-34` yang tidak `.unref()`. Jalankan `--detectOpenHandles` untuk memastikan.

### 8.3 Celah Test

- Tidak ada test untuk reset-password yang mencabut refresh token database.
- Tidak ada test konkurensi refresh rotation/race.
- Tidak ada test CSRF ordering dan binding antar-user.
- Tidak ada test OAuth pre-hijacking.
- Tidak ada test user suspended pada refresh dan socket.
- `AuthUseCases.test.js:21-25` mengembalikan mock `{ accessToken, refreshToken }`, sedangkan controller mengharapkan `session.access_token`; test bisa lulus meskipun kontrak controller rusak.
- `src/repository/**` tidak masuk `collectCoverageFrom` (`package.json:88-93`), padahal sebagian besar logika kritis ada di sana.

---

## 9. Audit Dependensi

Perintah:

```bash
npm audit --omit=dev
```

Ringkasan:

```text
vulnerabilities: critical 6, high 12, moderate 1, low 0, info 0, total 19
dependencies: prod 487, dev 888, optional 97, peer 99, total 1543
```

Catatan:

- `npm audit` adalah snapshot; hasil dapat berubah saat dependensi diperbarui.
- Audit ini hanya mencakup dependensi produksi (`--omit=dev`).
- `@signpdf/placeholder-plain` dan `@signpdf/signer-p12` tidak memiliki fix; risiko harus dikompensasi dengan isolasi worker dan validasi input.

---

## 10. Rencana Remediasi

### P0 — Hari Ini

1. Rotasi semua secret; hapus duplikasi `REFRESH_TOKEN_SECRET`; validasi entropi saat startup.
2. Revoke refresh token database saat reset password + tambahkan `tokenVersion`.
3. Terapkan kebijakan OAuth linking yang aman (blokir auto-link akun belum terverifikasi).
4. Perbaiki `setPrisma`/production boot; paksa cookie `Secure`.
5. Hentikan pengembalian token di body JSON untuk client web.

### P1 — 1–3 Hari

6. Klaim token lama secara atomik pada refresh rotation.
7. Tambahkan cek `userStatus`/`deletedAt` di refresh dan socket; putuskan socket saat suspend.
8. Perbaiki urutan CSRF + binding user + kondisi rotasi token.
9. Hash refresh token at rest; kurangi/hapus grace period.
10. Jadikan Redis best-effort; database commit lebih dulu.
11. Perbaiki resolusi IP/proxy trust; upgrade Express/`proxy-addr`.

### P2 — 1–2 Minggu

12. Audit log auth, cleanup cron, endpoint resend verifikasi, transaksi registrasi.
13. Hardening JWT (`algorithms/iss/aud`), bcrypt 12, absolute session lifetime.
14. Perbaiki projection cache auth (`deletedAt`).
15. Upgrade dependensi + kompensasi untuk `@signpdf`.
16. Tambahkan regression test untuk seluruh P0/P1.
17. Swagger, CORS, `.env.example`, dan higiene deployment.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Item verifikasi | Status |
|---|---|---|
| K-01 | Hanya satu `REFRESH_TOKEN_SECRET`; panjang ≥ 32; startup gagal jika lemah | [ ] |
| K-02 | Reset password mencabut semua refresh token DB; refresh lama gagal | [ ] |
| K-03 | Auto-link hanya untuk akun terverifikasi; password lama dihapus/di-reset | [ ] |
| K-04 | Production boot sukses; cookie `Secure`; tidak ada mode development | [ ] |
| K-05 | Semua kredensial dirotasi; private key di KMS/secret manager | [ ] |
| H-01 | Dua refresh paralel: hanya satu yang berhasil | [ ] |
| H-02 | Kolom token berisi hash; grace period 0–2 dtk | [ ] |
| H-03 | Kegagalan command Redis tidak menggagalkan login/refresh/reset | [ ] |
| H-04 | User suspended ditolak saat refresh dan socket diputus | [ ] |
| H-05 | Spoofing header IP tidak mengubah rate-limit key | [ ] |
| H-06 | Response login/refresh tidak mengandung token untuk web | [ ] |
| H-07 | `npm audit --omit=dev` tanpa critical/high yang dapat diperbaiki | [ ] |
| M-01 | CSRF berjalan setelah auth; binding user diuji | [ ] |
| M-04 | Cache auth selalu membawa `deletedAt`/`userStatus` | [ ] |
| M-06 | Audit log mencatat login, reset, lockout, OAuth link, reuse | [ ] |
| M-08 | Endpoint auth menolak `application/x-www-form-urlencoded` | [ ] |

---

## Status Remediasi Backend (Addendum 26 Oktober 2026)

Bagian ini adalah addendum. Temuan, bukti, dan checklist pada Bagian 3-11 tidak diubah dan tetap menjadi snapshot audit 25 Oktober 2026. Status di bawah adalah hasil pemeriksaan ulang terhadap working tree backend pada 26 Oktober 2026. Perbaikan frontend tidak dipakai untuk menutup temuan backend.

**Hasil singkat:** dari 30 temuan, 26 selesai, 3 sebagian (H-07, M-02, M-06), dan 1 terbuka (K-05). Checklist Bagian 11 sengaja tidak diubah; status ringkasnya: 26 temuan lulus, 3 temuan sebagian, dan K-05 belum lulus. Tidak ada temuan yang ditutup berdasarkan perubahan frontend.

### Status per temuan

| ID | Temuan | Status | Bukti / catatan verifikasi |
|---|---|---|---|
| K-01 | Refresh token secret efektif 10 karakter | Selesai | Tiga secret lokal (`ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET`, `VERIFICATION_TOKEN_PEPPER`) sudah dirotasi menjadi nilai acak 64 karakter yang berbeda; nilai tidak ditampilkan. `PrismaAuthRepository.js:30-65` memvalidasi keberadaan, spasi di awal/akhir, minimal 32 byte, minimal 16 karakter unik, dan memastikan ketiganya berbeda; validasi berjalan saat module load kecuali `NODE_ENV=test`. `AuthSecretValidation.test.js` (3 test) lulus. Batas: secret di environment deployment belum dirotasi. |
| K-02 | Reset password tidak mencabut refresh token DB | Selesai | `resetPassword` (`PrismaAuthRepository.js:917-945`) mengubah password dan memanggil `_revokeAllUserRefreshTokens` (`:267-272`) di dalam satu transaksi; `updateMany` menandai semua token aktif `isRevoked=true` dan `revokedAt`. Pencabutan Redis berjalan best-effort setelah commit (`:942`). Regression test reset password lulus. Batas: transaksi dengan PostgreSQL nyata belum diuji. |
| K-03 | OAuth pre-hijacking akun lokal belum terverifikasi | Selesai | `handleGoogleAuth` (`PrismaAuthRepository.js:1035-1098`) tidak menautkan akun lokal yang belum terverifikasi: password lokal dinonaktifkan, refresh token DB dan Redis dicabut, audit `LOGIN_GOOGLE` ditulis, lalu request ditolak. Untuk akun terverifikasi, linking menghapus password lokal, mencabut sesi lama, dan mencatat audit. Dua regression test lulus. Batas: alur OAuth Google nyata belum diuji. |
| K-04 | Production tidak bisa boot / berjalan sebagai development | Selesai | `prismaClient.js:5-19` selalu membuat singleton dengan `applySoftDeleteExtension`; `app.js:92-98` hanya memanggil `setPrisma()` bila ada instance Prisma yang diinjeksi. `authCookieHelper.js:26-34,43-51` mendukung override `COOKIE_SECURE`, menolak `COOKIE_SECURE=false` di production, dan memberi default `Secure` saat production atau `SameSite=None`. Probe: boot `NODE_ENV=production` OK, `cookie_secure=true`, `cookie_samesite=none`, singleton terpasang; probe `COOKIE_SECURE=false` ditolak. Batas: boot dengan database/Redis nyata belum diuji. |
| K-05 | Private key dan kredensial sensitif di disk | Terbuka | `signer_cert.p12.base64.txt` (7.090 byte) masih ada di disk; file di-ignore git tetapi tetap menjadi salinan private key. `.env.example` sudah memakai placeholder, tetapi rotasi kredensial production dan pemindahan key ke KMS/secret manager belum dilakukan. |
| H-01 | Race condition pada refresh rotation | Selesai | `_rotateRefreshToken` (`PrismaAuthRepository.js:644-688`) mengklaim token lama dengan `updateMany` berkondisi `id`, `isRevoked=false`, dan `expiresAt > now` di dalam transaksi. Hanya satu request bisa mendapat `count=1`; request lain menerima conflict. Dua regression test paralel lulus. Batas: race dengan PostgreSQL nyata belum diuji. |
| H-02 | Refresh token plaintext dan grace 10 detik | Selesai | Token disimpan sebagai HMAC-SHA256 (`refreshTokenHelper.js:12-21`; `PrismaAuthRepository.js:674`) dan lookup memakai hash (`:571-601`). Grace re-issue dihapus; token revoked tidak pernah diterbitkan ulang. Reuse dalam window 15 detik hanya ditolak; reuse setelahnya mencabut semua sesi (`:609-635`). User-Agent binding ditambahkan (`:592-598`). Regression test hash/rotasi dan User-Agent binding lulus. Batas: verifikasi at-rest di database nyata belum dilakukan. |
| H-03 | Kegagalan Redis menggagalkan sesi | Selesai | `_saveRefreshTokenToRedis` (`PrismaAuthRepository.js:198-221`), `_revokeRefreshTokenHash` (`:223-239`), dan `_revokeAllUserTokens` (`:245-265`) menangkap error dan mengembalikan `false`; rotasi memakai `Promise.allSettled` setelah commit DB (`:683-688`). Database menjadi source of truth. Batas: simulasi Redis timeout/down nyata belum dijalankan. |
| H-04 | User suspended masih bisa refresh dan socket tetap hidup | Selesai | Refresh menolak user `deletedAt` atau `userStatus` selain `ACTIVE`/`FREE` (`PrismaAuthRepository.js:571-590`). Handshake socket memilih `userStatus`/`deletedAt` dan menolak akun tidak aktif (`socketHandler.js:163-199`); socket bergabung ke room `user:<id>` (`:222-224`). `UpdateUser` mencabut sesi dan memutus socket (`UpdateUser.js:21-40`); `DeleteUser` melakukan soft delete dan memutus socket (`DeleteUser.js:22-25`), sedangkan refresh menolak `deletedAt`. Regression test suspend lulus. Batas: suspend end-to-end dengan socket nyata belum diuji. |
| H-05 | Bypass rate limit lewat header IP | Selesai | `getRealIpAddress` (`requestHelper.js:15-16`) hanya memakai `req.ip`/socket, bukan header klien. `trust proxy` default 0 dan hanya mengikuti `TRUST_PROXY_HOPS` (`app.js:120-127`); rate limit memakai helper itu (`rateLimitMiddleware.js:105,153`). Batas: jumlah hop proxy deployment harus diisi benar dan belum diuji dengan Cloudflare/proxy nyata. |
| H-06 | Token di body response login/refresh | Selesai | `authController.js:70-86` dan `:102-116` hanya mengirim `user`, `csrfToken`, dan metadata sesi; access/refresh token hanya lewat cookie HttpOnly. Semua route `/api/auth` memakai `noStore` (`app.js:201`). |
| H-07 | 19 kerentanan dependensi produksi | Sebagian | `npm audit --omit=dev` turun dari 19 (6 critical, 12 high, 1 moderate) menjadi 5 high, 0 critical, 0 moderate pada 470 dependensi produksi. Upgrade: express 5.3.0, express-rate-limit 8.5.2, axios 1.20.0, multer 2.5.0, pdfjs-dist 4.10.38, `@signpdf/*` 3.4.0, sharp 0.35.5, override pdfkit 0.20.2. Sisa 5 high: `prisma`, `@prisma/config`, `deepmerge-ts` (butuh Prisma 7 major), `@signpdf/signer-p12` dan `node-forge` (belum ada fix upstream). Smoke test signing dan sharp lulus. |
| M-01 | CSRF binding tidak berjalan; rotasi terbalik | Selesai | `csrfMiddleware.js:77-93` mengambil `userId` dari access token; `:236-239` membandingkan `userId`. Token baru hanya dibuat setelah 60 detik, dan token lama diinvalidasi saat rotasi (`:169-204`). `requireTrustedOrigin` menolak origin asing pada route auth (`:211-218`). Test `csrfRotation` lulus. Batas: rotasi multi-instance dengan Redis nyata belum diuji. |
| M-02 | Account enumeration | Sebagian | `registerUser` (`PrismaAuthRepository.js:281-286`) mengembalikan hasil generik dan tetap menjalankan bcrypt; login memakai pesan generik dan dummy bcrypt untuk user tidak ada/OAuth (`:408-431`). Forgot/reset/resend memakai pesan generik. Sisa: `verifyEmail` mengembalikan pesan berbeda untuk email yang sudah terverifikasi (`:962-963`), dan jalur kirim email hanya aktif untuk akun yang ada sehingga timing/efek samping masih bisa membedakan akun. Belum diuji sebagai oracle waktu. |
| M-03 | Registrasi tidak transaksional; tidak ada resend/cleanup token | Selesai | `registerUser` membuat user dan verification token dalam satu transaksi (`PrismaAuthRepository.js:290-312`); verify-email dan resend memakai validator; route resend ditambahkan (`authRoutes.js:29-35`); cron membersihkan verification/refresh token setiap 6 jam (`cron/index.js:69-90`; `cleanupExpiredAuthTokens.js:20-37`). Test transaksi token lulus. Batas: cron dengan database nyata belum dijalankan. |
| M-04 | Cache auth 5 menit; proyeksi `deletedAt` | Selesai | Cache auth memakai TTL 60 detik (`authMiddleware.js:36`) dan proyeksi memuat `userStatus`/`deletedAt` (`:107-128`); `PrismaUserRepository.findById` juga memilih `deletedAt` (`:48-67`). Admin update/delete menginvalidasi cache (`UpdateUser.js:30-33`; `DeleteUser.js:17-20`). Test soft-delete lulus. Batas: lag cache multi-instance belum diuji. |
| M-05 | Hardening JWT dan password hashing | Selesai | JWT memakai `algorithms: ["HS256"]`, issuer, dan audience (`authJwt.js:8-19`; `authMiddleware.js:77`; `PrismaAuthRepository.js:557`). Access token memeriksa batas absolut dan idle (`authMiddleware.js:82-96`); refresh memeriksa keduanya (`PrismaAuthRepository.js:520-527`). bcrypt cost 12 (`:78`). Test refresh tanpa issuer/audience ditolak. |
| M-06 | Tidak ada audit log peristiwa autentikasi | Sebagian | Audit auth mencatat login sukses/gagal, lockout, akun terhapus, reuse token, Google link/login, logout, reset, verifikasi, dan registrasi (`PrismaAuthRepository.js:138-149,357-447,621-625,1054-1097`; `authController.js:20-30,42-47,72,135,162-167,177-182`). Sisa: resend verifikasi dan kegagalan callback OAuth belum dicatat; kegagalan tulis audit hanya `console.warn` sehingga tidak menjamin event tersimpan. |
| M-07 | `verify-email` tanpa validator; error internal bocor | Selesai | `verifyEmail` dan `resetPassword` memakai validator token 64 hex (`authValidator.js:35-54`; `authRoutes.js:25-27`); error internal disanitasi menjadi pesan generik (`PrismaAuthRepository.js:946-950,972-976`). |
| M-08 | Login CSRF karena `urlencoded` diterima | Selesai | `express.urlencoded` dihapus; `app.js:161` hanya memasang `express.json`. Route auth memakai `requireTrustedOrigin` (`authRoutes.js:13`) dan CSRF publik tetap dibatasi ke path yang diperlukan. |
| M-09 | CORS allowlist hard-coded | Selesai | `CORS_ALLOWED_ORIGINS`/`FRONTEND_URL`/`CLIENT_URL` dibaca dari env (`corsOrigins.js:1-25`); origin development hanya aktif non-production; `credentials: true` dipakai bersama allowlist (`app.js:52-77`); `trust proxy` dapat dikonfigurasi (`:120-127`). |
| M-10 | Lockout per email bisa dipakai untuk DoS | Selesai | Lockout memakai key email+IP (`PrismaAuthRepository.js:345-365`), dengan counter lokal saat Redis tidak tersedia (`:350-366,420,441`). Penyerang dari IP lain tidak bisa mengunci akun korban. Batas: lockout terdistribusi dengan Redis nyata belum diuji. |
| L-01 | `setInterval` tidak `.unref()` | Selesai | Interval CSRF memakai `unref` (`csrfMiddleware.js:29-40`); seluruh timer cron memakai `unrefTimer` (`cron/index.js:9-12`). |
| L-02 | Dead code dan pelanggaran layer | Selesai | `_getRefreshTokenFromRedis`/`_isTokenRevoked` dan duplikasi `handleOAuthCallback` sudah tidak ada di `src`; `LogoutUser.js:1-8` hanya memanggil repository. |
| L-03 | Kredensial default di docker-compose | Selesai | `docker-compose.yml` memakai `POSTGRES_PASSWORD`, `PGADMIN_DEFAULT_EMAIL`, dan `PGADMIN_DEFAULT_PASSWORD` dari env wajib; tidak ada nilai default. |
| L-04 | `.env.example` di-ignore dan berisi nilai nyata | Selesai | `.env.example` tidak lagi di-ignore (`.gitignore` hanya mengabaikan `.env`) dan seluruh nilai sensitif memakai placeholder. Tidak ada nilai secret nyata di file itu. |
| L-05 | Fingerprint tidak konsisten dan tidak dipakai | Selesai | `getFingerprint` memakai `getRealIpAddress` dan User-Agent (`requestUtils.js:9-13`); refresh membandingkan User-Agent dan mencabut semua sesi bila berbeda (`PrismaAuthRepository.js:592-598`). |
| L-06 | Swagger publik | Selesai | Swagger hanya dipasang bila non-production atau `ENABLE_SWAGGER=true` (`app.js:181-198`). |
| L-07 | Default Prisma export vs `getPrisma()` | Selesai | `prismaClient.js:21-30` hanya mengekspor `getPrisma`/`setPrisma`; `socketHandler.js`, `trafficLogger.js`, dan `authMiddleware.js` memakai `getPrisma`. Tidak ada default export Prisma. |
| L-08 | Tidak ada `Cache-Control: no-store` pada response token | Selesai | Semua route `/api/auth` memakai `noStore` (`app.js:201`; `noStoreMiddleware.js:5-9`); callback OAuth juga menetapkan `Cache-Control: no-store` (`authController.js:257-292`). |

### Catatan untuk status sebagian dan terbuka

- **H-07:** audit produksi turun ke 5 high tanpa critical/moderate. Tiga entri (`prisma`, `@prisma/config`, `deepmerge-ts`) hanya dapat ditutup dengan upgrade major ke Prisma 7.10.1; dua entri (`@signpdf/signer-p12`, `node-forge`) belum memiliki versi perbaikan upstream. `npm audit fix --omit=dev` tidak dipakai karena dry-run mencoba memangkas devDependencies. Karena itu temuan ini belum bisa ditutup meskipun tidak ada lagi temuan critical atau moderate.
- **M-02:** register dan login sudah tidak membedakan email terdaftar melalui response. Sisa risiko adalah timing dan efek samping pengiriman email pada forgot-password/resend-verification, serta pesan `verifyEmail` untuk akun yang sudah terverifikasi. Risiko ini belum diukur dengan uji waktu.
- **M-06:** event utama sudah dicatat, tetapi resend verifikasi, kegagalan callback OAuth, dan kegagalan penulisan audit belum tercakup. Penulisan audit bersifat best-effort sehingga kegagalan database audit tidak menggagalkan autentikasi.
- **K-05:** private key masih berupa file `signer_cert.p12.base64.txt` di disk (7.090 byte). File tersebut di-ignore git, tetapi belum dipindahkan ke KMS/secret manager. Kredensial production juga belum dirotasi; `.env.example` sudah bersih dari nilai nyata, tetapi itu tidak menggantikan rotasi di environment deployment.

### Catatan penyelesaian K-01 dan K-04

- **K-01:** Rotasi dilakukan pada `.env` lokal, bukan pada secret production. File tersebut sekarang hanya memiliki satu definisi `REFRESH_TOKEN_SECRET`; ketiga secret berukuran 64 karakter dan saling berbeda. Nilai tidak dicatat di dokumen ini. Validasi startup di `PrismaAuthRepository.js` menolak secret yang kosong, memiliki spasi di tepi, kurang dari 32 byte, kurang dari 16 karakter unik, atau dipakai ulang oleh variabel lain. Regression test `__test__/unit/repository/AuthSecretValidation.test.js` mencakup kasus valid, terlalu pendek, dan duplikat. Tindakan deployment yang masih wajib: rotasi ketiga secret di secret manager production sebelum deploy; token lama akan gagal verifikasi signature, dan pembersihan refresh token lama menjadi bagian K-02.
- **K-04:** Singleton Prisma sekarang selalu dibuat melalui `applySoftDeleteExtension`, termasuk jalur production. `createApp` memakai singleton tersebut tanpa memanggil `setPrisma()`; setter hanya dipakai bila ada instance yang diinjeksi, sehingga guard production tidak lagi menggagalkan boot. Cookie sesi memakai `Secure` secara default di production, dan `COOKIE_SECURE=false` menggagalkan startup di production. Probe tingkat modul menunjukkan boot production berhasil, cookie `Secure` aktif dengan `SameSite=None`, dan singleton terpasang. Probe tersebut tidak membuka koneksi database/Redis nyata; boot deployment sesungguhnya masih perlu diuji.

### Verifikasi yang dijalankan

- Pemeriksaan statis alur route -> controller -> use case -> repository -> middleware pada working tree backend.
- Uji auth terarah: 10 suite / 55 test lulus. Cakupan: `AuthUseCases`, `EmailNormalization`, `PrismaAuthRepositoryEmail`, `PrismaAuthRepositorySecurity` (9 test), `PrismaAdminRepository`, `PrismaUserRepository`, `AuthSecretValidation`, `csrfRotation`, `authMiddleware.softDelete`, dan `emailHelper`.
- Seluruh suite: 41/56 suite lulus; 15 suite gagal di modul dokumen, paket, dan grup (36 dari 610 test gagal, 574 lulus). Kegagalan tersebut sama dengan baseline sebelum remediasi dan tidak melibatkan auth; suite auth terarah tetap lulus.
- ESLint bersih pada `src` serta berkas dan direktori test yang diubah untuk remediasi auth.
- Uji manual CSRF binding: token milik user A diterima untuk sesi A dan ditolak untuk sesi B; rotasi tidak lagi membuat token baru pada 60 detik pertama.
- Probe validasi secret: secret pendek/lemah ditolak saat module load; tiga secret kuat dan berbeda diterima.
- Probe production boot: `NODE_ENV=production` boot tingkat modul berhasil, `cookie_secure=true`, `cookie_samesite=none`, dan singleton Prisma terpasang. Probe `COOKIE_SECURE=false` ditolak dengan error yang diharapkan.
- Smoke test signing `@signpdf` 3.4.0 + override pdfkit 0.20.2: PDF hasil tanda tangan 67.816 byte, mengandung `/ByteRange`, dan dapat dibaca pdfjs-dist 4.10.38.
- Smoke test sharp 0.35.5: gambar uji 15.274 byte menjadi 426 byte, output PNG 800x400.
- `npm audit --omit=dev`: 5 high, 0 critical, 0 moderate, total 5 dari 470 dependensi produksi.

### Item yang masih memerlukan uji runtime

| Area | Uji yang belum dilakukan | Temuan terkait |
|---|---|---|
| Refresh concurrency | Dua refresh paralel dengan PostgreSQL nyata; pastikan hanya satu yang berhasil | H-01 |
| Penyimpanan token | Verifikasi hash at-rest dan pencabutan token di database nyata | H-02, K-02 |
| Redis failure | Login/refresh/reset saat Redis timeout atau down | H-03 |
| Suspensi user | Suspend user, lalu coba refresh dan pastikan socket yang sudah terhubung diputus | H-04 |
| Proxy/IP | Spoofing header dari origin langsung dan dari Cloudflare/proxy nyata | H-05 |
| OAuth | Skenario pre-hijacking dengan akun lokal belum terverifikasi | K-03 |
| Production boot | Boot dengan `NODE_ENV=production` dan layanan nyata | K-04 |
| Cookie browser | Login/refresh lintas domain, atribut `Secure`/`SameSite`, dan tidak adanya token di body | H-06, M-05 |
| CSRF multi-instance | Rotasi dan binding token dengan Redis serta lebih dari satu instance | M-01 |
| Account enumeration | Uji waktu dan efek samping email pada forgot/resend/verify | M-02 |
| Audit log | Pastikan event auth benar-benar tersimpan saat audit database gagal atau OAuth gagal | M-06 |
| Dependensi | Regression test signing worker setelah upgrade paket | H-07 |
| Secret manager | Rotasi kredensial production dan pemindahan private key ke KMS/secret manager | K-01, K-05 |

### Batas verifikasi

- Tidak ada akses ke database, Redis, Google OAuth, staging, atau production. Uji cookie, OAuth, race condition, suspensi, dan kegagalan Redis karena itu belum dilakukan secara runtime.
- Nomor baris mengacu pada working tree 26 Oktober 2026 dan dapat bergeser setelah perubahan berikutnya.
- Status ini hanya untuk backend. Status frontend tetap berada di `Audit-Authentication-Frontend.md` dan tidak dipakai untuk menutup temuan backend.
- Nilai secret tidak ditampilkan di dokumen ini. K-01 sudah diperbaiki di kode dan `.env` lokal, tetapi rotasi secret di environment deployment tetap wajib. K-04 lulus probe boot tingkat modul, tetapi boot dengan layanan nyata belum diuji. K-05 tetap terbuka karena private key masih di disk dan kredensial production belum dirotasi.
- Full suite belum hijau karena 15 suite lama di modul dokumen, paket, dan grup; tidak ada kegagalan baru pada suite auth.

---

## 12. Batasan Audit

- Ini **bukan penetration test**. Temuan berbasis review statis, unit test yang ada, dan `npm audit`; race condition dan cache perlu direproduksi di staging.
- Tidak memeriksa data database, konfigurasi cloud/Cloudflare, pipeline CI/CD, atau frontend.
- Tidak melakukan pengujian beban (load test) atau fuzzing.
- Nomor baris mengacu pada working tree saat audit dan dapat bergeser setelah perubahan kode.
- Prioritas dapat berubah setelah mempertimbangkan konteks bisnis dan paparan deployment yang sebenarnya.

---

## Lampiran A — Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/authRoutes.js` | Definisi endpoint auth dan urutan middleware |
| `src/controllers/authController.js` | Login, refresh, logout, reset, verify, OAuth, `/me` |
| `src/application/auth/AuthUseCases.js` | Facade use case |
| `src/application/auth/commands/*.js` | Command register/login/refresh/logout/reset/OAuth/verify |
| `src/repository/prisma/PrismaAuthRepository.js` | Logika inti token, password, OAuth, lockout |
| `src/middleware/authMiddleware.js` | Verifikasi JWT, cache user, guard status/soft-delete |
| `src/middleware/csrfMiddleware.js` | Token CSRF dan validasi |
| `src/middleware/rateLimitMiddleware.js` | Rate limit auth/refresh |
| `src/utils/authCookieHelper.js` | Opsi dan pemasangan cookie sesi |
| `src/utils/requestHelper.js` | Ekstraksi IP untuk rate limit |
| `src/infrastructure/auth/GoogleOAuthService.js` | OAuth Google |
| `src/infrastructure/email/EmailService.js` | Pengiriman email verifikasi/reset |
| `src/config/prismaClient.js` | Singleton Prisma dan `setPrisma` |
| `src/app.js` | Urutan middleware, CORS, Swagger, route |
| `src/server.js` | Entry point, Socket.IO, cron, graceful shutdown |
| `src/socket/socketHandler.js` | Autentikasi Socket.IO |
| `prisma/schema.prisma` | Model User, RefreshToken, VerificationToken |
| `.env`, `.env.example` | Konfigurasi dan kredensial |
| `docker-compose.yml` | Layanan development |
