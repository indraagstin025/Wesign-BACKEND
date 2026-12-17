# Dokumentasi Struktur Folder & Arsitektur Backend-DigiSign

Dokumen ini menjelaskan struktur direktori, pola arsitektur, dan pembagian tanggung jawab modul pada proyek **Backend-DigiSign**.

Proyek ini dibangun menggunakan arsitektur **Clean Architecture (Onion/Layered Architecture)** dengan prinsip pemisahan tanggung jawab (**Separation of Concerns**), **Dependency Injection**, dan **Repository Pattern**.

---

## 1. Diagram Pohon Direktori (High-Level Overview)

```plaintext
Backend-DigiSign/
├── .env / .env.example       # Konfigurasi environment variabel
├── package.json              # Dependencies, scripts testing, dan metadata
├── eslint.config.js          # Konfigurasi linter ESLint
├── prisma/                   # Skema database & migrasi Prisma ORM
│   ├── schema.prisma         # Definisi model database (PostgreSQL)
│   └── migrations/           # Riwayat migrasi database
├── scripts/                  # Script helper deployment & utility dev
├── logs/                     # File log sistem (winston runtime logs)
├── __test__/                 # Pengujian otomatis (Unit Test & Mocking)
│   ├── mocks/                # Mock data & dependencies bersama
│   ├── unit/                 # Pengujian unit berbasis FIRST & AAA
│   │   ├── application/      # Test use cases (documents, groups, packages, dll)
│   │   ├── domain/           # Test domain policies & guards
│   │   ├── controllers/      # Test Express controllers
│   │   └── repository/       # Test Prisma repositories
│   └── utils/                # Test utility helpers
└── src/                      # Kode sumber aplikasi utama
    ├── server.js             # Entrypoint server (HTTP & WebSocket listener)
    ├── app.js                # Konfigurasi pipeline Express middleware & routes
    ├── container.js          # Composition Root / Dependency Injection Container
    ├── application/          # Application Layer (Use Cases / Alur Bisnis)
    ├── domain/               # Domain Layer (Business Policy & Access Guard)
    ├── controllers/          # Presentation Layer (HTTP Request Handler)
    ├── routes/               # Definisi endpoint & mapping HTTP router
    ├── validators/           # Skema validasi input (express-validator)
    ├── middleware/           # Middleware Express (Auth, RateLimit, Upload, dll)
    ├── repository/           # Data Access Layer (Interfaces & Prisma Implementations)
    ├── infrastructure/       # Adapter eksternal (Storage B2, PDF, Hashing)
    ├── lib/                  # Library teknis bersama (Cache, Queue, Idempotency)
    ├── workers/              # Background Worker BullMQ (PDF Burner & Signer)
    ├── cron/                 # Scheduled background jobs (Cleanup & Maintenance)
    ├── socket/               # Real-time WebSocket handlers (Socket.io)
    ├── errors/               # Standardized Error Classes
    ├── utils/                # Utility helpers & response formatters
    └── config/               # Konstanta sistem & konfigurasi aplikasi
```

---

## 2. Penjelasan Rinci Setiap Layer & Folder

### A. Root & Core Entrypoints (`src/`)

1. **[`src/server.js`](file:///c:/Users/Indra/Documents/Documents/Proyek%203%20Final/Backend-DigiSign/src/server.js)**
   * Titik masuk utama (*entrypoint*) aplikasi.
   * Menginisialisasi koneksi server HTTP menggunakan `http.createServer(app)`.
   * Menghubungkan WebSocket (Socket.io), menjalankan worker BullMQ, dan memulai server pada port yang ditentukan.
   * Menangani *graceful shutdown* terhadap proses SIGTERM/SIGINT.

2. **[`src/app.js`](file:///c:/Users/Indra/Documents/Documents/Proyek%203%20Final/Backend-DigiSign/src/app.js)**
   * Konfigurasi Express application.
   * Memasang middleware global: CORS, Helmet (keamanan header), body-parser, compression, Morgan logging, dan static asset serve.
   * Melakukan registrasi seluruh rute API (`/api/auth`, `/api/documents`, `/api/groups`, `/api/packages`, dll).
   * Memasang Global Error Handler terpusat.

3. **[`src/container.js`](file:///c:/Users/Indra/Documents/Documents/Proyek%203%20Final/Backend-DigiSign/src/container.js)**
   * **Composition Root / Dependency Injection (DI) Container**.
   * Bertanggung jawab melakukan *instantiation* dan *wiring* semua dependensi:
     `Prisma Client -> Repository -> Use Cases -> Controllers -> Routes`.
   * Memudahkan *mocking* saat unit testing tanpa perlu menginstansiasi database atau service eksternal langsung.

---

### B. Application Layer (`src/application/`)

Layer ini menampung seluruh logika alur kerja aplikasi (**Use Cases**). Setiap fitur modular dibagi ke dalam subfolder tersendiri:

* **`documents/`**: Operasional dokumen pribadi (Personal Documents).
  * `DocumentUploadUseCases.js`: Upload file langsung & presigned URL Backblaze B2.
  * `DocumentSignatureUseCases.js`: Pembubuhan tanda tangan sinkron (Legacy sync path).
  * `DocumentSignatureJobUseCases.js`: Pengantrean tugas tanda tangan ke background worker (Queue job path).
  * `DocumentMetadataUseCases.js`: Pembaruan judul/metadata dokumen dengan whitelist & proteksi BOLA.
  * `DocumentQueryUseCases.js`: Pengambilan daftar dan riwayat versi dengan Redis cache.
  * `DocumentVersionUseCases.js`: Rollback ke versi sebelumnya dan penghapusan revisi.
  * `DocumentTrashUseCases.js`: Soft delete, restore, dan permanent delete (hard delete).
  * `DocumentFileUrlUseCases.js`: Pembuatan signed download/view URL yang aman dengan TTL.
  * `DocumentUseCases.js`: Facade/Orchestrator utama yang menyatukan seluruh sub-use case dokumen.

* **`group-documents/`**: Operasional dokumen yang dibagikan ke dalam grup.
  * `GroupDocumentSignerUseCases.js`: Penugasan, penggantian, dan validasi anggota penanda tangan.
  * `GroupDocumentSignatureSigningUseCases.js`: Proses tanda tangan dokumen grup oleh masing-masing signer.
  * `GroupDocumentSignatureDraftUseCases.js`: Penyimpanan draf posisi dan koordinat tanda tangan.
  * `GroupDocumentSignatureRejectionUseCases.js`: Penolakan tugas tanda tangan oleh signer.
  * `GroupDocumentFinalizationUseCases.js`: Penggabungan tanda tangan seluruh signer menjadi dokumen final.
  * `GroupDocumentLifecycleUseCases.js`: Pemindahan dokumen ke grup, unassign, dan delete dengan isolasi scope.
  * `GroupDocumentUseCases.js`: Facade orchestrator untuk seluruh alur dokumen grup.

* **`group-management/`**: Manajemen grup kolaborasi dan keanggotaan.
  * `GroupAdminUseCases.js`: Pengangkatan/penurunan admin grup dan kepemilikan grup.
  * `GroupMemberUseCases.js`: Undangan anggota, konfirmasi bergabung, dan pengeluaran anggota.
  * `GroupQueryUseCases.js`: Pencarian dan pengambilan detail grup serta profil anggota.
  * `GroupUseCases.js`: Pembuatan, pengeditan profil grup, dan pembubaran grup.
  * `GroupCacheHelper.js`: Pengelolaan cache Redis untuk grup.

* **`packages/`**: Manajemen paket tanda tangan massal (*Bulk / Envelope Signing*).
  * `PackageUploadUseCases.js`: Upload batch file PDF dan konfirmasi direct upload B2.
  * `PackageQueryUseCases.js`: Query daftar dan detail isi paket dokumen.
  * `PackageSigningUseCases.js`: Eksekusi bulk signing seluruh dokumen dalam paket.
  * `PackageSigningJobUseCases.js`: Pengantrean job bulk signing ke worker BullMQ.
  * `PackageTrashUseCases.js`: Soft delete dan restore paket beserta dokumen di dalamnya.
  * `PackageUseCases.js`: Facade orchestrator untuk modul paket.

* **Sub-modul Lainnya**:
  * `auth/`: Alur otentikasi (Register, Login, Refresh Token, Reset Password, 2FA/MFA, OAuth Google).
  * `users/`: Pengelolaan profil user, avatar, dan preferensi akun.
  * `admin/`: Alur verifikasi identitas (KYC), monitoring audit trail, dan audit sistem.
  * `dashboard/`: Statistik analitik dokumen, performa tanda tangan, dan kuota.
  * `history/`: Riwayat aktivitas audit trail pengguna.
  * `signature-assets/`: Pengelolaan aset tanda tangan tersimpan (Canvas/Image/Initial/QR).
  * `signing-jobs/`: Manajemen status pelacakan antrean background signing job.
  * `verification/`: Validasi keaslian tanda tangan digital publik melalui QR code / Access Code.

---

### C. Domain Layer (`src/domain/`)

Menyimpan aturan bisnis murni (*Pure Business Rules*) yang independen dari framework HTTP:

1. **[`DocumentAccessGuard.js`](file:///c:/Users/Indra/Documents/Documents/Proyek%203%20Final/Backend-DigiSign/src/domain/DocumentAccessGuard.js)**
   * Menentukan izin akses (*access control matrix*) dokumen: apakah seorang user berhak mengakses dokumen sebagai *owner*, *signer personal*, *signer grup*, *admin grup*, atau *package signer*.
   * Menolak penyerang dengan `DocumentError.Forbidden` jika mencoba mengakses file tanpa otorisasi.

2. **[`GroupDocumentPolicy.js`](file:///c:/Users/Indra/Documents/Documents/Proyek%203%20Final/Backend-DigiSign/src/domain/GroupDocumentPolicy.js)**
   * Memvalidasi kebijakan dokumen grup:
     * Hak upload dokumen ke grup.
     * Hak mengeluarkan dokumen dari grup (hanya bila belum ada signer yang bertanda tangan).
     * Hak mengubah signer atau memfinalisasi dokumen.
     * Proteksi status: dokumen yang sedang berstatus `FINALIZING` dilarang dihapus atau dimodifikasi.

---

### D. Presentation Layer (`src/controllers/` & `src/routes/`)

1. **`controllers/`**:
   * Menangani HTTP Request (`req`) dan Response (`res`).
   * Melakukan parsing parameter query/route/body.
   * Menjalankan proteksi idempotensi (`runIdempotentRequest`).
   * Meneruskan panggilan ke layer use case dan mengembalikan format respons standar menggunakan `sendSuccess(res, message, data, statusCode)`.
   * Contoh file: `documentController.js`, `groupDocumentController.js`, `packageController.js`, `authController.js`.

2. **`routes/`**:
   * Mendefinisikan endpoint URL API Express.
   * Menghubungkan middleware otentikasi (`authMiddleware`), rate limiting, middleware upload multer, dan validator input sebelum masuk ke controller.
   * Contoh: `documentRoutes.js`, `groupRoutes.js`, `packageRoutes.js`, `authRoutes.js`.

3. **`validators/`**:
   * Skema validasi request berbasis `express-validator` (tipe data, UUID, range angka, format email).

---

### E. Data Access Layer (`src/repository/`)

Menerapkan **Repository Pattern** untuk memisahkan logika database dari logika bisnis:

1. **`repository/interface/`**:
   * Berisi *Abstract Class* / Kontrak interface (misal `DocumentRepository.js`, `GroupRepository.js`, `PackageRepository.js`).
   * Menjamin Use Case hanya bergantung pada abstraksi (*Dependency Inversion Principle*).

2. **`repository/prisma/`**:
   * Implementasi konkret interface menggunakan **Prisma ORM**:
     * `PrismaDocumentRepository.js`
     * `PrismaGroupRepository.js`, `PrismaGroupMemberRepository.js`, `PrismaGroupInvitationRepository.js`
     * `PrismaGroupDocumentSignerRepository.js`, `PrismaGroupDocumentWorkflowRepository.js`, `PrismaGroupSignatureRepository.js`
     * `PrismaPackageRepository.js`
     * `PrismaUserRepository.js`, `PrismaSignatureAssetRepository.js`, dll.
   * Menggunakan transaksi (`tx`), *row-level locking* (`SELECT ... FOR UPDATE`), dan optimasi query (menghindari N+1 query).

3. **`prisma/`**:
   * `schema.prisma`: Sumber kebenaran struktur database PostgreSQL (Tabel users, documents, document_versions, groups, group_members, signing_packages, dll).
   * `migrations/`: Script SQL riwayat evolusi skema database.

---

### F. Infrastructure & Library Layer (`src/infrastructure/` & `src/lib/`)

1. **`infrastructure/`**:
   * **`storage/`**: Integrasi penyimpanan file cloud (Backblaze B2 via S3-compatible SDK, upload stream, dan `StorageCleaner`).
   * **`pdf/`**: Engine pemrosesan PDF: pembakaran visual tanda tangan digital, penempelan QR Code verifikasi, dan penyusunan lembar Audit Trail PDF.
   * **`hashing/`**: Generator checksum kriptografi (SHA-256) untuk deteksi duplikasi dan integritas dokumen.
   * **`upload/`**: Pipeline validasi berkas upload (ekstensi, MIME type, ukuran file, sanitasi nama file).

2. **`lib/`**:
   * **`cache.js`**: Abstraksi caching Redis (Cache-Aside pattern, TTL, dan pattern invalidation).
   * **`queue.js`**: Konfigurasi antrean BullMQ berbasis Redis untuk pemrosesan asynchronous.
   * **`idempotency.js`**: Mekanisme pencegahan eksekusi ganda (*double submit / duplicate charge*) berbasis header `Idempotency-Key`.

3. **`workers/`**:
   * Worker BullMQ yang berjalan di latar belakang untuk memproses tugas-tugas berat (misal: pembakaran sertifikat PDF tanda tangan, perenderan visual, pengiriman email notifikasi).

4. **`cron/`**:
   * Penjadwal otomatis untuk pembersihan token expired, file sampah di storage, dan pembatalan undangan kadaluarsa.

5. **`errors/`**:
   * Kelas error kustom terstruktur: `CommonError` (BadRequest, NotFound, Forbidden, Conflict), `DocumentError`, `GroupError`, `AuthError`.

6. **`utils/`**:
   * `asyncHandler.js`: Wrapper Promise untuk menangkap error async Express secara otomatis.
   * `responseHelper.js`: Format respon API standar (`{ success: true, message, data }`).
   * `logger.js`: Logger Winston dengan rotasi file harian dan level logging (info, warn, error).

---

## 3. Alur Permintaan Data (Request Lifecycle Flow)

Berikut ilustrasi alur ketika client mengirimkan request (misalnya menandatangani dokumen atau mengunggah berkas):

```plaintext
[ Client (Frontend / Postman) ]
               │
               ▼ (HTTP Request + Bearer Token)
[ Express Router (src/routes/) ]
               │
               ▼ (AuthMiddleware, RateLimiter, Input Validator)
[ Controller (src/controllers/) ]
               │
               ▼ (Validasi format, Idempotency Check)
[ DI Container (src/container.js) ]
               │
               ▼
[ Use Cases (src/application/) ] ◄──► [ Domain Policies (src/domain/) ]
               │
       ┌───────┴──────────────────────────────┐
       ▼                                      ▼
[ Repositories (src/repository/) ]    [ Infrastructure (src/infrastructure/) ]
       │                                      │
       ▼                                      ▼
[ Database (PostgreSQL via Prisma) ]  [ Backblaze B2 Storage / BullMQ Redis ]
```

---

## 4. Struktur Folder Testing (`__test__/`)

Pengujian disusun rapi menyerupai struktur direktori kode aslinya:

```plaintext
__test__/
├── mocks/                                  # Mocking objek global & database
├── unit/
│   ├── application/
│   │   ├── documents/                      # Unit test Dokumen Pribadi (12 suites, 125 tests)
│   │   ├── group-documents/                # Unit test Dokumen Grup (13 suites, 163 tests)
│   │   ├── group-management/               # Unit test Manajemen Grup (9 suites, 98 tests)
│   │   ├── packages/                       # Unit test Paket Dokumen (8 suites, 116 tests)
│   │   ├── auth/                           # Unit test Autentikasi
│   │   └── users/                          # Unit test Profil Pengguna
│   ├── domain/
│   │   └── GroupDocumentPolicy.test.js     # Unit test kebijakan domain grup
│   └── utils/                              # Unit test fungsi utilitas
```

### Standar Kualitas Pengujian:
* **Pola AAA**: *Arrange, Act, Assert* secara eksplisit.
* **Isolasi 100%**: Tanpa koneksi database atau jaringan hidup (*Zero Network/DB Leak*).
* **Prinsip FIRST**: *Fast, Independent, Repeatable, Self-Validating, Timely*.
* **Status Pengujian Terkini**: **53 Test Suites Passed**, **594 Tests Passed (100%)**, **0 ESLint Warning/Error**.
