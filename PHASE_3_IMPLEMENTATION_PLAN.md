# Rencana Implementasi Fase 3: Google OAuth dan Transport Sesi

## Status dan keputusan

Status dokumen: rencana sebelum implementasi. Belum ada perubahan kode yang dilakukan oleh dokumen ini.

Fase 3 memakai cookie sesi `HttpOnly` sebagai kontrak backend. Access token dan refresh token tidak boleh dikirimkan melalui URL, response JSON login, atau mekanisme pertukaran kode Redis. Frontend akan menyesuaikan kontrak ini pada pekerjaan terpisah.

Pilihan ini menggantikan pola lama yang mengirim access token dan refresh token ke halaman frontend melalui query string. Pola cookie menjaga token tidak dapat dibaca JavaScript, browser history, dan header referer.

## Ruang lingkup

Termasuk:

- Validasi email Google yang benar-benar terverifikasi.
- Account linking berdasarkan identitas Google yang stabil, yaitu `googleId`.
- Penanganan collision Google ID dan email secara eksplisit.
- Penghapusan retry pada pertukaran authorization code Google.
- Transport sesi backend melalui cookie `HttpOnly`.
- Penyesuaian autentikasi HTTP, refresh, logout, Socket.IO, CORS, dan CSRF agar bekerja dengan cookie.
- Test unit dan integrasi backend untuk setiap jalur keamanan di atas.

Tidak termasuk:

- Perubahan source code frontend.
- Redis one-time exchange code. Opsi ini tidak dipakai karena backend memakai cookie sesi langsung.
- Evaluasi OAuth langsung terhadap akun Google produksi.

## Kontrak sesi target

| Komponen | Kontrak setelah Fase 3 |
| --- | --- |
| Access token | Cookie `wesign_access`, `HttpOnly`, masa berlaku 15 menit. |
| Refresh token | Cookie `wesign_refresh`, `HttpOnly`, masa berlaku 7 hari. |
| Login lokal | Backend memasang kedua cookie dan tidak mengembalikan token sesi dalam JSON. |
| Callback Google | Backend memasang kedua cookie, lalu redirect tanpa token dan tanpa kode sesi. |
| Refresh sesi | Backend membaca refresh token dari cookie, merotasi token, lalu mengganti kedua cookie. |
| Logout | Backend mencabut refresh token dan menghapus kedua cookie. |
| API privat | `authMiddleware` membaca access token dari cookie. |
| Socket.IO | Server membaca access token dari header cookie handshake, bukan token dari `handshake.auth`. |

Nama cookie tidak memakai awalan `__Host-` agar konfigurasi development HTTP tetap dapat dipakai. Pada production cookie bersifat host-only karena opsi `domain` tidak disetel.

## Alur OAuth target

```text
Browser
  -> GET /api/auth/google
  -> cookie oauth_state dan redirect ke Google
  -> GET /api/auth/google/callback?code=...&state=...
  -> validasi state
  -> tukar authorization code satu kali
  -> ambil profil Google dan cek email_verified
  -> account linking berdasarkan googleId dan email
  -> set cookie sesi HttpOnly
  -> redirect ke FRONTEND_URL/dashboard tanpa token pada URL
```

Callback hanya boleh meneruskan kode error stabil ke frontend, misalnya `access_denied`, `csrf_detected`, `missing_code`, atau `oauth_failed`. Callback tidak boleh meneruskan error Google mentah, pesan exception, state, access token, refresh token, ataupun data profil melalui URL atau log aplikasi.

## Perubahan per file

### 1. `src/application/auth/commands/HandleGoogleCallback.js`

Setelah `getUserInfo`, tolak profil yang tidak memiliki email terverifikasi sebelum repository dipanggil.

```js
const googleProfile = await this.googleOAuthService.getUserInfo(tokens.access_token);

if (!googleProfile || googleProfile.isVerified !== true) {
  throw AuthError.EmailNotVerified("Email akun Google belum diverifikasi.");
}

return this.authRepository.handleGoogleAuth(googleProfile, fingerprint);
```

Alasan: `email` dari profil yang belum terverifikasi tidak boleh dipakai untuk membuat akun atau menghubungkan akun lokal.

### 2. `src/repository/prisma/PrismaAuthRepository.js`

Ubah `handleGoogleAuth` agar mengambil user berdasarkan `googleId` dan email secara paralel, lalu memilih identitas Google sebagai prioritas.

```js
const [userByGoogleId, userByEmail] = await Promise.all([
  this.prisma.user.findUnique({ where: { googleId } }),
  this.prisma.user.findUnique({ where: { email } }),
]);

if (userByGoogleId && userByEmail && userByGoogleId.id !== userByEmail.id) {
  throw AuthError.InvalidCredentials("Konflik identitas akun Google.");
}

if (userByEmail?.googleId && userByEmail.googleId !== googleId) {
  throw AuthError.InvalidCredentials("Email sudah terikat pada akun Google lain.");
}

let user = userByGoogleId || userByEmail;
```

Aturan lanjutan:

- Jika `userByGoogleId` ada, gunakan user tersebut. Jangan menautkan Google ID ke user email lain.
- Jika hanya `userByEmail` ada dan `googleId` user kosong, tautkan Google ID ke user tersebut.
- Jika kedua lookup kosong, buat user Google baru.
- Jika dua request callback membuat akun yang sama secara bersamaan, tangani `P2002` dengan error generik. Jangan membocorkan constraint database.
- Pertahankan pemeriksaan `deletedAt` dan `userStatus` sebelum menerbitkan sesi.

Perubahan email pada akun yang ditemukan melalui `googleId` tidak termasuk Fase 3. Backend mempertahankan email aplikasi yang sudah tersimpan sampai ada kebijakan perubahan email dan notifikasi pengguna yang terpisah.

### 3. `src/infrastructure/auth/GoogleOAuthService.js`

Hapus `withNetworkRetry` dari `exchangeCodeForTokens`. Tetap gunakan `AbortController` dan timeout, tetapi jalankan request POST ke endpoint token Google tepat satu kali.

`getUserInfo` tetap memakai `withNetworkRetry` karena request tersebut idempoten.

Alasan: authorization code Google hanya dapat dikonsumsi sekali. Retry setelah respons pertama hilang dapat menghasilkan `invalid_grant` walaupun Google telah menerima request awal.

### 4. `src/utils/authCookieHelper.js` (baru)

Buat helper untuk nama dan opsi cookie, supaya set dan clear memakai konfigurasi identik.

Export minimum:

```js
export const ACCESS_COOKIE_NAME = "wesign_access";
export const REFRESH_COOKIE_NAME = "wesign_refresh";
export const setSessionCookies = (res, session) => {};
export const clearSessionCookies = (res) => {};
```

Opsi cookie target:

```js
{
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
}
```

Tambahkan `maxAge` 15 menit untuk access cookie dan 7 hari untuk refresh cookie. `clearSessionCookies` wajib memakai `path`, `sameSite`, dan `secure` yang sama agar browser benar-benar menghapus cookie.

Sebelum deployment production lintas situs, tim harus mengambil keputusan eksplisit untuk `SameSite=None`. Konfigurasi tersebut mewajibkan HTTPS, CORS credentialed yang ketat, dan proteksi CSRF tambahan. Fase ini memakai `SameSite=Lax` dan mengasumsikan frontend serta API berada pada site yang sama.

### 5. `src/controllers/authController.js`

Gunakan helper cookie pada empat handler berikut.

| Handler | Perubahan |
| --- | --- |
| `login` | Set cookie sesi. Respons sukses hanya menyertakan user dan `expires_in`, tanpa token. |
| `refreshToken` | Baca refresh token dari `req.cookies.wesign_refresh`, rotasi sesi, lalu set cookie baru. Jangan membaca token dari request body. |
| `logout` | Baca refresh token dari cookie, cabut sesi, lalu hapus kedua cookie. |
| `googleCallback` | Setelah sukses, set cookie sesi lalu redirect ke `${FRONTEND_URL}/dashboard` tanpa query token. |

Pada `googleCallback`:

- Set `Cache-Control: no-store` dan `Referrer-Policy: no-referrer` sebelum redirect sukses maupun redirect error.
- Hapus parameter `details` dari error Google dan parameter `message` dari catch block.
- Hapus log yang menampilkan nilai `storedState` atau state dari request.
- Bersihkan cookie `oauth_state` menggunakan opsi cookie yang identik dengan saat cookie dibuat.

Contoh redirect sukses:

```js
setSessionCookies(res, session);
res.set("Cache-Control", "no-store");
res.set("Referrer-Policy", "no-referrer");
return res.redirect(`${frontendUrl}/dashboard`);
```

### 6. `src/middleware/authMiddleware.js`

Tambahkan pembacaan access token dari `req.cookies[ACCESS_COOKIE_NAME]`. Pada cutover ini cookie menjadi sumber autentikasi HTTP.

Backend tidak perlu mempertahankan fallback `Authorization: Bearer` bila frontend lama memang akan disesuaikan setelah kontrak backend selesai. Bila tim memilih masa kompatibilitas sementara, fallback harus memiliki tanggal penghapusan dan tidak boleh menjadi jalur permanen.

Pemeriksaan account aktif yang sudah ada tetap dipakai. Fase 4 akan menambahkan pemeriksaan `deletedAt` secara eksplisit pada select middleware.

### 7. `src/socket/socketHandler.js`

Socket.IO saat ini menerima token dari `handshake.auth`. Tambahkan pembacaan cookie dari `socket.handshake.headers.cookie` menggunakan package `cookie` yang sudah ada pada project. Verifikasi access token memakai secret yang sama dengan HTTP middleware.

Socket.IO production juga harus menggunakan origin allowlist dan `credentials: true`. Frontend dapat berpindah ke koneksi cookie saat pekerjaan frontend dilakukan.

### 8. `src/middleware/csrfMiddleware.js` dan route privat

Hapus `/api/auth/google` dari daftar `PUBLIC_CSRF_PATHS`. Kedua route Google saat ini adalah GET dan sudah tercakup oleh `SAFE_METHODS`, sehingga pengecualian prefix tidak diperlukan.

Jangan memakai `startsWith` untuk pengecualian CSRF. Gunakan exact match agar route POST pada namespace OAuth tidak lolos tanpa keputusan keamanan.

Untuk route privat yang mengubah data, jalankan validasi CSRF setelah `authMiddleware` menetapkan `req.user`. Hal ini memastikan CSRF token dapat diverifikasi terhadap user yang benar. Audit seluruh route mutasi saat memindahkan urutan middleware.

Login dan refresh berbasis cookie perlu validasi `Origin` terhadap allowlist `FRONTEND_URL`. Ini mencegah login CSRF dan rotasi sesi yang dipicu situs lain.

### 9. `src/app.js` dan konfigurasi environment

Pastikan CORS hanya mengizinkan origin yang ada pada `FRONTEND_URL` atau allowlist konfigurasi. CORS harus memakai `credentials: true` dan tidak boleh memakai `Access-Control-Allow-Origin: *`.

Environment yang harus diverifikasi sebelum production:

```dotenv
FRONTEND_URL=https://frontend-yang-diizinkan.example
GOOGLE_CALLBACK_URL=https://api-yang-diizinkan.example/api/auth/google/callback
ACCESS_TOKEN_SECRET=<secret>
REFRESH_TOKEN_SECRET=<secret>
VERIFICATION_TOKEN_PEPPER=<secret>
```

Nilai contoh di atas adalah placeholder. Jangan menyalin hostname atau secret contoh ke environment production.

## Urutan implementasi

1. Tambahkan test untuk profil Google belum verified, collision identity, dan exchange tanpa retry.
2. Implementasikan validasi Google profile dan collision repository.
3. Hapus retry exchange code dan perbarui test layanan Google.
4. Buat helper cookie lalu ubah login, refresh, logout, callback, HTTP middleware, dan Socket.IO.
5. Perketat CSRF dan CORS setelah cookie menjadi transport sesi.
6. Perbarui test controller serta route yang sebelumnya mengharapkan token berada di URL atau JSON.
7. Jalankan lint, test suite, validasi Prisma, dan uji browser OAuth pada environment staging.

## Test yang wajib ada

| Area | Skenario minimum |
| --- | --- |
| Callback use case | `isVerified: false` menghasilkan `AuthError.EmailNotVerified` dan repository tidak dipanggil. |
| Google service | Kegagalan exchange memanggil `fetch` satu kali. Kegagalan sementara userinfo masih dapat retry. |
| Repository Google | Lookup Google ID berhasil, linking user lokal berhasil, email sudah terikat Google lain ditolak, serta Google ID dan email yang menunjuk user berbeda ditolak. |
| Controller callback | Redirect sukses tidak memuat `token`, `refresh_token`, `code`, `details`, atau pesan exception. Respons memiliki `Cache-Control: no-store` dan `Referrer-Policy: no-referrer`. |
| Cookie | Access dan refresh cookie memiliki `HttpOnly`, `SameSite`, `Secure` sesuai environment, path yang benar, dan expiry yang benar. |
| HTTP auth | Cookie access yang valid dapat memanggil `/api/auth/me`. Cookie tidak valid atau hilang ditolak. |
| Refresh dan logout | Refresh merotasi kedua cookie. Logout mencabut sesi dan menghapus cookie. |
| CSRF | Request mutasi cookie tanpa CSRF token atau origin yang diizinkan ditolak. Route GET OAuth tidak memerlukan token CSRF. |
| Socket.IO | Handshake dengan cookie valid diterima. Handshake tanpa cookie atau cookie invalid ditolak. |

Test yang memakai database lokal dan membuat data uji harus dipisahkan dari `npm test`. Jalankan hanya pada database scratch atau environment khusus test, lalu bersihkan data pada blok `finally`.

## Kriteria selesai

Fase 3 selesai apabila seluruh kondisi berikut terpenuhi:

- Google profile dengan email belum verified tidak dapat membuat atau menautkan akun.
- `googleId` menjadi identitas prioritas dan collision identity menghasilkan error aman.
- Authorization code Google tidak di-retry.
- Access token, refresh token, state, dan pesan error mentah tidak muncul pada URL atau log callback.
- Login, callback Google, refresh, logout, HTTP API privat, dan Socket.IO memakai kontrak cookie sesi.
- CSRF dan CORS tetap melindungi request mutasi berbasis cookie.
- Test yang tercantum di atas, `npm test -- --runInBand`, `npm run lint`, dan `npx prisma validate` lulus.

## Risiko dan catatan cutover

Backend lama mengirim token ke JSON dan URL. Setelah implementasi Fase 3, frontend lama yang masih membaca token dari query string atau `localStorage` tidak akan dapat menyelesaikan sesi. Kondisi ini sudah disetujui sebagai bagian dari cutover backend, karena frontend akan mengikuti kontrak cookie pada pekerjaan berikutnya.

Sebelum production, uji callback Google pada domain HTTPS yang menggunakan callback URL persis sama dengan konfigurasi Google Cloud Console. Pastikan browser menerima cookie dan request API privat mengirimkan cookie pada konfigurasi origin deployment yang sebenarnya.
