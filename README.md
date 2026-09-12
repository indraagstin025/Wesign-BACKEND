# WeSign - Backend API ✍️

Selamat datang di repositori Backend **WeSign**!
Platform modern untuk mengelola dan menandatangani dokumen secara digital dengan **aman, cepat, dan efisien**. Proyek ini menghilangkan kebutuhan cetak–tanda tangan–scan, dan menggantinya dengan alur kerja digital yang terverifikasi secara kriptografis.

---

## ✨ Fitur Utama

- **Autentikasi Pengguna**: Login & registrasi aman menggunakan **Supabase Auth** berbasis *HTTP-only Cookie* dipadukan dengan Custom JWT.
- **Manajemen Dokumen & Versi**: Unggah dokumen PDF, dukung versi (Versioning), dan riwayat perubahan yang komprehensif.
- **Storage Berperforma Tinggi**: Penyimpanan file dokumen menggunakan **Backblaze B2** (terintegrasi melalui antarmuka S3 API atau kompatibilitas Supabase Storage).
- **Tanda Tangan Digital Kriptografis**: Memanfaatkan *Public Key Infrastructure (PKI)* dan manipulasi PDF (via `pdf-lib` & `@signpdf`) dengan antrean (*Queue Worker*) yang mencegah *memory leak*.
- **Manajemen Grup & Multisign**: Kolaborasi dengan tim dan tanda tangan massal terstruktur.
- **Notifikasi Multi-Channel**: Terintegrasi dengan **Resend** (Email) dan **Fonnte** (WhatsApp) untuk pemberitahuan *real-time*.
- **Caching Berkecepatan Tinggi**: Terintegrasi penuh dengan **Upstash Redis** untuk performa yang optimal pada *endpoints* yang sering diakses.
- **Verifikasi Integritas**: Cek otomatis *hash* (SHA-256) untuk memastikan dokumen belum dimodifikasi sejak ditandatangani.

---

## 🏗️ Arsitektur Sistem

Backend WeSign baru saja direfaktor secara komprehensif menuju **Clean Architecture & CQRS Pattern**:
1. **API / Controller Layer:** Menerima HTTP Request, meneruskan beban ke *Use Cases*.
2. **Application / Use Cases:** Berisi logika bisnis utama (dipisah antara *Command* dan *Query*).
3. **Infrastructure / Services:** Layanan eksternal (Supabase, Backblaze, Resend, Fonnte, PDF Manipulation).
4. **Data / Repositories:** Abstraksi akses ke Prisma (Database) & Redis (Cache).

Kami juga menerapkan **Worker Thread** yang berjalan secara terpisah untuk memproses job berat (menandatangani PDF) guna menjaga *Event Loop Node.js* tetap responsif.

---

## 🛠️ Stack Teknologi

- **[Node.js](https://nodejs.org/) & [Express.js](https://expressjs.com/)** – Core backend & routing.
- **[Prisma ORM](https://www.prisma.io/)** – Object-Relational Mapping.
- **[PostgreSQL](https://www.postgresql.org/)** – Database relasional utama.
- **[Backblaze B2](https://www.backblaze.com/)** – Cloud Storage untuk penyimpanan dokumen PDF.
- **[Upstash Redis](https://upstash.com/)** – Distributed Caching.
- **[Supabase](https://supabase.com/)** – Layanan Autentikasi.
- **[Midtrans](https://midtrans.com/)** – Payment Gateway API.
- **[Fonnte](https://fonnte.com/)** – WhatsApp Notification API.
- **[Resend](https://resend.com/)** – Email Delivery API.
- **[BullMQ](https://docs.bullmq.io/)** – Message Queue untuk asinkronus *signing*.
- **[pdf-lib](https://pdf-lib.js.org/) & [@signpdf](https://github.com/vbuch/node-signpdf)** – PDF manipulation & cryptographic signing.

📌 Frontend repo: [WeSign Frontend](https://github.com/indraagstin025/Proyek-3_Digital-Signature-Frontend)

---

## 📂 Struktur Direktori Utama

```text
Wesign-BACKEND/
├── __test__/       # Unit & Integration Tests (Jest)
├── docs/           # Dokumentasi Teknis
├── prisma/         # Skema Database & Migrasi Prisma
├── scripts/        # Skrip utilitas (seperti generate p12)
├── src/            # Kode Sumber Utama Backend
│   ├── application/        # Logika Bisnis Utama (CQRS Use Cases)
│   │   ├── admin/          # Use Cases: Fitur Admin
│   │   ├── auth/           # Use Cases: Autentikasi
│   │   ├── dashboard/      # Use Cases: Statistik Dashboard
│   │   ├── documents/      # Use Cases: Dokumen & Personal Signing
│   │   ├── group-documents/# Use Cases: Multisign & Group Signing
│   │   ├── group-management/# Use Cases: Manajemen Grup & Member
│   │   ├── history/        # Use Cases: Riwayat Aktivitas
│   │   ├── packages/       # Use Cases: Bundling Dokumen Massal
│   │   ├── signature-assets/# Use Cases: Manajemen Gambar Tanda Tangan
│   │   ├── signing-jobs/   # Use Cases: Antrean Worker Penandatanganan
│   │   ├── users/          # Use Cases: Profil Pengguna
│   │   └── verification/   # Use Cases: Verifikasi Kriptografis PDF
│   ├── config/             # Konfigurasi sistem & Environment
│   ├── controllers/        # Express Controllers / HTTP layer
│   ├── cron/               # Background Cron Jobs
│   ├── domain/             # Entitas dan Aturan Domain Murni
│   ├── errors/             # Custom Error Classes & Error Mapper
│   ├── infrastructure/     # Integrasi Layanan Eksternal
│   │   ├── audit/          # Layanan Pembuat Log Audit
│   │   ├── email/          # Integrasi Resend (Email)
│   │   ├── hashing/        # Kriptografi & Hashing SHA-256
│   │   ├── image/          # Pemrosesan Gambar TTD (Sharp)
│   │   ├── notifications/  # Integrasi WhatsApp (Fonnte)
│   │   ├── pdf/            # Manipulasi PDF (pdf-lib, @signpdf)
│   │   ├── realtime/       # Logika Event WebSockets
│   │   ├── storage/        # Cloud Storage Adapter
│   │   └── upload/         # Penanganan Multer / Form-Data
│   ├── lib/                # Konfigurasi Pustaka (BullMQ, Redis)
│   ├── middleware/         # Express Middlewares (Auth, Error, Validator)
│   ├── repository/         # Data Access Layer
│   │   ├── backblaze/      # Implementasi Backblaze B2
│   │   ├── prisma/         # Implementasi PostgreSQL
│   │   └── supabase/       # Implementasi Supabase Storage
│   ├── routes/             # Definisi Express API Routes
│   ├── services/           # Facade Services (Controller -> Use Cases)
│   ├── socket/             # Konfigurasi Server Real-time Socket.IO
│   ├── utils/              # Fungsi Bantuan / Helpers Umum
│   ├── validators/         # Skema Validasi Input Request API
│   └── workers/            # BullMQ Worker Processors & Outcome Handlers
└── .env.example    # Contoh konfigurasi environment
```

---

## 🚀 Panduan Menjalankan Proyek

### 1. Clone & Install
```bash
git clone https://github.com/indraagstin025/Wesign-BACKEND.git
cd Wesign-BACKEND
npm install
```

### 2. Konfigurasi Environment (`.env`)
Salin `.env.example` ke `.env` dan isi semua variabel berikut agar sistem dapat berjalan sempurna:

```env
# Lingkungan & Port
NODE_ENV=development
PORT=8080
SITE_URL=http://localhost:5173

# ================= DATABASE (Prisma) =================
# Connection pooling (direkomendasikan untuk aplikasi berjalan)
DATABASE_URL="postgresql://postgres:[PASSWORD]@[HOST]:6543/postgres?pgbouncer=true"
# Direct connection (khusus untuk Prisma Migrate)
DIRECT_URL="postgresql://postgres:[PASSWORD]@[HOST]:5432/postgres"

# ================= REDIS (Cache & Worker) =================
REDIS_URL_UPSTASH="rediss://default:[PASSWORD]@[HOST]:6379"

# ================= AUTENTIKASI SUPABASE =================
SUPABASE_URL="https://[PROJECT-ID].supabase.co"
SUPABASE_ANON_KEY="eyJhb..."
SUPABASE_SERVICE_KEY="eyJhb..."

# ================= STORAGE (Backblaze / Supabase) =================
SUPABASE_BUCKET="WESIGN"
SUPABASE_BUCKET_NAME="WESIGN"
MAX_FILE_SIZE="20MB"

# ================= JWT SECRETS =================
ACCESS_TOKEN_SECRET="your-access-token-secret-min-32-chars"
REFRESH_TOKEN_SECRET="your-refresh-token-secret-min-32-chars"
RESET_TOKEN_SECRET="your-reset-token-secret"

# ================= PAYMENT (Midtrans) =================
MIDTRANS_IS_PRODUCTION=false
MIDTRANS_MERCHANT_ID="G985..."
MIDTRANS_SERVER_KEY="Mid-server-..."

# ================= NOTIFIKASI =================
FONNTE_TOKEN="[YOUR_FONNTE_TOKEN]"
RESEND_API_KEY="re_..."
RESEND_FROM_EMAIL="onboarding@resend.dev"

# ================= SERTIFIKAT PDF =================
CERT_BASE64="MIIRzwIBAzCCEYUGCSqGSIb3DQEHAaCCEXYEghFyMIIRbjCCC9o..."
CERT_PASSWORD="rahasia123"

# ================= SIGNING WORKER & QUEUE =================
SIGNING_JOB_ENABLED=true
PDF_SIGNING_CONCURRENCY=1
SIGNING_JOB_POLL_INTERVAL_MS=1000
SIGNING_JOB_MAX_ATTEMPTS=3
PDF_SIGNING_THREAD_POOL_SIZE=1

# ================= AI SERVICE (Opsional) =================
AI_SERVICE_URL=https://ai.moodvis.my.id
GOOGLE_API_KEY="AIza..."
```

> **Penjelasan Penting `.env`:**
> - **Database:** Gunakan `DATABASE_URL` (dengan pgbouncer) untuk operasional API, dan `DIRECT_URL` untuk migrasi skema.
> - **Storage:** WeSign mengutamakan Backblaze (atau bucket kompatibel) untuk menampung PDF; pastikan kredensial & limit ukuran `MAX_FILE_SIZE` disesuaikan.
> - **Worker:** Pastikan `SIGNING_JOB_ENABLED=true` jika Anda menjalankan instance worker secara terpisah (sangat disarankan).
> - **JWT:** Tiga secret utama (`ACCESS`, `REFRESH`, `RESET`) mutlak diperlukan untuk sistem *session cookie* kustom.

### 3. Setup Database
Jalankan perintah ini untuk melakukan sinkronisasi skema ke database Anda:
```bash
npx prisma generate
npx prisma migrate dev
```

### 4. Menjalankan Server & Worker
Karena WeSign menggunakan *Queue Architecture*, Anda **wajib** menjalankan dua *process* secara bersamaan (di tab terminal berbeda) untuk bisa memproses penandatanganan:

**Terminal 1 (Main API Server):**
Menerima HTTP Request, autentikasi, dan operasi CRUD.
```bash
npm run dev
```

**Terminal 2 (PDF Signing Worker):**
Berjalan di *background* untuk menangkap antrean dan melakukan operasi berat (memasukkan sertifikat kriptografi ke PDF).
```bash
npm run worker:signing
```

---

## 📚 API Documentation

Akses dokumentasi API lengkap secara interaktif (Swagger UI) setelah server menyala:
```text
http://localhost:8080/api-docs
```

## 📄 Lisensi
Proyek ini dilisensikan di bawah Lisensi MIT.
