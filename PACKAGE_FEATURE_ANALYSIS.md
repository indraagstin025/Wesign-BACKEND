# Analisis Fitur Package - Backend DigiSign

## 1. Ringkasan Eksekutif

Fitur Package adalah modul inti dalam sistem tanda tangan digital WeSign yang memungkinkan pengguna untuk mengelompokkan beberapa dokumen ke dalam satu paket, mengunggah dokumen secara bulk, melakukan penandatanganan (baik sinkron maupun asinkron), serta mengelola siklus hidup paket termasuk soft-delete dan restore.

---

## 2. Arsitektur

### 2.1 Pola Desain

```
┌─────────────────────────────────────────────────────────────────┐
│                        Routes (HTTP)                            │
│                      packageRoutes.js                           │
└──────────────────────────────┬──────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────┐
│                       Controller Layer                          │
│                     packageController.js                        │
│  - Validasi input HTTP                                          │
│  - Mapping request/response                                     │
│  - Error handling                                               │
└──────────────────────────────┬──────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────┐
│                      Use Case Layer                             │
│  ┌─────────────────────┐  ┌──────────────────────────────────┐ │
│  │   PackageUseCases   │  │      PackageUploadUseCases       │ │
│  │  (CRUD, orchestrate)│  │  (multi-upload, presigned URL)   │ │
│  └─────────────────────┘  └──────────────────────────────────┘ │
│  ┌─────────────────────┐  ┌──────────────────────────────────┐ │
│  │PackageQueryUseCases │  │    PackageSigningUseCases        │ │
│  │  (read, list, cache)│  │  (sync signing flow)             │ │
│  └─────────────────────┘  └──────────────────────────────────┘ │
│  ┌─────────────────────┐  ┌──────────────────────────────────┐ │
│  │PackageSigningJob    │  │     PackageTrashUseCases         │ │
│  │     UseCases        │  │  (soft-delete, restore, hard)    │ │
│  │  (async worker)     │  │                                  │ │
│  └─────────────────────┘  └──────────────────────────────────┘ │
└──────────────────────────────┬──────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────┐
│                    Repository Layer                             │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │          PackageRepository (Interface/Abstract)          │  │
│  └──────────────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │        PrismaPackageRepository (Implementation)          │  │
│  └──────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────┐
│                   Infrastructure Layer                          │
│  - FileUploadPipeline    - StorageCleaner    - Hasher           │
│  - DocumentAccessGuard   - PackageCache                         │
└─────────────────────────────────────────────────────────────────┘
```

### 2.2 Dependency Injection

Semua use case menerima dependency melalui constructor injection:

```javascript
constructor({
  documentRepository,
  packageRepository,
  fileStorage,
  uploadPipeline = null,
  storageCleaner = null,
  accessGuard = null,
  hasher = null,
  uploadConcurrency = null,
})
```

Keuntungan:
- Testability tinggi (mudah mock dependencies)
- Loose coupling antar layer
- Default fallback disediakan untuk infrastructure components

---

## 3. Komponen Utama

### 3.1 PackageUseCases.js
**Tanggung Jawab:** Orkestrasi operasi CRUD dasar dan koordinasi antar use case spesifik.

**Method Penting:**
| Method | Deskripsi |
|--------|-----------|
| `createPackage()` | Membuat paket baru tanpa upload file |
| `getPackageById()` | Mengambil detail paket dengan access guard |
| `updatePackageMetadata()` | Update title/label paket |
| `deletePackage()` | Soft delete paket |

### 3.2 PackageUploadUseCases.js
**Tanggung Jawab:** Menangani semua skenario upload dokumen ke dalam paket.

**Method Penting:**
| Method | Deskripsi |
|--------|-----------|
| `createPackageMultiUpload()` | Upload multiple files sekaligus dengan strategi partial success |
| `getBatchPresignedUrls()` | Generate presigned URLs untuk direct upload ke B2 |
| `confirmPackageDirectUpload()` | Konfirmasi dan verifikasi file yang diupload via presigned URL |

**Fitur Unggulan:**
- **Concurrent Upload:** Menggunakan `allSettledWithConcurrency` dengan default 4 workers
- **Partial Success:** File yang valid tetap tersimpan, file gagal dilaporkan per-item
- **Deduplikasi:** Cek hash SHA-256 untuk mencegah file duplikat dalam satu paket
- **Memory Logging:** Tracking memory usage di setiap tahap upload
- **Cleanup Otomatis:** Jika semua file gagal atau DB error, file storage dibersihkan

### 3.3 PackageSigningUseCases.js
**Tanggung Jawab:** Alur penandatanganan sinkron untuk paket dokumen.

**Flow:**
1. Validasi akses user ke paket
2. Validasi signatures yang diberikan
3. Proses tanda tangan per dokumen
4. Finalisasi atomic di database
5. Cleanup jika terjadi kegagalan parsial

### 3.4 PackageSigningJobUseCases.js
**Tanggung Jawab:** Alur penandatanganan asinkron via background worker.

**Perbedaan dengan Sync:**
- Menggunakan job queue
- Mendukung retry mechanism
- Progress tracking per job
- Cocok untuk paket besar dengan banyak dokumen

**Method Penting:**
| Method | Deskripsi |
|--------|-----------|
| `createSigningJob()` | Enqueue job penandatanganan |
| `processSigningJob()` | Worker handler untuk proses tanda tangan |
| `getJobStatus()` | Cek status job oleh client |

### 3.5 PackageQueryUseCases.js
**Tanggung Jawab:** Operasi baca dengan caching.

**Fitur:**
- Integrasi dengan `PackageCache` untuk mengurangi beban DB
- Server-side pagination
- Filtering berdasarkan status
- Search by title

### 3.6 PackageTrashUseCases.js
**Tanggung Jawab:** Mengelola siklus hidup soft-delete.

**Method Penting:**
| Method | Deskripsi |
|--------|-----------|
| `moveToTrash()` | Soft delete paket |
| `restoreFromTrash()` | Restore paket + dokumen turunan |
| `listTrashedPackages()` | List paket di trash dengan pagination |
| `hardDelete()` | Permanent deletion (cron/admin only) |

### 3.7 PackageCache.js
**Tanggung Jawab:** Caching layer untuk optimasi query.

**Strategi:**
- Cache invalidation pada write operations
- TTL-based expiration
- Key generation berdasarkan userId + packageId

---

## 4. Repository Layer

### 4.1 PackageRepository (Interface)
Abstract class yang mendefinisikan kontrak 15 method wajib:

```javascript
class PackageRepository {
  async createPackageWithDocuments() { throw new Error("..."); }
  async finalizePackageItemDb() { throw new Error("..."); }
  async findPackageById() { throw new Error("..."); }
  async updatePackageStatus() { throw new Error("..."); }
  async updatePackageDocumentVersion() { throw new Error("..."); } // @deprecated
  async createPackageSignatures() { throw new Error("..."); }
  async findPackageSignatureById() { throw new Error("..."); }
  async deleteSignaturesByIds() { throw new Error("..."); }
  async findAllPackages() { throw new Error("..."); }
  async updateSignature() { throw new Error("..."); }
  async updatePackage() { throw new Error("..."); }
  async deletePackage() { throw new Error("..."); }
  async restorePackage() { throw new Error("..."); }
  async findDeletedPackageById() { throw new Error("..."); }
  async findDeletedPackages() { throw new Error("..."); }
  async hardDeletePackage() { throw new Error("..."); }
}
```

### 4.2 PrismaPackageRepository (Implementation)

**Optimasi Database yang Dilakukan:**

#### [QP-2] Batch Update PackageDocument
```javascript
// Sebelumnya: findFirst + update (2 round-trips per dokumen)
// Sekarang: updateMany (1 round-trip)
await this.prisma.packageDocument.updateMany({
  where: { packageId, docVersionId: oldVersionId },
  data: { docVersionId: newVersionId },
});
```

#### [QP-3] Two-Step Access Check
```javascript
// Step 1: Cek akses ringan (tanpa include berat)
const hasAccess = await this.prisma.signingPackage.findFirst({
  where: { id: packageId, userId },
  select: { id: true },
});

// Step 2: Fetch data lengkap (hanya jika akses valid)
return await this.prisma.signingPackage.findUnique({ ... });
```

#### [FASE-4] Row-Level Locking
```javascript
// Mencegah race condition concurrent finalization
async _lockDocument(tx, documentId) {
  await tx.$queryRaw`SELECT id FROM "public"."documents" WHERE id = ${documentId}::uuid FOR UPDATE`;
}
```

#### [BUG-01 FIX] Guaranteed Order Transaction
```javascript
// TIDAK memakai createManyAndReturn (urutan arbitrary)
// SELALU pakai $transaction([...]) untuk jaminan urutan
return await this.prisma.$transaction(
  sanitized.map((data) => this.prisma.packageSignature.create({ data }))
);
```

#### [BE-16] Selective Signature Fields
```javascript
// Hanya fetch field yang dibutuhkan, BUKAN signatureImageUrl base64
signatures: {
  select: {
    id: true, signerId: true, pageNumber: true,
    positionX: true, positionY: true, width: true, height: true,
    method: true, category: true, createdAt: true,
    // BUKAN: signatureImageUrl, accessCode, metadata, ipAddress, userAgent
  },
}
```

---

## 5. Alur Kerja (Workflows)

### 5.1 Multi-Upload Flow

```
Client                    PackageUploadUseCases              Storage/DB
  │                              │                              │
  │── POST /packages/upload ────▶│                              │
  │                              │── validatePackageUploadFiles │
  │                              │   (cek limit, dedup hash)    │
  │                              │                              │
  │                              │── allSettledWithConcurrency ─│
  │                              │   ┌─ processFile(file[0]) ──▶│── uploadPipeline
  │                              │   ├─ processFile(file[1]) ──▶│── uploadPipeline
  │                              │   ├─ processFile(file[2]) ──▶│── uploadPipeline
  │                              │   └─ processFile(file[3]) ──▶│── uploadPipeline
  │                              │                              │
  │                              │◀── results (uploaded/failed) │
  │                              │                              │
  │                              │── createPackageWithDocuments─▶│── INSERT signing_package
  │                              │                              │── INSERT package_documents
  │                              │                              │
  │◀── response {package, uploaded, failed, status} ────────────│
```

### 5.2 Direct Upload (Presigned URL) Flow

```
Client                    PackageUploadUseCases              Backblaze B2
  │                              │                              │
  │── GET /presigned-urls ───────▶│                              │
  │                              │── generate paths & urls      │
  │◀── { items: [{uploadUrl}] } ─│                              │
  │                              │                              │
  │── PUT file to uploadUrl ───────────────────────────────────▶│
  │                              │                              │
  │── POST /confirm-upload ─────▶│                              │
  │                              │── checkFileExists (HeadObj)─▶│
  │                              │◀── exists, contentLength ────│
  │                              │── createWithFirstVersion ───▶│ DB
  │                              │── createPackageWithDocs ────▶│ DB
  │◀── response ─────────────────│                              │
```

### 5.3 Signing Flow (Sync)

```
Client              PackageSigningUseCases           PrismaPackageRepository
  │                        │                              │
  │── POST /sign ─────────▶│                              │
  │                        │── verifyAccess               │
  │                        │── validateSignatures          │
  │                        │── processSigning per doc      │
  │                        │                              │
  │                        │── finalizePackageItemDb ────▶│── BEGIN TX
  │                        │                              │── SELECT FOR UPDATE
  │                        │                              │── CREATE version
  │                        │                              │── UPDATE pkg_doc
  │                        │                              │── UPDATE document
  │                        │                              │── COMMIT TX
  │                        │◀── {newVersionId} ───────────│
  │                        │                              │
  │                        │── createPackageSignatures ──▶│── $transaction([...])
  │                        │                              │
  │◀── signed package ─────│                              │
```

---

## 6. Keamanan

### 6.1 Access Control
- **DocumentAccessGuard**: Verifikasi kepemilikan sebelum operasi apapun
- **Two-step query**: Cek akses terpisah dari fetch data (mencegah timing attack)
- **Path validation**: Presigned URL hanya untuk path `documents/{userId}/`

### 6.2 Input Validation
- Limit maksimal dokumen per paket: `DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS`
- Limit ukuran file: `DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE`
- Hanya PDF yang diperbolehkan untuk direct upload
- Deduplikasi berbasis SHA-256

### 6.3 Signature Security
- Normalisasi method signature (`signature` → `canvas`)
- Validasi method terhadap `SIGNATURE_VALID_METHODS_LIST`
- Auto-set `signedAt` berdasarkan status
- Consent timestamp parsing dan validasi

### 6.4 Race Condition Prevention
- Row-level locking (`SELECT ... FOR UPDATE`) saat finalisasi
- Atomic transaction untuk multi-step DB operations
- Conflict detection dengan count assertion

---

## 7. Error Handling

### 7.1 Strategi Partial Success

```javascript
if (uploaded.length === 0) {
  await this._cleanupUploadedPackageFiles(uploadedPaths);
  throw CommonError.BadRequest("Semua file gagal divalidasi.", { errors: failed });
}

// Jika sebagian berhasil:
return {
  package: pkg,
  uploaded,
  failed,
  status: "partial_success",
  summary: { total, success, failed }
};
```

### 7.2 Cleanup Cascade

Jika pembuatan paket gagal setelah file terunggah:
1. `_cleanupPackageUploadDocuments()` - Hapus record dokumen orphan
2. `_cleanupUploadedPackageFiles()` - Hapus file dari storage

### 7.3 Error Types

| Error Code | Kapan Digunakan |
|------------|-----------------|
| `BadRequest` | Validasi gagal (file kosong, duplikat, terlalu banyak) |
| `NotFound` | Paket/dokumen tidak ditemukan atau bukan milik user |
| `Conflict` | Race condition terdeteksi, version mismatch |
| `DatabaseError` | Query Prisma gagal (bukan CommonError lain) |
| `VALIDATION_ERROR` | File gagal validasi di upload pipeline |
| `FILE_NOT_FOUND` | File belum terunggah saat konfirmasi direct upload |
| `FILE_TOO_LARGE` | Ukuran melebihi batas |
| `FORBIDDEN_PATH` | Path tidak valid atau di luar hak akses |

---

## 8. Performa

### 8.1 Optimasi yang Sudah Diimplementasi

| Optimasi | Dampak |
|----------|--------|
| Concurrent upload (default 4 workers) | Throughput upload ↑ 4x |
| `updateMany` vs `findFirst+update` | Round-trips DB ↓ 50% |
| Two-step access check | Query time ↓ signifikan |
| Selective field selection | Response size ↓ ratusan KB |
| Row-level locking | Mencegah duplicate version error |
| Server-side pagination | Memory usage stabil |

### 8.2 Memory Monitoring

Setiap tahap kritis memiliki memory logging:
```javascript
logMemoryUsage("package.upload.start", { userId, fileCount, totalUploadBytes });
logMemoryUsage("package.upload.file.start", { userId, fileName, fileBytes });
logMemoryUsage("package.upload.end", { ... }, uploadStartMemory);
```

### 8.3 Concurrency Configuration

```javascript
const DEFAULT_UPLOAD_CONCURRENCY = 4;
const resolveUploadConcurrency = (value = process.env.UPLOAD_CONCURRENCY) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_UPLOAD_CONCURRENCY;
  return parsed;
};
```

---

## 9. Database Schema (Inferred)

```
┌─────────────────────┐       ┌─────────────────────┐
│   signing_packages  │       │   package_documents  │
├─────────────────────┤       ├─────────────────────┤
│ id (PK, UUID)       │──┐    │ id (PK)             │
│ user_id (FK)        │  └───▶│ package_id (FK)     │
│ title               │       │ doc_version_id (FK) │
│ label               │       │ order               │
│ status              │       └─────────────────────┘
│ deleted_at          │                │
│ created_at          │                ▼
│ updated_at          │       ┌─────────────────────┐
└─────────────────────┘       │  document_versions  │
                              ├─────────────────────┤
                              │ id (PK)             │
                              │ document_id (FK)    │
                              │ version_number      │
                              │ url                 │
                              │ hash                │
                              │ signed_file_hash    │
                              │ audit_trail_url     │
                              └─────────────────────┘
                                       │
                                       ▼
                              ┌─────────────────────┐
                              │     documents        │
                              ├─────────────────────┤
                              │ id (PK)             │
                              │ current_version_id  │
                              │ status              │
                              │ signed_file_url     │
                              │ deleted_at          │
                              └─────────────────────┘

┌─────────────────────┐
│ package_signatures  │
├─────────────────────┤
│ id (PK)             │
│ signer_id (FK)      │
│ package_document_id │
│ page_number         │
│ position_x, y       │
│ width, height       │
│ method              │
│ category            │
│ status              │
│ access_code         │
│ consent_timestamp   │
│ signed_at           │
│ retry_count         │
│ locked_until        │
└─────────────────────┘
```

---

## 10. Catatan Pengembangan

### 10.1 Deprecations
- `updatePackageDocumentVersion()` → digantikan `finalizePackageItemDb()` yang atomic

### 10.2 Known Trade-offs
- `createPackageSignatures` menggunakan N individual INSERT dalam 1 transaksi (bukan bulk). Untuk ≤15 signatures, dampak negligible dibanding risiko data integrity.

### 10.3 Raw SQL Usage
Beberapa operasi menggunakan raw query untuk bypass Prisma middleware:
- `_lockDocument()` - `SELECT ... FOR UPDATE`
- `restorePackage()` - `UPDATE ... SET deleted_at = NULL`
- `hardDeletePackage()` - `DELETE FROM`

Alasan: Prisma soft-delete middleware mengintercept operasi standar.

---

## 11. Rekomendasi Perbaikan

1. **Unit Testing**: Pastikan semua use case memiliki test coverage ≥80%
2. **Rate Limiting**: Tambahkan rate limiting di endpoint upload/sign
3. **Metrics**: Export metrics ke Prometheus/Grafana untuk monitoring production
4. **Bulk Hard Delete**: Implementasi batch hard-delete untuk cron cleanup
5. **Event System**: Pertimbangkan event-driven architecture untuk post-signing actions (email notification, webhook)

---

## 12. Daftar File yang Dianalisis

| File | Lines | Lokasi |
|------|-------|--------|
| PackageUseCases.js | ~350 | `src/application/packages/` |
| PackageUploadUseCases.js | 460 | `src/application/packages/` |
| PackageQueryUseCases.js | ~200 | `src/application/packages/` |
| PackageSigningUseCases.js | ~400 | `src/application/packages/` |
| PackageSigningJobUseCases.js | ~500 | `src/application/packages/` |
| PackageTrashUseCases.js | ~150 | `src/application/packages/` |
| packageController.js | ~300 | `src/interfaces/http/controllers/` |
| packageRoutes.js | ~80 | `src/interfaces/http/routes/` |
| PackageCache.js | ~100 | `src/infrastructure/cache/` |
| PrismaPackageRepository.js | 709 | `src/repository/prisma/` |
| PackageRepository.js | 225 | `src/repository/interface/` |

---

## 13. Analisis File Pendukung (Infrastructure / Domain / Utility)

Selain layer Routes → Controller → UseCase → Repository, terdapat file-file pendukung kritis yang dianalisis berdasarkan `package-feature-files.csv`:

### 13.1 DocumentAccessGuard.js (Shared-Domain)
**Lokasi:** `src/domain/DocumentAccessGuard.js` (71 lines)

**Tanggung Jawab:** Access control guard untuk verifikasi hak akses user terhadap dokumen.

**Level Akses yang Diperiksa:**
| Prioritas | Role | Kondisi |
|-----------|------|---------|
| 1 | Owner | `document.userId === userId` |
| 2 | Group Signer | Ada di `signerRequests`, status bukan REJECTED/CANCELLED |
| 3 | Personal Signer | Ada di `versions[].signaturesPersonal[]` atau `currentVersion` |
| 4 | Package Signer | Ada di `currentVersion.packages[].signatures[]` sebagai signer |
| 5 | Group Admin | `groupId` ada + role ADMIN via `groupMemberRepository` |

**Catatan Keamanan Penting:**
- **[BUG-35 FIX]**: Sebelumnya ada celah BOLA/IDOR pada package signer check. Kondisi lama `(pkgDoc.signatures && pkgDoc.signatures.length > 0)` membolehkan SIAPAPUN mengakses dokumen paket asalkan sudah ada minimal 1 signature. Perbaikan: cek eksplisit `sig.signerId === userId`.
- Method `verifyOwnership()` terpisah untuk operasi yang hanya boleh dilakukan owner.

### 13.2 FileUploadPipeline.js (Shared-Infra)
**Lokasi:** `src/infrastructure/upload/FileUploadPipeline.js` (107 lines)

**Tanggung Jawab:** Pipeline validasi dan upload file PDF dengan caching mechanism.

**Flow Validasi:**
```
Input File → Check mimetype (PDF only) → Check size → SHA-256 Hash
    → Cache hit? → Skip parsing
    → Cache miss? → isPdfEncrypted() → isPdfImageOnly() → Cache hash as 'valid'
    → Upload to storage → Return {hash, filePath}
```

**Optimasi [BE-6]:**
- PDF validation cache menggunakan Redis dengan key pattern `pdf:validated:{hash}`
- TTL: 24 jam
- Menghemat ~150-300ms per re-upload dokumen yang sama (pdf-lib + pdfjs parsing)
- Hanya cache hasil 'valid', TIDAK cache 'invalid' (menghindari false positive stuck)
- Hashing SHA-256 ringan (~10-30ms untuk 1-10MB) dihitung dulu sebagai cache key

**Validasi yang Dilakukan:**
| Validasi | Implementation | Error |
|----------|----------------|-------|
| File kosong/null | `!file.buffer \|\| file.size === 0` | BadRequest |
| Bukan PDF | `mimetype !== "application/pdf"` | BadRequest |
| Terenkripsi | `isPdfEncrypted(buffer)` | EncryptedFileNotAllowed |
| Image-only/scan | `isPdfImageOnly(buffer)` | BadRequest |
| Ukuran berlebih | `file.size > maxFileSize` | BadRequest |

### 13.3 StorageCleaner.js (Shared-Infra)
**Lokasi:** `src/infrastructure/storage/StorageCleaner.js` (14 lines)

**Tanggung Jawab:** Wrapper safe-delete untuk cleanup file storage tanpa mengganggu flow utama.

**Karakteristik:**
- Single method: `safeDelete(filePath)`
- Menelan error (hanya `console.warn`) agar kegagalan cleanup tidak throw exception
- Digunakan saat rollback partial success atau hard delete
- Null-safe: langsung return jika `filePath` falsy

### 13.4 Hasher.js (Shared-Infra)
**Lokasi:** `src/infrastructure/hashing/Hasher.js` (7 lines)

**Tanggung Jawab:** Cryptographic hashing utility menggunakan Node.js native crypto.

**Implementasi:**
```javascript
sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}
```

**Penggunaan:**
- Deduplikasi file (cek hash sebelum upload)
- Cache key untuk PDF validation pipeline
- Integrity verification untuk signed documents

### 13.5 asyncLimiter.js (Utility)
**Lokasi:** `src/utils/asyncLimiter.js` (26 lines)

**Tanggung Jawab:** Concurrency control untuk membatasi jumlah task berjalan bersamaan.

**Mekanisme:**
- Factory function `createAsyncLimiter(concurrency = 1)`
- Menggunakan queue-based approach dengan `activeCount` tracker
- Setiap task di-wrap dalam Promise
- `runNext()` dipanggil recursive setelah task selesai (via `.finally()`)
- Safe concurrency: `Math.max(1, Number(concurrency) || 1)` mencegah nilai invalid

**Penggunaan di Package Feature:**
- `allSettledWithConcurrency` untuk concurrent upload (default 4 workers)
- Mencegah memory spike saat upload banyak file sekaligus
- Memastikan Backblaze B2 / network tidak overwhelmed

---

*Laporan dihasilkan pada: 2026-09-18*
*Diperbarui pada: 2026-09-18 (analisis file pendukung infrastruktur)*
*Proyek: Backend-DigiSign (WeSign)*
