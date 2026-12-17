# WeSign (Backend-DigiSign) — API Server ✍️

Backend resmi untuk platform tanda tangan digital **WeSign**, dibangun dengan **Node.js (ESM)**, **Express 5**, dan **Prisma ORM (PostgreSQL)**. Mendukung penandatanganan dokumen tunggal (*personal*), kolaborasi grup (*multisign*), dan penandatanganan massal (*package/envelope*) dengan sertifikat kriptografi **X.509 / PKCS#12 (`.p12`)** serta jejak audit (*audit trail*) sesuai standar **UU ITE & PP 71/2019**.

---

## ✨ Fitur Utama

- **Autentikasi & Keamanan Sesi**:
  - Registrasi lokal dengan verifikasi email, reset password, serta login via **Google OAuth 2.0**.
  - **Custom JWT (`Access` + `Refresh Token`)** disimpan pada *HttpOnly Cookie* dengan rotasi refresh token, *reuse detection*, *idle/absolute session timeout*, dan proteksi **CSRF** terikat user di Redis.
- **Manajemen Dokumen & Versi**:
  - Unggah langsung (*multipart*) maupun *direct cloud upload* via **Presigned PUT URL** ke **Backblaze B2**.
  - Deduplikasi berbasis hash **SHA-256**, kontrol kuota per pengguna, versioning, rollback ke versi awal, serta *soft-delete trash* & *hard-delete*.
- **Tanda Tangan Digital Kriptografis (PKI)**:
  - Penyematan tanda tangan visual (gambar/canvas/typed/initial/stamp/QR) dan tanda tangan kriptografis PDF (`pdf-lib` + `@signpdf`) menggunakan sertifikat `.p12`.
  - Pemrosesan penandatanganan asinkron melalui tabel antrean **`SigningJob`** dan worker terpisah berbasis **Node.js Worker Threads** (`src/workers/signingJobRunner.js`) untuk mencegah pemblokiran *event loop* dan *memory leak*.
- **Kolaborasi Grup & Signing Package**:
  - Manajemen grup (`admin_group`, `member`, `signer`, `viewer`), undangan berbasis token, penentuan urutan/daftar penanda tangan, penolakan dokumen, dan finalisasi grup.
  - Penandatanganan paket multi-dokumen (*envelope*) secara bersamaan.
- **Verifikasi Publik & Audit Trail**:
  - Endpoint verifikasi integritas PDF (`SHA-256` & `accessCode` dengan proteksi *lockout*) serta pembuatan file *Audit Trail PDF*.
- **Real-time & Notifikasi**:
  - Pembaruan status proses tanda tangan dan kolaborasi grup secara real-time melalui **Socket.IO** (mendukung Redis Adapter).
  - Notifikasi multi-channel via **Resend** (Email) dan **Fonnte** (WhatsApp).
- **Caching & Rate Limiting**:
  - **Redis** (kompatibel Upstash `rediss://` maupun Redis lokal) untuk *cache-aside*, CSRF store, dan *distributed rate limiting*.

---

## 🏗️ Arsitektur Sistem

Proyek ini mengadopsi **Clean Architecture** dan pola pemisahan **Command / Query (CQRS)**:

1. **Routes & Middlewares (`src/routes/`, `src/middleware/`)**: Routing Express 5, validasi input (`express-validator`), autentikasi JWT, CSRF, rate limiter, *idempotency key*, dan *traffic logger*.
2. **Controllers (`src/controllers/`)**: Layer HTTP tipis yang memvalidasi payload request dan meneruskan eksekusi ke Use Cases.
3. **Application Layer (`src/application/`)**: Logika bisnis utama yang terorganisir per domain (`auth`, `users`, `admin`, `documents`, `group-management`, `group-documents`, `packages`, `signature-assets`, `signing-jobs`, `dashboard`, `history`, `verification`).
4. **Domain Layer (`src/domain/`)**: Aturan dan guard domain murni (seperti `DocumentAccessGuard`, `GroupDocumentPolicy`, `SignatureValidator`).
5. **Infrastructure (`src/infrastructure/`)**: Integrasi layanan eksternal & teknis (PDF signing/manipulation, Sharp image processor, AuditService, EmailService, WhatsAppNotificationService, GoogleOAuthService, soft-delete extension).
6. **Repositories (`src/repository/`)**: Abstraksi interface dan implementasi **Prisma (PostgreSQL)**, **Backblaze B2 (S3)**, serta **Supabase Storage** (avatar profil).
7. **Background Workers (`src/workers/`) & Cron (`src/cron/`)**: Worker polling `SigningJob` dengan `PdfSigningThreadPool`, serta cron pembersihan trash, lock kedaluwarsa, dan token auth kedaluwarsa.

📌 Frontend repository: [Proyek-3_Digital-Signature-Frontend](https://github.com/indraagstin025/Proyek-3_Digital-Signature-Frontend)

---

## 🛠️ Stack Teknologi

- **Runtime & HTTP**: Node.js (ESM), Express `5.3`, Socket.IO `4.8`
- **Database & ORM**: PostgreSQL 15+, Prisma ORM `6.15`
- **Caching & Rate Limit**: Redis (`redis` `5.x`, `rate-limit-redis`, `@socket.io/redis-adapter`)
- **Cloud Storage**: Backblaze B2 (`@aws-sdk/client-s3`), Supabase Storage (`@supabase/supabase-js`)
- **PDF & Kriptografi**: `pdf-lib`, `pdfjs-dist`, `@signpdf/signpdf`, `@signpdf/signer-p12`, `node-forge`, `qrcode`, `sharp`
- **Notifikasi**: Resend API (Email), Fonnte API (WhatsApp)
- **Pengujian & Kualitas Kode**: Jest `30`, Supertest, ESLint `10`, Stryker Mutator

---

## 📂 Struktur Direktori Utama

```text
Backend-DigiSign/
├── __test__/              # Unit & integration tests (Jest)
├── docs/                  # Dokumentasi desain, laporan audit keamanan & arsip
├── prisma/                # Schema Prisma, DBML, dan 52 SQL migrations
├── scripts/               # Utilitas pemeliharaan, smoke test, dan skrip diagnosa
├── src/
│   ├── app.js             # Express app factory (middleware, routes, error handler)
│   ├── server.js          # HTTP server, Socket.IO, cron jobs & graceful shutdown
│   ├── container.js       # Composition root (Dependency Injection)
│   ├── application/       # CQRS Use Cases per modul bisnis
│   ├── config/            # Config DB, Redis, Backblaze, Supabase, Swagger, constants
│   ├── controllers/       # Express HTTP controllers
│   ├── cron/              # Scheduled cleanup jobs
│   ├── docs/swagger/      # Definisi OpenAPI / Swagger
│   ├── domain/            # Domain guards & policies
│   ├── errors/            # Custom error classes
│   ├── infrastructure/    # PDF signer, audit trail, email, OAuth, Sharp, storage cleaner
│   ├── lib/               # Redis cache helper, idempotency, reliability metrics
│   ├── middleware/        # Auth, CSRF, rate limit, upload, security headers, trafficLogger
│   ├── repository/        # Repository interfaces & implementasi Prisma/B2/Supabase
│   ├── routes/            # 12 Express route modules
│   ├── socket/            # Konfigurasi & registry Socket.IO
│   ├── utils/             # Helpers (JWT cookies, refresh token, URL validator, logger)
│   ├── validators/        # Validator express-validator
│   └── workers/           # SigningJob runner, processor, outcome handlers, thread pool
├── .env.example           # Template konfigurasi environment
├── docker-compose.yml     # PostgreSQL 15, Redis & pgAdmin lokal
└── package.json
```

---

## 🚀 Panduan Menjalankan Proyek

### 1. Install Dependensi
```bash
npm install
```

### 2. Konfigurasi Environment (`.env`)
Salin `.env.example` menjadi `.env` lalu sesuaikan seluruh variabel wajib:
- **Database**: `DATABASE_URL` & `DIRECT_URL` (PostgreSQL).
- **JWT & Security**: `ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET`, `VERIFICATION_TOKEN_PEPPER`, `CORS_ALLOWED_ORIGINS`.
- **Storage**: `B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET_NAME`, `B2_KEY_ID`, `B2_APPLICATION_KEY`, serta `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_BUCKET_NAME`.
- **Sertifikat PDF**: `CERT_FILE_PATH` atau `CERT_BASE64`, dan `CERT_PASSWORD`.
- **Opsional**: `REDIS_URL` / `REDIS_URL_UPSTASH`, `RESEND_API_KEY`, `FONNTE_TOKEN`, `GOOGLE_CLIENT_ID`/`SECRET`/`CALLBACK_URL`, `SIGNING_JOB_ENABLED=true`.

> **Catatan Keamanan:** Jangan pernah meng-commit `.env`, file `.p12`, atau private key ke Git.

### 3. Setup Database & Prisma
```bash
# Opsional: jalankan PostgreSQL & Redis lokal via Docker
docker compose up -d db redis

# Generate Prisma Client dan jalankan migrasi
npx prisma generate
npx prisma migrate deploy   # atau `npx prisma migrate dev` saat development
```

### 4. Menjalankan API Server & Signing Worker
Jalankan dua proses secara bersamaan di terminal terpisah jika fitur signing asinkron (`SIGNING_JOB_ENABLED=true`) aktif:

```bash
# Terminal 1: Main API Server + Socket.IO + Cron
npm run dev       # atau `npm start` untuk production

# Terminal 2: Background PDF Signing Worker
npm run worker:signing
```

---

## 🧪 Pengujian & Linting

```bash
# Jalankan ESLint pada seluruh proyek
npm run lint

# Jalankan seluruh unit tests (Jest)
npm test
```

---

## 📚 Dokumentasi API (Swagger)

Secara default tersedia di lingkungan non-production (atau di production bila `ENABLE_SWAGGER=true`):

```text
http://localhost:3000/api-docs
```

## 📄 Lisensi
Proyek ini menggunakan lisensi ISC (`package.json`).
