# Audit Keamanan Autentikasi Frontend (WeSign Frontend)

| Field | Nilai |
|---|---|
| Proyek | WeSign Frontend v2 |
| Tahap | 10 - Autentikasi Frontend (pelengkap Tahap 1) |
| Tanggal audit | 26 Oktober 2026 |
| Status | Selesai - remediasi diterapkan; verifikasi statis dan build lulus; uji runtime produksi tertunda |
| Metode | Pembacaan kode, pemetaan alur token, penelusuran route guard, analisis storage dan refresh, analisis header keamanan, pembacaan test yang ada, `npm audit --omit=dev`, dan `npm ls` |
| Cakupan | 15 file `src/features/auth`, `services/api.js`, `services/apiUpload.js`, `context/UserContext.jsx`, `components/Auth/ProtectedRoute.jsx`, `components/Auth/GuestRoute.jsx`, `App.jsx`, `utils/sanitize.js`, `config/env.js`, `config/timeouts.js`, `index.html`, `vercel.json`, dan `tests/auth.spec.js` |
| Di luar cakupan | Perubahan source code, audit ulang backend, akses produksi, uji penetrasi dinamis, uji beban, pengujian database, audit hukum PP 71/2019 dan UU PDP |
| Dokumen terkait | `Audit-Authentication.md` (backend), `Audit-UserProfile.md`, `pending-audit.md` |

> Laporan ini melengkapi `Audit-Authentication.md`, yang secara eksplisit mengecualikan frontend pada baris 11. Temuan frontend tidak dihitung ulang sebagai temuan backend. Sebaliknya, laporan ini merujuk temuan backend yang menjadi akar atau pasangan dari masalah di sisi klien.

> **Catatan remediasi (26 Oktober 2026):** Bagian 1 sampai 8 sengaja dipertahankan sebagai snapshot audit awal. Perbaikan yang sudah diterapkan, bukti verifikasi, dan item yang masih membutuhkan uji runtime dirangkum di Bagian 9. Status di Ringkasan Eksekutif dan peta alur lama tidak lagi menggambarkan kode saat ini.

## 1. Ringkasan Eksekutif

Frontend autentikasi WeSign sudah memiliki banyak kontrol dasar yang baik: validasi email dan kekuatan password di sisi klien, sanitasi input, pesan forgot-password yang generik, cooldown 60 detik, peringatan Caps Lock, route guard, idle timer, timeout request, header CSRF, dan pemetaan error yang ramah pengguna. Tidak ditemukan penggunaan `dangerouslySetInnerHTML`, `innerHTML`, `eval`, atau `document.write` di seluruh `src`, sehingga risiko XSS langsung dari rendering React relatif kecil.

Masalah utamanya bukan pada satu form, tetapi pada arsitektur sesi. Frontend menyimpan access token dan refresh token di `localStorage`, lalu mengirim access token sebagai `Authorization: Bearer` dan refresh token di body JSON. Backend sudah menyediakan cookie HttpOnly `wesign_access` dan `wesign_refresh`, tetapi frontend tidak pernah memakainya. Akibatnya seluruh manfaat cookie HttpOnly hilang, dan refresh token berumur 7 hari menjadi sasaran yang dapat dicuri oleh script apa pun yang berjalan di origin yang sama.

Audit ini menemukan **16 temuan**: **0 kritis, 4 tinggi, 7 sedang, dan 5 rendah**. Tidak ada temuan kritis karena belum ada bukti eksekusi XSS di aplikasi ini. Namun **FE-H-01** adalah prasyarat yang mengubah dampak XSS biasa menjadi pengambilalihan akun penuh dan persisten. Jika suatu saat ditemukan XSS, kombinasi FE-H-01 dan FE-M-01 akan menaikkan dampaknya menjadi kritis.

Tiga prioritas tertinggi:

1. **FE-H-01 - Token sesi di `localStorage` dan Bearer.** Access token 15 menit dan refresh token 7 hari dapat dibaca JavaScript. Cookie HttpOnly yang sudah tersedia di backend tidak dipakai.
2. **FE-H-02 - Jalur cookie dan OAuth tidak berfungsi lintas origin.** OAuth callback hanya menetapkan cookie, sedangkan frontend hanya mengenali token di `localStorage`. Google SSO tidak memiliki tombol di frontend dan, jika ditambahkan tanpa perbaikan, akan berakhir kembali di `/login`.
3. **FE-H-03 - Forced logout meninggalkan `UserContext` basi.** Setelah refresh gagal, frontend berpindah ke `/login`, tetapi `GuestRoute` masih melihat `user` lama dan mengirim balik ke `/dashboard`, sehingga terjadi loop sampai halaman di-reload manual.

**Status kesiapan:** belum siap produksi. FE-H-01, FE-H-02, dan FE-H-03 harus diperbaiki sebelum modul autentikasi frontend dianggap aman dan stabil. FE-H-04 dan FE-M-03 harus masuk sprint yang sama karena memperbesar dampak kegagalan jaringan menjadi sesi yang macet.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 0 | - |
| Tinggi | 4 | FE-H-01 s.d. FE-H-04 |
| Sedang | 7 | FE-M-01 s.d. FE-M-07 |
| Rendah | 5 | FE-L-01 s.d. FE-L-05 |
| **Total temuan** | **16** | |

Catatan: temuan dependensi frontend pada FE-M-07 tidak digabung dengan **H-07** pada `Audit-Authentication.md`, karena H-07 adalah snapshot dependensi backend. Keduanya memiliki akar yang sama, yaitu higiene rantai pasok, tetapi paket dan dampaknya berbeda.

### Temuan Prioritas

| Prioritas | ID | Ringkasan | Dampak utama |
|---|---|---|---|
| P0 | FE-H-01 | Token akses dan refresh disimpan di `localStorage`, dikirim sebagai Bearer | XSS atau ekstensi berbahaya dapat mencuri sesi 7 hari dan mengambil alih akun |
| P0 | FE-H-03 | Forced logout tidak membersihkan state React | Loop `/login` ke `/dashboard`; login tidak dapat diakses tanpa reload |
| P1 | FE-H-02 | Cookie HttpOnly dan OAuth tidak dikenali frontend; cookie Lax tidak terkirim lintas situs | Google SSO tidak berfungsi; migrasi ke cookie aman terhambat |
| P1 | FE-H-04 | Refresh queue tidak pernah di-reject dan tidak memiliki timeout | Semua request dapat menggantung; UI macet setelah kegagalan jaringan |
| P1 | FE-M-01 | Tidak ada CSP, frame-ancestors, atau security header lain | Clickjacking dan amplifikasi dampak XSS |
| P1 | FE-M-03 | Logout gagal di server tetap menghapus sesi lokal | Refresh token tetap valid di server meskipun pengguna merasa sudah logout |
| P2 | FE-M-02 | Batas sesi 10 jam dan idle 1 jam hanya di klien | Kontrol sesi dapat dimanipulasi dan tidak ditegakkan server |
| P2 | FE-M-04 | Refresh tidak terkoordinasi antar-tab | Race rotasi refresh token dan logout massal |
| P2 | FE-M-05 | Verifikasi email 401 memicu auto-logout | Link verifikasi kedaluwarsa menampilkan error sesi dan menghapus sesi |
| P2 | FE-M-06 | Token reset dan verifikasi berada di query string | Token masuk history, log, dan referrer; reset token berlaku 15 menit, verify token 24 jam |
| P2 | FE-M-07 | 5 kerentanan dependensi produksi | Open redirect, DoS, dan risiko rantai pasok; sebagian advisory tidak berlaku untuk SPA |
| P3 | FE-L-01 s.d. FE-L-05 | Enumerasi akun, `rememberMe` tanpa efek, test rapuh, encoding token, logging | Regresi dan kebocoran informasi kecil |

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Pembacaan statis menyeluruh:** seluruh 15 file `src/features/auth` dibaca, termasuk komponen, hook, halaman, dan service. File infrastruktur auth bersama juga dibaca karena menentukan perilaku token: `api.js`, `apiUpload.js`, `UserContext.jsx`, `ProtectedRoute.jsx`, `GuestRoute.jsx`, `App.jsx`, dan `sanitize.js`.
- **Pemetaan alur token:** login, penyimpanan, attachment header, refresh, rotasi, logout, dan bootstrap aplikasi dipetakan dari frontend ke kontrak backend. Fokus pada perbedaan antara jalur Bearer dan jalur cookie.
- **Pemetaan route guard:** `ProtectedRoute`, `GuestRoute`, dan handler `wesign:auth-expired` dibaca bersama untuk menguji konsistensi state setelah sesi berakhir.
- **Analisis OAuth:** route backend `GET /auth/google` dan callback dibandingkan dengan kemampuan frontend mengenali sesi cookie. Tidak ditemukan tombol atau pemanggilan OAuth di frontend.
- **Analisis header dan deployment:** `index.html` dan `vercel.json` diperiksa untuk CSP, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, dan HSTS.
- **Analisis test:** `tests/auth.spec.js` dan `playwright.config.js` dibaca. Test tidak dijalankan karena membutuhkan backend lokal dan kredensial; validitas selector diperiksa secara statis.
- **Audit dependensi:** `npm audit --omit=dev --json` dan `npm ls react-router-dom react-router --depth=1` dijalankan pada 26 Oktober 2026.
- **Pemeriksaan XSS statis:** pencarian `dangerouslySetInnerHTML`, `innerHTML`, `eval(`, `new Function`, dan `document.write` dilakukan di seluruh `src`.

Semua path di laporan ini relatif terhadap root workspace `Proyek 3 Final`. Path backend diawali `Backend-DigiSign/`, path frontend diawali `WeSign_Frontend-version2/`.

### 2.2 Perintah yang Dijalankan

```text
cd WeSign_Frontend-version2
npm audit --omit=dev --json
npm ls react-router-dom react-router --depth=1
```

Pemeriksaan statis tambahan dijalankan dengan `Select-String` (PowerShell) pada `src`, `index.html`, dan `vercel.json` untuk pola XSS (`dangerouslySetInnerHTML`, `innerHTML`, `eval(`, `new Function`, `document.write`), header keamanan (`Content-Security-Policy`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`), key token (`wesign_token`, `wesign_refresh_token`, `wesign_csrf_token`, `wesign_login_at`), dan API sinkronisasi lintas tab (`BroadcastChannel`, `navigator.locks`, listener `storage`).

### 2.3 Hasil Audit Dependensi

`npm audit --omit=dev` melaporkan **5 kerentanan produksi**: **4 tinggi** dan **1 sedang**, dari 85 dependensi produksi. Exit code adalah 1 karena ada kerentanan.

| Paket | Versi terpasang | Severitas | Sumber | Relevansi untuk SPA |
|---|---|---|---|---|
| `react-router-dom` | 7.13.2 | Tinggi | Langsung; bergantung pada `react-router` | Sebagian advisory menyasar RSC/SSR; advisory open redirect dan CSRF perlu diuji |
| `react-router` | 7.13.2 | Tinggi | Turunan `react-router-dom` | Sebagian advisory menyasar RSC/SSR; open redirect relevan untuk navigasi |
| `ws` | 8.18.3 | Tinggi | Turunan `engine.io-client` | Browser memakai WebSocket native; dampak langsung rendah |
| `socket.io-parser` | 4.2.6 | Tinggi | Turunan `socket.io-client` | Parser klien dapat terkena paket malformed dari server |
| `engine.io-client` | 6.6.4 | Sedang | Turunan `socket.io-client` | Browser memakai WebSocket native; jalur `ws` lebih relevan di Node |

Advisory utama pada `react-router` 7.13.2:

- `GHSA-49rj-9fvp-4h2h` - arbitrary constructor invocation pada turbo-stream deserialization, CVSS 8.1. Fitur RSC tidak dipakai oleh aplikasi ini, sehingga dampak langsungnya rendah.
- `GHSA-qwww-vcr4-c8h2` - RSC Mode CSRF bypass yang memungkinkan eksekusi action sebelum response 400. Membutuhkan RSC; tidak berlaku untuk SPA ini, tetapi menetapkan batas upgrade minimal 7.18.2.
- `GHSA-8x6r-g9mw-2r78`, `GHSA-rxv8-25v2-qmq8`, dan `GHSA-chx6-hx7r-mcp5` - DoS pada manifest, single-fetch, dan route matching. Sebagian besar menyasar SSR/data router.
- `GHSA-84g9-w2xq-vcv6` - CSRF pada PUT/PATCH/DELETE document request. Aplikasi memakai `BrowserRouter` dan `Routes`, bukan data router, sehingga belum terbukti berlaku.
- `GHSA-wrjc-x8rr-h8h6` dan `GHSA-2j2x-hqr9-3h42` - open redirect melalui backslash dan path `//`. Ini perlu diuji karena `useLogin` memanggil `navigate(fromPath)` dengan path yang berasal dari `location.state` (`WeSign_Frontend-version2/src/features/auth/hooks/useLogin.js:55-58`, `:100`).
- `GHSA-h8fp-f39c-q6mh` dan `GHSA-337j-9hxr-rhxg` - XSS/constructor injection pada RSC/SSR. Tidak berlaku untuk SPA murni.

Kesimpulan: seluruh temuan dependensi dapat diperbaiki dengan upgrade. Meskipun beberapa advisory tidak berlaku untuk SPA, `react-router` 7.13.2 berada di rentang rentan dan biaya upgrade lebih rendah daripada biaya analisis applicability per rilis.

### 2.3.1 Status Dependensi Setelah Remediasi

Snapshot di atas adalah kondisi saat audit. Per 26 Oktober 2026, dependensi sudah diperbarui dan diverifikasi ulang:

| Paket | Versi sekarang | Mekanisme | Status |
|---|---|---|---|
| `react-router-dom` | 7.18.2 | Upgrade langsung | Rentan sebelumnya tertutup |
| `react-router` | 7.18.2 | Turunan `react-router-dom` | Rentan sebelumnya tertutup |
| `ws` | 8.22.0 | `overrides` npm pada `engine.io-client` | Rentan sebelumnya tertutup |
| `socket.io-parser` | 4.2.7 | `overrides` npm pada `socket.io-client` | Rentan sebelumnya tertutup |
| `engine.io-client` | 6.6.4 | Tidak berubah | Tidak lagi terpapar `ws` rentan |

Hasil `npm audit --omit=dev` setelah perbaikan: **0 kerentanan** pada **85 dependensi produksi**. `npm install` masih melaporkan **11 kerentanan dev-only** (1 low, 2 moderate, 8 high) yang tidak masuk bundle produksi; ini terpisah dari FE-M-07.

`npm audit fix` tidak dipakai karena gagal dengan `Cannot read properties of null (reading 'edgesOut')`. Pin `overrides` di `package.json` adalah mekanisme yang dipertahankan sampai `socket.io-client` merilis dependensi yang sudah patched.

Referensi: `WeSign_Frontend-version2/package.json`, `WeSign_Frontend-version2/package-lock.json`.

### 2.4 Peta Alur Sesi Saat Audit (Sebelum Remediasi)

Alur yang benar-benar dipakai frontend:

```text
POST /auth/login
  -> response body berisi token dan refresh_token
  -> localStorage: wesign_token, wesign_refresh_token, wesign_login_at
  -> setiap request: Authorization: Bearer <access token>
  -> request 401: POST /auth/refresh-token body { refresh_token }
  -> response body berisi pasangan token baru
  -> localStorage diperbarui, request diulang
```

Alur cookie yang sudah disiapkan backend tetapi belum dipakai frontend:

```text
POST /auth/login
  -> Set-Cookie: wesign_access (HttpOnly, 15 menit)
  -> Set-Cookie: wesign_refresh (HttpOnly, 7 hari)
  -> browser menyimpan cookie
  -> request dengan credentials: include
  -> authMiddleware membaca cookie wesign_access
  -> refresh: POST /auth/refresh-token tanpa body, cookie refresh dikirim
     (backend masih menerima body `refresh_token` untuk kompatibilitas klien
     lama, tetapi frontend tidak pernah mengirim atau menyimpannya)
```

`authMiddleware` memprioritaskan cookie di atas Bearer (`Backend-DigiSign/src/middleware/authMiddleware.js:53-63`). Karena frontend tidak mengirim cookie, fallback Bearer selalu yang dipakai. Ini penting untuk memahami FE-H-01 dan FE-H-02.

### 2.4.1 Alur Sesi Setelah Remediasi

```text
POST /auth/login { email, password, rememberMe }
  -> Set-Cookie: wesign_access  (HttpOnly, Secure di production, 15 menit)
  -> Set-Cookie: wesign_refresh (HttpOnly, Secure di production; cookie sesi
     bila rememberMe=false, atau persisten maksimal 10 jam bila true)
  -> body: user, csrfToken, metadata sesi (tanpa access/refresh token)
  -> request: credentials: "include"; mutasi juga mengirim X-CSRF-Token
  -> 401: POST /auth/refresh-token tanpa body, single-flight per tab dan
     dikoordinasikan antar-tab (Web Locks/BroadcastChannel)
  -> rotasi refresh + access; batas absolut 10 jam dan idle 1 jam dicek server
  -> bootstrap/reload: GET /auth/me
  -> logout: POST /auth/logout + CSRF; refresh dicabut, cookie dibersihkan
```

Catatan implementasi:

- Access token dan refresh token tidak pernah masuk `localStorage`; `sessionManager` hanya menyimpan CSRF token dan metadata sesi di memori.
- `rememberMe` tidak memperpanjang sesi melewati batas absolut 10 jam. Nilainya hanya menentukan apakah refresh cookie bertahan setelah browser ditutup.
- `authMiddleware` menolak access token yang usianya melewati batas absolut, sehingga token 15 menit terakhir tidak bisa hidup melewati 10 jam.
- CSRF divalidasi sebelum `authMiddleware`. Karena itu `csrfMiddleware` memverifikasi access cookie/Bearer sendiri untuk mengikat CSRF token ke `userId`.
- Logout tidak mewajibkan access token yang masih valid, tetapi tetap mewajibkan CSRF. Ini memungkinkan refresh cookie dicabut walau access token sudah kedaluwarsa.

### 2.5 Cross-reference dengan Audit Backend

| Sumber | Temuan | Keterkaitan dengan frontend |
|---|---|---|
| `Audit-Authentication.md` | H-06 | Token tetap dikembalikan di body JSON. Frontend adalah konsumen body tersebut dan menyimpannya di `localStorage`; FE-H-01 adalah sisi klien dari akar yang sama |
| `Audit-Authentication.md` | H-01, H-02 | Race rotasi refresh dan grace period. FE-M-04 menunjukkan frontend tidak mengoordinasikan refresh antar-tab |
| `Audit-Authentication.md` | M-02 | Account enumeration. FE-L-01 menunjukkan UI masih membedakan `USER_NOT_FOUND` dan meneruskan pesan register mentah |
| `Audit-Authentication.md` | M-05 | Tidak ada batas sesi absolut. FE-M-02 menunjukkan batas 10 jam hanya ada di klien |
| `Audit-Authentication.md` | M-08 | Login CSRF. Catatan transisi FE-H-02 menjelaskan risiko jika cookie diaktifkan tanpa menghapus Bearer |
| `Audit-Authentication.md` | M-09 | CORS `credentials: true`. FE-H-02 menunjukkan CORS saja tidak cukup untuk cookie lintas situs |
| `Audit-Authentication.md` | K-02 | Reset password tidak mencabut refresh token. FE-M-03 menunjukkan logout juga fail-open |
| `Audit-Authentication.md` | H-07 | 19 kerentanan dependensi backend. FE-M-07 adalah snapshot frontend yang terpisah |
| `Audit-UserProfile.md` | K-01 | Mass assignment `isSuperAdmin` masih terbuka di source. Temuan ini tidak berubah dan tetap menjadi P0 global, tetapi bukan bagian dari laporan frontend ini |

Setelah remediasi, frontend tidak lagi mengonsumsi token dari body login/refresh. Baris H-06, M-02, M-05, dan M-08 pada tabel di atas tetap relevan sebagai riwayat akar masalah, tetapi jalur klien yang dijelaskan sudah diganti dengan cookie HttpOnly dan validasi CSRF terikat user.

### 2.6 Catatan

- Bagian 1 sampai 8 adalah snapshot audit dan tidak diubah. Remediasi diterapkan setelah audit dan didokumentasikan di Bagian 9.
- Nomor baris mengacu pada working tree saat audit tanggal 26 Oktober 2026. Perubahan setelah tanggal tersebut dapat menggeser referensi.
- Tidak ada akses ke backend produksi, Supabase, Redis, atau database. Klaim tentang perilaku runtime backend didasarkan pada pembacaan source dan laporan audit backend.
- Tidak ada pengujian browser, HTTP, atau XSS pada saat audit. Verifikasi setelah remediasi dijelaskan di Bagian 10.
- Tidak ada nilai secret, token, atau kredensial yang ditampilkan di laporan ini.

## 3. Temuan Tinggi

### FE-H-01 - Token akses dan refresh disimpan di `localStorage` dan dikirim sebagai Bearer

**Kategori:** Sensitive data exposure / session management  
**Severitas:** Tinggi  
**Komponen:** `WeSign_Frontend-version2/src/features/auth/api/authService.js`, `WeSign_Frontend-version2/src/services/api.js`, `WeSign_Frontend-version2/src/services/apiUpload.js`, `WeSign_Frontend-version2/src/context/UserContext.jsx`, `WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx`, `Backend-DigiSign/src/controllers/authController.js`, `Backend-DigiSign/src/utils/authCookieHelper.js`, `Backend-DigiSign/src/middleware/authMiddleware.js`

**Bukti:**

- Backend login menetapkan cookie sesi dan tetap mengembalikan token di body JSON: `setSessionCookies(res, session)` (`Backend-DigiSign/src/controllers/authController.js:49`), lalu `token: session.access_token` dan `refresh_token: session.refresh_token` (`:51-56`).
- Cookie yang dipasang bersifat HttpOnly: `httpOnly: true`, `secure` di production, `sameSite: "lax"` (`Backend-DigiSign/src/utils/authCookieHelper.js:17-22`). Access cookie berumur 15 menit dan refresh cookie 7 hari (`:34-45`).
- Frontend menyimpan kedua token ke `localStorage` setelah login: `localStorage.setItem("wesign_token", data.data.token)` dan `wesign_refresh_token` (`WeSign_Frontend-version2/src/features/auth/api/authService.js:67-74`).
- Rotasi token juga disimpan ke `localStorage`, baik dari `apiFetch` (`WeSign_Frontend-version2/src/services/api.js:158-161`) maupun dari upload XHR (`WeSign_Frontend-version2/src/services/apiUpload.js:119-122`).
- Setiap request membaca token dari `localStorage` dan memasang `Authorization: Bearer` (`WeSign_Frontend-version2/src/services/api.js:55-61`, `:80-82`; `WeSign_Frontend-version2/src/services/apiUpload.js:52-63`).
- Refresh mengirim refresh token di body JSON, bukan mengandalkan cookie (`WeSign_Frontend-version2/src/services/api.js:152-156`; `WeSign_Frontend-version2/src/services/apiUpload.js:113-117`).
- Frontend tidak mengaktifkan `credentials: include` pada fetch (`WeSign_Frontend-version2/src/services/api.js:92-100`) dan tidak menetapkan `xhr.withCredentials` pada upload (`WeSign_Frontend-version2/src/services/apiUpload.js:58`). Cookie HttpOnly karena itu tidak pernah dikirim.
- Bootstrap aplikasi hanya memeriksa `localStorage`, bukan sesi cookie (`WeSign_Frontend-version2/src/context/UserContext.jsx:28-37`), dan `ProtectedRoute` juga membaca token dari `localStorage` (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:15-17`).
- Backend masih menerima Bearer sebagai fallback transisi. Komentar source menyatakan fallback ini membuka pintu XSS dan wajib dihapus setelah migrasi (`Backend-DigiSign/src/middleware/authMiddleware.js:55-63`).
- Laporan backend **H-06** sudah menyatakan token tidak boleh dikembalikan di body untuk web. Frontend saat ini justru bergantung pada body tersebut.

**Dampak:**

- Script apa pun yang berjalan di origin frontend dapat membaca `wesign_token` dan `wesign_refresh_token` dengan satu panggilan `localStorage.getItem`. Ini termasuk XSS, dependency yang dikompromikan, dan ekstensi browser yang memiliki akses ke halaman.
- Access token berlaku 15 menit, tetapi refresh token berlaku 7 hari dan dapat dirotasi terus-menerus. Penyerang yang mencuri refresh token dapat mempertahankan akses tanpa perlu password.
- Cookie HttpOnly tidak dapat dibaca JavaScript. Selama frontend memakai `localStorage`, seluruh pekerjaan backend untuk memindahkan sesi ke cookie tidak memberikan manfaat keamanan.
- Dampak ini bersifat kondisional: audit tidak menemukan XSS yang sudah dieksploitasi. Namun FE-M-01 menunjukkan tidak ada CSP yang membatasi script, dan FE-M-07 menunjukkan dependensi yang perlu di-upgrade. Kombinasi ini membuat jalur pencurian token tetap terbuka.

**Skenario serangan:**

1. Penyerang menemukan stored XSS pada salah satu field yang dirender, atau mengompromikan dependency yang ikut bundle.
2. Payload membaca `localStorage.getItem("wesign_refresh_token")` dan mengirimkannya ke server penyerang.
3. Penyerang memanggil `POST /api/auth/refresh-token` dengan body `{"refresh_token":"..."}` dan menerima pasangan access/refresh token baru.
4. Penyerang memakai access token untuk mengakses API atas nama korban. Selama refresh token masih berlaku dan rotasi tidak dicabut, akses dapat diperpanjang.
5. Logout korban tidak otomatis mencabut token yang sudah dicuri jika penyerang sudah merotasi lebih dulu.

**Perbaikan:**

- Migrasikan frontend ke sesi cookie penuh. Hentikan pengembalian token di body untuk klien browser, aktifkan `credentials: "include"` pada `apiFetch`, dan set `xhr.withCredentials = true` pada `apiUpload`.
- Hapus pembacaan dan penulisan `wesign_token` serta `wesign_refresh_token` di `localStorage`. Bootstrap cukup memanggil `GET /auth/me` dengan cookie; jika 401, baru tampilkan login.
- Simpan CSRF token di memori atau di cookie non-HttpOnly yang terpisah, bukan di `localStorage`, dan kirim sebagai `X-CSRF-Token`.
- Setelah cutover stabil, hapus fallback Bearer di `authMiddleware` dan hentikan `Authorization` header dari frontend. Ini menutup jalur eksfiltrasi token yang tidak perlu.
- Jika migrasi cookie belum bisa dilakukan segera, minimal: simpan access token hanya di memori, gunakan refresh cookie HttpOnly, dan tambahkan CSP yang ketat. Refresh token tidak boleh dapat dibaca JavaScript dalam kondisi apa pun.
- Pastikan logout dan reset password mencabut seluruh refresh token family di server, bukan hanya token yang sedang dipakai.

**Verifikasi:**

- Setelah login, `localStorage` tidak memiliki `wesign_token` atau `wesign_refresh_token`.
- Response `/auth/login` dan `/auth/refresh-token` tidak mengandung token di body untuk klien browser.
- Cookie `wesign_access` dan `wesign_refresh` memiliki atribut `HttpOnly`, `Secure`, dan `SameSite` yang sesuai.
- Request API berhasil setelah reload tanpa header `Authorization`.
- Simulasi XSS `console.log(localStorage.getItem("wesign_refresh_token"))` menghasilkan `null`.
- Refresh setelah access token kedaluwarsa berhasil memakai cookie; logout mencabut sesi dan refresh berikutnya gagal.

**Cross-reference:** `Audit-Authentication.md` H-06, M-05, K-02. Temuan ini adalah sisi klien dari H-06, bukan duplikasi.

---

### FE-H-02 - Sesi cookie dan OAuth tidak dikenali frontend; cookie Lax tidak terkirim lintas situs

**Kategori:** Authentication architecture / availability  
**Severitas:** Tinggi  
**Komponen:** `Backend-DigiSign/src/controllers/authController.js`, `Backend-DigiSign/src/utils/authCookieHelper.js`, `Backend-DigiSign/src/routes/authRoutes.js`, `Backend-DigiSign/src/app.js`, `WeSign_Frontend-version2/src/config/env.js`, `WeSign_Frontend-version2/src/services/api.js`, `WeSign_Frontend-version2/src/services/apiUpload.js`, `WeSign_Frontend-version2/src/context/UserContext.jsx`, `WeSign_Frontend-version2/src/App.jsx`

**Bukti:**

- Backend menyediakan OAuth melalui `GET /auth/google` dan `GET /auth/google/callback` (`Backend-DigiSign/src/routes/authRoutes.js:28-29`).
- Callback OAuth menetapkan cookie sesi dan mengarahkan browser ke `${frontendUrl}/dashboard` tanpa mengembalikan token di body (`Backend-DigiSign/src/controllers/authController.js:215-219`).
- Cookie sesi memakai `sameSite: "lax"` (`Backend-DigiSign/src/utils/authCookieHelper.js:17-22`). Cookie Lax tidak dikirim pada subrequest lintas situs, termasuk `fetch` dari domain frontend ke domain backend yang berbeda registrable domain.
- API produksi di frontend adalah `https://wesign-backend-production.up.railway.app/api` (`WeSign_Frontend-version2/src/config/env.js:30-31`), sedangkan frontend di-deploy di Vercel (`WeSign_Frontend-version2/vercel.json:1-8`). Kombinasi ini adalah lintas situs, bukan hanya lintas origin.
- `apiFetch` tidak menetapkan `credentials` (`WeSign_Frontend-version2/src/services/api.js:92-100`). `apiUpload` tidak menetapkan `withCredentials` (`WeSign_Frontend-version2/src/services/apiUpload.js:58`). Bahkan jika `SameSite` diubah, cookie belum akan terkirim tanpa perubahan ini.
- `UserContext` menganggap tidak ada sesi jika `localStorage` tidak berisi token (`WeSign_Frontend-version2/src/context/UserContext.jsx:28-37`). `ProtectedRoute` juga bergantung pada token `localStorage` (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:15-17`, `:126-128`).
- Tidak ditemukan tombol, link, atau pemanggilan `/auth/google` di seluruh `src` frontend. OAuth backend tidak terhubung ke UI.
- CORS backend memang mengaktifkan `credentials: true` (`Backend-DigiSign/src/app.js:64-74`), tetapi CORS hanya mengizinkan browser membaca response. CORS tidak membuat cookie Lax terkirim pada request lintas situs.
- `authMiddleware` memprioritaskan cookie di atas Bearer (`Backend-DigiSign/src/middleware/authMiddleware.js:53-63`). Jika `credentials` diaktifkan sementara Bearer masih dikirim, cookie yang ditanam melalui login CSRF dapat mengalahkan sesi Bearer. Ini terkait dengan **M-08** backend.

**Dampak:**

- Pengguna tidak dapat memakai Google SSO dari frontend. Satu-satunya jalur yang berfungsi adalah login password dengan token di `localStorage`, yaitu jalur yang kurang aman.
- Jika tombol Google ditambahkan tanpa perbaikan, alurnya akan terlihat berhasil di sisi backend lalu berakhir di `/login` karena frontend tidak melihat token di `localStorage`. Ini menimbulkan kesan aplikasi rusak.
- Migrasi ke cookie HttpOnly, yang merupakan perbaikan utama FE-H-01, tidak dapat dilakukan selama deployment tetap lintas situs dengan `SameSite=Lax`.
- Pada development `localhost:5173` ke `localhost:3000`, cookie juga tidak terkirim karena fetch default `same-origin` dan port berbeda menghasilkan origin berbeda, meskipun site-nya sama.

**Perbaikan:**

- Pilih salah satu arsitektur:
  - **Same-site custom domain:** gunakan `app.example.com` untuk frontend dan `api.example.com` untuk backend. Keduanya berada di registrable domain yang sama, sehingga cookie `SameSite=Lax` dapat dipakai untuk XHR. Tetap set `credentials: "include"`.
  - **Cross-site cookie:** gunakan `SameSite=None; Secure`, `credentials: "include"`, CORS dengan origin eksplisit, dan CSRF yang ketat. Ini lebih rapuh karena pembatasan cookie pihak ketiga di browser.
  - **BFF/reverse proxy:** sajikan API melalui domain frontend, misalnya `/api`, sehingga cookie first-party. Ini menghilangkan masalah lintas situs sepenuhnya.
- Ubah bootstrap frontend: panggil `GET /auth/me` dengan credentials. Jika 200, isi `UserContext`; jika 401, tampilkan login. Jangan menentukan sesi dari `localStorage`.
- Tambahkan tombol "Masuk dengan Google" yang melakukan navigasi top-level ke `${API_BASE_URL}/auth/google`, bukan `fetch`.
- Set `xhr.withCredentials = true` di `apiUpload`.
- Jangan mengaktifkan credentials selama Bearer masih dikirim dan backend masih memprioritaskan cookie. Lakukan cutover dalam dua langkah: (1) frontend membaca cookie untuk bootstrap, (2) backend berhenti mengembalikan token dan menghapus fallback Bearer setelah semua klien dimigrasikan.
- Tambahkan test end-to-end untuk OAuth cookie di lingkungan yang menyerupai produksi.

**Verifikasi:**

- Setelah login Google, browser mendarat di `/dashboard`, `UserContext.user` terisi, dan `/auth/me` mengembalikan 200.
- `document.cookie` tidak dapat membaca `wesign_access` atau `wesign_refresh`.
- Reload halaman tetap mempertahankan sesi.
- Logout menghapus cookie dan `/auth/me` berikutnya mengembalikan 401.
- Test dijalankan pada domain same-site dan, jika dipilih, konfigurasi cross-site `SameSite=None`.
- Tidak ada request yang membawa Bearer setelah cutover.

**Cross-reference:** `Audit-Authentication.md` H-06, M-08, M-09. Catatan transisi cookie vs Bearer adalah bagian dari M-08 dan tidak dihitung ulang.

---

### FE-H-03 - Forced logout meninggalkan `UserContext` basi dan memicu loop `/login` ke `/dashboard`

**Kategori:** Session lifecycle / availability  
**Severitas:** Tinggi  
**Komponen:** `WeSign_Frontend-version2/src/services/api.js`, `WeSign_Frontend-version2/src/context/UserContext.jsx`, `WeSign_Frontend-version2/src/App.jsx`, `WeSign_Frontend-version2/src/components/Auth/GuestRoute.jsx`, `WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx`, `WeSign_Frontend-version2/src/components/Layout/DashboardLayout.jsx`

**Bukti:**

- `handleLogout` menghapus `wesign_token`, `wesign_refresh_token`, `wesign_csrf_token`, dan `wesign_user` (`WeSign_Frontend-version2/src/services/api.js:262-266`). Fungsi ini tidak memanggil `clearUser` dan tidak memperbarui state React.
- Setelah membersihkan storage, `handleLogout` mengirim event `wesign:auth-cleanup` (`WeSign_Frontend-version2/src/services/api.js:275`) dan `wesign:auth-expired` (`:286-295`). Tidak ada listener `wesign:auth-expired` atau `wesign:auth-cleanup` di `UserContext`; listener `wesign:auth-cleanup` yang ditemukan hanya ada di `groupService`.
- `UserContext` hanya menjalankan `fetchUser` saat provider mount (`WeSign_Frontend-version2/src/context/UserContext.jsx:83-85`). Setelah itu, `user` tidak berubah kecuali `refreshUser` atau `clearUser` dipanggil eksplisit.
- `AuthExpiredHandler` menangani event dan memanggil `e.preventDefault()` lalu `navigate('/login?expired=true')` (`WeSign_Frontend-version2/src/App.jsx:51-66`). Karena event di-preventDefault, fallback reload di `api.js` tidak berjalan.
- `GuestRoute` menganggap setiap `user` yang truthy sebagai sudah login dan mengarahkan ke `/dashboard` (`WeSign_Frontend-version2/src/components/Auth/GuestRoute.jsx:22-30`).
- `ProtectedRoute` mengarahkan ke `/login` ketika tidak ada token dan refresh token (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:126-128`).
- Urutan setelah forced logout: token dihapus -> event -> `/login` -> `GuestRoute` melihat `user` lama -> `/dashboard` -> `ProtectedRoute` melihat token kosong -> `/login` -> loop. Reload manual memperbaiki karena `UserProvider` mount ulang dan `fetchUser` melihat tidak ada token (`WeSign_Frontend-version2/src/context/UserContext.jsx:28-37`).
- Logout manual dari dashboard justru memanggil `clearUser()` sebelum navigasi (`WeSign_Frontend-version2/src/components/Layout/DashboardLayout.jsx:31-45`). Ini membuktikan bahwa jalur forced logout melewatkan pembersihan yang sudah ada.
- `apiUpload` memakai hard redirect ke `/login?expired=true` (`WeSign_Frontend-version2/src/services/apiUpload.js:146-157`), sehingga tidak mengalami loop. Bug ini spesifik pada jalur event SPA di `api.js`.

**Dampak:**

- Setelah refresh token kedaluwarsa, dicabut, atau gagal karena gangguan jaringan, pengguna tidak dapat mencapai form login tanpa reload manual. Aplikasi tampak berkedip atau berputar di antara dua route.
- Data user lama masih ada di memori dan dapat sempat tampil di UI sebelum reload. Pada perangkat bersama, ini memperbesar risiko kebocoran informasi.
- Dukungan pengguna meningkat karena gejala terlihat seperti aplikasi rusak total, padahal akar masalahnya satu state yang tidak dibersihkan.
- Kombinasi dengan FE-H-04 membuat gangguan jaringan singkat dapat meninggalkan aplikasi dalam kondisi macet.

**Skenario reproduksi:**

1. Login sebagai user.
2. Hapus atau cabut refresh token di server, atau ubah `wesign_refresh_token` di `localStorage` menjadi nilai tidak valid.
3. Tunggu access token kedaluwarsa atau panggil endpoint yang mengembalikan 401.
4. `apiFetch` mencoba refresh, gagal, memanggil `handleLogout`, lalu mengirim event.
5. Amati URL berpindah antara `/login` dan `/dashboard` tanpa form login yang stabil.
6. Reload halaman; form login muncul karena `UserProvider` memulai ulang.

**Perbaikan:**

- Pusatkan lifecycle sesi di `UserContext` atau modul `sessionManager`. `UserProvider` harus mendengarkan `wesign:auth-expired` dan `wesign:auth-cleanup`, memanggil `clearUser()`, dan memastikan `loading` menjadi false sebelum navigasi.
- Alternatif: `handleLogout` memanggil callback yang didaftarkan `UserProvider` sebelum mengirim event. Jangan hanya menghapus storage.
- `GuestRoute` sebaiknya memeriksa `authReady` dan ada tidaknya sesi, bukan hanya `user`. Jika `user` basi, jangan langsung redirect.
- Pastikan `clearSession` menjadi satu fungsi yang dipakai semua jalur: forced logout, manual logout, idle timeout, dan max session.
- Tambahkan test end-to-end: set token tidak valid, trigger 401, pastikan URL berakhir di `/login?expired=true`, form login terlihat, dan tidak ada loop history.

**Verifikasi:**

- Setelah 401 dan refresh gagal, `useUser().user` bernilai `null`.
- URL stabil di `/login?expired=true`; form login terlihat dalam satu render.
- `localStorage` tidak berisi key autentikasi.
- Tidak ada pertambahan history entry berulang atau warning React tentang navigasi.
- Logout manual dan idle timeout tetap berfungsi.

---

### FE-H-04 - Refresh queue dapat menggantung permanen; tidak ada timeout dan subscriber tidak di-reject

**Kategori:** Reliability / authentication availability  
**Severitas:** Tinggi  
**Komponen:** `WeSign_Frontend-version2/src/services/api.js`, `WeSign_Frontend-version2/src/services/apiUpload.js`, `WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx`

**Bukti:**

- `api.js` menyimpan state refresh di level modul: `isRefreshing` dan `refreshSubscribers` (`WeSign_Frontend-version2/src/services/api.js:11-21`).
- Saat sebuah request menerima 401, ia membuat `retryPromise` dan mendaftarkan callback ke `subscribeTokenRefresh` (`WeSign_Frontend-version2/src/services/api.js:137-146`). Promise hanya diselesaikan oleh `onTokenRefreshed` (`:18-21`), yang dipanggil setelah refresh sukses (`:181`).
- Jika refresh mengembalikan status non-OK, kode mengosongkan `refreshSubscribers` tanpa memanggil callback (`WeSign_Frontend-version2/src/services/api.js:182-188`). Blok `catch` melakukan hal yang sama (`:189-195`). Semua `retryPromise` yang sudah terdaftar tidak pernah resolve atau reject.
- Refresh memakai `fetch` langsung tanpa `AbortController` dan tanpa timeout (`WeSign_Frontend-version2/src/services/api.js:152-156`). `DEFAULT_TIMEOUT` hanya diterapkan pada `apiFetch` utama (`:65-66`), bukan pada refresh.
- `apiUpload` memiliki pola yang sama: refresh `fetch` tanpa timeout (`WeSign_Frontend-version2/src/services/apiUpload.js:113-117`). XHR menetapkan `xhr.ontimeout` (`:183-185`) tetapi tidak pernah menetapkan `xhr.timeout`, sehingga handler tersebut tidak akan pernah terpicu.
- `ProtectedRoute` menahan render di balik `isUserLoading` (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:62-72`, `:106-123`). Jika `UserContext` menunggu request yang menggantung, layar "Menyiapkan Ruang Kerja" dapat bertahan tanpa batas.
- `isRefreshing` dapat tertinggal `true` jika `fetch` refresh tidak pernah selesai. Request 401 berikutnya akan terus menumpuk sebagai subscriber dan tidak memulai refresh baru.

**Dampak:**

- Satu gangguan jaringan saat refresh dapat membuat semua request API menggantung. Spinner tidak berhenti, tombol tetap dalam state loading, dan pengguna tidak mendapat error yang dapat ditindaklanjuti.
- Karena promise tidak di-reject, kode pemanggil tidak dapat menjalankan fallback atau menampilkan pesan. Ini juga dapat menghasilkan unhandled promise atau memory leak pada komponen yang sudah unmount.
- `isRefreshing` yang macet mencegah pemulihan otomatis bahkan setelah jaringan kembali normal. Satu-satunya jalan keluar adalah reload.
- Test otomatis dapat menggantung karena menunggu promise yang tidak pernah selesai.

**Perbaikan:**

- Ganti `refreshSubscribers` menjadi struktur yang menyimpan pasangan `resolve` dan `reject`. Pada kegagalan refresh, panggil `reject` untuk semua subscriber dengan error bertipe, misalnya `SessionExpiredError`.
- Bungkus refresh `fetch` dengan `AbortController` dan timeout eksplisit, misalnya 10 detik. Gunakan `finally` untuk selalu mengeset `isRefreshing = false`.
- Pastikan hanya satu refresh berjalan per tab, dan hasilnya dibagikan ke semua pemanggil. Jika refresh gagal, bersihkan token sekali dan navigasi sekali.
- Terapkan pola yang sama pada `apiUpload`; jangan menduplikasi logika refresh di dua modul.
- Tambahkan unit test dengan `fetch` palsu: refresh 500, refresh timeout, dan tiga request 401 paralel. Pastikan semua promise settle dan hanya satu refresh call.

**Verifikasi:**

- Mock refresh 500: `Promise.allSettled` untuk semua request menghasilkan `rejected`, tidak ada yang `pending`.
- Mock refresh tidak pernah selesai: setelah timeout, semua request reject dan `isRefreshing` kembali false.
- Tiga request 401 paralel: hanya satu `POST /auth/refresh-token`, lalu ketiganya retry tepat satu kali.
- Tidak ada unhandled rejection di console.
- UI menampilkan pesan sesi berakhir dan dapat kembali ke login.

**Cross-reference:** `Audit-Authentication.md` H-01 dan H-03. Backend sudah memiliki isu race dan ketergantungan Redis; FE-H-04 menunjukkan frontend tidak memiliki resiliensi terhadap kegagalan tersebut.

## 4. Temuan Sedang

### FE-M-01 - Tidak ada CSP dan security header; clickjacking serta amplifikasi XSS

**Kategori:** Security headers / clickjacking  
**Severitas:** Sedang  
**Komponen:** `WeSign_Frontend-version2/index.html`, `WeSign_Frontend-version2/vercel.json`

**Bukti:**

- `index.html` tidak memiliki meta `Content-Security-Policy`, `Referrer-Policy`, atau `Permissions-Policy` (`WeSign_Frontend-version2/index.html:1-30`).
- `vercel.json` hanya berisi rewrites SPA dan tidak memiliki blok `headers` (`WeSign_Frontend-version2/vercel.json:1-8`). Tidak ada `X-Frame-Options`, `frame-ancestors`, HSTS, atau `X-Content-Type-Options` yang dikonfigurasi eksplisit.
- Halaman memuat stylesheet dari `fonts.googleapis.com` dan font dari `fonts.gstatic.com` (`WeSign_Frontend-version2/index.html:26-29`). Tanpa CSP, tidak ada allowlist script, style, dan koneksi.
- Pencarian di seluruh `src` tidak menemukan `dangerouslySetInnerHTML`, `innerHTML`, `eval`, atau `document.write`. Ini mengurangi risiko XSS langsung, tetapi tidak menghilangkan risiko dari dependency, query parameter, atau data backend yang dirender di masa depan.
- Karena token disimpan di `localStorage` (FE-H-01), XSS apa pun dapat mencuri sesi. CSP adalah lapisan pertahanan yang paling relevan untuk skenario ini.
- Tidak ada perlindungan framing. Aplikasi yang terautentikasi dapat dibingkai oleh situs lain, lalu di-overlay untuk menipu pengguna menekan tombol tanda tangan, hapus dokumen, atau logout.

**Dampak:**

- Clickjacking memungkinkan aksi yang tampak sah dilakukan tanpa niat pengguna, terutama pada alur tanda tangan dan penghapusan dokumen.
- Tanpa CSP, script inline atau script dari domain yang tidak diizinkan dapat berjalan jika ada celah injeksi. Dampaknya diperbesar oleh FE-H-01.
- Tanpa `Referrer-Policy`, URL yang mengandung token reset atau verifikasi dapat dikirim sebagai referrer ke pihak lain dalam kondisi tertentu (lihat FE-M-06).
- Tanpa `X-Content-Type-Options`, browser dapat melakukan MIME sniffing pada response yang tidak memiliki content type eksplisit.

**Perbaikan:**

- Tambahkan blok `headers` di `vercel.json` untuk semua route:
  - `Content-Security-Policy` dengan `default-src 'self'`, `script-src 'self'` (tambahkan hash/nonce untuk inline theme script atau pindahkan ke file eksternal), `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`, `font-src https://fonts.gstatic.com`, `img-src 'self' data: blob: https:`, `connect-src 'self' https://wesign-backend-production.up.railway.app`, `worker-src 'self' blob:`, `frame-ancestors 'none'`, `base-uri 'self'`, dan `form-action 'self'`.
  - `X-Frame-Options: DENY` sebagai fallback browser lama.
  - `Referrer-Policy: strict-origin-when-cross-origin` atau `no-referrer` untuk halaman auth.
  - `Permissions-Policy` untuk mematikan kamera, mikrofon, dan geolokasi yang tidak dipakai.
  - `X-Content-Type-Options: nosniff`.
  - `Strict-Transport-Security` setelah domain production dipastikan selalu HTTPS.
- Uji CSP dalam mode `Content-Security-Policy-Report-Only` terlebih dahulu karena `react-pdf` dan worker PDF membutuhkan `blob:` dan `worker-src`.
- Pindahkan inline theme script di `index.html:11-25` ke file eksternal atau beri hash agar `script-src` tidak memerlukan `unsafe-inline`.

**Verifikasi:**

- `curl -I https://<frontend>/login` menampilkan CSP, `X-Frame-Options`, `Referrer-Policy`, dan `X-Content-Type-Options`.
- Halaman tidak dapat dimuat dalam `<iframe>` dari origin lain.
- Login, PDF preview, upload, dan dark mode tetap berfungsi di bawah CSP.
- Tidak ada pelanggaran CSP di console selama alur auth utama.

---

### FE-M-02 - Batas sesi 10 jam dan idle 1 jam hanya di klien; dapat dimanipulasi dan idle hanya menampilkan modal

**Kategori:** Session management  
**Severitas:** Sedang  
**Komponen:** `WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx`, `WeSign_Frontend-version2/src/hooks/useIdleTimeout.js`, `WeSign_Frontend-version2/src/features/auth/api/authService.js`

**Bukti:**

- Batas sesi maksimum didefinisikan di klien: `SESSION_MAX_AGE = 10 * 60 * 60 * 1000` (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:12`).
- Waktu login dibaca dari `localStorage` (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:17`) dan dihitung dengan `Date.now() - loginTime` (`:75-97`). Pengguna dapat mengubah `wesign_login_at` dari DevTools atau console, sehingga batas 10 jam dapat diperpanjang tanpa batas.
- Idle timeout 1 jam hanya memanggil `setShowExpiredModal(true)` (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:48-58`). Tidak ada pemanggilan logout API dan tidak ada pencabutan token. Modal menunggu klik pengguna (`:135-147`).
- Jika pengguna mengabaikan modal atau menutup tab, sesi tetap valid di server. Refresh token tetap berlaku 7 hari (`Backend-DigiSign/src/utils/authCookieHelper.js:41-45`).
- Backend tidak memiliki batas sesi absolut; laporan backend **M-05** mencatat bahwa rantai refresh dapat diperpanjang tanpa batas.
- `useIdleTimeout` mengandalkan event di window masing-masing tab (`WeSign_Frontend-version2/src/hooks/useIdleTimeout.js:49-80`). Tab yang tidak aktif dapat dianggap idle meskipun pengguna aktif di tab lain, atau sebaliknya.

**Dampak:**

- Klaim "sesi berakhir setelah 10 jam" dan "logout otomatis setelah 1 jam tidak aktif" tidak dapat ditegakkan. Pengguna dengan akses DevTools dapat mempertahankan sesi selama refresh token masih berlaku.
- Pada perangkat bersama, sesi yang ditinggalkan dalam keadaan idle tetap dapat dipakai sampai 7 hari jika modal tidak pernah dikonfirmasi.
- Idle modal dapat muncul di tab latar belakang dan mengganggu pengguna yang sedang aktif di tab lain.
- Kontrol ini memberi rasa aman yang tidak sesuai dengan jaminan server.

**Perbaikan:**

- Tegakkan batas absolut dan idle di server: simpan `sessionStartedAt` dan `lastUsedAt` pada refresh token family; tolak refresh jika melewati 10 jam atau idle 1 jam. Klien hanya menampilkan status.
- Saat idle, panggil `logout()` secara otomatis setelah grace period singkat, bukan hanya menampilkan modal. Jika modal dipertahankan, tombol default harus logout dan tidak ada jalan kembali tanpa login.
- Jangan gunakan `wesign_login_at` sebagai sumber kebenaran. Gunakan response `/auth/me` yang berisi `sessionExpiresAt` dari server.
- Sinkronkan idle antar-tab dengan `BroadcastChannel` atau `storage` event agar aktivitas di satu tab dihitung untuk semua tab.

**Verifikasi:**

- Mengubah `wesign_login_at` tidak memperpanjang sesi; refresh setelah 10 jam ditolak server.
- Idle 1 jam tanpa aktivitas membuat refresh berikutnya gagal dan UI kembali ke login.
- Aktivitas di tab A mencegah modal idle di tab B.
- Modal tidak dapat ditutup tanpa logout.

**Cross-reference:** `Audit-Authentication.md` M-05.

---

### FE-M-03 - Logout fail-open dan lifecycle sesi tersebar dengan perilaku yang berbeda

**Kategori:** Session termination / consistency  
**Severitas:** Sedang  
**Komponen:** `WeSign_Frontend-version2/src/features/auth/api/authService.js`, `WeSign_Frontend-version2/src/services/api.js`, `WeSign_Frontend-version2/src/services/apiUpload.js`, `WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx`, `WeSign_Frontend-version2/src/context/UserContext.jsx`, `WeSign_Frontend-version2/src/components/Layout/DashboardLayout.jsx`

**Bukti:**

- `logoutUser` memanggil `POST /auth/logout`, tetapi menangkap semua error dan hanya mencatatnya (`WeSign_Frontend-version2/src/features/auth/api/authService.js:110-120`). Blok `finally` tetap menghapus token lokal dan melakukan hard redirect ke `/login` (`:120-128`).
- Jika request logout gagal karena jaringan, server error, atau CSRF, refresh token di database tetap valid sampai kedaluwarsa (7 hari). Pengguna melihat dirinya sudah logout, tetapi token yang sama masih dapat dipakai penyerang.
- Pembersihan token diduplikasi di banyak tempat dengan daftar key yang tidak identik:
  - `api.js:262-266` menghapus token, refresh, CSRF, dan user, tetapi tidak menghapus `wesign_login_at`.
  - `apiUpload.js:149-153` menghapus kelima key dan melakukan hard redirect.
  - `authService.js:122-127` menghapus kelima key dan melakukan hard redirect.
  - `ProtectedRoute.jsx:32-39` menghapus kelima key.
  - `UserContext.jsx:59-64` menghapus kelima key dan melakukan hard redirect.
  - `DashboardLayout.jsx:31-45` memanggil `clearUser` dan menghapus dua token.
- Navigasi logout juga tidak konsisten: `api.js` memakai event SPA (`:286-295`), sedangkan `authService.js:127` dan `apiUpload.js:155` memakai `window.location.href`, dan `DashboardLayout.jsx:43` memakai `navigate`.
- `logoutUser` melakukan hard redirect di `finally`, sehingga `clearUser` dan `navigate` di `DashboardLayout` kemungkinan berjalan setelah navigasi penuh dimulai. Ini menambah reload yang tidak perlu dan berpotensi menghilangkan pekerjaan yang belum tersimpan.

**Dampak:**

- Logout lokal tidak menjamin logout server. Pada perangkat yang dipakai bersama atau setelah token dicuri, sesi tetap hidup meskipun korban sudah menekan logout.
- Perbedaan daftar key membuat `wesign_login_at` atau `wesign_user` dapat tertinggal, yang memperbesar bug state seperti FE-H-03.
- Hard reload menghilangkan state aplikasi dan memperlambat logout; event SPA tidak dijalankan pada jalur hard reload.
- Perilaku yang berbeda antar-jalur menyulitkan pengujian dan menambah risiko regresi.

**Perbaikan:**

- Buat satu modul `sessionManager` yang mengekspor `clearLocalSession()`, `revokeRemoteSession()`, dan `logout({ reason })`.
- `logout` harus selalu mencoba revoke ke server. Gunakan `fetch` dengan `keepalive` dan header CSRF; jika memakai `navigator.sendBeacon`, sediakan endpoint revoke khusus yang menerima cookie sesi dan token CSRF di body, karena `sendBeacon` tidak dapat mengatur header kustom. Jika gagal, tampilkan peringatan dan sediakan opsi "cabut semua sesi" saat login berikutnya.
- Hapus duplikasi key di semua file. Pindahkan seluruh key autentikasi (`wesign_token`, `wesign_refresh_token`, `wesign_csrf_token`, `wesign_login_at`, `wesign_user`) ke `sessionKeys.js` dan gunakan konstanta tersebut di semua modul.
- Gunakan navigasi SPA yang konsisten setelah state dibersihkan. Hard reload hanya sebagai fallback jika router tidak tersedia.
- Tambahkan retry/outbox untuk revoke, atau perpendek umur refresh token dan gunakan server-side session list yang dapat dicabut dari perangkat lain.

**Verifikasi:**

- Mock `POST /auth/logout` 500: UI memberi peringatan bahwa sesi server mungkin belum tercabut; token lokal tetap dibersihkan; percobaan revoke berikutnya berhasil.
- Semua key autentikasi, termasuk `wesign_login_at`, terhapus setelah logout.
- Hanya satu navigasi ke `/login`; tidak ada reload penuh.
- Logout manual, forced logout, dan idle logout memakai jalur yang sama.
- Token lama tidak dapat dipakai setelah logout berhasil.

**Cross-reference:** `Audit-Authentication.md` K-02 dan H-02.

---

### FE-M-04 - Refresh lintas tab tidak terkoordinasi dan dapat memicu race rotasi refresh token

**Kategori:** Concurrency / session management  
**Severitas:** Sedang  
**Komponen:** `WeSign_Frontend-version2/src/services/api.js`, `WeSign_Frontend-version2/src/services/apiUpload.js`

**Bukti:**

- `isRefreshing` dan `refreshSubscribers` adalah variabel modul, sehingga hanya berlaku di satu tab (`WeSign_Frontend-version2/src/services/api.js:11-12`).
- Tidak ditemukan `BroadcastChannel`, `navigator.locks`, atau listener `storage` di seluruh `src`. Setiap tab menjalankan refresh sendiri.
- Dua tab yang membuka aplikasi bersamaan dapat menerima 401 pada waktu yang hampir sama, lalu keduanya mengirim `POST /auth/refresh-token` dengan refresh token yang sama (`WeSign_Frontend-version2/src/services/api.js:152-156`).
- Backend memakai rotasi refresh token dan deteksi reuse. Laporan backend **H-01** mencatat race condition pada rotasi, dan **H-02** mencatat grace period 10 detik. Di luar grace period, dua refresh paralel dapat dianggap reuse dan mencabut seluruh family.
- `apiUpload` memiliki jalur refresh sendiri (`WeSign_Frontend-version2/src/services/apiUpload.js:106-142`), sehingga upload dan fetch di tab yang sama juga dapat berlomba.
- Tidak ada sinkronisasi logout antar-tab. Logout di tab A tidak langsung memberi tahu tab B; tab B baru bereaksi saat request berikutnya gagal.

**Dampak:**

- Pengguna dengan beberapa tab dapat tiba-tiba logout dari semua tab setelah refresh paralel.
- Upload yang sedang berjalan dapat gagal dan kehilangan progress karena token refresh dicabut.
- Gejala sulit direproduksi dan sulit didiagnosis; pengguna menganggapnya sebagai bug acak.
- Semakin banyak tab atau koneksi lambat, semakin besar kemungkinan race.

**Perbaikan:**

- Gunakan `navigator.locks` (Web Locks API) untuk memilih satu tab sebagai pemimpin refresh. Tab lain menunggu lock selesai, lalu mengulang request dengan kredensial yang berlaku.
- Gunakan `BroadcastChannel` hanya untuk menyiarkan event `session-refreshed` dan `logout`, bukan untuk mengirim pasangan token mentah antar-tab. Setelah migrasi ke cookie HttpOnly, token tidak lagi dapat dibaca JavaScript, sehingga tab lain cukup memperbarui state dan mengulang request.
- Satukan logika refresh `api.js` dan `apiUpload.js` dalam satu modul agar tidak ada dua state refresh independen.
- Siarkan event logout agar semua tab membersihkan state dan navigasi ke login.
- Di server, pertahankan grace period dan idempotensi refresh; jangan mencabut family hanya karena dua request dalam window singkat.

**Verifikasi:**

- Dua tab dengan token kedaluwarsa: hanya satu `POST /auth/refresh-token`; kedua tab retry dan tetap login.
- Upload dan fetch bersamaan setelah 401: satu refresh; keduanya berhasil.
- Logout di tab A: tab B menerima event dan kembali ke login tanpa menunggu request gagal.
- Tidak ada family revocation saat refresh paralel dalam grace period.

**Cross-reference:** `Audit-Authentication.md` H-01 dan H-02.

---

### FE-M-05 - Verifikasi email dengan token tidak valid memicu auto-logout dan menutupi error verifikasi

**Kategori:** Error handling / authentication side effect  
**Severitas:** Sedang  
**Komponen:** `WeSign_Frontend-version2/src/services/api.js`, `WeSign_Frontend-version2/src/features/auth/api/authService.js`, `WeSign_Frontend-version2/src/features/auth/pages/VerifyEmailPage.jsx`

**Bukti:**

- Daftar endpoint yang tidak memicu refresh hanya berisi login, reset-password, dan forgot-password: `skipRefreshEndpoints` (`WeSign_Frontend-version2/src/services/api.js:114-117`) dan `authPublicEndpoints` (`:207-213`). `/auth/verify-email` tidak ada di kedua daftar.
- `verifyEmail` adalah endpoint publik yang mengirim token di body (`WeSign_Frontend-version2/src/features/auth/api/authService.js:32-37`). Token yang tidak valid atau kedaluwarsa menghasilkan 401.
- `VerifyEmailPage` memanggil `verifyEmail` secara otomatis saat mount (`WeSign_Frontend-version2/src/features/auth/pages/VerifyEmailPage.jsx:16-38`).
- Tanpa refresh token, 401 pada `/auth/verify-email` langsung memanggil `handleLogout()` (`WeSign_Frontend-version2/src/services/api.js:122-125`). Dengan refresh token, request di-refresh lalu diulang; jika tetap 401 dan `_retry` sudah true, `handleLogout()` dipanggil karena endpoint tidak ada di `authPublicEndpoints` (`:213`).
- `handleLogout` menghapus storage dan mengirim event `wesign:auth-expired` (`WeSign_Frontend-version2/src/services/api.js:262-295`). `AuthExpiredHandler` lalu navigasi ke `/login?expired=true` (`WeSign_Frontend-version2/src/App.jsx:51-66`).
- Akibatnya, halaman verifikasi yang seharusnya menampilkan "link kedaluwarsa" justru menampilkan pesan sesi berakhir. Jika halaman sempat dimuat saat `UserContext` masih loading (sebelum `GuestRoute` mengetahui user), request verifikasi dapat memicu logout dan menghapus sesi yang valid.

**Dampak:**

- Pengguna yang membuka link verifikasi lama melihat pesan yang salah dan mungkin mengira akunnya bermasalah.
- Link verifikasi yang tidak valid dapat menjadi cara memaksa logout pengguna jika halaman berhasil dimuat dalam kondisi tertentu.
- Pengalaman onboarding memburuk; pengguna perlu meminta link baru tanpa penjelasan yang jelas.
- Endpoint publik lain, seperti `/auth/register`, juga tidak masuk daftar pengecualian. Saat ini register jarang mengembalikan 401, tetapi kontraknya sama rentan.

**Perbaikan:**

- Tambahkan `/auth/verify-email` dan `/auth/register` ke `skipRefreshEndpoints` dan `authPublicEndpoints`.
- Perlakukan 401 dari endpoint verifikasi sebagai kegagalan verifikasi, bukan kegagalan sesi. Jangan panggil `handleLogout` untuk endpoint publik.
- Tampilkan pesan spesifik dari backend, misalnya "Link verifikasi sudah kedaluwarsa. Minta link baru." dan sediakan tombol minta ulang.
- Tambahkan test: token invalid, token kedaluwarsa, dan token valid; pastikan `localStorage` tidak berubah dan tidak ada navigasi ke `/login`.

**Verifikasi:**

- Buka `/verify-email?token=invalid` saat logout: tetap di halaman verifikasi, pesan error tampil, tidak ada redirect.
- Buka link yang sama saat login: sesi tidak terhapus.
- Token valid: status sukses dan tautan ke login.
- `handleLogout` tidak terpanggil pada endpoint verifikasi.

**Cross-reference:** `Audit-Authentication.md` M-07.

---

### FE-M-06 - Token reset dan verifikasi berada di query string tanpa Referrer-Policy dan pembersihan history

**Kategori:** Sensitive token in URL  
**Severitas:** Sedang  
**Komponen:** `WeSign_Frontend-version2/src/features/auth/hooks/useResetPassword.js`, `WeSign_Frontend-version2/src/features/auth/pages/VerifyEmailPage.jsx`, `WeSign_Frontend-version2/index.html`, `Backend-DigiSign/src/repository/prisma/PrismaAuthRepository.js`

**Bukti:**

- Reset password membaca token dari query parameter: `searchParams.get('token')` (`WeSign_Frontend-version2/src/features/auth/hooks/useResetPassword.js:37-38`).
- Backend membentuk link reset dengan `?token=` (`Backend-DigiSign/src/repository/prisma/PrismaAuthRepository.js:633-638`). Token reset berlaku 15 menit dan single-use (`:538-572`, `:633-638`).
- Verifikasi email juga membaca token dari query parameter (`WeSign_Frontend-version2/src/features/auth/pages/VerifyEmailPage.jsx:8-9`). Backend membentuk link verifikasi dengan `?token=` dan masa berlaku 24 jam (`Backend-DigiSign/src/repository/prisma/PrismaAuthRepository.js:186-192`).
- `VerifyEmailPage` langsung memanggil endpoint verifikasi saat mount (`WeSign_Frontend-version2/src/features/auth/pages/VerifyEmailPage.jsx:26-37`). Link preview scanner atau prefetcher yang mengeksekusi JavaScript dapat mengonsumsi token sebelum pengguna menekan link.
- Setelah verifikasi sukses atau gagal, token tetap berada di URL dan history browser. Tidak ada `history.replaceState` atau navigasi yang membersihkan query (`WeSign_Frontend-version2/src/features/auth/pages/VerifyEmailPage.jsx:28-34`).
- `useResetPassword` baru melakukan navigasi ke `/login` setelah 3 detik (`WeSign_Frontend-version2/src/features/auth/hooks/useResetPassword.js:90-93`), dan entry history lama dengan token tetap ada.
- `index.html` tidak menetapkan `Referrer-Policy` (`WeSign_Frontend-version2/index.html:1-30`). Browser modern default `strict-origin-when-cross-origin` tidak mengirim query ke origin lain, tetapi URL lengkap tetap dapat muncul di history, log proxy, screenshot, dan link yang dibagikan.
- Tidak ada mekanisme exchange token sekali pakai dari URL ke sesi halaman.

**Dampak:**

- Token reset yang bocor dalam window 15 menit dapat dipakai untuk mengganti password korban. Token verifikasi yang bocor dalam window 24 jam dapat dipakai untuk memverifikasi email yang bukan milik penyerang, atau dikonsumsi lebih dulu.
- Token dapat tersimpan di history browser perangkat bersama, sinkronisasi browser, dan log akses.
- Link yang tidak sengaja dibagikan atau di-screenshot membawa token asli.
- Auto-submit pada halaman verifikasi memperbesar risiko konsumsi oleh scanner.

**Perbaikan:**

- Setelah membaca token, segera panggil `history.replaceState` untuk menghapus query dari URL sebelum request dikirim.
- Gunakan URL fragment (`#token`) atau form POST satu kali dari email, bukan query string. Fragment tidak dikirim ke server atau referrer.
- Set `Referrer-Policy: no-referrer` pada halaman auth, atau minimal `strict-origin-when-cross-origin` di seluruh aplikasi.
- Ganti auto-submit verifikasi dengan tombol "Verifikasi Email" agar scanner tidak mengonsumsi token. Jika tetap auto-submit, tambahkan proteksi interaksi pengguna.
- Setelah sukses, hapus token dari state dan history; jangan hanya menampilkan pesan sukses.
- Pertahankan TTL pendek dan single-use di backend; pertimbangkan binding token ke user agent atau hash perangkat.

**Verifikasi:**

- Setelah halaman dimuat, URL di address bar tidak mengandung `token`.
- History browser tidak menyimpan URL bertoken.
- Request ke domain lain tidak membawa query token di `Referer`.
- Scanner yang hanya melakukan GET tidak mengonsumsi token verifikasi.
- Token reset tidak dapat dipakai dua kali.

**Cross-reference:** `Audit-Authentication.md` M-07.

---

### FE-M-07 - Lima kerentanan dependensi produksi, termasuk `react-router` 7.13.2

**Kategori:** Supply chain / dependency management  
**Severitas:** Sedang  
**Komponen:** `WeSign_Frontend-version2/package.json`, `WeSign_Frontend-version2/package-lock.json`

**Bukti:**

- `npm audit --omit=dev --json` pada 26 Oktober 2026 melaporkan 5 kerentanan: 4 tinggi dan 1 sedang, dari 85 dependensi produksi. Exit code 1.
- `npm ls react-router-dom react-router --depth=1` menunjukkan `react-router-dom@7.13.2` dan `react-router@7.13.2`. `package.json` mencantumkan `^7.13.2` (`WeSign_Frontend-version2/package.json:26`).
- Advisory yang relevan:
  - `GHSA-49rj-9fvp-4h2h` - arbitrary constructor invocation pada turbo-stream, CVSS 8.1. Membutuhkan RSC; tidak dipakai SPA ini.
  - `GHSA-qwww-vcr4-c8h2` - RSC Mode CSRF bypass. Membutuhkan RSC; tidak berlaku untuk SPA, tetapi menetapkan batas upgrade minimal 7.18.2.
  - `GHSA-8x6r-g9mw-2r78`, `GHSA-rxv8-25v2-qmq8`, `GHSA-chx6-hx7r-mcp5` - DoS pada manifest, single-fetch, dan route matching. Sebagian besar SSR/data router.
  - `GHSA-84g9-w2xq-vcv6` - CSRF pada PUT/PATCH/DELETE document request. Data router tidak dipakai.
  - `GHSA-wrjc-x8rr-h8h6` dan `GHSA-2j2x-hqr9-3h42` - open redirect melalui backslash dan path `//`. Ini dapat relevan pada `navigate` dan `Link`.
  - `GHSA-h8fp-f39c-q6mh` dan `GHSA-337j-9hxr-rhxg` - XSS/constructor injection pada RSC/SSR. Tidak berlaku untuk SPA murni.
- `ws` 8.18.3 dan `socket.io-parser` 4.2.6 juga masuk daftar. `ws` umumnya dipakai di server, sedangkan browser memakai WebSocket native; `socket.io-parser` berjalan di klien dan dapat terkena paket malformed dari server.
- Hingga audit ini, tidak ada workflow CI yang terlihat menjalankan `npm audit` atau pembaruan dependensi otomatis.

**Dampak:**

- Jika advisory open redirect dapat dieksploitasi melalui `navigate(fromPath)` di `useLogin` (`WeSign_Frontend-version2/src/features/auth/hooks/useLogin.js:55-58`, `:100`), pengguna dapat diarahkan ke situs phishing setelah login.
- Advisory DoS dan RCE sebagian besar tidak berlaku pada SPA tanpa SSR/RSC, tetapi tetap menandakan dependensi berada di versi rentan dan akan menjadi lebih berbahaya jika fitur SSR ditambahkan.
- `npm audit` gagal, sehingga pipeline yang menerapkan `npm audit` sebagai gate akan memblokir build.
- Paket yang tidak diperbarui meningkatkan risiko kerentanan berikutnya dan mempersulit audit berikutnya.

**Perbaikan:**

- Upgrade `react-router-dom` ke versi yang menutup seluruh advisory, minimal 7.18.2, dan sesuaikan breaking change.
- Jalankan `npm audit fix` untuk `ws`, `socket.io-parser`, dan `engine.io-client`; verifikasi kompatibilitas `socket.io-client`.
- Tambahkan Dependabot atau Renovate, serta langkah `npm audit --omit=dev` di CI dengan kebijakan yang disepakati.
- Tambahkan validasi path redirect di `useLogin`: hanya izinkan path yang diawali `/` dan bukan `//`, atau gunakan allowlist route internal.
- Review lockfile dan hapus dependensi yang tidak dipakai.

**Verifikasi:**

- `npm audit --omit=dev` melaporkan 0 tinggi dan 0 kritis.
- `npm ls react-router-dom react-router` menunjukkan versi yang tidak berada di rentang rentan.
- Login, navigasi, PDF preview, dan socket tetap berfungsi setelah upgrade.
- Test open redirect dengan path `//evil.example` tidak meninggalkan origin aplikasi.
- CI menjalankan audit dan gagal jika ada high/critical baru.

**Cross-reference:** `Audit-Authentication.md` H-07. H-07 adalah snapshot backend; FE-M-07 adalah snapshot frontend dan tidak menggantikan H-07.

## 5. Temuan Rendah

| ID | Temuan | Bukti | Dampak | Perbaikan | Verifikasi |
|---|---|---|---|---|---|
| FE-L-01 | UI masih membedakan `USER_NOT_FOUND` dan meneruskan pesan register mentah | `WeSign_Frontend-version2/src/features/auth/hooks/useLogin.js:110-127`; `WeSign_Frontend-version2/src/features/auth/hooks/useRegister.js:119-120` | Jika backend mengembalikan `USER_NOT_FOUND` atau pesan "email sudah terdaftar", penyerang dapat memetakan akun. Saat ini login backend memakai `INVALID_CREDENTIALS`, sehingga jalur login belum terbukti | Gunakan pesan generik untuk login dan register; log kode asli hanya di server | Login/register dengan email terdaftar dan tidak terdaftar menghasilkan pesan yang sama |
| FE-L-02 | Checkbox `rememberMe` tidak memiliki efek | `WeSign_Frontend-version2/src/features/auth/components/LoginForm.jsx:91-101`; `WeSign_Frontend-version2/src/features/auth/hooks/useLogin.js:81`; `Backend-DigiSign/src/controllers/authController.js:43-44` | Pengguna mengira sesi lebih pendek atau lebih panjang sesuai pilihan, padahal refresh token selalu 7 hari | Implementasikan `rememberMe` di backend dan frontend, atau hapus checkbox | Pilihan tidak dicentang menghasilkan sesi pendek; pilihan dicentang menghasilkan sesi panjang sesuai kontrak |
| FE-L-03 | Test auth hanya 3 dan salah satu selector tidak cocok | `WeSign_Frontend-version2/tests/auth.spec.js:5-15`; `WeSign_Frontend-version2/src/features/auth/pages/LoginPage.jsx:9` | Test pertama mencari `"Selamat Datang Kembali!"`, sedangkan judul halaman adalah `"Selamat Datang Kembali."`; test pertama akan gagal jika dijalankan. Tidak ada test token, refresh, OAuth, atau XSS | Perbaiki selector, gunakan role/test id, tambahkan test unit untuk `api.js` dan E2E untuk refresh/OAuth | `npx playwright test tests/auth.spec.js` lulus di empat project; test baru menutup refresh gagal, token storage, dan OAuth |
| FE-L-04 | `GuestRoute` menyusun URL join tanpa encoding dan merender children saat loading | `WeSign_Frontend-version2/src/components/Auth/GuestRoute.jsx:18-27`; bandingkan `WeSign_Frontend-version2/src/features/auth/hooks/useLogin.js:98` | Token dengan karakter reserved dapat terpotong; saat loading, halaman login dapat berkedip untuk user yang sudah login | Gunakan `encodeURIComponent` dan tampilkan loading state, bukan children | Token dengan karakter `+`, `/`, `=` tetap utuh; tidak ada flash login |
| FE-L-05 | Logging auth cukup verbose untuk produksi | `WeSign_Frontend-version2/src/services/api.js:119`, `:139`, `:180`, `:185`, `:192`, `:239-245`; `WeSign_Frontend-version2/src/features/auth/api/authService.js:119`; `WeSign_Frontend-version2/src/context/UserContext.jsx:58`, `:74` | Endpoint, status user, dan stack trace masuk console; tidak berisi token, tetapi membantu fingerprinting dan noise | Gunakan level log yang dapat dikonfigurasi; redaksi endpoint sensitif; matikan stack di production | Build production tidak menampilkan stack atau detail internal di console |

## 6. Kontrol Keamanan yang Sudah Baik

- Validasi email dan nama di klien konsisten dengan batas backend: panjang email, local part, TLD, dan nama 2-100 karakter (`WeSign_Frontend-version2/src/utils/sanitize.js:56-90`).
- Validasi kekuatan password mencakup minimal 8 karakter, maksimal 128, angka, huruf besar, dan huruf kecil (`WeSign_Frontend-version2/src/utils/sanitize.js:98-121`). Password tidak disanitasi sebelum dikirim, sehingga karakter khusus tidak dirusak.
- `sanitizeText` dan `sanitizeEmail` membuang karakter berisiko, dan React melakukan escaping default. Tidak ditemukan `dangerouslySetInnerHTML` atau manipulasi DOM mentah di seluruh `src`.
- Forgot password memakai pesan generik dan cooldown 60 detik di `sessionStorage` (`WeSign_Frontend-version2/src/features/auth/hooks/useForgotPassword.js:11-12`, `:76-122`). Ini mengurangi spam dan tidak membocorkan keberadaan akun.
- Form login memiliki peringatan Caps Lock yang dapat diakses (`WeSign_Frontend-version2/src/features/auth/components/LoginForm.jsx:79-89`).
- `apiFetch` memiliki timeout 15 detik, `cache: no-store`, header CSRF untuk metode modifikasi, dan pemetaan error yang konsisten (`WeSign_Frontend-version2/src/services/api.js:55-111`, `:208-231`).
- `apiUpload` memberikan progress upload dan pesan error yang lebih spesifik (`WeSign_Frontend-version2/src/services/apiUpload.js:20-42`, `:74-82`).
- `ProtectedRoute` menunggu validasi profil sebelum merender halaman dan menyediakan modal untuk idle/max session (`WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx:62-123`).
- `UserContext` memaksa logout untuk status `SUSPENDED`, `DISABLED`, atau status non-aktif (`WeSign_Frontend-version2/src/context/UserContext.jsx:56-66`).
- Backend sudah memiliki OAuth state 32 byte di cookie HttpOnly, rotasi refresh token, deteksi reuse, dan cookie sesi HttpOnly (`Audit-Authentication.md`, bagian kontrol keamanan).
- Tidak ada secret atau kredensial yang ditemukan di source frontend. API produksi memakai HTTPS (`WeSign_Frontend-version2/src/config/env.js:30-31`).

## 7. Hasil Pengujian dan Celah Test

### 7.1 Pemeriksaan Statis

| Pemeriksaan | Hasil |
|---|---|
| `npm audit --omit=dev --json` | 5 kerentanan: 4 tinggi, 1 sedang |
| `npm ls react-router-dom react-router --depth=1` | 7.13.2 dan 7.13.2 |
| Pencarian `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`, `document.write` | Tidak ditemukan |
| Pencarian header CSP, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS | Tidak ditemukan |
| Pencarian `BroadcastChannel`, `navigator.locks`, listener `storage` | Tidak ditemukan |
| Pembacaan `tests/auth.spec.js` | 3 test; selector judul login tidak cocok dengan `LoginPage.jsx:9` |
| Pembacaan `playwright.config.js` | 4 project: Chromium, Firefox, WebKit, Mobile Safari; `baseURL` localhost:5173 |

Test Playwright tidak dijalankan karena membutuhkan backend lokal yang aktif dan kredensial uji. Temuan FE-L-03 diverifikasi secara statis dari perbandingan selector dan teks halaman.

### 7.2 Celah Test

| Area | Status | Test yang disarankan |
|---|---|---|
| Penyimpanan token | Tidak ada | Login lalu pastikan tidak ada token di `localStorage` setelah migrasi cookie |
| Refresh sukses | Tidak ada | Access token kedaluwarsa, refresh berhasil, request retry tepat sekali |
| Refresh gagal | Tidak ada | Refresh 500/timeout, semua request reject, kembali ke login tanpa loop |
| Refresh paralel | Tidak ada | Dua tab dan upload + fetch, hanya satu refresh |
| OAuth | Tidak ada | Login Google, cookie HttpOnly, reload, logout |
| Verify email invalid | Tidak ada | Token invalid tidak memicu logout |
| Reset password | Tidak ada | Token valid, kedaluwarsa, dan sudah dipakai |
| Sesi idle dan 10 jam | Tidak ada | Idle 1 jam dan batas 10 jam ditolak server |
| Header keamanan | Tidak ada | CSP, frame-ancestors, referrer policy aktif |
| XSS dan token theft | Tidak ada | Simulasi XSS tidak dapat membaca token setelah migrasi cookie |
| Logout gagal server | Tidak ada | Revoke gagal, UI memberi peringatan, token lokal dibersihkan |
| Aksesibilitas form | Sebagian | Label, error live region, dan fokus setelah error |

## 8. Rencana Remediasi

### P0 - Hari Ini

1. **FE-H-03:** Tambahkan listener `wesign:auth-expired` dan `wesign:auth-cleanup` di `UserContext` yang memanggil `clearUser()`. Pastikan `GuestRoute` tidak melakukan redirect berdasarkan `user` basi. Tambahkan E2E reproduksi loop.
2. **FE-H-01 (tahap 1):** Hentikan penyimpanan refresh token di `localStorage`. Pindahkan refresh ke cookie HttpOnly atau, jika belum memungkinkan, gunakan refresh cookie dan simpan access token hanya di memori. Hapus token dari body response untuk klien browser.
3. **FE-H-04:** Reject semua subscriber saat refresh gagal, tambahkan timeout pada refresh, dan reset `isRefreshing` di `finally`. Terapkan pada `api.js` dan `apiUpload.js`.

### P1 - 1-3 Hari

4. **FE-H-02:** Pilih same-site custom domain, `SameSite=None`, atau BFF. Aktifkan `credentials: "include"` dan `xhr.withCredentials`. Bootstrap dari `/auth/me`, bukan `localStorage`. Tambahkan tombol Google.
5. **FE-M-01:** Tambahkan security header di `vercel.json`, mulai dengan CSP report-only. Pindahkan inline theme script atau beri hash.
6. **FE-M-03:** Satukan lifecycle logout dalam `sessionManager`, selalu revoke ke server, dan hapus duplikasi key.
7. **FE-M-05:** Tambahkan `/auth/verify-email` dan `/auth/register` ke endpoint publik yang tidak memicu refresh/logout.
8. **FE-M-07:** Upgrade `react-router-dom` dan dependensi `ws`/`socket.io-parser`; jalankan audit di CI.

### P2 - 1-2 Minggu

9. **FE-M-02:** Tambahkan batas sesi absolut dan idle di server, lalu tampilkan status dari `/auth/me`.
10. **FE-M-04:** Implementasikan Web Locks atau BroadcastChannel untuk refresh lintas tab.
11. **FE-M-06:** Hapus token dari URL setelah dibaca, gunakan fragment atau POST, dan set `Referrer-Policy`.
12. **FE-L-01 s.d. FE-L-05:** Perbaiki pesan generik, `rememberMe`, test, encoding, dan logging.
13. **Test:** Tambahkan unit test `api.js` dan E2E untuk seluruh alur auth. Jadikan test sebagai gate CI.

## 9. Checklist Verifikasi Perbaikan

Status per 26 Oktober 2026, setelah remediasi. Legenda: `[x]` terpenuhi dan terverifikasi statis/build; `[~]` kode sudah diterapkan tetapi memerlukan verifikasi runtime produksi; `[ ]` belum dikerjakan.

| ID | Item verifikasi | Status | Bukti dan catatan |
|---|---|---|---|
| FE-H-01 | Tidak ada access/refresh token di `localStorage`; cookie HttpOnly dipakai | [x] | `sessionManager.js` tidak menyimpan token; `api.js`, `apiUpload.js`, dan `authService.js` memakai `credentials: "include"`. Key lama hanya dibersihkan oleh `clearLegacyAuthStorage()` |
| FE-H-02 | OAuth dan sesi cookie berfungsi di domain production; reload mempertahankan sesi | [~] | Tombol Google, callback cookie, bootstrap `/auth/me`, dan `SameSite=None; Secure` sudah diterapkan. Uji round-trip Google dan cookie lintas domain belum dapat dijalankan tanpa kredensial/staging |
| FE-H-03 | Forced logout berakhir stabil di `/login`; `user` menjadi null | [x] | `UserContext.jsx` mendengarkan `wesign:auth-cleanup` dan `wesign:auth-expired`; `App.jsx` tidak navigasi dari path publik; `ProtectedRoute` memanggil `clearUser()` sebelum logout |
| FE-H-04 | Refresh gagal/timeout menolak semua request; state refresh reset | [x] | `sessionManager.js` memakai timeout 10 detik, `AbortController`, epoch guard, dan single-flight `refreshPromise`; kegagalan diteruskan ke pemanggil |
| FE-M-01 | CSP, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS aktif | [x] | `vercel.json` memuat CSP, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, COOP, dan `nosniff`; inline theme script dipindah ke `public/theme-init.js`. Header aktual baru terlihat setelah deploy |
| FE-M-02 | Batas 10 jam dan idle 1 jam ditegakkan server | [x] | Klaim `session_started_at` dan `remember_me` ditambahkan di access/refresh JWT; `PrismaAuthRepository` menolak refresh pada batas absolut/idle, `authMiddleware` menolak access token lewat 10 jam, dan `socketHandler.js` menolak handshake serta memutus socket pada batas absolut |
| FE-M-03 | Logout mencoba revoke dan tidak fail-open diam-diam; semua key terhapus; satu navigasi | [x] | `sessionManager.logoutSession()` memusatkan cleanup, mencoba revoke dengan CSRF, memperlakukan 401 sebagai sudah logout, dan mengembalikan `false` bila revoke tidak terkonfirmasi; backend meneruskan kegagalan DB; `DashboardLayout` menampilkan peringatan |
| FE-M-04 | Refresh lintas tab diserialisasi; logout tersinkron | [x] | Web Locks `wesign:session-refresh`, `BroadcastChannel`, single-flight per tab, dan guard `logoutInProgress` mencegah rotasi paralel serta refresh yang menulis ulang sesi setelah logout |
| FE-M-05 | Token verifikasi invalid tidak memicu logout | [x] | `/auth/verify-email`, `/auth/register`, `/auth/forgot-password`, dan `/auth/reset-password` ada di `PUBLIC_AUTH_ENDPOINTS` serta daftar path publik `App.jsx` |
| FE-M-06 | Token tidak tersisa di URL, history, atau referrer | [x] | `urlToken.js` membaca fragment (fallback query lama) lalu `history.replaceState` menghapus token; halaman verify memakai tombol eksplisit; `Referrer-Policy` dipasang di `index.html` dan `vercel.json` |
| FE-M-07 | `npm audit --omit=dev` tanpa high/critical | [x] | 0 kerentanan dari 85 dependensi produksi; `react-router-dom` 7.18.2, `ws` 8.22.0, `socket.io-parser` 4.2.7 |
| FE-L-01 | Pesan login/register generik | [x] | `useLogin.js` memetakan `INVALID_CREDENTIALS` dan `USER_NOT_FOUND` ke pesan yang sama; `useRegister.js` hanya meneruskan error validasi, bukan pesan "email sudah terdaftar" |
| FE-L-02 | `rememberMe` berfungsi atau dihapus | [x] | `rememberMe` menentukan refresh cookie persisten vs session cookie; batas absolut tetap 10 jam di server |
| FE-L-03 | Test auth lulus dan menutup refresh/OAuth/token | [ ] | 3 test Playwright lama lulus di Chromium, tetapi belum mencakup cookie, refresh, OAuth, idle, atau batas 10 jam. Test login salah kredensial hanya menguji banner error saat backend tidak tersedia |
| FE-L-04 | Token join ter-encode; tidak ada flash login | [x] | `GuestRoute.jsx` dan `useLogin.js` memakai `encodeURIComponent`; key join dipusatkan di `sessionKeys.js`; redirect pending join dilakukan setelah sesi terbentuk |
| FE-L-05 | Log production tidak memuat stack/detail internal | [x] | `logger.js` hanya mengeluarkan `message`; pemanggil auth/services mencatat `err.message`, bukan objek error/stack; `info`/`debug` hanya aktif di development |

### 9.1 Ringkasan Perubahan Kode

| Area | File utama | Perubahan |
|---|---|---|
| Siklus sesi frontend | `src/services/sessionManager.js`, `src/services/api.js`, `src/services/apiUpload.js` | Cookie-only, CSRF di memori, refresh single-flight + timeout, sinkronisasi lintas tab, logout/expiry terpusat |
| Bootstrap dan guard | `src/context/UserContext.jsx`, `src/components/Auth/ProtectedRoute.jsx`, `src/components/Auth/GuestRoute.jsx`, `src/App.jsx` | Bootstrap `/auth/me`, listener cleanup, expiry mencabut sesi server, path publik diperluas |
| Auth UI | `src/features/auth/*`, `src/components/Layout/DashboardLayout.jsx` | Tombol Google, error OAuth, pesan generik, logout dengan peringatan bila revoke gagal |
| Token di URL | `src/utils/urlToken.js`, halaman verify/reset | Token dari fragment, dibersihkan dari history, verify memakai tombol |
| Backend cookie | `src/controllers/authController.js`, `src/utils/authCookieHelper.js`, `src/routes/authRoutes.js` | Set/clear cookie, refresh berbasis cookie (fallback body untuk kompatibilitas), logout tanpa access token valid |
| Backend sesi dan CSRF | `src/repository/prisma/PrismaAuthRepository.js`, `src/middleware/authMiddleware.js`, `src/middleware/csrfMiddleware.js`, `src/socket/socketHandler.js` | Klaim sesi 10 jam/1 jam, HS256-only, CSRF terikat `userId`, socket diputus pada batas absolut |
| Header dan dependensi | `vercel.json`, `index.html`, `public/theme-init.js`, `package.json` | CSP/security header, script eksternal, upgrade dan `overrides` |

## 10. Verifikasi Setelah Remediasi

Perintah dan hasil yang dijalankan pada 26 Oktober 2026:

| Pemeriksaan | Hasil |
|---|---|
| `Get-Content vercel.json -Raw \| ConvertFrom-Json` | Lulus; JSON valid |
| `npm run build` (frontend) | Lulus; output produksi terbentuk tanpa peringatan engine Vite 8 |
| Runtime Node.js | `node -v` = 24.22.1, `npm -v` = 11.19.1; import `bcrypt`, `@prisma/client`, `@signpdf/signpdf`, Vite, dan React DOM berhasil |
| ESLint frontend pada file yang disentuh | Bersih, kecuali error lama `react-refresh/only-export-components` di `src/context/UserContext.jsx:14` |
| Jest `AuthUseCases.test.js` | 13 test lulus, termasuk regresi logout yang meneruskan kegagalan revoke |
| Jest `authMiddleware.softDelete.test.js` + `EmailNormalization.test.js` | 7 test lulus (total 20) |
| Playwright `tests/auth.spec.js` (chromium) | 3 test lulus tanpa backend. Test login salah kredensial lolos karena request jaringan gagal dan banner error tetap tampil; ini bukan bukti verifikasi kredensial server |
| ESLint backend pada file yang disentuh | Lulus tanpa output |
| Harness CSRF manual | Token user A + access user A: diterima; token A + access user B: ditolak; access invalid: binding dilewati dan route terproteksi tetap menolak |
| `npm audit --omit=dev` | 0 kerentanan pada 85 dependensi produksi |
| `npm ls ws socket.io-parser react-router react-router-dom` | `ws@8.22.0 overridden`, `socket.io-parser@4.2.7 overridden`, `react-router@7.18.2`, `react-router-dom@7.18.2` |

Belum diverifikasi secara dinamis karena tidak ada akses backend/staging, database, Redis, atau kredensial Google:

- Atribut cookie aktual di production (`Secure`, `SameSite=None`, domain, masa berlaku).
- Round-trip Google OAuth dan pemulihan sesi setelah reload.
- Penegakan idle 1 jam dan absolut 10 jam dengan jam nyata.
- Refresh paralel lintas tab dan logout lintas tab dengan server aktif.
- Header CSP yang benar-benar diterima browser dan tidak memblokir aset produksi.
- Pencabutan refresh token di server saat logout sukses/gagal.

### 10.1 Catatan Deployment

- Deploy backend dan frontend bersamaan. Backend tidak lagi mengirim access/refresh token di body login/refresh, jadi frontend lama yang masih mengharapkan token di body akan gagal.
- Pastikan `FRONTEND_URL`/`CLIENT_URL` dan origin CORS production menunjuk ke domain Vercel yang benar. Cookie lintas situs memerlukan HTTPS dan `SameSite=None; Secure`.
- Fallback Bearer di `authMiddleware` masih ada untuk masa transisi. Hapus setelah E2E cookie auth lulus dan tidak ada klien lama yang memakainya.
- Rotasi kredensial `.env.example` bukan bagian remediasi frontend ini; lihat catatan terpisah pada serah terima.

## 11. Batasan Audit

- Ini bukan penetration test. Temuan berbasis review statis dan audit dependensi; belum ada exploit yang dijalankan.
- Tidak ada akses ke backend production, database, Redis, Supabase, atau lingkungan staging. Perilaku cookie, CORS, dan OAuth perlu diverifikasi di staging.
- Tidak ada pengujian XSS. Klaim bahwa XSS dapat mencuri token adalah analisis dampak, bukan bukti eksekusi.
- Tidak ada pengujian browser terhadap CSP, clickjacking, atau refresh lintas tab pada saat audit. Setelah remediasi, 3 test Playwright lama lulus di Chromium tanpa backend; test tersebut belum memverifikasi alur cookie, refresh, OAuth, idle, atau batas absolut.
- Nomor baris mengacu pada working tree 26 Oktober 2026 dan dapat bergeser setelah perubahan.
- FE-M-07 mencerminkan snapshot `npm audit` pada tanggal audit. Advisory baru atau perubahan versi dapat mengubah hasil. Setelah remediasi, audit produksi bersih, tetapi 11 kerentanan dev-only masih dilaporkan oleh `npm install`.
- FE-L-03 tetap terbuka: cakupan test auth belum memadai untuk cookie, refresh, OAuth, idle, dan batas absolut.
- Laporan ini tidak mengubah status **K-01** pada `Audit-UserProfile.md`. K-01 (mass assignment `isSuperAdmin`) masih terbuka di source dan tetap menjadi prioritas P0 global di luar lingkup frontend.
- Tidak ada audit hukum PP 71/2019, UU PDP, atau kewajiban notifikasi insiden.

## Lampiran A - Peta File yang Diaudit

| File | Peran | Baris |
|---|---|---:|
| `WeSign_Frontend-version2/src/features/auth/api/authService.js` | Login, register, verify, logout, reset, CSRF | 154 |
| `WeSign_Frontend-version2/src/features/auth/components/LoginForm.jsx` | Form login, Caps Lock, rememberMe | 131 |
| `WeSign_Frontend-version2/src/features/auth/components/RegisterForm.jsx` | Form register dan indikator password | 246 |
| `WeSign_Frontend-version2/src/features/auth/components/ForgotPasswordForm.jsx` | Form forgot password | 96 |
| `WeSign_Frontend-version2/src/features/auth/components/ResetPasswordForm.jsx` | Form reset password | 177 |
| `WeSign_Frontend-version2/src/features/auth/hooks/useLogin.js` | Logika login dan redirect | 152 |
| `WeSign_Frontend-version2/src/features/auth/hooks/useRegister.js` | Logika register | 153 |
| `WeSign_Frontend-version2/src/features/auth/hooks/useForgotPassword.js` | Cooldown dan pesan generik | 132 |
| `WeSign_Frontend-version2/src/features/auth/hooks/useResetPassword.js` | Token query dan redirect | 126 |
| `WeSign_Frontend-version2/src/features/auth/hooks/useCapsLockDetect.js` | Deteksi Caps Lock | 37 |
| `WeSign_Frontend-version2/src/features/auth/pages/LoginPage.jsx` | Halaman login | 21 |
| `WeSign_Frontend-version2/src/features/auth/pages/RegisterPage.jsx` | Halaman register | 21 |
| `WeSign_Frontend-version2/src/features/auth/pages/ForgotPasswordPage.jsx` | Halaman forgot password | 21 |
| `WeSign_Frontend-version2/src/features/auth/pages/ResetPasswordPage.jsx` | Halaman reset password | 21 |
| `WeSign_Frontend-version2/src/features/auth/pages/VerifyEmailPage.jsx` | Verifikasi email dari query token | 102 |
| `WeSign_Frontend-version2/src/services/api.js` | Fetch wrapper, token, refresh, logout, error | 337 |
| `WeSign_Frontend-version2/src/services/apiUpload.js` | XHR upload, refresh duplikat, logout | 191 |
| `WeSign_Frontend-version2/src/context/UserContext.jsx` | Bootstrap user, status guard, clearUser | 122 |
| `WeSign_Frontend-version2/src/components/Auth/ProtectedRoute.jsx` | Auth guard, max session, idle | 152 |
| `WeSign_Frontend-version2/src/components/Auth/GuestRoute.jsx` | Redirect user login dan pending join | 35 |
| `WeSign_Frontend-version2/src/App.jsx` | Route auth dan handler auth-expired | 178 |
| `WeSign_Frontend-version2/src/utils/sanitize.js` | Sanitasi dan validasi | 121 |
| `WeSign_Frontend-version2/src/config/env.js` | API base URL dan validasi | 87 |
| `WeSign_Frontend-version2/src/config/timeouts.js` | Timeout dan delay auth | 124 |
| `WeSign_Frontend-version2/src/config/sessionKeys.js` | Key sessionStorage | 17 |
| `WeSign_Frontend-version2/index.html` | Entry HTML, font, inline theme | 35 |
| `WeSign_Frontend-version2/vercel.json` | Rewrite SPA, tanpa header | 8 |
| `WeSign_Frontend-version2/tests/auth.spec.js` | Test auth Playwright | 46 |
| `WeSign_Frontend-version2/playwright.config.js` | Konfigurasi browser dan web server | 60 |
| `Backend-DigiSign/src/controllers/authController.js` | Kontrak login, refresh, logout, OAuth | 229 |
| `Backend-DigiSign/src/utils/authCookieHelper.js` | Opsi cookie HttpOnly | 59 |
| `Backend-DigiSign/src/middleware/authMiddleware.js` | Prioritas cookie dan fallback Bearer | 155 |
| `Backend-DigiSign/src/routes/authRoutes.js` | Route auth publik dan privat | 47 |
| `Backend-DigiSign/src/middleware/csrfMiddleware.js` | CSRF token dan validasi | 195 |
| `Backend-DigiSign/src/app.js` | CORS, body parser, urutan middleware | 237 |
| `Backend-DigiSign/src/repository/prisma/PrismaAuthRepository.js` | Token reset/verify dan refresh | 851 |
| `Backend-DigiSign/docs/audit/Audit-Authentication.md` | Laporan backend dan cross-reference | 710 |
| `Backend-DigiSign/docs/audit/Audit-UserProfile.md` | K-01 mass assignment | 1145 |
| `Backend-DigiSign/docs/audit/pending-audit.md` | Backlog audit backend | 435 |
