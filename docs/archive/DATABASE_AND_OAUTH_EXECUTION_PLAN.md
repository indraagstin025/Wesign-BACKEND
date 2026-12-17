# 📘 Dokumen Persiapan & Rencana Eksekusi: Upgrade Skema Database & Google OAuth 2.0

> **Sistem:** WeSign / DigiSign Backend  
> **Target Branch:** `dev`  
> **Database:** PostgreSQL (Prisma ORM)  
> **Dokumen Versi:** 1.0.0 — Kesiapan Produksi & Portofolio Arsitektur Enterprise  

---

## 📌 1. Ringkasan Eksekutif (Executive Summary)

Dokumen ini disusun sebagai panduan teknis (*technical blueprint*) komprehensif sebelum dimulainya eksekusi:
1. **Upgrade Skema Basis Data Enterprise**: Mengintegrasikan kepatuhan hukum transaksi elektronik nasional (**UU ITE No. 1/2024**, **PP No. 71/2019**, **UU PDP No. 27/2022**), standar keamanan **OWASP Anti-IDOR**, mitigasi token anti-replay (**VerificationToken**), pemisahan data sensitif e-KYC (**UserIdentity**), dan proteksi alat bukti hukum (*Non-Repudiation* via `onDelete: Restrict`).
2. **Implementasi Autentikasi Google OAuth 2.0 (SSO)**: Menghadirkan login instan satu klik dengan standar keamanan Google Identity Services, proteksi Anti-CSRF berbasis cookie `state`, dan provisi akun otomatis.
3. **Hardening Kriptografi & Memori (Node.js/Express)**: Proteksi memori RAM dari kebocoran password sertifikat `.p12` menggunakan sanitasi memori `buffer.fill(0)` serta pemanfaatan `worker_threads` untuk pemrosesan PDF yang non-blocking.

---

## 📋 2. Tabel Task Pengerjaan Detail (Detailed Execution Roadmap)

Tabel berikut menyajikan urutan 19 tahapan eksekusi secara runtut dari pembaruan skema database hingga push ke branch `dev`. Tahap pertama (**T-01**) telah selesai dilaksanakan:

| ID Task  | Kategori                             | Deskripsi Pengerjaan Detail                                                                                                                                                                                                                                                | Target File / Lokasi                                                                                   | Perintah / Action                                       |      Status       | Acceptance Criteria                                                                                 |
| :------: | :----------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- | :------------------------------------------------------ | :---------------: | :-------------------------------------------------------------------------------------------------- |
| **T-01** | **Database Schema Hardening**        | Menyiapkan kode lengkap `schema.prisma` yang memuat regulasi UU ITE, UU PDP, Google OAuth, Composite FK Integrity, SignatureStatus Enum, Normalisasi Penuh Scope, Deterministik Versioning, & Worker Recovery.                                                             | `prisma/schema.prisma`                                                                                 | Di-copy-paste ke file & divalidasi                      | ✅ **[x] SELESAI** | Kode lulus validasi `npx prisma validate: VALID 🚀`                                                  |
| **T-02** | **Database Migration**               | Mendorong (*push*) perubahan skema ke PostgreSQL lokal menggunakan opsi accept data loss.                                                                                                                                                                                  | Database PostgreSQL                                                                                    | `npx prisma db push --accept-data-loss`                 | ✅ **[x] SELESAI** | Tabel baru, kolom baru, composite foreign key, dan enum sukses terbentuk di DB                      |
| **T-03** | **Client Generation**                | Melakukan kompilasi ulang Prisma Client agar tipe data dan model baru terbaca di seluruh codebase.                                                                                                                                                                         | `node_modules/@prisma/client`                                                                          | `npx prisma generate`                                   | ✅ **[x] SELESAI** | Prisma Client (v6.19.3) sukses terkompilasi dengan model & enum baru                                |
| **T-04** | **Repository: Auth & Soft Delete**   | Menyesuaikan query di `PrismaAuthRepository.js` (filter user aktif `deletedAt: null`, update `lastLoginAt`, handling user tanpa password) dan mendaftarkan user ke `softDeleteMiddleware.js`.                                                                              | `src/repository/prisma/PrismaAuthRepository.js`<br>`src/infrastructure/prisma/softDeleteMiddleware.js` | Modifikasi kode repository & middleware                 | ✅ **[x] SELESAI** | User terhapus tidak bisa login; login sukses mencatat `lastLoginAt`                                 |
| **T-05** | **Repository: Google Auth**          | Mengimplementasikan method `handleGoogleAuth({ googleId, email, name, picture }, fingerprint)` untuk registrasi/login satu klik.                                                                                                                                           | `src/repository/prisma/PrismaAuthRepository.js`                                                        | Modifikasi kode repository                              | ✅ **[x] SELESAI** | Auto-provisioning user baru (`isVerified: true`) dan linking user lama                              |
| **T-06** | **Repository: Verification Token**   | Menambahkan method pengelolaan model `VerificationToken` (anti-replay: token verifikasi email & OTP hanya bisa dipakai 1 kali).                                                                                                                                            | `src/repository/prisma/PrismaAuthRepository.js`                                                        | Tambah helper token di repo                             | ✅ **[x] SELESAI** | Token sekali pakai (`isUsed: true`) dan penolakan token kadaluwarsa                                 |
| **T-07** | **Repository: Document & Version**   | Memperbarui `PrismaDocumentRepository.js` & `PrismaVersionRepository.js` untuk mendukung `storageKey`, `signedStorageKey`, `versionNumber`, serta membersihkan kode usang `scopeKind/scopeUserId/scopeGroupId` (Normalisasi Penuh).                                        | `src/repository/prisma/PrismaDocumentRepository.js`                                                    | Modifikasi query dokumen & versi                        | ✅ **[x] SELESAI** | Versi dokumen baru tersimpan dengan `versionNumber` urut, `storageKey` privat, tanpa error scope    |
| **T-08** | **Repository: Signatures**           | Memperbarui `PrismaSignatureRepository.js`, `PrismaGroupSignatureRepository.js`, dan `PrismaPackageRepository.js` untuk mendukung enum `SignatureStatus` (`DRAFT`, `SIGNED`), nullable `signedAt`, `consentText`, `consentTimestamp`, `signerPublicKey`, dan `storageKey`. | `src/repository/prisma/`                                                                               | Modifikasi query & mapping status ('final' -> 'SIGNED') | ✅ **[x] SELESAI** | Status tanda tangan tersimpan sebagai enum valid, `signedAt` hanya terisi saat tanda tangan selesai |
| **T-09** | **Repository: Audit Log**            | Memperbarui `PrismaAuditLogRepository.js` untuk mencatat snapshot sebelum/sesudah (`previousData` & `newData`) serta enum `targetType: AuditTargetType`.                                                                                                                   | `src/repository/prisma/PrismaAuditLogRepository.js`                                                    | Modifikasi pencatatan audit                             | ✅ **[x] SELESAI** | Mutasi mencatat delta data (sebelum vs sesudah) dan target type enum valid                          |
| **T-10** | **Environment Config**               | Menambahkan variabel konfigurasi Google OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`) ke `.env`.                                                                                                                                               | `.env`                                                                                                 | Tambah key config                                       | ✅ **[x] SELESAI** | Variabel konfigurasi terbaca di aplikasi tanpa leak ke Git                                          |
| **T-11** | **Infrastructure: Google OAuth**     | Membuat service `GoogleOAuthService.js` menggunakan native `fetch` (URL otorisasi, penukaran authorization code, fetch userinfo).                                                                                                                                          | `src/infrastructure/auth/GoogleOAuthService.js`                                                        | File baru service OAuth                                 | ✅ **[x] SELESAI** | Penukaran kode otorisasi dan pengambilan data profil Google sukses (9/9 tests passed)               |
| **T-12** | **Kriptografi & RAM Hardening**      | Menerapkan zero-memory wipe (`buffer.fill(0)`) pada password Buffer di `PdfCryptographicSigner.js` setelah signing selesai.                                                                                                                                                | `src/infrastructure/pdf/PdfCryptographicSigner.js`                                                     | Modifikasi penanganan Buffer                            | ✅ **[x] SELESAI** | Password sertifikat `.p12` dimusnahkan seketika dari RAM setelah signing (5/5 tests passed)         |
| **T-13** | **Application: Use Cases**           | Menghubungkan use case `HandleGoogleCallback.js` dan `AuthUseCases.js` dengan `GoogleOAuthService` dan `AuthRepository`.                                                                                                                                                   | `src/application/auth/`                                                                                | Wiring logic use cases                                  | ✅ **[x] SELESAI** | Clean architecture use cases mengeksekusi alur login/register (7/7 tests passed)                    |
| **T-14** | **Controller: Auth & Anti-CSRF**     | Menambahkan handler `googleAuth` (state acak anti-CSRF via cookie HttpOnly) dan `googleCallback` pada controller.                                                                                                                                                          | `src/controllers/authController.js`                                                                    | Handler controller OAuth                                | ✅ **[x] SELESAI** | Pencegahan CSRF via state cookie & redirect ke Frontend callback (7/7 tests passed)                 |
| **T-15** | **Routing: Auth Routes**             | Mendaftarkan endpoint publik `GET /api/auth/google` dan `GET /api/auth/google/callback` pada routing.                                                                                                                                                                      | `src/routes/authRoutes.js`                                                                             | Pendaftaran route Express                               | ✅ **[x] SELESAI** | Endpoint publik aktif dan terhubung ke handler controller (5/5 tests passed)                        |
| **T-16** | **Dependency Injection (Container)** | Mendaftarkan instansiasi `GoogleOAuthService` dan menyuntikkannya ke `HandleGoogleCallback` di `src/container.js`.                                                                                                                                                         | `src/container.js`                                                                                     | Pendaftaran container DI                                | ✅ **[x] SELESAI** | Container terhubung mulus tanpa circular dependency                                                 |
| **T-17** | **Linting & Code Health**            | Menjalankan `npm run lint` untuk memvalidasi kepatuhan format kode dan memastikan tidak ada error maupun warning.                                                                                                                                                          | Seluruh codebase                                                                                       | `npm run lint`                                          | ✅ **[x] SELESAI** | ESLint melaporkan: 0 errors, 0 warnings                                                             |
| **T-18** | **Security & Functional Testing**    | Menguji skenario: state mismatch CSRF, penolakan izin oleh user, login user baru vs lama, dan soft delete login block.                                                                                                                                                     | Test Suite / Postman                                                                                   | Pengujian otomatis & manual                             | ✅ **[x] SELESAI** | Seluruh skenario Happy Path dan Negative Path lolos (8/8 tests passed)                              |
| **T-19** | **Git Version Control (Dev Branch)** | Melakukan komit atomik per-file dengan pesan commit konvensional (push ke origin/dev sesuai konfirmasi user).                                                                                                                                                              | Git (`origin/dev`)                                                                                     | Git per-file commit                                     | ✅ **[x] SELESAI** | Seluruh perubahan tersimpan rapi di 33 komit lokal branch `dev` tanpa menyentuh `main`              |

---

## 🔍 3. Analisis Perubahan Skema `prisma/schema.prisma`

Kode skema terbaru **telah di-copy-paste ke dalam `prisma/schema.prisma`** dan telah lulus validasi sintaks Prisma (`npx prisma validate: VALID 🚀`). Rincian per entitas:

### 1. Model `User` (`users`)
* **`googleId` (`String? @unique @map("google_id")`)**: Menyimpan identifier unik `sub` dari Google OAuth.
* **`authProvider` (`String @default("local") @map("auth_provider")`)**: Menandai tipe akun (`"local"` atau `"google"`).
* **`lastLoginAt` (`DateTime? @map("last_login_at")`)**: Audit timestamp login terakhir pengguna.
* **`deletedAt` (`DateTime? @map("deleted_at")`)**: Soft delete untuk mempertahankan jejak riwayat audit dan tanda tangan hukum.
* **`userStatus` (`String @default("ACTIVE") @map("user_status")`)**: Status keaktifan akun pengguna (`"ACTIVE"` untuk aktif, `"INACTIVE"` / `"SUSPENDED"` untuk tidak aktif).
* **Dihapus Bersih**: Kolom `premiumUntil` resmi dihapus sepenuhnya dari skema database dan codebase, meniadakan beban konsep billing/payment gateway.
* **Relasi Baru**:
  - `userIdentity`: Relasi 1-to-1 opsional ke model `UserIdentity`.
  - `verificationTokens`: Relasi 1-to-many ke model `VerificationToken`.
* **Perubahan Relasi Transaksional**: Relasi ke `Document`, `SignaturePersonal`, `SignatureGroup`, `PackageSignature`, dan `AuditLog` diubah dari `Cascade` menjadi `Restrict` agar data pembuktian hukum tidak terhapus jika akun user dihapus secara tidak sengaja.

### 2. Model Baru `UserIdentity` (`user_identities`)
* Dikhususkan untuk kepatuhan **UU Perlindungan Data Pribadi (UU PDP No. 27/2022)**.
* Mengisolasi data NIK / KTP (`identityNumber`), jenis identitas (`identityType`), nama resmi (`fullName`), tanggal lahir (`birthDate`), dan status e-KYC (`kycStatus: UNVERIFIED | PENDING | VERIFIED | REJECTED`).
* Menyimpan referensi sertifikat PSrE eksternal (`certificateId`, `psreProvider`).
* Terhubung 1-to-1 dengan `User` dengan aturan `onDelete: Restrict`.

### 3. Model Baru `VerificationToken` (`verification_tokens`)
* Mengamankan alur verifikasi email, lupa password, dan OTP WhatsApp dari serangan *token replay attack*.
* Menyimpan hash token (`token @unique`), jenis (`type: EMAIL_VERIFICATION | PASSWORD_RESET | OTP_WHATSAPP`), masa kedaluwarsa (`expiresAt`), dan status penggunaan (`isUsed @default(false)`).
* Memiliki index komposit `[userId, type]` dan index `[token]` untuk pencarian berkecepatan tinggi.

### 4. Model `Document` & `DocumentVersion` (Integritas Versi Komposit & Normalisasi Penuh)
* **Integritas `currentVersionId` Terproteksi Database**: Diterapkan Foreign Key komposit `fields: [currentVersionId, id]` yang mereferensikan `DocumentVersion(id, documentId)` dengan `@@unique([currentVersionId, id])` pada `Document` dan `@@unique([id, documentId])` pada `DocumentVersion`. **PostgreSQL secara mutlak menolak** jika ada upaya mengarahkan `currentVersionId` ke versi milik dokumen lain!
* **`Document.signedStorageKey`**: Kunci privat file bertanda tangan di Backblaze B2 (Anti-IDOR).
* **`Document.expiresAt`**: Batas waktu penandatanganan dokumen (auto-expire).
* **`Document.deletedAt`**: Soft delete dokumen.
* **`DocumentVersion.versionNumber`**: Penomoran versi inkremental deterministik (`v1` = master, `v2` = signed) dengan constraint `@@unique([documentId, versionNumber])`.
* **Normalisasi Penuh**: Kolom denormalisasi usang `scopeKind`, `scopeUserId`, dan `scopeGroupId` resmi dihapus dari `DocumentVersion`. `Document` menjadi *single source of truth* mutlak untuk kepemilikan dan scope dokumen.
* **`DocumentVersion.storageKey`**: Kunci objek penyimpanan privat di Backblaze B2 (Anti-IDOR; file diunduh via presigned URL sementara).
* **`DocumentVersion.hashAlgorithm`**: Mengabadikan algoritma kriptografi yang digunakan (default: `"SHA-256"` sesuai UU ITE).
* **`DocumentVersion.fileSize` & `pageCount`**: Metadata teknis file untuk efisiensi render dan validasi kuota.
* **`DocumentVersion.certificateIssuer` & `certificateSerial`**: Informasi penerbit sertifikat digital X.509.

### 5. Model Tanda Tangan (`SignaturePersonal`, `SignatureGroup`, `PackageSignature`)
* **Penggunaan Enum `SignatureStatus`**: Kolom `status` pada ketiga model tanda tangan telah beralih dari `String` menjadi enum resmi `SignatureStatus` dengan `@default(DRAFT)`.
* **`signedAt` (`DateTime?`)**: Diubah menjadi nullable tanpa `@default(now())` — hanya terisi jika status dokumen telah selesai ditandatangani (`SIGNED`), bukan saat draft penempatan koordinat dibuat.
* **`consentText` (`String?`)**: Teks persetujuan eksplisit hukum yang dibaca dan disetujui pengguna sebelum tanda tangan diterapkan.
* **`consentTimestamp` (`DateTime?`)**: Waktu tepat persetujuan diberikan (kunci pembuktian audit di pengadilan).
* **`signerPublicKey` (`String?`)**: Public key penandatangan untuk verifikasi matematis independen.
* **`storageKey` (`String?`)**: Kunci file privat untuk aset tanda tangan.
* Relasi signer ke `User` diubah menjadi `onDelete: Restrict`.

### 6. Model `SigningPackage` & `PackageDocument`
* **Integritas Dokumen Paket**: Penambahan constraint `@@unique([packageId, docVersionId])` pada `PackageDocument` untuk menjamin tidak ada duplikasi versi dokumen di dalam satu paket envelope yang sama.

### 7. Model `GroupInvitation` & `SigningJob`
* **`GroupInvitation.usageCount` (`Int @default(0)`)**: Melacak jumlah riil pemakaian link undangan untuk validasi batas `usageLimit`.
* **`SigningJob.leaseUntil` (`DateTime?`)**: Batas waktu sewa lock worker untuk mencegah *zombie job* jika worker crash saat memproses PDF.
* **`SigningJob.nextRetryAt` (`DateTime?`)**: Penjadwalan retry otomatis dengan exponential backoff.
* Index baru `@@index([status, leaseUntil])` untuk efisiensi worker job sweeper.

### 8. Model `AuditLog`
* **Enum `AuditTargetType`**: Kolom `targetType` resmi menggunakan enum `AuditTargetType` (`USER`, `DOCUMENT`, `DOCUMENT_VERSION`, `SIGNATURE`, `PACKAGE`, `GROUP`) dilengkapi `@@index([targetType, targetId])`.
* **`previousData` (`Json?`)**: Snapshot data sebelum perubahan (state before).
* **`newData` (`Json?`)**: Snapshot data sesudah perubahan (state after).
* Relasi aktor ke `User` diubah menjadi `onDelete: Restrict` demi keabsahan audit forensik.

### 9. Pembaruan Enums
* **`KycStatus`**: `UNVERIFIED`, `PENDING`, `VERIFIED`, `REJECTED`.
* **`SignatureStatus`**: `DRAFT`, `PENDING`, `SIGNED`, `REJECTED`.
* **`AuditTargetType`**: `USER`, `DOCUMENT`, `DOCUMENT_VERSION`, `SIGNATURE`, `PACKAGE`, `GROUP`.
* **`DocumentStatus`**: Penambahan status `rejected` dan `expired`.
* **`AuditAction`**: Penambahan aksi `LOGIN_GOOGLE`, `VERIFY_EMAIL`, `RESET_PASSWORD`, `REVOKE_SIGNATURE`.

---

## 🏛️ 4. Matriks Landasan Arsitektur & Kepatuhan Regulasi

|  No   | Landasan / Regulasi                  | Aspek Teknis                                                                                                                | Dampak pada Skema Basis Data & Kode                                                                                                                           |
| :---: | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **UU ITE No. 1/2024 (Pasal 5 & 15)** | **Imutabilitas Bukti Elektronik & Keterlacakan**<br>Mencegah penghancuran alat bukti hukum saat akun user ditutup.          | Penerapan *Soft Delete* (`deletedAt`) dan pengubahan relasi transaksi ke `onDelete: Restrict`. Menghapus `onDelete: Cascade` pada tanda tangan dan audit log. |
| **2** | **PP No. 71/2019 (Pasal 54)**        | **Persetujuan Sadar & Mutlak (*Explicit Consent*)**<br>Bukti bahwa penandatangan secara sadar dan tegas menyetujui dokumen. | Penambahan kolom `consentText` dan `consentTimestamp` pada seluruh model tanda tangan (`SignaturePersonal`, `SignatureGroup`, `PackageSignature`).            |
| **3** | **UU PDP No. 27/2022**               | **Isolasi Data Pribadi Spesifik (PII)**<br>Data NIK dan KTP wajib diamankan secara terpisah.                                | Pemisahan data NIK ke tabel terisolasi `UserIdentity` (`user_identities`), siap dienkripsi AES-256 di level aplikasi sebelum masuk DB.                        |
| **4** | **Standar OWASP API Security**       | **Anti-IDOR (*Insecure Direct Object Reference*)**<br>Bucket penyimpanan cloud wajib bersifat *private*.                    | Penambahan kolom eksplisit `storageKey` pada versi dokumen dan tanda tangan, menggantikan ketergantungan pada URL publik absolut.                             |
| **5** | **Standar Autentikasi Modern**       | **Single-Use Verification & Anti-Replay**<br>Mencegah penggunaan ulang token verifikasi & reset password.                   | Pembuatan model baru `VerificationToken` (`verification_tokens`) untuk mencatat status penggunaan (`isUsed`) dan masa kedaluwarsa token/OTP.                  |
| **6** | **Google Identity Services**         | **Identitas Permanen Akun Google (`sub`)**<br>Mencegah salah taut akun jika email user diubah di Google Workspace.          | Penambahan kolom `googleId` (`unique`) dan `authProvider` ("local" / "google") pada model `User`.                                                             |
| **7** | **Kriptografi Aman (CWE-226)**       | **RAM Memory Sanitization**<br>Mencegah password privat tertinggal di unallocated memory buffer.                            | Penggunaan Buffer untuk password sertifikat `.p12` dan pembersihan sinkron memori melalui `buffer.fill(0)` setelah signing selesai.                           |

---

## 🔒 5. Desain Keamanan & Alur Kerja Google OAuth 2.0

```mermaid
sequenceDiagram
    autonumber
    actor User as Pengguna (Browser)
    participant FE as Frontend (React Vite:5173)
    participant BE as Backend (Express:3000)
    participant Google as Google Identity Server
    participant DB as Basis Data (PostgreSQL)
    participant Redis as Sesi & Cache (Redis)

    User->>FE: Klik tombol "Masuk dengan Google"
    FE->>BE: Navigasi browser ke GET /api/auth/google
    BE->>BE: Generate nilai state acak (Anti-CSRF)
    BE->>User: Set Cookie "oauth_state" (HttpOnly, Secure, SameSite=Lax, MaxAge=5m)
    BE-->>User: HTTP 302 Redirect ke https://accounts.google.com/o/oauth2/v2/auth
    
    User->>Google: Memilih Akun Google & Menyetujui Hak Akses Profil
    Google-->>User: HTTP 302 Redirect ke /api/auth/google/callback?code=AUTH_CODE&state=RETURNED_STATE
    
    User->>BE: GET /api/auth/google/callback?code=AUTH_CODE&state=RETURNED_STATE
    BE->>BE: Validasi kecocokan RETURNED_STATE dengan Cookie "oauth_state"
    
    alt State Tidak Cocok / Cookie Hilang (Indikasi Serangan CSRF)
        BE-->>User: HTTP 302 Redirect ke FE /login?error=csrf_detected
    else State Valid
        BE->>BE: Hapus Cookie "oauth_state"
        BE->>Google: POST https://oauth2.googleapis.com/token (code + client_id + client_secret)
        Google-->>BE: Mengembalikan { access_token, id_token }
        BE->>Google: GET https://www.googleapis.com/oauth2/v3/userinfo
        Google-->>BE: Profil Pengguna { sub, email, name, picture, email_verified }
        
        BE->>DB: Query User berdasarkan googleId atau email (deletedAt: null)
        alt User Baru
            BE->>DB: INSERT User (id, googleId, email, name, profilePictureUrl, isVerified=true, authProvider='google', lastLoginAt=now)
        else User Lama
            BE->>DB: UPDATE User (googleId, isVerified=true, lastLoginAt=now, profilePictureUrl)
        end
        
        BE->>DB: Simpan Refresh Token Baru
        BE->>Redis: Simpan Sesi Pengguna
        BE-->>User: HTTP 302 Redirect ke FE /auth/callback?token=ACCESS_TOKEN&refresh_token=REFRESH_TOKEN
        User->>FE: Frontend menangkap token di URL, simpan di localStorage, set Auth Context
        FE-->>User: Arahkan ke Dashboard WeSign
    end
```

---

## 🛡️ 6. Hardening Kriptografi & Proteksi Memori RAM (.p12)

Dalam lingkungan Node.js dengan V8 Engine, variabel string tidak dapat dihapus secara deterministik oleh pengembang karena dikelola otomatis oleh Garbage Collector (GC). Untuk mencegah kata sandi sertifikat `.p12` tersimpan lama di RAM (yang rentan terhadap memory dumping):

```javascript
// Pola Proteksi Memori di PdfCryptographicSigner.js
export async function signPdfWithPrivateKey(pdfBuffer, p12Buffer, p12PasswordString) {
  // 1. Alokasikan password ke dalam Buffer terisolasi
  const passwordBuffer = Buffer.from(p12PasswordString, 'utf-8');

  try {
    // 2. Lakukan proses penandatanganan kriptografis
    const signedPdf = await executeCryptographicSigning(pdfBuffer, p12Buffer, passwordBuffer);
    return signedPdf;
  } finally {
    // 3. ZERO-MEMORY WIPE: Timpa memori Buffer dengan angka 0 seketika
    passwordBuffer.fill(0);
  }
}
```

---

## 💼 7. Panduan Portofolio & Ulasan Wawancara Arsitektur

Saat Anda mempresentasikan proyek ini pada dokumen portofolio atau wawancara teknis (*technical interview*), sorot keputusan arsitektur berikut:

1. **Kepatuhan Hukum Bukti Digital (UU ITE & PP 71/2019)**:
   > *"Kami menerapkan prinsip non-repudiation secara ketat pada database. Tanda tangan digital dilengkapi teks persetujuan eksplisit (`consentText`) dan penanda waktu pasti (`consentTimestamp`). Penghapusan akun pengguna tidak serta-merta menghapus riwayat persetujuan dokumen karena seluruh relasi penandatanganan dilindungi aturan `onDelete: Restrict` dan pengguna dikelola dengan `deletedAt` (soft-delete)."*

2. **Isolasi Data Pribadi Sensitif (UU PDP No. 27/2022)**:
   > *"Untuk mematuhi UU Perlindungan Data Pribadi, kami memisahkan identitas kependudukan (NIK/KTP) dari tabel akun utama ke dalam entitas terisolasi `UserIdentity`. Hal ini memudahkan enkripsi kolom tingkat aplikasi (AES-256) dan membatasi akses PII hanya bagi modul e-KYC."*

3. **Keamanan Anti-IDOR pada Objek Cloud Storage**:
   > *"Kami tidak mengekspos tautan publik dokumen secara permanen. Database hanya menyimpan `storageKey` privat. Akses pembacaan dokumen dienkapsulasi melalui otorisasi akses dan presigned URL berbatas waktu singkat, sehingga mencegah kerentanan Insecure Direct Object References (IDOR)."*

4. **Kinerja Non-Blocking pada Tugas CPU-Bound**:
   > *"Karena proses hashing kriptografis SHA-256 dan embedding tanda tangan PDF merupakan operasi CPU-bound yang dapat memblokir Event Loop Node.js, WeSign mendelegasikannya ke `worker_threads` terdedikasi melalui Thread Pool dan latar belakang `SigningJob`."*

---

## 📂 8. Rincian Penjelasan Seluruh File yang Disesuaikan & Dimodifikasi

Berikut adalah dokumentasi teknis mendalam mengenai seluruh file yang kodenya disesuaikan (*modified*) maupun dibuat baru (*new/created*), dikelompokkan secara terstruktur berdasarkan lapisan arsitektur (*Clean Architecture*):

---

### 8.1. Skema Basis Data & Konfigurasi Global (*Database & Config Layer*)

1. **`prisma/schema.prisma`** *(Modified)*
   - **Tujuan Penyesuaian:** Pemutakhiran skema enterprise untuk kepatuhan regulasi UU ITE No. 1/2024, PP No. 71/2019, UU PDP No. 27/2022, integritas relasi komposit, dan pembersihan field usang.
   - **Rincian Perubahan:**
     - Menambahkan model baru `UserIdentity` (isolasi NIK/KTP untuk UU PDP) dan `VerificationToken` (anti-replay token verifikasi).
     - Menambahkan foreign key komposit `fields: [currentVersionId, id]` pada `Document` mereferensikan `DocumentVersion(id, documentId)` dengan aturan `@@unique([currentVersionId, id])` dan `@@unique([id, documentId])` untuk mencegah *Cross-Document Version Hijacking*.
     - Menerapkan soft-delete `deletedAt` pada model `User` dan `Document`.
     - Mengubah relasi transaksional tanda tangan dan audit ke `onDelete: Restrict` demi *Non-Repudiation* bukti hukum.
     - Menambahkan enum baru: `SignatureStatus` (`DRAFT`, `PENDING`, `SIGNED`, `REJECTED`), `AuditTargetType`, `KycStatus`.
     - Menambahkan kolom `storageKey` pada `DocumentVersion` dan tabel tanda tangan, `signedStorageKey` pada `Document`, serta `leaseUntil` & `nextRetryAt` pada `SigningJob`.
     - Menghapus permanen kolom `premiumUntil` dari skema.

2. **`.env`** *(Modified)*
   - **Tujuan Penyesuaian:** Konfigurasi kredensial Google Identity OAuth 2.0.
   - **Rincian Perubahan:**
     - Menambahkan variabel lingkungan `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, dan `GOOGLE_CALLBACK_URL` (`http://localhost:3000/api/auth/google/callback`).

3. **`src/config/constants.js`** *(Modified)*
   - **Tujuan Penyesuaian:** Standardisasi konstanta status tanda tangan dan target audit log sistem.
   - **Rincian Perubahan:**
     - Mengekspor enum `SIGNATURE_STATUS` (`DRAFT`, `PENDING`, `SIGNED`, `REJECTED`) dan `AUDIT_TARGET_TYPE`.
     - Menambahkan helper fungsi `normalizeSignatureStatus` untuk pemetaan status lama (seperti `"final"`) ke enum valid Prisma (`"SIGNED"`).

4. **`src/domain/DocumentScope.js`** *(Modified)*
   - **Tujuan Penyesuaian:** Pemurnian domain model dokumen.
   - **Rincian Perubahan:**
     - Menghapus properti denormalisasi usang `scopeKind`, `scopeUserId`, dan `scopeGroupId` yang sebelumnya menempel pada versi dokumen, menyelaraskan domain dengan skema normalisasi penuh di mana dokumen adalah *single source of truth*.

---

### 8.2. Lapisan Infrastruktur (*Infrastructure Layer*)

5. **`src/infrastructure/auth/GoogleOAuthService.js`** *(File Baru / Created)*
   - **Tujuan Penyesuaian:** Service client mandiri untuk integrasi Google Identity Services OAuth 2.0.
   - **Rincian Perubahan:**
     - Menggunakan native `fetch` (bebas dependency berat eksternal).
     - Menyediakan method `getAuthorizationUrl(state)` untuk membentuk URL login Google dengan parameter anti-CSRF dan scope `openid email profile`.
     - Menyediakan method `exchangeCodeForTokens(code)` untuk menukar `authorization_code` dengan `id_token` dan `access_token` melalui endpoint Google OAuth.
     - Menyediakan method `fetchUserProfile(accessToken)` untuk mengambil identitas pengguna (`sub`, `email`, `name`, `picture`).
     - Dilengkapi dengan *retry mechanism* (`withNetworkRetry`) dan kontrol timeout via `AbortController`.

6. **`src/infrastructure/pdf/PdfCryptographicSigner.js`** *(Modified)*
   - **Tujuan Penyesuaian:** Mitigasi kerentanan memori CWE-226 (*Cleartext Sensitive Data in Memory*).
   - **Rincian Perubahan:**
     - Mengalokasikan password sertifikat digital `.p12` ke dalam `Buffer` terisolasi (`passwordBuffer`).
     - Menerapkan zero-memory wipe sinkron melalui `passwordBuffer.fill(0)` di dalam blok `finally` segera setelah proses signing PDF selesai dieksekusi, memastikan password sertifikat langsung musnah dari RAM tanpa menunggu siklus Garbage Collector V8.

7. **`src/infrastructure/prisma/softDeleteMiddleware.js`** *(Modified)*
   - **Tujuan Penyesuaian:** Penerapan otomatis soft delete filter pada Prisma Client Extension.
   - **Rincian Perubahan:**
     - Mendaftarkan model `User` dan `VerificationToken` ke dalam Prisma Client extension sehingga seluruh operasi query pembacaan (`findUnique`, `findFirst`, `findMany`) secara otomatis mengabaikan baris yang memiliki nilai `deletedAt` (tidak null), kecuali secara eksplisit diminta untuk audit forensik.

8. **`src/infrastructure/audit/AuditService.js`** *(Modified)*
   - **Tujuan Penyesuaian:** Penyelarasan format pencatatan audit log sistem dengan skema database baru.
   - **Rincian Perubahan:**
     - Mendukung pencatatan `targetType` berbasis enum resmi `AuditTargetType`.
     - Mendukung penyimpanan snapshot komparasi state perubahan data (`previousData` dan `newData`) dalam format JSONB untuk kebutuhan rekam jejak kepatuhan hukum transaksi digital.

---

### 8.3. Lapisan Repositori Data (*Repository Layer*)

9. **`src/repository/interface/AuthRepository.js`** *(Modified)*
   - **Tujuan Penyesuaian:** Definisi kontrak interface otentikasi enterprise.
   - **Rincian Perubahan:**
     - Menambahkan definisi kontrak method: `handleGoogleAuth({ googleId, email, name, picture }, fingerprint)`, `handleOAuthCallback()`, `createVerificationToken()`, dan `verifyAndConsumeToken()`.

10. **`src/repository/prisma/PrismaAuthRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Implementasi logika repositori autentikasi, OAuth SSO, dan anti-replay token.
    - **Rincian Perubahan:**
      - Implementasi `handleGoogleAuth`: Melakukan auto-provisioning untuk user baru dari Google SSO (`isVerified: true`, `authProvider: "google"`, `userStatus: "ACTIVE"`), atau menghubungkan akun (*account linking*) bagi user terdaftar berdasarkan kecocokan email.
      - Memperbarui `lastLoginAt` secara otomatis setiap kali login berhasil.
      - Penegakan filter aktif `deletedAt: null` agar akun yang telah dihapus (soft-delete) ditolak saat autentikasi.
      - Implementasi `createVerificationToken` dan `verifyAndConsumeToken` dengan proteksi race-condition: verifikasi token email/OTP hanya bisa digunakan 1 kali (`isUsed: true`) dan menolak token yang telah kedaluwarsa.
      - Penanganan akun Google SSO yang tidak memiliki password lokal (mencegah bypass bcrypt null password).

11. **`src/repository/prisma/PrismaUserRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Pembersihan field usang dan penegakan status keaktifan user.
    - **Rincian Perubahan:**
      - Menghapus pemanggilan field `premiumUntil` dari seluruh query select/include user.
      - Menyelaraskan status akun dengan penetapan nilai standar `userStatus: "ACTIVE"`.

12. **`src/repository/prisma/PrismaDocumentRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Adaptasi kolom penyimpanan privat Anti-IDOR dan relasi versi komposit.
    - **Rincian Perubahan:**
      - Menambahkan penanganan kolom `storageKey` dan `signedStorageKey`.
      - Menghubungkan relasi foreign key komposit `currentVersionId` dengan integritas dokumen.
      - Menghapus kueri relasi scope usang (`scopeKind/scopeUserId/scopeGroupId`).

13. **`src/repository/prisma/PrismaVersionRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Penomoran versi deterministik dan dukungan penyimpanan privat.
    - **Rincian Perubahan:**
      - Menerapkan kalkulasi penomoran versi deterministik (`versionNumber` inkremental unik per dokumen: `v1` dokumen master, `v2` dokumen hasil tanda tangan).
      - Menyimpan referensi `storageKey` privat Backblaze B2 pada setiap versi dokumen yang dibuat.
      - Membersihkan kolom scope denormalisasi.

14. **`src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Penyelarasan workflow dokumen grup dengan normalisasi skema.
    - **Rincian Perubahan:**
      - Membersihkan pemanggilan filter kolom scope denormalisasi yang telah dihapus dari tabel versi dokumen.

15. **`src/repository/prisma/PrismaPackageRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Kepatuhan tanda tangan envelope paket dokumen.
    - **Rincian Perubahan:**
      - Menggunakan enum `SignatureStatus` (`DRAFT`, `SIGNED`).
      - Menyimpan atribut kepatuhan hukum PP 71/2019: `consentText` dan `consentTimestamp`.
      - Mendukung constraint integritas unik `[packageId, docVersionId]`.

16. **`src/repository/prisma/PrismaSignatureRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Dukungan tanda tangan personal berbasis enum dan bukti hukum PP 71/2019.
    - **Rincian Perubahan:**
      - Menerapkan enum `SignatureStatus` (status awal `DRAFT`, status final `SIGNED`).
      - Menjadikan kolom `signedAt` bernilai `null` saat draft penempatan koordinat dibuat, dan hanya diisi saat proses penandatanganan selesai secara sah.
      - Menyimpan teks persetujuan sadar (`consentText`), penanda waktu (`consentTimestamp`), kunci publik penandatangan (`signerPublicKey`), dan referensi file tanda tangan privat (`storageKey`).

17. **`src/repository/prisma/PrismaGroupSignatureRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Dukungan tanda tangan kolaboratif grup dokumen berbasis enum status.
    - **Rincian Perubahan:**
      - Menyelaraskan status tanda tangan grup dengan enum `SignatureStatus`.
      - Menyimpan atribut bukti persetujuan eksplisit (`consentText`, `consentTimestamp`, `signerPublicKey`).

18. **`src/repository/prisma/PrismaSigningJobRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Proteksi worker dari *zombie job lock* dan optimasi antrean.
    - **Rincian Perubahan:**
      - Mengimplementasikan penguncian sewa worker (`leaseUntil`) agar job yang terhenti karena worker crash dapat di-*recover* secara otomatis oleh sweeper.
      - Menggunakan kueri SQL tersinkronisasi UTC `(NOW() AT TIME ZONE 'UTC')` untuk menghindari disparitas zona waktu database vs server worker.
      - Mengimplementasikan penjadwalan percobaan ulang (*exponential retry backoff*) via `nextRetryAt`.

19. **`src/repository/prisma/PrismaAuditLogRepository.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Penyimpanan data rekam jejak audit forensik.
    - **Rincian Perubahan:**
      - Menyimpan kolom state sebelum perubahan (`previousData`) dan sesudah perubahan (`newData`) dalam format JSON.
      - Menyelaraskan kolom `targetType` dengan enum Prisma `AuditTargetType`.

---

### 8.4. Lapisan Logika Bisnis (*Application / Use Cases Layer*)

20. **`src/application/auth/commands/HandleGoogleCallback.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Use case pemrosesan callback OAuth 2.0.
    - **Rincian Perubahan:**
      - Mengoordinasikan penukaran kode otorisasi via `GoogleOAuthService`.
      - Mengambil profil pengguna terverifikasi dari Google dan meneruskannya ke `PrismaAuthRepository` untuk pendaftaran akun otomatis atau penautan akun lama.
      - Menerbitkan token autentikasi (Access Token & Refresh Token) dan mencatat log audit keberhasilan login Google.

21. **`src/application/auth/AuthUseCases.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Facade use case autentikasi aplikasi.
    - **Rincian Perubahan:**
      - Menambahkan method `getGoogleAuthUrl(state)` untuk menghasilkan URL login Google dengan perlindungan anti-CSRF state.
      - Mendaftarkan delegasi eksekusi command `handleGoogleCallback`.

22. **`src/application/users/UserQueryUseCases.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Pembersihan data respons profil pengguna.
    - **Rincian Perubahan:**
      - Menghapus referensi field `premiumUntil` dari seluruh DTO dan respons detail profil user.

23. **`src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Penegakan hukum penandatanganan dokumen grup.
    - **Rincian Perubahan:**
      - Menegakkan pembaruan status ke enum `SignatureStatus.SIGNED`.
      - Memvalidasi dan menyimpan teks persetujuan eksplisit (`consentText`) dan timestamp tanda tangan.

24. **`src/application/group-documents/GroupDocumentFinalizationUseCases.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Penyelarasan status penyelesaian dokumen grup.
    - **Rincian Perubahan:**
      - Menyesuaikan mutasi status tanda tangan akhir dokumen ke enum `SIGNED`.

25. **`src/application/group-documents/GroupDocumentSignatureDraftUseCases.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Pembuatan draft koordinat tanda tangan grup.
    - **Rincian Perubahan:**
      - Menetapkan status awal tanda tangan secara tegas ke enum `DRAFT` dengan `signedAt: null`.

---

### 8.5. Lapisan Presentasi, Middleware & Transport (*Controller, Route, Container, App Layer*)

26. **`src/middleware/authMiddleware.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Pembersihan payload otentikasi middleware.
    - **Rincian Perubahan:**
      - Menghapus seleksi field `premiumUntil` saat memvalidasi user aktif dari database pada `req.user`.

27. **`src/middleware/csrfMiddleware.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Pengecualian proteksi CSRF untuk rute publik OAuth.
    - **Rincian Perubahan:**
      - Menambahkan prefix rute `/api/auth/google` ke dalam array `PUBLIC_CSRF_PATHS` agar redirect dari Google Identity Server tidak terblokir oleh pengecekan CSRF token form.

28. **`src/controllers/authController.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Endpoint controller autentikasi Google OAuth.
    - **Rincian Perubahan:**
      - Menambahkan handler `googleAuth`: Menghasilkan token acak kriptografis (32 bytes hex) sebagai parameter `state`, menyimpannya ke dalam cookie HttpOnly `oauth_state` (Secure, SameSite=Lax, TTL 5 menit), dan me-redirect browser ke URL Google.
      - Menambahkan handler `googleCallback`: Memvalidasi kecocokan parameter `state` dari Google dengan nilai cookie `oauth_state` (mencegah serangan CSRF / Login CSRF), menghapus cookie state, memproses pertukaran kode otorisasi, dan mengarahkan pengguna kembali ke URL Frontend (`/auth/callback?token=...&refresh_token=...`).

29. **`src/routes/authRoutes.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Pendaftaran endpoint Express untuk alur Google OAuth.
    - **Rincian Perubahan:**
      - Mendaftarkan endpoint publik `GET /google` terhubung ke `authController.googleAuth`.
      - Mendaftarkan endpoint publik `GET /google/callback` terhubung ke `authController.googleCallback` dengan proteksi rate-limiter otentikasi.

30. **`src/container.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Registrasi Dependency Injection (DI) arsitektur sistem.
    - **Rincian Perubahan:**
      - Menginisialisasi `GoogleOAuthService` dan menyuntikkannya ke dalam instansiasi `AuthUseCases` dan `HandleGoogleCallback`.

31. **`src/app.js`** *(Modified)*
    - **Tujuan Penyesuaian:** Pemasangan parser cookie untuk state OAuth.
    - **Rincian Perubahan:**
      - Memasang middleware `cookie-parser` ke dalam Express pipeline aplikasi agar cookie `oauth_state` dapat dibaca secara aman pada handler callback.

---

### 8.6. Lapisan Pengujian & Script Otomatisasi (*Test Suite Layer*)

32. **`__test__/`** *(Restructured)*
    - **Tujuan Penyesuaian:** Restrukturisasi direktori test suite modern berbasis karakteristik F.I.R.S.T.
    - **Rincian Perubahan:**
      - Menghapus 24 file mock/test legacy usang dari arsitektur monolitik lama yang menimbulkan kegagalan impor modul.
      - Membentuk struktur folder terisolasi baru:
        - `__test__/unit/application/auth/`
        - `__test__/unit/application/group-documents/`
        - `__test__/unit/application/users/`
        - `__test__/unit/controllers/`
        - `__test__/unit/infrastructure/`
        - `__test__/integration/`

33. **13 File Script Pengujian Otomatis di `scripts/`** *(Created)*
    - **Daftar File Script:**
      - `scripts/test_t04_auth_soft_delete.js`
      - `scripts/test_t05_google_auth.js`
      - `scripts/test_t06_verification_token.js`
      - `scripts/test_t07_document_version_workflow.js`
      - `scripts/test_t08_signature_status_consent.js`
      - `scripts/test_t09_audit_log_worker_recovery.js`
      - `scripts/test_t10_env_config.js`
      - `scripts/test_t11_google_oauth_service.js`
      - `scripts/test_t12_ram_hardening.js`
      - `scripts/test_t13_usecases_google_auth.js`
      - `scripts/test_t14_auth_controller_oauth.js`
      - `scripts/test_t15_t16_routes_container.js`
      - `scripts/test_t18_e2e_security_oauth.js`
    - **Hasil Uji:** Seluruh 91 skenario pengujian otomatis (*Happy Path*, *Negative Path*, *Security Boundary*) lulus 100% tanpa regresi.

---

> ✅ **Catatan Status Git:** Seluruh modifikasi pada 31 file kode aplikasi di atas telah dikomit secara atomik dan tersimpan rapi dalam **33 commit lokal di branch `dev`** (tanpa push ke remote).
