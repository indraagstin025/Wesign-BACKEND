# Audit Keamanan Modul User dan Profil (User & Profile) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 9 - User dan Profil (User & Profile) |
| Tanggal audit | 25-26 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + proof-of-concept unit-level) |
| Metode | Pembacaan kode, penelusuran route -> controller -> facade -> use case -> repository -> schema, analisis otorisasi/kepemilikan, analisis cache dan upload, `npm audit --omit=dev`, serta Jest |
| Cakupan | `userRoutes`, `userController`, `UserUseCases`, `UserQueryUseCases`, `UserProfileUseCases`, `UserMiscUseCases`, `UserCacheHelper`, `PrismaUserRepository`, `SupabaseAvatarStorage`, `uploadMiddleware` (jalur image), `userValidator`, `validate`, `authMiddleware` (proyeksi role), `adminMiddleware`, `UpdateUser` (perubahan role/status), `DeleteUser` (dampak profil), schema `User`/`UserProfilePicture`/`UserReport`, dan `__test__/unit/repository/PrismaUserRepository.test.js` |
| Di luar cakupan | Audit ulang Authentication, Document, Signature, Package, Group Document, Group Signature, dan Group Management; audit menyeluruh modul Admin selain dampaknya pada user; frontend; konfigurasi PostgreSQL/Redis/Supabase produksi; uji penetrasi dinamis; uji beban; audit hukum PP 71/2019 dan UU PDP |

---

## 1. Ringkasan Eksekutif

Modul User & Profile adalah pusat data identitas pengguna. Modul ini menangani profil teks, riwayat foto profil, pemilihan foto lama, kuota, tour progress, laporan pengguna, dan proyeksi role yang dipakai seluruh modul lain. Kesalahan pada modul ini tidak berhenti pada data profil: `authMiddleware` menurunkan role dari `User.isSuperAdmin`, sehingga satu field yang bisa ditulis dari jalur profil dapat mengubah hak akses seluruh aplikasi.

Audit ini menemukan **11 temuan**: **1 kritis, 2 tinggi, 5 sedang, dan 3 rendah**. Prioritas tertinggi adalah **K-01**, mass assignment pada `PUT /api/users/me` yang memungkinkan setiap pengguna terautentikasi menjadi `super_admin`:

1. **K-01 - Mass assignment pada jalur foto lama.** Controller memisahkan `profilePictureId`, tetapi tidak membuang field asing. `updateUserProfileWithOldPicture` menyalin seluruh body dengan `{ ...profileData }`, lalu meneruskannya ke `PrismaUserRepository.update` yang men-spread objek itu mentah ke Prisma. Payload `{"profilePictureId":"<UUID foto sendiri>","isSuperAdmin":true}` menulis `is_super_admin = true`. Cache auth diinvalidasi pada request yang sama, sehingga request berikutnya sudah berjalan sebagai `super_admin`. Proof unit-level menunjukkan objek `{isSuperAdmin:true,...}` benar-benar mencapai repository.
2. **H-01 - Perubahan profil, role, status, email, dan password tidak diaudit.** `UserUseCases` tidak menerima `auditService`, dan `UpdateUser` juga tidak. Enum `UPDATE_USER` dan target `USER` sudah tersedia, tetapi tidak dipakai. Eksploitasi K-01 karena itu tidak meninggalkan jejak.
3. **H-02 - Upload avatar tidak memvalidasi isi file dan tidak memiliki kontrol kuota.** Route memakai `uploadImage` mentah, bukan `uploadImageWithValidation`. Hanya MIME dari client yang diperiksa; magic bytes tidak. Buffer asli 10 MB diunggah ke bucket avatar yang diakses lewat public URL, dengan `contentType` dari client dan ekstensi dari nama file. Tidak ada rate limit, kuota per user, batas jumlah history, atau re-encode yang membuang EXIF.

Kontrol dasar sudah ada: seluruh route user memakai autentikasi, kepemilikan foto diperiksa dengan `userId`, dua dari tiga jalur update memakai allowlist eksplisit, password di-hash dengan bcrypt, email dinormalisasi, dan cache auth diinvalidasi setelah perubahan profil. Namun satu jalur update melewati allowlist, dan kontrol audit serta upload belum memadai.

**Status kesiapan:** modul belum siap produksi. K-01 harus diperbaiki sebelum modul lain dianggap aman, karena eskalasi role membatalkan seluruh kontrol otorisasi di tingkat route dan use case. Setelah K-01, prioritas berikutnya adalah audit trail perubahan role/status dan hardening upload avatar.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 1 | K-01 |
| Tinggi | 2 | H-01 s.d. H-02 |
| Sedang | 5 | M-01 s.d. M-05 |
| Rendah | 3 | L-01 s.d. L-03 |
| **Total temuan** | **11** | |

Catatan: 19 kerentanan dependensi produksi tidak dihitung ulang sebagai temuan baru. Temuan tersebut sudah dicatat sebagai **H-07 pada `Audit-Authentication.md`** dan diringkas pada Bagian 9. Kebocoran kredensial di `.env`/`.env.example` juga sudah dicatat sebagai **K-05 pada `Audit-Authentication.md`** dan tidak diulang.

### Temuan Prioritas

| Prioritas | ID | Ringkasan | Dampak utama |
|---|---|---|---|
| P0 | K-01 | Mass assignment pada `PUT /api/users/me` jalur foto lama | User biasa menjadi `super_admin`; tulis `password`, `email`, `isVerified`, `userStatus` |
| P0 | H-01 | Perubahan profil/role/status tidak masuk audit trail | Bukti forensik hilang; eksploitasi K-01 tidak terlihat |
| P1 | H-02 | Avatar tanpa magic bytes, kuota, rate limit, dan re-encode | Konten arbitrer di bucket avatar (public URL); storage/memory exhaustion; EXIF bocor |
| P1 | M-01 | Lifecycle foto profil tidak transaksional | Multiple active picture, URL menunjuk file terhapus, baris yatim |
| P1 | M-02 | Tour progress menimpa key lama karena `tourProgress` tidak diproyeksikan | Data onboarding hilang; key arbitrer tanpa validasi |
| P1 | M-03 | Laporan user tanpa batas panjang, rate limit, atau pagination | Spam database, antrean admin banjir, risiko stored XSS |
| P1 | M-04 | Avatar dan baris foto tetap ada setelah akun dihapus | Data pribadi tetap tersimpan dan berpotensi dapat diakses; retensi melanggar ekspektasi penghapusan |
| P1 | M-05 | Kuota dokumen personal tidak ditegakkan dan angkanya tidak akurat | Soft-lock dapat dilewati; package item dihitung sebagai dokumen personal |
| P2 | L-01 s.d. L-03 | Projection/contract drift, test gap, sanitasi tidak konsisten | Regresi dan data corruption |

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai User & Profile dibaca, mulai dari route, controller, facade `UserUseCases`, sub-use-case query/profile/misc, repository Prisma, schema, cache helper, upload middleware, storage avatar, validator, `validate`, `authMiddleware`, `adminMiddleware`, sampai wiring container.
- **Pemetaan otorisasi dan kepemilikan:** setiap endpoint dipetakan ke guard autentikasi, guard admin, dan pemeriksaan `userId`. Fokus pada perbedaan jalur teks, jalur foto baru, dan jalur foto lama.
- **Analisis mass assignment:** setiap use case dibandingkan antara allowlist eksplisit dan spread objek. Rantai diteruskan sampai pemanggilan Prisma untuk memastikan field asing tidak disaring di tengah jalan.
- **Proof-of-concept unit-level:** `UserProfileUseCases` dijalankan dengan repository palsu untuk merekam objek yang benar-benar diteruskan ke `update`. Ini membuktikan K-01 tanpa memerlukan database atau HTTP.
- **Analisis upload dan storage:** MIME filter, magic bytes, batas ukuran, storage engine, `contentType`, ekstensi file, ACL bucket, re-encode/kompresi, kuota, dan rate limit diperiksa.
- **Analisis lifecycle foto:** urutan upload -> create row -> deactivate -> activate -> update user -> delete storage dibandingkan dengan transaksi, unique constraint, dan kemungkinan kegagalan parsial.
- **Analisis cache:** key, TTL, dan invalidasi profil, kuota, serta daftar foto diperiksa terhadap setiap mutasi.
- **Analisis audit:** seluruh pemanggilan `auditService`, `AUDIT_TARGET_TYPE.USER`, dan `UPDATE_USER` dicari untuk memastikan perubahan role/status/profil tercatat.
- **Pengujian terarah:** unit test repository user dijalankan. Coverage modul user tidak dipaksakan karena tidak ada suite application/controller untuk modul ini.
- **Audit dependensi:** `npm audit --omit=dev` dijalankan untuk memotret risiko rantai pasok produksi.

### 2.2 Perintah yang Dijalankan

```text
npx jest __test__/unit/repository/PrismaUserRepository.test.js --coverage=false --runInBand
npm audit --omit=dev --json
```

Proof unit-level K-01 dijalankan dengan `node --input-type=module` terhadap `UserProfileUseCases` dan repository palsu. Perintah lengkap dan output ada di Bagian 8.2.

Pemeriksaan tambahan dilakukan dengan pencarian langsung untuk simbol berikut:

```text
UserProfileUseCases, UserMiscUseCases, UserQueryUseCases,
updateUserProfileWithOldPicture, allowedUpdates, profilePictureId,
isSuperAdmin, userStatus, isVerified, googleAuth, deletedAt,
findProfilePictureByHash, createProfilePicture, deactivateOtherProfilePictures,
deletePictureInTransaction, uploadImageWithValidation, checkMagicBytes,
PERSONAL_MAX_FILE_SIZE, SupabaseAvatarStorage, getPublicUrl,
tourProgress, createUserReport, MAX_PERSONAL_DOCS,
invalidateUserQuotaCache, UPDATE_USER, AUDIT_TARGET_TYPE.USER
```

### 2.3 Catatan

- Audit ini bersifat read-only. Tidak ada perubahan kode sumber, schema, test, atau konfigurasi yang dilakukan.
- Nomor baris mengacu pada working tree saat audit tanggal 25-26 Oktober 2026. Perubahan kode setelah tanggal tersebut dapat menggeser referensi.
- K-01 diverifikasi secara statis dan dengan proof unit-level. Belum ada pengujian HTTP end-to-end terhadap PostgreSQL, karena audit ini tidak menjalankan server atau mengubah database.
- Tidak ada pengujian dinamis terhadap Supabase Storage, Redis, atau frontend. Dampak upload, cache, dan XSS yang bergantung pada perilaku runtime diberi catatan eksplisit.
- Tidak ada audit frontend. Klaim stored XSS pada laporan bersifat inferensial sampai cara admin panel merender laporan diverifikasi.
- Nilai secret dan kredensial tidak ditampilkan di dokumen ini. Temuan kebocoran secret merujuk ke `Audit-Authentication.md`.

### 2.4 Risiko Bersama dengan Modul Lain

Temuan berikut memiliki akar masalah yang sama dengan modul lain. Temuan tersebut **tidak dihitung ulang** sebagai temuan baru, tetapi relevansinya terhadap User & Profile dicatat.

| Modul | Temuan | Keterkaitan dengan User & Profile |
|---|---|---|
| `Audit-Authentication.md` | K-05 | `.env`/`.env.example` berisi kredensial yang tampak live, termasuk akses Supabase dan database. Kompromi kredensial membatalkan seluruh kontrol modul user |
| `Audit-Authentication.md` | M-01 | CSRF validation berjalan sebelum autentikasi; `PUT /api/users/me` adalah mutasi cookie yang terkena dampaknya |
| `Audit-Authentication.md` | M-04 | Cache auth 5 menit dan projection `deletedAt` tidak konsisten. K-01 menginvalidasi cache, sehingga eskalasi langsung berlaku; M-04 modul ini menunjukkan sisi sebaliknya saat akun dihapus |
| `Audit-Authentication.md` | H-07 | 19 kerentanan dependensi produksi; snapshot yang sama dengan Bagian 9 |
| `Audit-GroupManagement.md` | H-02 | Perubahan akses grup tidak diaudit. User & Profile memiliki akar yang sama pada H-01, dan perubahan role user dapat mengubah akses lintas grup |
| `Audit-GroupManagement.md` | M-03 | Penghapusan akun pemilik grup (soft delete) meninggalkan grup tanpa pemilik aktif; user terhapus tetap muncul di daftar anggota. M-04 modul ini menambahkan bahwa avatar dan baris foto juga tetap ada |
| `Audit-GroupDocument.md` | H-03 | Direct upload grup melewati validasi konten dan memercayai hash dari client. H-02 modul ini menunjukkan pola serupa pada avatar: isi file tidak divalidasi dan MIME dari client dipercaya |

---

## 3. Temuan Kritis

### K-01 - Mass assignment pada `PUT /api/users/me` jalur foto lama memungkinkan user biasa menjadi `super_admin`

**Kategori:** Broken access control / privilege escalation  
**Severitas:** Kritis  
**Komponen:** `src/routes/userRoutes.js`, `src/controllers/userController.js`, `src/application/users/UserProfileUseCases.js`, `src/repository/prisma/PrismaUserRepository.js`, `src/validators/userValidator.js`, `src/middleware/validate.js`, `src/middleware/authMiddleware.js`, `src/middleware/adminMiddleware.js`, `prisma/schema.prisma`

**Bukti:**

- Route `PUT /api/users/me` memasang `authMiddleware`, `uploadImage.single("profilePicture")`, `userValidation.updateProfile`, `validate`, lalu `userController.updateMyProfile` (`src/routes/userRoutes.js:21`). Route di-mount pada `/api/users` (`src/app.js:195`).
- Controller hanya memisahkan `profilePictureId` dari body: `const { profilePictureId, ...updateData } = req.body;` (`src/controllers/userController.js:39`). Sisa field, termasuk field asing, tetap berada di `updateData`.
- Jika `profilePictureId` ada dan tidak ada file, controller memanggil `updateUserProfileWithOldPicture(userId, updateData, profilePictureId)` (`src/controllers/userController.js:50-51`).
- Use case tersebut memeriksa kepemilikan foto (`src/application/users/UserProfileUseCases.js:115`), lalu menyalin **seluruh** `profileData` tanpa allowlist:

  ```js
  const allowedUpdates = { ...profileData };
  allowedUpdates.profilePictureUrl = picture.url;
  await this.context.userRepository.update(userId, allowedUpdates);
  ```

  (`src/application/users/UserProfileUseCases.js:123-126`)
- Repository juga tidak memiliki allowlist. Ia men-spread objek dan meneruskannya sebagai `data` mentah ke Prisma (`src/repository/prisma/PrismaUserRepository.js:98-110`). Jika `password` ada, repository justru meng-hash nilai itu (`:103-105`), sehingga field tersebut tetap dapat ditulis.
- Select pada response update tidak memuat `isSuperAdmin` (`src/repository/prisma/PrismaUserRepository.js:111-121`). Ini hanya menyembunyikan perubahan dari response, bukan mencegah penulisan.
- Validator hanya memvalidasi field yang dikenal: `name`, `phoneNumber`, `title`, `address`, `profilePictureId` (`src/validators/userValidator.js:7-33`). Custom validator hanya memastikan minimal satu field dikenal terisi (`:36-47`); tidak ada penolakan unknown keys.
- Middleware `validate` hanya mengembalikan 400 jika ada error. Ia tidak mengganti `req.body` dengan hasil sanitasi dan tidak membuang field asing (`src/middleware/validate.js:6-31`).
- `authMiddleware` menurunkan role dari `isSuperAdmin`: `role: user.isSuperAdmin ? "super_admin" : "basic_user"` (`src/middleware/authMiddleware.js:120`). `adminMiddleware` hanya memeriksa `req.user.role === "super_admin"` (`src/middleware/adminMiddleware.js:9-13`).
- Use case menginvalidasi cache auth pada request yang sama (`src/application/users/UserProfileUseCases.js:128-131`). Karena key cache auth sama dengan key profil (`src/middleware/authMiddleware.js:31`, `src/application/users/UserCacheHelper.js:6`), request berikutnya membaca `isSuperAdmin` terbaru dari database.
- Field lain yang dapat ditulis melalui jalur ini adalah `email`, `password`, `isVerified`, `userStatus`, `googleId`, `authProvider`, `deletedAt`, dan `tourProgress`. Semuanya ada di schema `User` (`prisma/schema.prisma:19-44`), dan tidak satu pun dibatasi oleh allowlist jalur foto lama.

**Skenario serangan:**

1. Penyerang login sebagai user biasa, lalu mengunggah satu foto profil melalui `PUT /api/users/me` dengan multipart `profilePicture`. Request ini membuat baris `UserProfilePicture` miliknya.
2. Penyerang memanggil `GET /api/users/me/pictures` dan mencatat `id` foto tersebut. Bisa juga memakai foto lama yang sudah ada.
3. Penyerang mengirim request JSON:

   ```http
   PUT /api/users/me
   Content-Type: application/json

   {
     "profilePictureId": "<UUID foto milik sendiri>",
     "isSuperAdmin": true
   }
   ```

4. Controller memisahkan `profilePictureId`, menyisakan `{"isSuperAdmin": true}` sebagai `updateData`, lalu memilih jalur foto lama (`src/controllers/userController.js:39`, `:50-51`).
5. Use case menyalin `isSuperAdmin` ke `allowedUpdates` dan memanggil repository (`src/application/users/UserProfileUseCases.js:123-126`). Repository menulis field itu ke Prisma (`src/repository/prisma/PrismaUserRepository.js:98-110`).
6. Use case menginvalidasi cache auth (`src/application/users/UserProfileUseCases.js:128-131`). Request berikutnya membaca `is_super_admin = true`, sehingga `req.user.role` menjadi `super_admin` (`src/middleware/authMiddleware.js:120`).
7. Penyerang membuka `GET /api/admin/users`, `GET /api/admin/audit-logs`, atau endpoint admin lain. `adminMiddleware` meloloskan request (`src/middleware/adminMiddleware.js:9-13`).
8. Tidak ada audit log untuk perubahan ini (lihat H-01), sehingga eskalasi tidak terlihat di audit trail.

**Bukti unit-level:**

Use case dijalankan dengan repository palsu yang merekam argumen `update`. Tiga jalur dibandingkan: foto lama, teks saja, dan foto baru.

```text
node --input-type=module -e "... UserProfileUseCases ..."
```

Output:

```json
[
  {
    "id": "user-1",
    "data": {
      "isSuperAdmin": true,
      "profilePictureUrl": "https://x/pic.png"
    }
  },
  {
    "id": "user-1",
    "data": {
      "name": "A"
    }
  },
  {
    "id": "user-1",
    "data": {
      "profilePictureUrl": "user-1/pic.png"
    }
  }
]
```

Interpretasi:

- Jalur foto lama meneruskan `isSuperAdmin` ke repository. Ini adalah bukti langsung K-01.
- Jalur teks saja hanya meneruskan `name`, karena memakai allowlist eksplisit (`src/application/users/UserProfileUseCases.js:24-28`).
- Jalur foto baru hanya meneruskan `profilePictureUrl`, karena memakai allowlist eksplisit (`src/application/users/UserProfileUseCases.js:49-53`).
- Artinya, masalahnya bukan pada seluruh modul, tetapi pada satu jalur yang lupa memakai pola allowlist yang sudah ada.

**Dampak:**

- **Eskalasi hak akses penuh.** Setiap user terautentikasi yang memiliki satu foto profil dapat menjadi `super_admin`, lalu mengakses seluruh `/api/admin/*`: manajemen user, audit log, force delete dokumen, permanent delete, laporan, dan statistik.
- **Persistensi akses.** Penyerang juga dapat menulis `password` (di-hash oleh repository) dan `email`, sehingga akses dapat dipertahankan meskipun sesi awal dicabut. `isVerified` dapat di-set `true`, `googleId`/`authProvider` dapat diubah, dan `userStatus` dapat dimanipulasi.
- **Pelanggaran batas modul.** Eskalasi ini membatalkan kontrol otorisasi di seluruh modul lain. Temuan "hanya admin" pada Document, Signature, Package, Group Document, Group Signature, dan Group Management tidak lagi menjadi jaminan jika K-01 belum diperbaiki.
- **Tidak ada bukti forensik.** Perubahan profil tidak diaudit (H-01), sehingga tidak ada catatan siapa yang menaikkan role, kapan, dari IP mana, atau dari nilai apa ke nilai apa.
- **Deteksi sulit.** Response `PUT /me` tidak menampilkan `isSuperAdmin`, dan tidak ada notifikasi ke admin. Perubahan hanya terlihat dari perilaku request berikutnya atau query database manual.

**Perbaikan:**

- **Perbaikan minimal (wajib):** ganti spread di `updateUserProfileWithOldPicture` dengan allowlist yang sama seperti dua jalur lain:

  ```js
  const allowedUpdates = {};
  if (profileData.name !== undefined) allowedUpdates.name = profileData.name;
  if (profileData.phoneNumber !== undefined) allowedUpdates.phoneNumber = profileData.phoneNumber;
  if (profileData.title !== undefined) allowedUpdates.title = profileData.title;
  if (profileData.address !== undefined) allowedUpdates.address = profileData.address;
  allowedUpdates.profilePictureUrl = picture.url;
  ```

- **Defense-in-depth di repository:** tambahkan allowlist field di `PrismaUserRepository.update` untuk jalur profil. Tolak `isSuperAdmin`, `userStatus`, `isVerified`, `deletedAt`, `email`, `password`, `googleId`, dan `authProvider` kecuali dipanggil oleh use case admin khusus. Jangan mengandalkan pemanggil untuk menyaring.
- **Tolak unknown fields di validator:** tambahkan `body().custom()` yang membandingkan `Object.keys(req.body)` dengan daftar field yang diizinkan, lalu lempar error 400. Ini mencegah field baru di schema otomatis menjadi writable.
- **Jangan hanya mengandalkan `validate`:** middleware `validate` saat ini tidak mengganti `req.body`. Jika validator melakukan sanitasi, gunakan `matchedData(req)` atau hasil sanitasi eksplisit; jangan meneruskan `req.body` mentah.
- **DTO eksplisit:** buat `UpdateProfileDTO` yang hanya berisi field publik. Controller tidak boleh meneruskan objek body mentah ke use case.
- **Audit perubahan role:** setiap perubahan `isSuperAdmin`, `userStatus`, `email`, `password`, dan `isVerified` harus menghasilkan audit `UPDATE_USER` dengan `targetType: USER`, `previousData`, dan `newData` (lihat H-01).
- **Deteksi dan pembersihan:** cek database untuk `is_super_admin = true` yang tidak wajar, serta audit log admin yang tidak memiliki asal-usul perubahan role. Karena belum ada audit profil, anggap role yang berubah di luar alur admin sebagai suspek.
- **Test regresi:** tambahkan test yang mengirim `isSuperAdmin`, `userStatus`, `email`, `password`, `deletedAt`, dan field asing ke ketiga jalur, lalu memastikan repository tidak menerima field tersebut.

**Verifikasi perbaikan:**

```text
1. User biasa upload foto, lalu kirim payload K-01.
2. Response boleh 200, tetapi SELECT is_super_admin harus tetap false.
3. GET /api/admin/users dengan sesi yang sama harus 403.
4. Ulangi dengan field userStatus, email, password, isVerified, deletedAt, googleId, authProvider -> semua tidak berubah.
5. Jalur teks saja, foto baru, dan foto lama tetap berfungsi untuk name/phoneNumber/title/address.
6. Audit log mencatat UPDATE_USER dengan previousData/newData dan targetType USER.
7. Test unit memastikan repository.update tidak pernah menerima field di luar allowlist profil.
```

---

## 4. Temuan Tinggi

### H-01 - Perubahan profil, role, status, email, dan password tidak dicatat di audit trail

**Kategori:** Auditabilitas / kepatuhan  
**Severitas:** Tinggi  
**Komponen:** `src/application/users/UserUseCases.js`, `src/application/users/UserProfileUseCases.js`, `src/application/users/UserMiscUseCases.js`, `src/application/admin/commands/UpdateUser.js`, `src/application/admin/AdminUseCases.js`, `src/container.js`, `src/infrastructure/audit/AuditService.js`, `src/config/constants.js`, `prisma/schema.prisma`

**Bukti:**

- `UserUseCases` hanya menerima `userRepository` dan `fileStorage` (`src/application/users/UserUseCases.js:6-17`). Tidak ada `auditService` yang di-inject.
- Container sudah membuat `auditService` (`src/container.js:106`), tetapi konstruksi user hanya memakai repository dan avatar storage: `new UserUseCases(userRepository, avatarStorage)` (`src/container.js:117`).
- Seluruh mutasi profil tidak memanggil audit: `updateUserProfile` (`src/application/users/UserProfileUseCases.js:23-43`), `updateUserProfileWithNewPicture` (`:48-109`), `updateUserProfileWithOldPicture` (`:114-134`), dan `deleteUserProfilePicture` (`:139-160`).
- Tour progress dan pembuatan laporan juga tidak diaudit (`src/application/users/UserMiscUseCases.js:17-43`).
- Perubahan role/status oleh admin juga tidak diaudit. `UpdateUser` hanya menerima `adminRepository` (`src/application/admin/commands/UpdateUser.js:5-8`), melakukan update (`:15`), lalu menginvalidasi cache (`:16-19`). `AdminUseCases` mengonstruksinya tanpa `auditService`: `new UpdateUser(adminRepository)` (`src/application/admin/AdminUseCases.js:29`).
- Sebagai pembanding, `CreateNewUser` menerima `auditService` dan mencatat `CREATE_USER` (`src/application/admin/commands/CreateNewUser.js:4-6`, `:17-19`), dan `DeleteUser` mencatat `DELETE_USER` (`src/application/admin/commands/DeleteUser.js:6-8`, `:21-23`). Pola sudah ada, tetapi tidak diterapkan pada update.
- Enum `AuditAction` sudah memiliki `UPDATE_USER` (`prisma/schema.prisma:667-670`), dan `AuditTargetType` sudah memiliki `USER` (`prisma/schema.prisma:692-693`). Konstanta `AUDIT_TARGET_TYPE.USER` juga sudah didefinisikan (`src/config/constants.js:60-67`). Tidak ada pemakaian runtime untuk user target.
- `AuditService.log` mendukung `targetType`, `previousData`, dan `newData` (`src/infrastructure/audit/AuditService.js:8-23`), dan schema `AuditLog` menyediakan kolom tersebut (`prisma/schema.prisma:488-506`). Jadi kapabilitasnya sudah ada; yang hilang adalah pemanggilan.
- Dokumentasi Swagger bahkan menyatakan `UPDATE_USER` berarti "User update profile atau admin update user" (`src/docs/swagger/enums.swagger.js:193`), tetapi action itu tidak pernah dipakai.

**Skenario serangan:**

1. Penyerang mengeksploitasi K-01 untuk menjadi `super_admin`, lalu mengubah role user lain, menghapus dokumen, atau mengunduh audit log.
2. Admin asli menemukan perubahan role atau dokumen yang hilang, tetapi `GET /api/admin/audit-logs` tidak memuat perubahan profil/role tersebut.
3. Karena `UpdateUser` juga tidak diaudit, perubahan role yang dilakukan melalui admin panel juga tidak tercatat. Tidak ada cara membedakan perubahan sah oleh admin, perubahan oleh penyerang, dan perubahan karena bug.
4. Saat sengketa atau audit kepatuhan, organisasi tidak dapat membuktikan siapa yang memiliki akses admin pada suatu periode, kapan role berubah, atau apakah email/password pernah diubah.

**Dampak:**

- Kehilangan bukti forensik untuk perubahan identitas dan hak akses yang paling sensitif.
- K-01 menjadi tidak terdeteksi. Tidak ada jejak bahwa `is_super_admin` berubah dari `false` menjadi `true`.
- Tidak ada akuntabilitas atas perubahan `userStatus` (suspend/aktif), `email`, `password`, `isVerified`, atau `googleId`.
- Menghambat incident response dan pemenuhan permintaan audit pengguna.
- Bertentangan dengan ekspektasi platform tanda tangan elektronik yang menyimpan bukti hukum dan membutuhkan jejak perubahan akses.

**Perbaikan:**

- Inject `auditService` ke `UserUseCases` dan teruskan ke `UserProfileUseCases`/`UserMiscUseCases`, atau buat `UserAuditService` terpisah.
- Tambahkan `auditService` ke `UpdateUser` dan panggil dari `AdminUseCases` (`src/application/admin/AdminUseCases.js:29`).
- Catat `UPDATE_USER` dengan `targetType: USER`, `targetId: userId`, actor, IP, user agent, dan `previousData`/`newData`. Untuk perubahan sensitif, catat nama field yang berubah, bukan seluruh objek, dan jangan pernah mencatat password mentah atau hash.
- Catat action terpisah atau metadata untuk `PROFILE_UPDATE`, `AVATAR_UPLOAD`, `AVATAR_DELETE`, `TOUR_PROGRESS_UPDATE`, dan `CREATE_USER_REPORT` jika ingin audit yang lebih granular. Minimal, semua perubahan role/status/email/password harus tercatat.
- Gunakan pola after-commit atau outbox agar audit tidak hilang jika transaksi database gagal, dan agar audit tidak menyebabkan transaksi utama rollback.
- Tambahkan filter audit berdasarkan `targetType=USER` dan `targetId` pada admin panel, serta retensi yang sesuai kebijakan.
- Tambahkan test yang memastikan setiap mutasi user menghasilkan audit, termasuk jalur K-01 setelah diperbaiki.

**Verifikasi perbaikan:**

```text
1. User mengubah nama -> audit UPDATE_USER dengan previousData/newData, tanpa password.
2. User upload avatar -> audit AVATAR_UPLOAD atau UPDATE_USER dengan field profilePictureUrl.
3. Admin mengubah isSuperAdmin -> audit UPDATE_USER dengan nilai lama dan baru.
4. Admin mengubah userStatus/email -> audit tercatat dengan actor admin.
5. Reset password / perubahan password -> audit tanpa nilai password.
6. Filter audit targetType=USER menampilkan seluruh rantai perubahan user.
7. Eksploitasi K-01 (setelah diperbaiki) tidak menghasilkan perubahan, dan tidak ada audit palsu.
```

---

### H-02 - Upload avatar tidak memvalidasi isi file dan tidak memiliki kontrol kuota, rate limit, atau re-encode

**Kategori:** Upload tidak aman / resource exhaustion / privasi  
**Severitas:** Tinggi  
**Komponen:** `src/routes/userRoutes.js`, `src/middleware/uploadMiddleware.js`, `src/utils/fileSignature.js`, `src/application/users/UserProfileUseCases.js`, `src/repository/supabase/SupabaseAvatarStorage.js`, `src/repository/prisma/PrismaUserRepository.js`, `src/application/users/UserQueryUseCases.js`, `src/config/constants.js`

**Bukti:**

- Route memakai `uploadImage.single("profilePicture")` (`src/routes/userRoutes.js:21`), bukan `uploadImageWithValidation`.
- `uploadImage` adalah wrapper multer mentah dengan filter MIME (`src/middleware/uploadMiddleware.js:122`, `:131`). Filter hanya memeriksa `file.mimetype` yang dikirim client (`:34-44`).
- Helper dan middleware magic bytes sudah tersedia: `validateFilesMagicBytes` (`src/middleware/uploadMiddleware.js:147-161`), `validateSingleFileMagicBytes` (`:173-182`), `uploadImageWithValidation` (`:205-208`), dan `checkMagicBytes` (`src/utils/fileSignature.js:35-55`). Tidak satu pun dipakai di route user.
- Batas ukuran avatar memakai `DOCUMENT_LIMITS.PERSONAL_MAX_FILE_SIZE` = 10 MB (`src/middleware/uploadMiddleware.js:122`; `src/config/constants.js:10-12`). Tidak ada batas khusus avatar, batas dimensi, atau batas jumlah foto.
- `updateUserProfileWithNewPicture` meng-hash buffer, lalu mengunggah buffer asli ke storage tanpa kompresi atau re-encode (`src/application/users/UserProfileUseCases.js:59`, `:79`). `imageCompressor` hanya dipakai untuk signature asset (`src/application/signature-assets/SignatureAssetCommandUseCases.js:4`, `:158`), bukan avatar.
- `SupabaseAvatarStorage.uploadProfilePicture` mengambil ekstensi dari `file.originalname`, membentuk nama `${Date.now()}${ext}`, lalu mengunggah `file.buffer` dengan `contentType: file.mimetype` dan `upsert: true` (`src/repository/supabase/SupabaseAvatarStorage.js:52-74`).
- Storage mengembalikan public URL melalui `getPublicUrl` (`src/repository/supabase/SupabaseAvatarStorage.js:39-47`). Bucket berasal dari `SUPABASE_BUCKET_NAME` dengan fallback `SUPABASE_BUCKET`/`WESIGN` (`src/config/supabaseAdmin.js:16`; `src/repository/supabase/SupabaseAvatarStorage.js:16`), dan komentar use case menyebut bucket avatar sebagai "Public" (`src/application/users/UserProfileUseCases.js:46`). ACL bucket tidak diverifikasi pada audit ini; yang dapat dipastikan adalah kode memakai public URL, bukan signed URL.
- Tidak ada rate limiter pada route user. `userRoutes` tidak mengimpor rate limiter apa pun (`src/routes/userRoutes.js:1-6`). Rate limiter yang ada hanya untuk auth, upload dokumen, package, refresh, dan verification (`src/middleware/rateLimitMiddleware.js:99-165`).
- Riwayat foto tidak dibatasi: `findAllProfilePictures` mengambil seluruh baris tanpa `take`/pagination (`src/repository/prisma/PrismaUserRepository.js:182-187`), lalu `getUserProfilePictures` mengembalikan semuanya dengan cache 5 menit (`src/application/users/UserQueryUseCases.js:56-76`).
- Tidak ada kuota per user untuk jumlah foto atau total byte avatar. Berbeda dengan dokumen yang memiliki `documentUploadRateLimiter` 20 upload/jam (`src/middleware/rateLimitMiddleware.js:115-118`), avatar tidak memiliki pembatas setara.

**Skenario serangan:**

1. **Konten arbitrer di bucket avatar (public URL).** Penyerang membuat file HTML/SVG/polyglot, menamainya `avatar.svg`, lalu mengirim multipart dengan `Content-Type: image/png`. Filter MIME meloloskan karena `file.mimetype` adalah `image/png`; magic bytes tidak diperiksa; storage menyimpan buffer dengan `contentType: image/png` dan ekstensi `.svg`. Jika bucket mengizinkan akses publik dan CDN/browser melakukan sniffing atau mengabaikan `Content-Type`, payload dapat dirender sebagai HTML/SVG di domain storage.
2. **Storage dan memori exhaustion.** Penyerang mengirim ribuan upload 10 MB. Setiap request menahan buffer di memory (`multer.memoryStorage()`), mengunggah objek baru, dan menambah baris history. Tidak ada rate limit, kuota, atau cleanup otomatis.
3. **Privasi EXIF.** Foto asli dari kamera/HP sering mengandung GPS, model perangkat, dan timestamp. Karena buffer tidak di-re-encode, metadata itu ikut tersimpan dan berpotensi dapat diakses publik jika bucket mengizinkan.
4. **Riwayat membengkak.** `GET /api/users/me/pictures` mengembalikan seluruh history. Setelah ribuan upload, response dan cache 5 menit membengkak, memperlambat client dan Redis.
5. **Nama file/ekstensi tidak konsisten.** Ekstensi diambil dari `originalname`, sedangkan MIME dari client. Kombinasi `.svg` + `image/png` atau `.html` + `image/jpeg` tidak ditolak. `upsert: true` juga membuat tabrakan nama dalam milidetik yang sama menimpa objek sebelumnya.

**Dampak:**

- Bucket avatar yang dapat diakses publik berpotensi dipakai sebagai hosting konten arbitrer, malware, atau polyglot di domain yang dipercaya. Dampak XSS bergantung pada ACL bucket, header respons, dan cara frontend memuat URL; karena bucket dan frontend tidak diaudit, ini harus diverifikasi, bukan diasumsikan aman.
- Metadata EXIF (lokasi, perangkat, waktu) berpotensi bocor jika objek dapat diakses publik.
- Biaya storage dan bandwidth naik tanpa batas; memori aplikasi dapat habis karena 10 MB per request dan tidak ada rate limit.
- Riwayat foto yang tidak terbatas memperbesar response, cache, dan permukaan kebocoran.
- Tidak ada kontrol yang membedakan avatar sah dari file sembarang. Validasi MIME saja tidak cukup karena MIME berasal dari client.

**Perbaikan:**

- Gunakan `uploadImageWithValidation` (sesuaikan nama field menjadi `profilePicture`) atau pasang `validateSingleFileMagicBytes` setelah `uploadImage.single("profilePicture")` pada route `PUT /me`.
- Validasi konsistensi ekstensi, MIME, dan magic bytes. Tolak `.svg`, `.html`, dan ekstensi yang tidak termasuk daftar gambar raster.
- Re-encode avatar dengan `sharp` (misalnya resize maksimum 512x512, output WebP/JPEG/PNG) untuk membuang EXIF dan memastikan isi benar-benar gambar. Jika `sharp` gagal, tolak upload, jangan simpan buffer asli.
- Tetapkan batas khusus avatar, misalnya 2 MB, dan batas dimensi. Jangan memakai limit dokumen 10 MB.
- Tambahkan rate limiter per user (misalnya 5 upload/jam) dan kuota jumlah foto (misalnya 10) serta total byte. Hapus foto lama secara terkontrol atau gunakan retensi.
- Simpan object key yang deterministik dan aman, misalnya `${userId}/${uuid}.${ext}`; jangan memakai `Date.now()` saja dan jangan mempertahankan ekstensi dari nama file client tanpa validasi.
- Set `Content-Disposition: attachment` atau header keamanan yang sesuai pada bucket, dan pastikan `X-Content-Type-Options: nosniff`.
- Paginasikan `GET /me/pictures` dan batasi jumlah item per response.
- Tambahkan audit untuk upload/delete avatar (lihat H-01).

**Verifikasi perbaikan:**

```text
1. Upload file HTML dengan MIME image/png -> 400, tidak ada objek baru.
2. Upload SVG dengan nama .svg -> 400.
3. Upload JPEG valid -> tersimpan sebagai gambar ter-re-encode, EXIF hilang.
4. Upload 3 MB -> 400 jika batas avatar 2 MB.
5. Upload 6 kali dalam satu jam -> 429 setelah batas.
6. Upload 11 foto -> foto ke-11 ditolak atau foto lama dihapus sesuai kebijakan.
7. GET /me/pictures hanya mengembalikan halaman yang diminta.
8. Response storage memiliki Content-Type yang benar dan tidak dieksekusi sebagai HTML.
```

---

## 5. Temuan Sedang

### M-01 - Lifecycle foto profil tidak transaksional; multiple active picture, URL menunjuk file terhapus, dan baris yatim

**Kategori:** Konsistensi data / race condition  
**Severitas:** Sedang  
**Komponen:** `src/application/users/UserProfileUseCases.js`, `src/repository/prisma/PrismaUserRepository.js`, `prisma/schema.prisma`

**Bukti:**

- Jalur foto lama menjalankan tiga operasi terpisah: `deactivateOtherProfilePictures` (`src/application/users/UserProfileUseCases.js:120`), `setProfilePictureActive` (`:121`), dan `userRepository.update` (`:126`). Tidak ada transaksi yang mencakup ketiganya.
- Jalur foto baru mengunggah file (`:79`), membuat baris (`:85-89`), menonaktifkan foto lain (`:91`), lalu update user (`:95`). Catch hanya menghapus file yang sudah diunggah (`:96-100`); baris `UserProfilePicture` yang sudah dibuat tidak dihapus. Jika `deactivateOtherProfilePictures` atau `update` gagal, baris baru tetap ada dengan `isActive: true`, sementara file sudah dihapus.
- Jalur dedupe juga memakai urutan terpisah: `deactivateOtherProfilePictures` (`:66`), `setProfilePictureActive` (`:67`), lalu update user (`:69`).
- `deleteUserProfilePicture` menghapus objek storage terlebih dahulu (`:149`), baru menjalankan transaksi database (`:152`). Jika transaksi gagal, baris foto tetap ada dan menunjuk ke objek yang sudah dihapus.
- Pemeriksaan `picture.isActive` di use case (`:144-146`) terjadi di luar transaksi. Jika request lain mengaktifkan foto yang sama di antara pemeriksaan dan `deletePictureInTransaction`, foto aktif dapat terhapus. Transaksi menerima `isActive` dari nilai lama (`:152`), sehingga cabang pembersihan `profilePictureUrl` tidak berjalan.
- `deletePictureInTransaction` menghapus berdasarkan `id` saja (`src/repository/prisma/PrismaUserRepository.js:194`), lalu hanya membersihkan `profilePictureUrl` jika `isActive` true (`:195-197`). Karena use case menolak foto aktif, cabang itu praktis dead code.
- `setProfilePictureActive` meng-update berdasarkan `id` tanpa `userId` (`src/repository/prisma/PrismaUserRepository.js:172-177`). Kepemilikan sudah diperiksa di use case, tetapi tidak ada scoping di operasi tulis.
- `createProfilePicture` dapat gagal dengan P2002 jika dua upload hash yang sama berjalan paralel, karena unique constraint `@@unique([userId, hash])` (`prisma/schema.prisma:160`). Use case tidak menangani P2002 sebagai konflik yang ramah.
- Tidak ada constraint database yang memastikan hanya satu baris `isActive = true` per user. Schema hanya memiliki unique `[userId, hash]` (`prisma/schema.prisma:151-162`).

**Skenario:**

1. User memiliki foto A aktif dan foto B tidak aktif. Dua request paralel: satu memilih B sebagai foto lama, satu menghapus B.
2. Request pemilihan menonaktifkan A dan mengaktifkan B. Request penghapusan sudah membaca B sebagai tidak aktif, lalu menghapus objek storage B dan baris B.
3. Hasilnya: `User.profilePictureUrl` dapat menunjuk ke B yang sudah dihapus, atau tidak ada foto aktif sama sekali.
4. Pada jalur upload baru, kegagalan `deactivateOtherProfilePictures` setelah `createProfilePicture` meninggalkan baris aktif yang menunjuk file yang sudah dibersihkan di catch.
5. Dua upload file identik paralel dapat menghasilkan satu request sukses dan satu request 500 karena P2002.

**Dampak:**

- Avatar dapat hilang, menunjuk file yang tidak ada, atau menampilkan foto yang salah.
- Riwayat foto berisi baris yatim dan objek storage yatim, menyulitkan cleanup dan retensi.
- Multiple active picture merusak asumsi UI dan query `isActive`.
- Error 500 pada upload normal mengurangi keandalan dan dapat memicu retry yang memperburuk race.

**Perbaikan:**

- Bungkus seluruh lifecycle pemilihan foto dalam satu transaksi database: verifikasi ownership, deactivate semua foto lain, activate foto target, update `User.profilePictureUrl`.
- Tambahkan partial unique index `UNIQUE (user_id) WHERE is_active = true` (PostgreSQL) atau constraint trigger untuk menjamin satu foto aktif per user.
- Untuk upload baru, lakukan upload ke storage, lalu transaksi database. Jika transaksi gagal, hapus file dan baris yang dibuat. Jika storage gagal, jangan membuat baris.
- Untuk delete, lakukan transaksi database terlebih dahulu (tandai deleted/collect object key), lalu hapus storage secara best-effort dengan job retry. Jangan menghapus storage sebelum commit database.
- Tangani P2002 sebagai `409 Conflict` dan arahkan client untuk memakai foto yang sudah ada.
- Scope semua operasi tulis dengan `userId` di `where`, bukan hanya `id`.
- Tambahkan test konkurensi untuk pilih/hapus/upload foto yang sama.

**Verifikasi perbaikan:**

```text
1. Pilih foto lama dan hapus foto yang sama secara paralel -> tidak ada URL rusak; salah satu request 409/404.
2. Upload baru paralel dengan file identik -> satu sukses, satu 409, tidak ada 500.
3. Simulasikan kegagalan update user setelah create row -> tidak ada baris/file yatim.
4. Simulasikan kegagalan delete database setelah storage -> tidak ada baris yang menunjuk file hilang.
5. SELECT user_id, COUNT(*) FROM user_profile_pictures WHERE is_active GROUP BY user_id -> maksimal 1.
6. Semua foto history memiliki objek storage yang dapat diakses.
```

---

### M-02 - Tour progress menimpa key lama karena `tourProgress` tidak diproyeksikan; `tourKey` juga tidak divalidasi

**Kategori:** Integritas data / validasi input  
**Severitas:** Sedang  
**Komponen:** `src/application/users/UserMiscUseCases.js`, `src/repository/prisma/PrismaUserRepository.js`, `src/controllers/userController.js`, `src/routes/userRoutes.js`, `prisma/schema.prisma`

**Bukti:**

- `updateTourProgress` membaca user melalui `findById`, lalu mengambil `user.tourProgress` (`src/application/users/UserMiscUseCases.js:18-21`).
- `PrismaUserRepository.findById` memiliki select eksplisit yang **tidak** memuat `tourProgress` (`src/repository/prisma/PrismaUserRepository.js:48-67`, khususnya `:51-63`). Field `tourProgress` ada di schema (`prisma/schema.prisma:32`), tetapi tidak pernah dikembalikan oleh `findById`.
- Akibatnya `user.tourProgress` selalu `undefined`, `currentProgress` selalu `{}`, dan setiap PATCH menulis `{ [tourKey]: true }` saja (`src/application/users/UserMiscUseCases.js:23-30`). Key tour sebelumnya hilang.
- Controller hanya memeriksa `if (!tourKey)` (`src/controllers/userController.js:129-138`). Tidak ada validasi tipe, panjang, format, atau allowlist.
- Route `PATCH /me/tour-progress` tidak memakai validator (`src/routes/userRoutes.js:51-55`), sehingga `tourKey` dapat berupa string sangat panjang, karakter kontrol, atau key arbitrer.
- Body JSON global dibatasi 10 MB (`src/app.js:160`). Satu request dapat menulis JSON besar ke kolom `tourProgress`, dan tidak ada rate limit.
- `UserQueryUseCases.getMyProfile` juga memakai `findById` (`src/application/users/UserQueryUseCases.js:36-51`), sehingga tour progress tidak pernah terlihat di response profil.

**Skenario:**

1. Frontend menyimpan `dashboard_intro` selesai. Request pertama menulis `{"dashboard_intro": true}`.
2. User menyelesaikan `document_tour`. Request kedua membaca `tourProgress` yang tidak ada, lalu menulis `{"document_tour": true}`.
3. `dashboard_intro` hilang. Setelah reload, onboarding dashboard muncul lagi.
4. Penyerang mengirim `tourKey` sepanjang ratusan KB. Nilai tersimpan di `User.tourProgress`, memperbesar baris dan cache, tanpa audit.
5. Penyerang mengirim banyak request karena tidak ada rate limit, menyebabkan write amplification ke database.

**Dampak:**

- Progress onboarding hilang setiap kali user menyelesaikan tour baru.
- UI dapat menampilkan tour yang sudah selesai berulang kali, mengurangi kepercayaan pengguna.
- Kolom JSON dapat membengkak oleh key arbitrer, memengaruhi ukuran baris, backup, dan cache.
- Tidak ada audit untuk perubahan tour progress.

**Perbaikan:**

- Tambahkan `tourProgress: true` pada select `findById`, atau buat method khusus `findTourProgress(userId)` yang hanya mengambil field itu.
- Gunakan satu transaksi atau atomic JSON update untuk menggabungkan key baru dengan key lama. Jangan read-modify-write tanpa proteksi.
- Validasi `tourKey` dengan allowlist atau pola yang ketat (misalnya `^[a-z0-9_]{1,64}$`), dan batasi jumlah key.
- Tambahkan rate limit per user pada endpoint tour.
- Kembalikan `tourProgress` di response profil jika frontend membutuhkannya, atau sediakan endpoint GET khusus.
- Tambahkan test yang menyimpan dua tour berbeda dan memastikan keduanya tetap ada.

**Verifikasi perbaikan:**

```text
1. PATCH tour A -> {A:true}.
2. PATCH tour B -> {A:true,B:true}.
3. GET /me -> tourProgress memuat A dan B (jika diekspos).
4. tourKey dengan spasi/HTML/panjang > 64 -> 400.
5. 100 request tour dalam semenit -> 429 setelah batas.
6. Tidak ada key selain allowlist yang tersimpan.
```

---

### M-03 - Laporan user tidak memiliki batas panjang, rate limit, atau pagination; input disimpan mentah

**Kategori:** Abuse / resource exhaustion / output encoding  
**Severitas:** Sedang  
**Komponen:** `src/routes/userRoutes.js`, `src/controllers/userController.js`, `src/application/users/UserMiscUseCases.js`, `src/repository/prisma/PrismaUserRepository.js`, `src/application/admin/queries/GetAllReports.js`, `src/repository/prisma/PrismaAdminRepository.js`, `prisma/schema.prisma`

**Bukti:**

- Route `POST /api/users/reports` hanya memakai `authMiddleware` (`src/routes/userRoutes.js:61`). Tidak ada validator, rate limiter, atau idempotency.
- Controller mengambil `title` dan `description` mentah dari body (`src/controllers/userController.js:145-150`).
- Use case hanya memeriksa truthiness: `if (!title || !description)` (`src/application/users/UserMiscUseCases.js:38-42`). Tidak ada batas panjang, tipe, atau pembersihan karakter.
- Repository menyimpan nilai mentah ke `userReport.create` (`src/repository/prisma/PrismaUserRepository.js:233-242`). Schema memakai `String` tanpa batas panjang (`prisma/schema.prisma:136-149`).
- Body JSON global 10 MB (`src/app.js:160`), sehingga satu laporan dapat berukuran sangat besar. Tidak ada rate limit, sehingga user dapat membuat ribuan laporan.
- Admin listing tidak dipaginasi: `GetAllReports.execute` memanggil `findAllReports` (`src/application/admin/queries/GetAllReports.js:5-6`), dan `findAllReports` memakai `findMany` tanpa `take`/`skip` (`src/repository/prisma/PrismaAdminRepository.js:307-315`). `GET /api/admin/reports` mengembalikan seluruh tabel (`src/controllers/adminController.js:127-130`; `src/routes/adminRoutes.js:44`).
- `PATCH /api/admin/reports/:reportId` tidak memakai validator untuk `reportId` (`src/routes/adminRoutes.js:45`), meskipun use case memvalidasi status (`src/application/admin/commands/UpdateReportStatus.js:9-13`).
- Pembuatan laporan tidak diaudit. Hanya perubahan status yang diaudit (`src/application/admin/commands/UpdateReportStatus.js:17-24`).

**Skenario:**

1. User mengirim laporan dengan `description` 9 MB. Laporan tersimpan, memperbesar database dan backup.
2. User mengirim 10.000 laporan sederhana. Antrean admin penuh, dan `GET /api/admin/reports` mengembalikan seluruh baris tanpa pagination, sehingga response dan memori admin membengkak.
3. User menyisipkan HTML/JavaScript ke `title`/`description`. Jika admin panel merender dengan `innerHTML`, payload dapat berjalan di sesi admin. Ini belum diverifikasi karena frontend di luar cakupan, tetapi input mentah dan tidak ada output encoding di backend merupakan prasyarat risiko.
4. User menyisipkan karakter kontrol atau data PII orang lain. Tidak ada moderasi otomatis, sanitasi, atau batas panjang.

**Dampak:**

- Database, backup, dan storage tumbuh tanpa batas.
- Antrean laporan admin dapat dibanjiri (nuisance/DoS ringan).
- Response admin tanpa pagination dapat menghabiskan memori dan waktu render.
- Risiko stored XSS di admin panel jika output tidak di-encode dengan benar.
- Laporan dapat menjadi vektor penyimpanan konten ilegal atau data pribadi pihak lain.

**Perbaikan:**

- Tambahkan validator: `title` maksimal 200 karakter, `description` maksimal 5.000 karakter, tolak karakter kontrol, dan wajibkan tipe string.
- Tambahkan rate limit per user, misalnya 5 laporan/jam dan 20/hari, serta idempotency key untuk mencegah double submit.
- Sanitasi di output (HTML escape saat render), bukan hanya di input. Jangan menyimpan HTML mentah jika tidak diperlukan.
- Paginasikan `GET /api/admin/reports` dengan `page`/`limit` dan filter status.
- Validasi `reportId` sebagai UUID pada route admin.
- Audit pembuatan laporan dan perubahan status, termasuk actor dan status lama/baru.
- Pertimbangkan deteksi duplikat (hash title+description+userId dalam jendela waktu) dan moderation queue.

**Verifikasi perbaikan:**

```text
1. title 201 karakter -> 400; description 5.001 karakter -> 400.
2. 6 laporan dalam satu jam -> 429 setelah batas.
3. GET /api/admin/reports?page=1&limit=20 -> hanya 20 item + metadata.
4. Laporan berisi <script> ditampilkan sebagai teks di admin panel.
5. reportId bukan UUID -> 400.
6. Audit mencatat CREATE_USER_REPORT dan RESOLVE_USER_REPORT.
```

---

### M-04 - Avatar dan baris foto profil tetap ada setelah akun dihapus

**Kategori:** Retensi data / privasi  
**Severitas:** Sedang  
**Komponen:** `src/application/admin/commands/DeleteUser.js`, `src/repository/prisma/PrismaAdminRepository.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`, `prisma/schema.prisma`, `src/repository/supabase/SupabaseAvatarStorage.js`, `src/container.js`

**Bukti:**

- `DeleteUser` memanggil `adminRepository.deleteUserById(targetUserId)` (`src/application/admin/commands/DeleteUser.js:15`), lalu menginvalidasi cache (`:16-19`) dan mencatat audit (`:21-23`).
- `PrismaAdminRepository.deleteUserById` memanggil `prisma.user.delete` (`src/repository/prisma/PrismaAdminRepository.js:53-55`).
- Prisma client memakai soft delete extension. Untuk model `user`, `delete` diubah menjadi `update { deletedAt: new Date() }` (`src/infrastructure/prisma/softDeleteMiddleware.js:167-173`).
- `UserProfilePicture` memiliki relasi `onDelete: Cascade` (`prisma/schema.prisma:151-158`), tetapi cascade hanya berjalan pada hard delete. Karena user hanya di-soft-delete, baris `UserProfilePicture` tetap ada.
- Tidak ada pembersihan storage pada `DeleteUser`. Constructor hanya menerima `adminRepository` dan `auditService` (`src/application/admin/commands/DeleteUser.js:5-9`), dan `AdminUseCases` tidak memberikan `avatarStorage` (`src/application/admin/AdminUseCases.js:30`). `SupabaseAvatarStorage.deleteFile` tersedia (`src/repository/supabase/SupabaseAvatarStorage.js:79-89`), tetapi tidak dipanggil pada penghapusan akun.
- `User.profilePictureUrl` juga tidak dibersihkan; baris user tetap menyimpan path avatar.
- Audit menyebut "Admin menghapus user permanen" (`src/application/admin/commands/DeleteUser.js:22`), padahal operasi yang terjadi adalah soft delete. Ini menyesatkan pembaca audit.
- Avatar diakses lewat public URL (`src/repository/supabase/SupabaseAvatarStorage.js:39-47`). Jika bucket mengizinkan akses publik (sesuai komentar use case), URL lama tetap dapat diakses siapa pun yang menyimpannya; ACL bucket tidak diverifikasi pada audit ini.
- User yang sudah di-soft-delete juga masih muncul di metadata grup (cross-reference `Audit-GroupManagement.md` M-03), sehingga avatar dan nama dapat tetap terlihat oleh anggota grup.

**Skenario:**

1. Admin menghapus akun user U. Baris `User` di-soft-delete, tetapi baris `UserProfilePicture` dan objek Supabase tetap ada.
2. Jika bucket mengizinkan akses publik, URL avatar U yang pernah dibagikan, disimpan di cache browser, atau tercatat di metadata grup tetap dapat dibuka.
3. Backup dan database masih menyimpan hash, path, dan riwayat foto U tanpa batas waktu.
4. Jika kemudian ada hard delete, baris `UserProfilePicture` ter-cascade, tetapi objek storage tetap yatim karena tidak ada cleanup.
5. Audit menyatakan penghapusan permanen, sehingga admin mengira data sudah hilang.

**Dampak:**

- Data pribadi (foto, metadata EXIF, riwayat foto) tetap tersimpan dan berpotensi dapat diakses setelah permintaan penghapusan.
- Bertentangan dengan ekspektasi UU PDP/PP 71/2019 tentang penghapusan data dan retensi terbatas.
- Biaya storage terus berjalan untuk akun yang sudah tidak aktif.
- Risiko privasi meningkat jika URL avatar bocor atau di-cache pihak ketiga.
- Audit yang menyesatkan dapat menyebabkan keputusan kepatuhan yang salah.

**Perbaikan:**

- Saat soft delete user, hapus seluruh objek avatar di Supabase dan/atau baris `UserProfilePicture`, lalu set `User.profilePictureUrl = null`. Lakukan dalam alur yang tercatat.
- Jika retensi diperlukan, simpan hanya metadata minimal dan hapus objek publik; gunakan bucket private + signed URL untuk sisa data.
- Tambahkan job retensi yang menghapus avatar user dengan `deletedAt` lebih dari N hari, serta job yang membersihkan objek storage yatim.
- Ubah deskripsi audit menjadi "soft delete" atau tambahkan metadata `deletionType`, agar tidak menyesatkan.
- Tambahkan test yang menghapus user, lalu memastikan avatar tidak dapat diakses dan baris foto tidak tersisa (atau tersisa sesuai kebijakan retensi).
- Pertimbangkan hard delete setelah masa retensi, dengan cleanup storage yang idempoten.

**Verifikasi perbaikan:**

```text
1. Hapus user yang memiliki 3 foto -> semua objek avatar 404/tidak dapat diakses.
2. Baris UserProfilePicture user tersebut tidak ada atau sesuai kebijakan retensi.
3. User.profilePictureUrl null.
4. Audit mencatat soft delete dan jumlah avatar yang dibersihkan.
5. Job retensi menghapus sisa data setelah N hari.
6. Metadata grup tidak lagi menampilkan avatar user yang sudah dihapus.
```

---

### M-05 - Kuota dokumen personal tidak ditegakkan dan data kuota tidak akurat

**Kategori:** Kontrol kuota / integritas data  
**Severitas:** Sedang  
**Komponen:** `src/config/constants.js`, `src/application/users/UserQueryUseCases.js`, `src/repository/prisma/PrismaUserRepository.js`, `src/application/documents/DocumentUploadUseCases.js`, `src/domain/DocumentScope.js`, `src/application/packages/PackageUploadUseCases.js`, `src/application/users/UserCacheHelper.js`, `prisma/schema.prisma`

**Bukti:**

- `MAX_PERSONAL_DOCS = 200` didefinisikan (`src/config/constants.js:35-43`, khususnya `:42`).
- Konstanta itu hanya dipakai untuk **menampilkan** batas di `_buildUserQuota` (`src/application/users/UserQueryUseCases.js:107-145`, khususnya `:125`). Tidak ada pemeriksaan `MAX_PERSONAL_DOCS` di jalur upload dokumen personal. `DocumentUploadUseCases` hanya memeriksa ukuran file (`src/application/documents/DocumentUploadUseCases.js:112-114`), bukan jumlah dokumen.
- Tidak ada method repository untuk menghitung dokumen personal dengan scope yang benar. `getUserUsageStats` menghitung:

  ```js
  this.prisma.document.count({
    where: { userId, groupId: null },
  })
  ```

  (`src/repository/prisma/PrismaUserRepository.js:213-232`, khususnya `:220-225`). Query ini tidak memfilter `type`.
- Dokumen package juga disimpan sebagai `Document` dengan `groupId: null` dan `type: "PackageItem"` (`src/application/packages/PackageUploadUseCases.js:199-205`, `:396-402`; schema `Document.groupId` nullable di `prisma/schema.prisma:176`, `Document.type` di `:172`). Karena itu package item ikut terhitung sebagai dokumen personal.
- Scope personal yang benar sudah ada dan **mengecualikan** `PackageItem`: `DocumentScope.personal` menghasilkan `{ userId, groupId: null, type: { not: 'PackageItem' } }` (`src/domain/DocumentScope.js:58-63`), dan `findAllByUserId` memakai scope itu (`src/repository/prisma/PrismaDocumentRepository.js:120-137`).
- `invalidateUserQuotaCache` sudah tersedia (`src/application/users/UserCacheHelper.js:30-33`), tetapi tidak memiliki pemanggil aktif. Pencarian `src` hanya menemukan impor di facade legacy `src/services/userService.js:10`; tidak ada pemanggilan dari `src/application/documents`, `src/application/group-documents`, atau `src/application/group-management`.
- `getUserQuota` menyimpan hasil selama 60 detik (`src/application/users/UserQueryUseCases.js:95-100`; `src/application/users/UserCacheHelper.js:4`). Setelah upload/hapus dokumen atau grup, angka `usage` dapat tertinggal hingga 60 detik.
- `quotaPercentages` membagi count dengan limit (`src/application/users/UserQueryUseCases.js:140-143`). Karena count dapat melebihi 200 atau memasukkan package item, persentase dapat melebihi 100 atau tidak sesuai daftar dokumen personal.

**Skenario:**

1. User memiliki 200 dokumen personal. UI menampilkan kuota penuh dan menonaktifkan tombol upload.
2. User memanggil `POST /api/documents` langsung (atau lewat client lain). Tidak ada pemeriksaan `MAX_PERSONAL_DOCS`, sehingga dokumen ke-201 tetap dibuat.
3. User memiliki 10 dokumen package. `GET /me/quota` melaporkan 10 dokumen personal terpakai, padahal daftar dokumen personal kosong. UI dapat memblokir upload yang seharusnya boleh.
4. User menghapus 5 dokumen. `GET /me/quota` masih menampilkan angka lama hingga 60 detik, karena cache tidak diinvalidasi.
5. Pengguna dapat mengakali soft-lock dan terus menambah data, sementara pengguna lain salah melihat kuota penuh.

**Dampak:**

- Kuota yang dijanjikan tidak berfungsi sebagai kontrol. Pengguna dapat melewati batas melalui API langsung.
- Package item dihitung sebagai dokumen personal, sehingga angka kuota dan persentase salah.
- Cache 60 detik tanpa invalidasi membuat UI soft-lock tidak konsisten dengan data sebenarnya.
- Perencanaan kapasitas dan biaya storage menjadi tidak dapat diandalkan.
- Tidak ada audit untuk perubahan kuota atau bypass.

**Perbaikan:**

- Tegakkan `MAX_PERSONAL_DOCS` di use case upload dokumen personal, di dalam transaksi yang sama dengan pembuatan dokumen. Gunakan count dengan scope personal yang mengecualikan `PackageItem`.
- Gunakan `DocumentScope.personal(userId)` atau query count yang setara, jangan hanya `{ userId, groupId: null }`.
- Panggil `invalidateUserQuotaCache(userId)` setelah upload, delete, restore, dan permanent delete dokumen personal; juga setelah pembuatan/penghapusan grup karena `ownedGroups` berubah.
- Pertimbangkan counter denormalisasi atau lock untuk mencegah race pada batas 200.
- Kembalikan `used` dan `limit` secara konsisten; jangan hanya mengandalkan UI.
- Tambahkan audit untuk penolakan kuota dan perubahan signifikan.
- Tambahkan test untuk package item yang tidak boleh dihitung, upload ke-201, dan invalidasi cache.

**Verifikasi perbaikan:**

```text
1. User dengan 199 dokumen personal upload dokumen ke-200 -> sukses.
2. Upload ke-201 -> 400/409 dengan pesan kuota.
3. User dengan 10 package item dan 0 dokumen personal -> usedDocuments = 0.
4. Setelah upload dokumen, GET /me/quota langsung menunjukkan angka baru (tanpa menunggu 60 detik).
5. Setelah hapus dokumen, angka turun segera.
6. Request paralel di batas 200 tidak menghasilkan 201 dokumen.
7. Package item tidak pernah masuk hitungan kuota personal.
```

---

## 6. Temuan Rendah

### L-01 - Projection dan kontrak API profil tidak konsisten; field `company` tidak terbaca dan Swagger memakai nama/batas yang berbeda

**Kategori:** Contract drift / kualitas API  
**Severitas:** Rendah  
**Komponen:** `prisma/schema.prisma`, `src/repository/prisma/PrismaUserRepository.js`, `src/application/users/UserProfileUseCases.js`, `src/validators/userValidator.js`, `src/docs/swagger/user.swagger.js`

**Bukti:**

- Schema `User` memiliki `company` (`prisma/schema.prisma:26`), tetapi select `findById` tidak memuatnya (`src/repository/prisma/PrismaUserRepository.js:51-63`), select `update` juga tidak (`:111-121`), dan `authMiddleware` tidak memuatnya (`src/middleware/authMiddleware.js:81-94`).
- Allowlist update profil hanya memuat `name`, `phoneNumber`, `title`, dan `address` (`src/application/users/UserProfileUseCases.js:24-28`, `:49-53`). Validator juga tidak memiliki `company` (`src/validators/userValidator.js:7-33`).
- Akibatnya `company` tidak dapat dibaca atau diubah melalui API profil, meskipun tersedia di database.
- Swagger memakai `fullName` pada response dan request (`src/docs/swagger/user.swagger.js:33`, `:65`), sedangkan kode memakai `name` (`src/validators/userValidator.js:8`; `src/repository/prisma/PrismaUserRepository.js:114`).
- Swagger menyatakan batas avatar 5 MB (`src/docs/swagger/user.swagger.js:76`), sedangkan kode memakai 10 MB (`src/config/constants.js:10-12`; `src/middleware/uploadMiddleware.js:122`).
- Swagger kuota memakai field `maxDocuments`, `usedDocuments`, `maxSignatures`, `usedSignatures`, `storageQuota`, dan `usedStorage` (`src/docs/swagger/user.swagger.js:217-234`), sedangkan response aktual memakai `limits`, `usage`, dan `quotaPercentages` (`src/application/users/UserQueryUseCases.js:133-144`).

**Dampak:**

- Client yang mengikuti Swagger mengirim `fullName` dan tidak akan mengubah `name`.
- Client dapat mengira batas upload 5 MB, lalu gagal pada 6 MB atau mengira 10 MB aman padahal kebijakan berbeda.
- Field `company` tidak dapat digunakan tanpa perubahan schema/API, dan data yang sudah ada tidak pernah tampil.
- Kontrak API yang tidak akurat menyulitkan integrasi, testing, dan auditing.

**Perbaikan:**

- Putuskan apakah `company` didukung. Jika ya, tambahkan ke select, allowlist, validator, DTO, dan Swagger. Jika tidak, hapus dari schema atau dokumentasikan sebagai field internal.
- Samakan nama field: gunakan `name` di seluruh API dan Swagger, atau sediakan alias yang jelas.
- Samakan batas ukuran avatar antara kode, Swagger, dan UI.
- Perbarui skema Swagger kuota agar sesuai response aktual, atau ubah response agar sesuai kontrak yang diinginkan.
- Tambahkan contract test yang membandingkan response dengan schema Swagger.

**Verifikasi perbaikan:**

```text
1. GET /me mengembalikan field yang sama dengan yang didokumentasikan.
2. PUT /me dengan name mengubah nama; fullName tidak lagi didokumentasikan.
3. company dapat dibaca/diubah jika didukung, atau tidak muncul di schema publik.
4. Upload 6 MB mengikuti batas yang sama di kode, Swagger, dan UI.
5. Response /me/quota sesuai schema Swagger.
```

---

### L-02 - Tidak ada test untuk use case, controller, dan route User & Profile; satu-satunya suite hanya menguji email

**Kategori:** Kualitas test / regression risk  
**Severitas:** Rendah  
**Komponen:** `__test__/unit/repository/PrismaUserRepository.test.js`, `__test__/unit/application/users/**`, `__test__/unit/controllers/**`, `package.json`

**Bukti:**

- Satu-satunya test yang menyentuh `PrismaUserRepository` secara langsung adalah `__test__/unit/repository/PrismaUserRepository.test.js` (`:1-114`). Isinya hanya normalisasi email pada `createUser`/`update` dan penolakan email kosong. Direktori `__test__/unit/application/users` hanya berisi `.gitkeep`.
- Tidak ada test untuk `UserProfileUseCases`, `UserMiscUseCases`, `UserQueryUseCases`, `userController`, atau route `userRoutes`.
- Tidak ada test untuk K-01, allowlist field, lifecycle foto, tour progress, laporan, kuota, cache invalidation, atau cleanup avatar.
- Konfigurasi Jest mencakup `src/application/**/*.js` dan `src/controllers/**/*.js` untuk coverage (`package.json` bagian `collectCoverageFrom`), tetapi tidak ada coverage threshold yang memaksa modul user diuji.
- Test yang ada lulus: 1 suite, 5 test. Kelulusan ini tidak membuktikan keamanan modul, karena tidak ada test yang menyentuh jalur rentan.

**Dampak:**

- K-01 tidak terdeteksi oleh test suite.
- Perubahan pada allowlist, lifecycle foto, atau cache dapat merusak perilaku tanpa terdeteksi.
- Tidak ada gerbang regresi untuk perbaikan K-01/H-01/H-02.
- Suite yang hijau memberi rasa aman yang salah.

**Perbaikan:**

- Tambahkan unit test `UserProfileUseCases` untuk tiga jalur update, termasuk payload `isSuperAdmin`, `userStatus`, `email`, `password`, `deletedAt`, dan field asing.
- Tambahkan test lifecycle foto: upload baru, dedupe, pilih foto lama, hapus foto tidak aktif, hapus foto aktif, kegagalan storage, kegagalan database, dan race paralel.
- Tambahkan test `UserMiscUseCases` untuk merge tour progress dan validasi report.
- Tambahkan test `UserQueryUseCases` untuk kuota, package item exclusion, cache hit/miss, dan invalidasi.
- Tambahkan test controller/route dengan `supertest` untuk status code, validasi, dan guard.
- Tambahkan coverage threshold untuk `src/application/users` dan `src/controllers/userController.js` di CI.

**Verifikasi perbaikan:**

```text
1. Test payload K-01 gagal sebelum perbaikan dan lulus setelah perbaikan.
2. Test tiga jalur update membuktikan hanya field allowlist yang diteruskan.
3. Test tour A+B membuktikan kedua key tersimpan.
4. Test kuota membuktikan package item tidak dihitung.
5. Test lifecycle foto membuktikan tidak ada multiple active/URL rusak.
6. Coverage modul user di atas threshold yang disepakati.
```

---

### L-03 - Strategi sanitasi tidak konsisten: profil memakai `escape()` saat menyimpan, laporan dan tour menyimpan mentah

**Kategori:** Integritas data / output encoding  
**Severitas:** Rendah  
**Komponen:** `src/validators/userValidator.js`, `src/controllers/userController.js`, `src/application/users/UserMiscUseCases.js`, `src/repository/prisma/PrismaUserRepository.js`

**Bukti:**

- Validator profil memakai `.escape()` pada `name`, `title`, dan `address` (`src/validators/userValidator.js:12`, `:23`, `:29`). Ini mengubah karakter HTML menjadi entity sebelum disimpan.
- Laporan user tidak memakai `.escape()`; controller dan use case meneruskan `title`/`description` mentah (`src/controllers/userController.js:145-150`; `src/application/users/UserMiscUseCases.js:38-42`).
- Tour key juga disimpan mentah sebagai key JSON (`src/application/users/UserMiscUseCases.js:23-30`).
- Tidak ada output encoding yang konsisten di backend; response mengembalikan nilai apa adanya (`src/repository/prisma/PrismaUserRepository.js:233-242`).
- Frontend tidak diaudit, sehingga tidak diketahui apakah admin panel merender laporan dengan `innerHTML`, React text node, atau template engine yang melakukan escape.

**Dampak:**

- Nama seperti `O'Brien & Co` dapat tersimpan sebagai `O&#x27;Brien &amp; Co`, lalu tampil ter-encode ganda di UI atau email.
- Sanitasi input memberi rasa aman yang salah; XSS harus dicegah dengan output encoding, bukan dengan mengubah data saat disimpan.
- Laporan dan tour key yang mentah dapat menjadi vektor stored XSS jika dirender tanpa escape.
- Data yang tersimpan tidak konsisten: sebagian ter-escape, sebagian mentah, menyulitkan migrasi dan pencarian.

**Perbaikan:**

- Hapus `.escape()` dari validator input. Simpan teks apa adanya setelah validasi panjang/tipe.
- Lakukan HTML escape saat render di frontend, atau gunakan framework yang secara default melakukan escaping.
- Untuk laporan, validasi panjang dan karakter kontrol, lalu encode saat ditampilkan di admin panel.
- Terapkan Content Security Policy yang ketat untuk mengurangi dampak XSS.
- Tambahkan test yang memastikan nama dengan karakter khusus tersimpan dan tampil dengan benar, serta laporan `<script>` tidak dieksekusi.

**Verifikasi perbaikan:**

```text
1. Simpan nama "O'Brien & Co" -> nilai di database tetap "O'Brien & Co".
2. Tampilkan nama di UI -> teks yang terlihat "O'Brien & Co", bukan entity.
3. Simpan laporan "<script>alert(1)</script>" -> tersimpan sebagai teks; admin panel menampilkannya sebagai teks.
4. CSP memblokir inline script yang tidak diizinkan.
5. Pencarian nama dengan apostrof tetap berfungsi.
```

---

## 7. Kontrol Keamanan yang Sudah Baik

- **Autentikasi seluruh route user:** setiap endpoint di `userRoutes` memakai `authMiddleware` (`src/routes/userRoutes.js:15`, `:21`, `:27`, `:33`, `:39`, `:45`, `:51-55`, `:61`). Tidak ada endpoint profil yang dapat diakses anonim.
- **Kepemilikan foto profil:** `findProfilePictureById` memfilter `{ id, userId }` (`src/repository/prisma/PrismaUserRepository.js:155-157`), `findProfilePictureByHash` memfilter `{ userId, hash }` (`:148-150`), dan `deactivateOtherProfilePictures` memfilter `{ userId }` (`:162-167`). User tidak dapat memakai foto milik user lain.
- **Allowlist pada dua jalur update:** jalur teks saja dan jalur foto baru hanya menyalin `name`, `phoneNumber`, `title`, dan `address` (`src/application/users/UserProfileUseCases.js:24-28`, `:49-53`). K-01 adalah pengecualian pada jalur foto lama, bukan pola seluruh modul.
- **Password di-hash:** repository meng-hash `password` dengan bcrypt sebelum update (`src/repository/prisma/PrismaUserRepository.js:103-105`); `createUser` juga meng-hash (`:24-33`).
- **Normalisasi email:** repository menormalisasi email pada create dan update (`src/repository/prisma/PrismaUserRepository.js:24-33`, `:100-102`), dan test menutup perilaku ini.
- **Invalidasi cache auth:** setiap mutasi profil memanggil `invalidateAuthUserCache` (`src/application/users/UserProfileUseCases.js:38`, `:72`, `:104`, `:129`, `:155`). Key-nya sama dengan key yang dipakai `authMiddleware` (`src/middleware/authMiddleware.js:31`; `src/application/users/UserCacheHelper.js:6`), sehingga perubahan langsung berlaku. Ini juga yang membuat K-01 langsung efektif.
- **Guard soft delete dan status akun:** `authMiddleware` menolak user dengan `deletedAt` dan status selain `ACTIVE`/`FREE` (`src/middleware/authMiddleware.js:103-113`). Akun yang dihapus tidak dapat memakai token lama.
- **Guard admin terpusat:** `adminMiddleware` memeriksa `super_admin` di satu tempat (`src/middleware/adminMiddleware.js:9-13`), dan route `/api/admin` memasangnya secara global (`src/routes/adminRoutes.js:11-12`).
- **Pemeriksaan foto aktif:** user tidak dapat menghapus foto yang sedang aktif (`src/application/users/UserProfileUseCases.js:144-146`), sehingga avatar utama tidak hilang karena delete biasa. Race antara pemilihan dan penghapusan masih mungkin terjadi (M-01).
- **Transaksi delete foto:** `deletePictureInTransaction` memakai `prisma.$transaction` (`src/repository/prisma/PrismaUserRepository.js:192-199`), meskipun cakupannya masih terbatas (M-01).
- **Unique constraint hash:** `@@unique([userId, hash])` mencegah duplikasi baris foto dengan hash yang sama (`prisma/schema.prisma:160`), meskipun error P2002 belum ditangani dengan baik (M-01).
- **Cleanup best-effort upload baru:** jika create/update gagal, use case mencoba menghapus file yang sudah diunggah (`src/application/users/UserProfileUseCases.js:96-100`). Ini mengurangi orphan storage, meskipun baris database belum ikut dibersihkan.
- **Validasi panjang profil:** `name`/`title` maksimal 100 karakter dan `address` maksimal 500 karakter (`src/validators/userValidator.js:8-30`). `phoneNumber` divalidasi sebagai nomor Indonesia (`:14-18`).
- **Validasi UUID:** `profilePictureId` dan `pictureId` divalidasi sebagai UUID (`src/validators/userValidator.js:31-33`, `:51-53`).
- **Cache kuota ber-TTL:** kuota di-cache 60 detik dan helper invalidasi tersedia (`src/application/users/UserQueryUseCases.js:95-100`; `src/application/users/UserCacheHelper.js:30-33`). Masalahnya adalah helper tidak dipanggil (M-05), bukan ketiadaan mekanisme.
- **Audit capability:** `AuditService` mendukung `targetType`, `previousData`, dan `newData` (`src/infrastructure/audit/AuditService.js:8-23`), dan enum `UPDATE_USER`/`USER` sudah ada (`prisma/schema.prisma:667-693`). Perbaikan H-01 tidak memerlukan migrasi enum baru.
- **Pemisahan laporan dan status:** status laporan divalidasi terhadap whitelist `PENDING`, `IN_PROGRESS`, `RESOLVED`, `REJECTED` (`src/application/admin/commands/UpdateReportStatus.js:9-13`), dan perubahan status diaudit (`:17-24`).

Kontrol di atas mengurangi risiko penyalahgunaan langsung, tetapi tidak menutup K-01, audit trail, upload avatar, lifecycle foto, tour progress, laporan, retensi, dan kuota yang dibahas pada Bagian 3-6.

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```text
npx jest __test__/unit/repository/PrismaUserRepository.test.js --coverage=false --runInBand
```

Hasil agregat:

| Metrik | Nilai |
|---|---:|
| Test suite | 1 |
| Suite lulus | 1 |
| Suite gagal | 0 |
| Test total | 5 |
| Test lulus | 5 |
| Test gagal | 0 |

Rincian:

| Test | Hasil |
|---|---|
| Normalisasi email saat `createUser` | Lulus |
| Menolak email kosong/spasi saat `createUser` | Lulus |
| Normalisasi email saat `update` | Lulus |
| Menolak email kosong saat `update` | Lulus |
| Update normal tanpa properti email | Lulus |

### 8.2 Proof-of-Concept Unit-Level K-01

Proof ini tidak memerlukan HTTP, database, atau Supabase. Tujuannya hanya membuktikan objek yang diteruskan use case ke repository.

Perintah:

```text
node --input-type=module -e "
import { UserProfileUseCases } from './src/application/users/UserProfileUseCases.js';
const calls=[];
const ctx={
  userRepository:{
    findProfilePictureById: async()=>({id:'pic-1',url:'https://x/pic.png',isActive:false}),
    findProfilePictureByHash: async()=>null,
    deactivateOtherProfilePictures: async()=>({}),
    setProfilePictureActive: async()=>({}),
    createProfilePicture: async(u,d)=>({id:'pic-1',...d}),
    update: async(id,data)=>{ calls.push({id,data}); return {id,...data}; }
  },
  queryUseCases:{ getFullUserProfileData: async()=>({}) },
  fileStorage:{
    uploadProfilePicture: async()=> 'user-1/pic.png',
    deleteFile: async()=>({}),
    getPublicUrl: (p)=>p
  }
};
const uc=new UserProfileUseCases(ctx);
await uc.updateUserProfileWithOldPicture('user-1',{isSuperAdmin:true},'pic-1');
await uc.updateUserProfile('user-1',{isSuperAdmin:true,name:'A'});
await uc.updateUserProfileWithNewPicture('user-1',{isSuperAdmin:true},{buffer:Buffer.from('x'),originalname:'a.png',mimetype:'image/png'});
console.log(JSON.stringify(calls,null,2));
"
```

Output:

```json
[
  {
    "id": "user-1",
    "data": {
      "isSuperAdmin": true,
      "profilePictureUrl": "https://x/pic.png"
    }
  },
  {
    "id": "user-1",
    "data": {
      "name": "A"
    }
  },
  {
    "id": "user-1",
    "data": {
      "profilePictureUrl": "user-1/pic.png"
    }
  }
]
```

### 8.3 Interpretasi

1. Jalur foto lama meneruskan `isSuperAdmin` ke repository. Ini adalah bukti langsung bahwa K-01 bukan sekadar dugaan dari pembacaan kode.
2. Jalur teks saja dan jalur foto baru menyaring field asing dengan benar. Perbaikan K-01 cukup menyamakan jalur foto lama dengan pola yang sudah ada, ditambah defense-in-depth di repository.
3. Test repository user yang ada lulus, tetapi tidak menyentuh use case, controller, atau route. Kelulusan ini tidak membuktikan keamanan modul.
4. Tidak ada test yang akan gagal jika K-01 diperkenalkan kembali. Ini adalah celah regresi yang harus ditutup (L-02).

### 8.4 Celah Test

Tidak ada test untuk:

- Payload K-01 dan field asing pada ketiga jalur update.
- Perubahan role/status/email/password dan audit trail.
- Upload avatar dengan MIME spoofing, magic bytes salah, ukuran melebihi batas, dan EXIF.
- Lifecycle foto: upload baru, dedupe, pilih foto lama, hapus foto, kegagalan storage/database, dan race paralel.
- Tour progress dengan dua key berbeda.
- Laporan dengan panjang berlebih, rate limit, dan output encoding.
- Kuota personal, package item exclusion, dan invalidasi cache.
- Penghapusan akun dan cleanup avatar.
- Projection `company`/`tourProgress` dan kontrak Swagger.

---

## 9. Audit Dependensi

Perintah:

```text
npm audit --omit=dev --json
```

Snapshot:

| Metrik | Nilai |
|---|---:|
| Total dependensi | 1543 |
| Total kerentanan | 19 |
| Kritis | 6 |
| Tinggi | 12 |
| Sedang | 1 |
| Rendah | 0 |

Kerentanan utama:

| Paket | Severitas | Direct | Catatan |
|---|---|---|---|
| `@signpdf/placeholder-plain` | Kritis | Ya | Placeholder PDF |
| `@signpdf/placeholder-pdfkit010` | Kritis | Tidak | Transitif dari `@signpdf` |
| `crypto-js` | Kritis | Tidak | Transitif |
| `pdfkit` | Kritis | Tidak | Transitif |
| `proxy-addr` | Kritis | Tidak | IP spoofing; relevan untuk audit IP |
| `tar` | Kritis | Tidak | Transitif |
| `@signpdf/signer-p12` | Tinggi | Ya | Signing certificate |
| `node-forge` | Tinggi | Ya | Kriptografi |
| `pdfjs-dist` | Tinggi | Ya | Parsing PDF |
| `multer` | Tinggi | Ya | Upload avatar dan dokumen |
| `sharp` | Tinggi | Ya | Pemrosesan gambar |
| `prisma` / `@prisma/config` | Tinggi | Ya/Tidak | Tooling dan client |
| `canvas` | Tinggi | Tidak | Transitif `@mapbox/node-pre-gyp` |
| `@mapbox/node-pre-gyp` | Tinggi | Tidak | Transitif `tar` |
| `deepmerge-ts` | Tinggi | Tidak | Stack exhaustion; transitif `@prisma/config` |
| `body-parser` | Tinggi | Tidak | DoS trailing bytes |
| `follow-redirects` | Tinggi | Tidak | Header credential stripping |
| `ip-address` | Sedang | Tidak | Quadratic time pada zone identifier |

Catatan:

- Distribusi severitas sama dengan **H-07 pada `Audit-Authentication.md`** (6 kritis, 12 tinggi, 1 sedang). Temuan tidak dihitung ulang sebagai temuan baru User & Profile. Jumlah dependensi yang dipindai berbeda dari H-07 (1.543 pada snapshot ini vs 487 pada H-07), sehingga daftar paket dapat berubah antar snapshot.
- `multer` dan `sharp` berada langsung di jalur upload avatar, sehingga relevan untuk H-02. `proxy-addr` memengaruhi kualitas `ipAddress` pada audit log, sehingga relevan untuk H-01.
- Perbaikan memerlukan upgrade mayor dan regression test upload/PDF, bukan sekadar `npm audit fix`.
- Tambahkan `npm audit --omit=dev --audit-level=high` ke CI dan review lockfile.

---

## 10. Rencana Remediasi

| Prioritas | ID | Tindakan | Estimasi |
|---|---|---|---|
| P0 | K-01 | Allowlist jalur foto lama, allowlist repository, reject unknown fields, DTO, audit role, test regresi | 0,5-1 hari |
| P0 | H-01 | Inject `auditService` ke user dan `UpdateUser`, catat `UPDATE_USER` dengan previous/new data, jangan catat password | 1 hari |
| P1 | H-02 | Magic bytes, re-encode + strip EXIF, batas avatar 2 MB, rate limit, kuota, pagination history, object key aman | 1 hari |
| P1 | M-01 | Transaksi lifecycle foto, partial unique index, tangani P2002, scope userId, cleanup storage setelah commit | 0,5-1 hari |
| P1 | M-02 | Tambah `tourProgress` ke select, atomic merge, validasi/allowlist `tourKey`, rate limit | 0,25 hari |
| P1 | M-03 | Validator panjang/tipe, rate limit, pagination admin, output encoding, audit create report | 0,5 hari |
| P1 | M-04 | Cleanup avatar saat soft delete, job retensi, perbaiki deskripsi audit, test akses URL | 0,5 hari |
| P1 | M-05 | Tegakkan `MAX_PERSONAL_DOCS` dengan scope personal, invalidasi cache kuota, test package item | 0,5-1 hari |
| P2 | L-01 | Samakan projection/field/Swagger, dukung atau hapus `company`, contract test | 0,5 hari |
| P2 | L-02 | Tambah test use case/controller/route, coverage threshold | 1 hari |
| P2 | L-03 | Hapus `.escape()` input, output encoding, CSP, test karakter khusus | 0,5 hari |
| P3 | H-07 | Upgrade dependensi kritis/tinggi dan regression test upload/PDF | 1-2 minggu |

Urutan yang disarankan:

1. **P0 eskalasi dan audit:** K-01, H-01. Tanpa ini, siapa pun dapat menjadi admin dan tidak ada bukti forensik.
2. **P1 upload dan lifecycle:** H-02, M-01, M-02, M-03, M-04, M-05. Ini menutup konten arbitrer, multiple active picture, data loss tour, spam laporan, retensi avatar, dan kuota.
3. **P2 kontrak dan test:** L-01, L-02, L-03.
4. **P3 rantai pasok:** H-07.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Verifikasi | Status |
|---|---|---|
| K-01 | `isSuperAdmin`, `userStatus`, `email`, `password`, `isVerified`, `deletedAt`, `googleId`, `authProvider` tidak dapat ditulis dari `PUT /me`; `GET /api/admin/*` tetap 403 | [ ] |
| H-01 | Setiap perubahan profil/role/status/email/password menghasilkan audit `UPDATE_USER` dengan actor dan previous/new data | [ ] |
| H-02 | Avatar menolak magic bytes salah, MIME spoofing, SVG/HTML, >2 MB; ada rate limit, kuota, dan EXIF hilang | [ ] |
| M-01 | Hanya satu foto aktif per user; tidak ada URL rusak/baris yatim setelah kegagalan atau race | [ ] |
| M-02 | Dua tour key tersimpan bersamaan; `tourKey` divalidasi dan dibatasi | [ ] |
| M-03 | Laporan dibatasi panjang/rate; admin listing berpaginasi; output ter-encode | [ ] |
| M-04 | Avatar dan baris foto dibersihkan setelah akun dihapus; URL lama tidak dapat diakses | [ ] |
| M-05 | Upload ke-201 ditolak; package item tidak dihitung; cache kuota langsung invalid | [ ] |
| L-01 | Projection, field `company`, nama field, batas upload, dan schema Swagger konsisten | [ ] |
| L-02 | Test K-01, lifecycle foto, tour, laporan, kuota, dan cleanup tersedia dan lulus | [ ] |
| L-03 | Nama dengan karakter khusus tersimpan benar; laporan `<script>` tidak dieksekusi | [ ] |
| H-07 | `npm audit --omit=dev --audit-level=high` bersih atau risiko diterima secara tertulis | [ ] |

Perintah verifikasi minimum:

```text
npx jest __test__/unit/repository/PrismaUserRepository.test.js --coverage=false --runInBand
npx jest __test__/unit/application/users --coverage=false --runInBand
npm audit --omit=dev --audit-level=high
```

Skenario manual minimum:

```text
1. User biasa upload foto, lalu kirim payload K-01 -> tetap basic_user, /api/admin 403.
2. User mengubah nama, telepon, title, address -> berhasil; isSuperAdmin tidak berubah.
3. User upload HTML/SVG dengan MIME image/png -> 400.
4. User upload 6 kali dalam satu jam -> 429 setelah batas.
5. User menyelesaikan tour A lalu B -> keduanya tersimpan.
6. User mengirim 6 laporan dalam satu jam -> 429; laporan panjang -> 400.
7. Admin membuka /api/admin/reports -> response berpaginasi.
8. User dihapus -> avatar 404 dan baris foto sesuai kebijakan retensi.
9. User dengan 200 dokumen personal -> upload ke-201 ditolak.
10. User dengan 10 package item -> usedDocuments = 0.
11. Setiap perubahan role/status/profil muncul di audit log USER.
12. Nama "O'Brien & Co" tersimpan dan tampil tanpa entity ganda.
```

---

## 12. Batasan Audit

- **Statis dan unit-level, bukan uji penetrasi:** K-01 dibuktikan dengan pembacaan kode dan proof unit-level. Tidak ada eksploitasi HTTP end-to-end terhadap server, database, atau sesi nyata.
- **Tidak ada akses database/Supabase/Redis produksi:** isi tabel `users`, `user_profile_pictures`, bucket avatar, dan cache tidak diperiksa langsung. Dampak retensi, EXIF, dan storage dinilai dari kode.
- **Tidak ada pengujian frontend:** klaim stored XSS pada laporan dan rendering avatar bergantung pada cara frontend/admin panel menampilkan data. Ini tidak diverifikasi.
- **Tidak ada uji beban:** rate limit, kuota, dan storage exhaustion dinilai dari kode dan batas yang terlihat, bukan dari stress test.
- **Tidak ada audit hukum:** laporan ini tidak menilai kepatuhan penuh terhadap UU PDP, PP 71/2019, UU ITE, atau standar tanda tangan elektronik tertentu.
- **Snapshot dependensi:** hasil `npm audit` berubah seiring waktu dan mirror registry.
- **Nomor baris:** dapat bergeser setelah perubahan kode.
- **Tidak ada perubahan kode:** audit ini tidak memperbaiki temuan; seluruh perbaikan harus melalui perubahan terpisah dengan test.
- **K-01 belum diuji di staging:** sebelum deployment perbaikan, jalankan skenario manual pada staging dengan database dan sesi nyata.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/userRoutes.js` | Route profil, foto, kuota, tour, laporan, dan `/all-users` |
| `src/controllers/userController.js` | Controller profil, foto, kuota, tour, dan laporan |
| `src/application/users/UserUseCases.js` | Facade dan delegasi sub-use-case |
| `src/application/users/UserQueryUseCases.js` | Profil, daftar foto, kuota, dan cache |
| `src/application/users/UserProfileUseCases.js` | Update teks, upload foto, pilih foto lama, hapus foto |
| `src/application/users/UserMiscUseCases.js` | Tour progress dan laporan user |
| `src/application/users/UserCacheHelper.js` | Key, TTL, dan invalidasi cache user |
| `src/repository/prisma/PrismaUserRepository.js` | Query/update user, foto profil, usage stats, dan report |
| `src/repository/interface/UserRepository.js` | Kontrak repository user |
| `src/repository/supabase/SupabaseAvatarStorage.js` | Upload/delete/public URL avatar |
| `src/middleware/uploadMiddleware.js` | Multer, filter MIME, batas ukuran, dan magic bytes |
| `src/utils/fileSignature.js` | Implementasi `checkMagicBytes` |
| `src/infrastructure/image/imageCompressor.js` | Kompresi signature asset (bukan avatar) |
| `src/validators/userValidator.js` | Validasi update profil dan pictureId |
| `src/middleware/validate.js` | Evaluasi hasil express-validator |
| `src/middleware/authMiddleware.js` | Autentikasi, cache profil, dan proyeksi role |
| `src/middleware/adminMiddleware.js` | Guard `super_admin` |
| `src/middleware/roleMiddleware.js` | Guard admin/user (pembanding) |
| `src/application/admin/commands/UpdateUser.js` | Update user oleh admin (role/status/email/password) |
| `src/application/admin/commands/DeleteUser.js` | Soft delete user dan audit |
| `src/application/admin/commands/CreateNewUser.js` | Pembanding audit create user |
| `src/application/admin/AdminUseCases.js` | Wiring command admin |
| `src/repository/prisma/PrismaAdminRepository.js` | `updateUserById`, `deleteUserById`, `findAllReports` |
| `src/application/admin/queries/GetAllReports.js` | Listing laporan tanpa pagination |
| `src/application/admin/commands/UpdateReportStatus.js` | Validasi status dan audit report |
| `src/application/packages/PackageUploadUseCases.js` | Pembuatan dokumen `PackageItem` |
| `src/domain/DocumentScope.js` | Scope personal vs package item |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Soft delete User/Document |
| `src/infrastructure/audit/AuditService.js` | Kontrak audit log |
| `src/config/constants.js` | `USER_QUOTAS`, `DOCUMENT_LIMITS`, `AUDIT_TARGET_TYPE` |
| `src/config/supabaseAdmin.js` | Konfigurasi bucket Supabase |
| `src/container.js` | Wiring user, admin, audit, dan avatar storage |
| `src/app.js` | Mount route, body limit, dan middleware global |
| `prisma/schema.prisma` | Model User, UserProfilePicture, UserReport, AuditLog, Document |
| `src/docs/swagger/user.swagger.js` | Dokumentasi kontrak API user |
| `__test__/unit/repository/PrismaUserRepository.test.js` | Satu-satunya test modul user |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method | Path | Auth | Guard utama | Rate limit | Catatan |
|---|---|---|---|---|---|
| GET | `/api/users/me` | Ya | User sendiri | Tidak | Mengembalikan objek user dari cache auth/profil |
| PUT | `/api/users/me` | Ya | User sendiri | Tidak | Tiga jalur; jalur foto lama rentan K-01 |
| GET | `/api/users/me/quota` | Ya | User sendiri | Tidak | Cache 60 detik; data tidak akurat (M-05) |
| GET | `/api/users/me/pictures` | Ya | User sendiri | Tidak | Seluruh history tanpa pagination |
| DELETE | `/api/users/me/pictures/:pictureId` | Ya | User sendiri; bukan foto aktif | Tidak | Storage dihapus sebelum database |
| GET | `/api/users/all-users` | Ya | `super_admin` | Tidak | Duplikasi `GET /api/admin/users` |
| PATCH | `/api/users/me/tour-progress` | Ya | User sendiri | Tidak | Tanpa validator; data loss (M-02) |
| POST | `/api/users/reports` | Ya | User sendiri | Tidak | Tanpa validator/rate limit (M-03) |
| PATCH | `/api/admin/users/:userId` | Ya | `super_admin` | Tidak | Role/status/email/password; tanpa audit (H-01) |
| GET | `/api/admin/reports` | Ya | `super_admin` | Tidak | Tanpa pagination (M-03) |
| PATCH | `/api/admin/reports/:reportId` | Ya | `super_admin` | Tidak | Status divalidasi; reportId tidak divalidasi di route |

Catatan: endpoint `/api/admin/*` adalah scope Admin (Tahap 10). Tabel ini hanya menunjukkan keterkaitan otorisasi dan dampak terhadap modul user. Temuan detail admin tidak diulang di sini.

---

## Lampiran C - Indeks Bukti per Temuan

| ID | Bukti kunci |
|---|---|
| K-01 | `src/routes/userRoutes.js:21`; `src/app.js:195`; `src/controllers/userController.js:39`, `:50-51`; `src/application/users/UserProfileUseCases.js:114-134`, `:123-126`, `:128-131`; `src/repository/prisma/PrismaUserRepository.js:98-110`, `:103-105`, `:111-121`; `src/validators/userValidator.js:7-48`; `src/middleware/validate.js:6-31`; `src/middleware/authMiddleware.js:31`, `:120`; `src/middleware/adminMiddleware.js:9-13`; `prisma/schema.prisma:19-44` |
| H-01 | `src/application/users/UserUseCases.js:6-17`; `src/container.js:106`, `:117-118`; `src/application/users/UserProfileUseCases.js:23-160`; `src/application/users/UserMiscUseCases.js:17-43`; `src/application/admin/commands/UpdateUser.js:5-21`; `src/application/admin/AdminUseCases.js:29`; `src/application/admin/commands/CreateNewUser.js:17-19`; `src/application/admin/commands/DeleteUser.js:21-23`; `src/config/constants.js:60-67`; `prisma/schema.prisma:667-701`; `src/infrastructure/audit/AuditService.js:8-23` |
| H-02 | `src/routes/userRoutes.js:21`; `src/middleware/uploadMiddleware.js:34-44`, `:122`, `:131`, `:147-182`, `:205-208`; `src/utils/fileSignature.js:35-55`; `src/application/users/UserProfileUseCases.js:59`, `:79-100`; `src/repository/supabase/SupabaseAvatarStorage.js:39-47`, `:52-74`; `src/repository/prisma/PrismaUserRepository.js:182-187`; `src/application/users/UserQueryUseCases.js:56-76`; `src/config/constants.js:10-12`; `src/middleware/rateLimitMiddleware.js:99-165` |
| M-01 | `src/application/users/UserProfileUseCases.js:66-69`, `:79-100`, `:120-126`, `:144-152`; `src/repository/prisma/PrismaUserRepository.js:134-143`, `:162-177`, `:192-199`; `prisma/schema.prisma:151-162` |
| M-02 | `src/application/users/UserMiscUseCases.js:17-33`; `src/repository/prisma/PrismaUserRepository.js:48-67`; `src/controllers/userController.js:129-138`; `src/routes/userRoutes.js:51-55`; `prisma/schema.prisma:32`; `src/app.js:160` |
| M-03 | `src/routes/userRoutes.js:61`; `src/controllers/userController.js:145-150`; `src/application/users/UserMiscUseCases.js:38-42`; `src/repository/prisma/PrismaUserRepository.js:233-242`; `prisma/schema.prisma:136-149`; `src/application/admin/queries/GetAllReports.js:5-6`; `src/repository/prisma/PrismaAdminRepository.js:307-315`; `src/controllers/adminController.js:127-130`; `src/routes/adminRoutes.js:44-45`; `src/application/admin/commands/UpdateReportStatus.js:17-24` |
| M-04 | `src/application/admin/commands/DeleteUser.js:11-25`; `src/repository/prisma/PrismaAdminRepository.js:53-55`; `src/infrastructure/prisma/softDeleteMiddleware.js:167-173`; `prisma/schema.prisma:151-158`; `src/application/admin/AdminUseCases.js:30`; `src/repository/supabase/SupabaseAvatarStorage.js:39-47`, `:79-89`; `src/container.js:118` |
| M-05 | `src/config/constants.js:35-43`; `src/application/users/UserQueryUseCases.js:95-100`, `:107-145`; `src/repository/prisma/PrismaUserRepository.js:213-232`; `src/application/documents/DocumentUploadUseCases.js:112-114`; `src/domain/DocumentScope.js:58-63`; `src/application/packages/PackageUploadUseCases.js:199-205`, `:396-402`; `src/application/users/UserCacheHelper.js:30-33`; `src/services/userService.js:10`; `prisma/schema.prisma:172`, `:176` |
| L-01 | `prisma/schema.prisma:26`; `src/repository/prisma/PrismaUserRepository.js:51-63`, `:111-121`; `src/application/users/UserProfileUseCases.js:24-28`, `:49-53`; `src/validators/userValidator.js:7-33`; `src/docs/swagger/user.swagger.js:33`, `:65`, `:76`, `:217-234`; `src/application/users/UserQueryUseCases.js:133-144` |
| L-02 | `__test__/unit/repository/PrismaUserRepository.test.js:1-114`; `package.json` (`collectCoverageFrom`); tidak ada suite `src/application/users` atau `userController` |
| L-03 | `src/validators/userValidator.js:12`, `:23`, `:29`; `src/controllers/userController.js:145-150`; `src/application/users/UserMiscUseCases.js:23-30`, `:38-42`; `src/repository/prisma/PrismaUserRepository.js:233-242` |

---

## Addendum - Status Remediasi UserProfile (13 November 2026)

Addendum ini mencatat status remediasi setelah audit. Snapshot Bagian 3-11 tidak diubah. Status di bawah hanya berlaku untuk temuan modul User/Profile dan tidak mengubah status temuan modul lain.

### A.1 Ringkasan status

| ID | Status | Ringkasan |
|---|---|---|
| K-01 | Selesai | Tiga lapis allowlist: DTO use case, validator route, dan repository. Payload sensitif tidak lagi dapat ditulis lewat `PUT /api/users/me`. |
| H-01 | Selesai | Audit `UPDATE_USER`, `CREATE_USER_REPORT`, `RESOLVE_USER_REPORT`, dan `DELETE_USER` terpasang pada jalur user dan admin. Password hanya ditandai berubah. |
| H-02 | Selesai | Avatar divalidasi magic bytes, dibatasi 2 MB, di-re-encode fail-closed ke WEBP 512 piksel, metadata dibuang, object key acak, dan diberi rate limit serta kuota history. |
| M-01 | Selesai | Lifecycle foto memakai transaksi dan row lock; migrasi menambahkan partial unique index satu foto aktif per user; storage dibersihkan setelah commit atau saat transaksi gagal. |
| M-02 | Selesai | `tourProgress` diproyeksikan, key digabung atomik dengan row lock dan batas 30 key, `tourKey` divalidasi, dan endpoint diberi rate limit. |
| M-03 | Selesai | Laporan divalidasi tipe/panjang/karakter kontrol, dibatasi 5 per jam dan 20 per hari, listing admin berpaginasi dan dapat difilter, serta pembuatan laporan diaudit. |
| M-04 | Selesai | Soft delete user mengambil path avatar, menghapus baris foto, melepas `profilePictureUrl`, membersihkan objek storage secara best-effort, dan mencatat hasil cleanup ke audit. |
| M-05 | Selesai | Kuota dokumen personal ditegakkan di transaksi create dengan row lock, scope personal mengecualikan `PackageItem` dan baris soft-deleted, dan cache kuota diinvalidasi. |
| L-01 | Selesai | `company` tersedia di projection, DTO, validator, repository, auth cache, dan Swagger. Kontrak nama field, batas avatar, kuota, serta history sudah diselaraskan. |
| L-02 | Selesai sebagian | Test use case, controller, validator, route guard, repository, avatar, kuota, audit admin, dan cleanup sudah ada dan lulus. Coverage threshold dan supertest terautentikasi belum ditambahkan. |
| L-03 | Selesai sebagian | Backend tidak lagi memakai `.escape()`, menolak karakter kontrol, dan menyimpan teks apa adanya. Output encoding frontend dan CSP belum diverifikasi. |
| H-07 | Di luar addendum | Temuan rantai pasok ini bukan temuan modul UserProfile dan tidak diverifikasi ulang di sini. |

### A.2 Bukti per temuan

- **K-01:** `src/application/users/UserProfileDTO.js` membatasi field ke `name`, `phoneNumber`, `title`, `company`, dan `address`. `src/validators/userValidator.js` menolak field asing dan tidak memakai `.escape()`. `PrismaUserRepository.update` hanya menerima allowlist ditambah `profilePictureUrl` dan `tourProgress` untuk jalur internal. Test: `__test__/unit/controllers/userController.test.js`, `__test__/unit/application/users/UserProfileUseCases.test.js`, dan `__test__/unit/repository/PrismaUserRepository.test.js` membuktikan `email`, `userStatus`, dan `isSuperAdmin` tidak diteruskan.
- **H-01:** `UserUseCases` menerima `auditService`; `UserProfileUseCases._auditProfileChange` mencatat diff `UPDATE_USER` untuk teks dan foto; `UserMiscUseCases` mencatat `UPDATE_USER` untuk tour dan `CREATE_USER_REPORT` untuk laporan; `UpdateUser` mencatat field allowlist dan hanya `passwordChanged`; `DeleteUser` mencatat hasil cleanup; `UpdateReportStatus` mencatat status lama dan baru dengan `targetType: USER`. Enum `CREATE_USER_REPORT` ditambahkan ke schema dan migrasi. Test: `UserProfileUseCases.test.js`, `UserAuditCommands.test.js`, dan `userController.test.js`.
- **H-02:** `src/middleware/uploadMiddleware.js` membatasi avatar 2 MB dan memeriksa magic bytes. `src/infrastructure/image/avatarProcessor.js` memakai sharp untuk validasi, rotasi, resize maksimal 512 piksel, konversi WEBP, dan pembuangan metadata. `SupabaseAvatarStorage` memakai key `${userId}/${uuid}.${ext}` dengan `upsert: false`. Rate limit avatar 5 per jam hanya aktif bila ada file. Test: `__test__/unit/infrastructure/avatarProcessor.test.js` memakai buffer PNG nyata dan menolak buffer tidak valid, buffer kosong, serta dimensi berlebih.
- **M-01:** `PrismaUserRepository` menyediakan `createProfilePictureAndActivate`, `selectProfilePictureForUser`, dan `deleteProfilePictureForUser` yang berjalan dalam transaksi dan mengunci row user. Migrasi `prisma/migrations/20261112000000_add_userprofile_hardening/migration.sql` menormalkan foto aktif ganda lalu membuat partial unique index. `UserProfileUseCases` menghapus baris database lebih dulu, lalu objek storage; bila transaksi foto gagal, objek yang sudah diunggah dibersihkan. Test lifecycle mencakup upload, dedupe, pilih foto lama, hapus foto, penolakan hapus foto aktif, dan cleanup saat transaksi gagal.
- **M-02:** `authMiddleware` dan `PrismaUserRepository.findById` memproyeksikan `tourProgress`. `mergeTourProgress` membaca kolom dengan `FOR UPDATE`, menggabungkan key, dan menolak key ke-31. Validator membatasi `tourKey` ke `^[a-z0-9_]{1,64}$`; route memakai `tourProgressRateLimiter` 30 per menit. Test: `UserProfileUseCases.test.js` membuktikan dua key tersimpan dan key tidak valid ditolak.
- **M-03:** Validator laporan membatasi judul 200 karakter dan deskripsi 5000 karakter, menolak karakter kontrol, serta menolak field asing. Route memakai rate limit 5 per jam dan 20 per hari. `PrismaAdminRepository.findAllReports` mendukung `page`, `limit`, dan `status`; `adminValidator` memvalidasi `reportId`, `status`, dan query. Test: `userValidator.test.js`, `UserProfileUseCases.test.js`, dan `UserQueryUseCases.test.js`.
- **M-04:** `DeleteUser` membaca seluruh path avatar sebelum soft delete, memanggil `purgeUserProfilePictures`, menghapus objek storage satu per satu, dan mencatat `avatarRowsPurged`, `avatarObjectsDeleted`, serta `avatarCleanupFailed`. Test: `UserAuditCommands.test.js` membuktikan dua objek dihapus dan hasilnya masuk audit.
- **M-05:** `DocumentError.PersonalDocumentQuotaExceeded` mengembalikan status 409. `createWithFirstVersion` mengunci row user, menghitung dokumen personal dengan `deletedAt: null` dan scope yang mengecualikan `PackageItem`, lalu menolak bila sudah mencapai `MAX_PERSONAL_DOCS`. `DocumentUseCases._invalidateDocsListCache` juga menginvalidasi cache kuota; pembuatan grup menginvalidasi kuota admin. `getUserUsageStats` mengecualikan baris soft-deleted dan `PackageItem`. Test: `PrismaDocumentRepositoryQuota.test.js` membuktikan dokumen ke-201 ditolak, `PackageItem` tidak dihitung, dan row lock dipanggil.
- **L-01:** `company` ditambahkan ke schema, projection `findById`, DTO, validator, repository allowlist, auth cache, dan Swagger. Swagger memakai `name`, batas avatar 2 MB, bentuk kuota aktual, pagination history, batas tour, dan endpoint laporan. Test: `PrismaUserRepository.test.js` memeriksa projection `company` dan `tourProgress`; `userValidator.test.js` menerima `company`.
- **L-02:** Test yang ditambahkan: `UserProfileUseCases.test.js` (13 test), `UserQueryUseCases.test.js` (4), `UserAuditCommands.test.js` (5), `userController.test.js` (6), `userValidator.test.js` (8), `userRoutes.test.js` (8), `PrismaUserRepository.test.js`, `PrismaDocumentRepositoryQuota.test.js`, dan `avatarProcessor.test.js`. Total suite terkait yang dijalankan pada addendum ini: 11 suite, 86 test, seluruhnya lulus. Gap yang tersisa: coverage threshold modul user dan supertest dengan sesi terautentikasi untuk validasi route.
- **L-03:** `.escape()` dihapus dari validator profil. Validator laporan menolak karakter kontrol tetapi menerima markup sebagai teks; test `userValidator.test.js` menyimpan `<script>alert(1)</script>` tanpa mengubahnya dan memastikan `O'Brien & Co` tetap utuh. Pencegahan eksekusi tetap menjadi tanggung jawab output encoding frontend dan CSP; keduanya belum diverifikasi di addendum ini.

### A.3 Hasil eksekusi

Perintah ESLint untuk seluruh file sumber dan test yang diubah selesai tanpa error.

Perintah Jest terkait UserProfile, dokumen kuota, admin, controller, validator, dan route:

```text
npx jest __test__/unit/repository/PrismaUserRepository.test.js ^
  __test__/unit/repository/PrismaDocumentRepositoryQuota.test.js ^
  __test__/unit/infrastructure/avatarProcessor.test.js ^
  __test__/unit/application/users/UserProfileUseCases.test.js ^
  __test__/unit/application/users/UserQueryUseCases.test.js ^
  __test__/unit/application/admin/UserAuditCommands.test.js ^
  __test__/unit/controllers/userController.test.js ^
  __test__/unit/validators/userValidator.test.js ^
  __test__/unit/routes/userRoutes.test.js ^
  __test__/unit/repository/PrismaAdminRepository.test.js ^
  __test__/unit/application/documents/prisma/PrismaDocumentRepository.test.js ^
  --runInBand --coverage=false
```

Hasil: 11 suite lulus, 86 test lulus, 0 gagal. Suite penuh repository tidak dipakai sebagai bukti karena masih memuat kegagalan pre-existing di modul lain yang tidak terkait perubahan ini.

### A.4 Batas verifikasi

- Tidak ada akses database PostgreSQL, Redis, Supabase, staging, atau production pada sesi ini. Migrasi belum diterapkan dan schema belum disinkronkan ke database nyata.
- Partial unique index, `FOR UPDATE`, transaksi konkuren, dan race upload belum diuji pada PostgreSQL nyata.
- Upload avatar ke Supabase, pembacaan URL publik, penghapusan objek storage, dan perilaku bucket nyata belum diuji. Yang sudah diuji adalah pemrosesan gambar dengan buffer nyata dan cleanup pada unit test.
- Rate limiter dengan Redis store, penulisan audit ke database, render Swagger, serta output encoding dan CSP frontend belum diuji runtime.
- `docs/` dan `prisma/migrations/` di-ignore git. File migrasi addendum ini ada di working tree lokal, tetapi tidak muncul di `git status`.
- Perubahan yang sudah ada di working tree tidak di-commit dan tidak di-revert.

### A.5 Sisa pekerjaan

1. Jalankan migrasi dan verifikasi partial unique index serta row lock pada PostgreSQL nyata.
2. Tambahkan supertest dengan sesi terautentikasi untuk validasi route dan coverage threshold modul user.
3. Uji upload, baca URL, dan hapus avatar pada bucket Supabase nyata.
4. Audit output encoding dan CSP pada frontend, khususnya admin panel laporan.
5. Verifikasi rate limit dengan Redis nyata dan pastikan audit log benar-benar tersimpan.

---

Dokumen ini diakhiri. Tidak ada perubahan kode sumber yang dilakukan selama audit.
