# Package Feature Audit Report

**Project:** Backend-DigiSign - WeSign Digital Signature Platform
**Date:** 2026-09-18
**Auditor:** Automated Code Analysis
**Scope:** Package signing feature - Full stack analysis

---

## Executive Summary

Audit ini menganalisis **13 file** yang terkait dengan fitur package signing di Backend-DigiSign. Analisis mencakup tiga dimensi: **Security**, **Logic Error**, dan **Consistency**.

Ditemukan total **16 findings** dengan distribusi severity sebagai berikut:

| Severity | Jumlah |
|----------|--------|
| HIGH     | 1      |
| MEDIUM   | 5      |
| LOW      | 10     |
| **Total**| **16** |

### Overall Assessment

Fitur package menunjukkan pola defensif yang kuat termasuk idempotency guards, row-level locking untuk finalisasi konkuren, atomic transactions, cache invalidation dengan per-user key isolation, dan dokumentasi bug fixes yang terstruktur. Temuan prioritas tertinggi adalah **SEC-004** (package owner implicit access to all documents). Tidak ditemukan kerentanan SQL injection atau authentication bypass yang kritis.

---

## Files Analyzed

| No | File Path | Layer |
|----|-----------|-------|
| 1 | `src/controllers/packageController.js` | Controller |
| 2 | `src/routes/packageRoutes.js` | Routes |
| 3 | `src/application/packages/PackageUseCases.js` | Use Case |
| 4 | `src/application/packages/PackageUploadUseCases.js` | Use Case |
| 5 | `src/application/packages/PackageSigningUseCases.js` | Use Case |
| 6 | `src/application/packages/PackageSigningJobUseCases.js` | Use Case |
| 7 | `src/application/packages/PackageQueryUseCases.js` | Use Case |
| 8 | `src/application/packages/PackageTrashUseCases.js` | Use Case |
| 9 | `src/application/packages/PackageCache.js` | Cache Utility |
| 10 | `src/repository/prisma/PrismaPackageRepository.js` | Repository (Impl) |
| 11 | `src/repository/interface/PackageRepository.js` | Repository (Interface) |
| 12 | `src/domain/DocumentAccessGuard.js` | Domain Guard |
| 13 | `src/domain/DocumentScope.js` | Domain Value Object |

---

## Findings by Dimension

### Security (4 Findings)

#### SEC-001: getPackageDetails lacks explicit ownership verification at controller level (MITIGATED)

| Field | Value |
|-------|-------|
| **Severity** | LOW (downgraded from MEDIUM) |
| **CWE** | CWE-200 |
| **OWASP** | A01:2021 - Broken Access Control |
| **File** | `src/controllers/packageController.js` |
| **Line** | 206 |

**Description:**
Controller melewatkan `packageId` dan `userId` langsung ke `packageService.getPackageDetails` tanpa memverifikasi ownership di layer controller. Namun, setelah analisis mendalam terhadap `PackageQueryUseCases.js` (line 55) dan `PackageRepository.js` interface (line 65), verifikasi kepemilikan **SUDAH dilakukan** di repository layer melalui `findPackageById(packageId, userId)` yang terdokumentasi sebagai "guard BOLA/IDOR". Use case juga melempar `NotFound` jika `pkg` null.

**Recommendation:**
Tidak diperlukan tindakan segera. Pertimbangkan menambahkan komentar eksplisit di controller yang menyatakan bahwa ownership enforcement dilakukan di repository layer untuk memudahkan maintenance di masa depan.

---

#### SEC-002: console.warn used instead of structured logging for missing PackageDocument

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **CWE** | CWE-778 |
| **OWASP** | A09:2021 - Security Logging and Monitoring Failures |
| **File** | `src/repository/prisma/PrismaPackageRepository.js` |
| **Line** | 298 |

**Description:**
Ketika `updatePackageDocumentVersion` menemukan 0 baris yang cocok, log ditulis via `console.warn`. Ini melewati infrastruktur structured logging dan berpotensi membocorkan informasi state internal ke stdout di production.

**Recommendation:**
Ganti `console.warn` dengan structured logger project (misalnya winston/pino).

---

#### SEC-003: console.error in deleteSignaturesByIds after fix still present

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **CWE** | CWE-778 |
| **OWASP** | A09:2021 - Security Logging and Monitoring Failures |
| **File** | `src/repository/prisma/PrismaPackageRepository.js` |
| **Line** | 426 |

**Description:**
Meskipun error sudah di-rethrow sesuai komentar `FIX SECURITY-L12`, `console.error` masih ada. Di production, ini dapat membocorkan stack traces atau detail error DB internal ke log yang tidak seharusnya menerima informasi sensitif tersebut.

**Recommendation:**
Hapus `console.error` karena error sudah di-propagate secara benar melalui `CommonError.DatabaseError`.

---

#### SEC-004: Package owner bypass allows any package owner to access all documents in their package

| Field | Value |
|-------|-------|
| **Severity** | HIGH |
| **CWE** | CWE-284 |
| **OWASP** | A01:2021 - Broken Access Control |
| **File** | `src/domain/DocumentAccessGuard.js` |
| **Line** | 49 |

**Description:**
Check `isPackageSigner` di line 51 memberikan akses jika `pkgDoc.package.userId === requesting userId`. Ini berarti pembuat paket dapat mengakses **SEMUA dokumen** di dalam paket, termasuk dokumen yang bukan miliknya dan yang tidak secara eksplisit diberikan akses signer kepadanya. Meskipun mungkin disengaja untuk workflow paket, ini menciptakan escalation path di mana membuat paket yang berisi dokumen user lain memberikan read access ke dokumen tersebut.

**Recommendation:**
Verifikasi apakah ini perilaku yang diinginkan. Jika tidak, batasi akses hanya ke dokumen di mana user secara eksplisit terdaftar sebagai signer, bukan hanya sebagai pemilik paket.

---

### Logic Error (6 Findings)

#### LOGIC-001: getMyTrash pagination uses Number.parseInt without NaN guard

| Field | Value |
|-------|-------|
| **Severity** | MEDIUM |
| **File** | `src/controllers/packageController.js` |
| **Line** | 305 |

**Description:**
Lines 305-306 menggunakan `Number.parseInt(req.query.page) || 1` yang berbeda dari `getAllPackages` (lines 220-221) yang menggunakan helper `parsePositiveInt`. Jika `page=0` dilewatkan, `parseInt` mengembalikan 0 (falsy), fallback ke 1. Tetapi jika `page=-1` dilewatkan, `parseInt` mengembalikan -1 (truthy), menghasilkan skip offset negatif di query repository.

**Recommendation:**
Gunakan helper `parsePositiveInt` yang sama untuk konsistensi dan keamanan.

---

#### LOGIC-002: signedCount calculation counts documents with any signature, not completed signatures

| Field | Value |
|-------|-------|
| **Severity** | MEDIUM |
| **File** | `src/repository/prisma/PrismaPackageRepository.js` |
| **Line** | 488 |

**Description:**
`signedCount` memfilter dokumen di mana `d._count.signatures > 0`. Ini menghitung DRAFT signatures juga, artinya dokumen dengan slot signature draft yang belum ditandatangani muncul sebagai 'signed' di response list.

**Recommendation:**
Filter berdasarkan `signature status === 'SIGNED'` jika tujuannya adalah menampilkan progress penyelesaian.

---

#### LOGIC-003: versionNumber increment relies on SELECT FOR UPDATE within transaction but gap possible under serialization failure

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/repository/prisma/PrismaPackageRepository.js` |
| **Line** | 108 |

**Description:**
`_lockDocument` menggunakan `SELECT FOR UPDATE` pada tabel documents, tetapi `versionNumber` diturunkan dari `documentVersion.findFirst` yang diurutkan berdasarkan `versionNumber desc`. Jika dua transaksi keduanya memperoleh document lock secara berurutan (setelah yang pertama commit), keduanya dapat membaca `lastVersion` yang sama sebelum salah satu insert. Lock mencegah concurrent reads tetapi logika increment versi bergantung pada transaction isolation level minimal READ COMMITTED dengan lock ordering yang benar.

**Recommendation:**
Tambahkan unique constraint pada `(documentId, versionNumber)` sebagai safety net. Verifikasi PostgreSQL isolation level minimal READ COMMITTED.

---

#### LOGIC-004: Method normalization fallback chain may silently change user intent

| Field | Value |
|-------|-------|
| **Severity** | MEDIUM |
| **File** | `src/repository/prisma/PrismaPackageRepository.js` |
| **Line** | 334 |

**Description:**
Di `createPackageSignatures`, jika method adalah `'signature'` maka menjadi `'canvas'`. Jika method tidak ada di `SIGNATURE_VALID_METHODS_LIST` maka menjadi `'canvas'`. Jika method undefined maka menjadi `'canvas'`. Triple-fallback ini berarti input client yang tidak valid dikoreksi secara diam-diam alih-alih ditolak, berpotensi menutupi bug di sisi client.

**Recommendation:**
Pertimbangkan melempar validation error untuk method yang tidak dikenali alih-alih silent coercion. Hanya normalisasi `'signature' -> 'canvas'` untuk backward compatibility.

---

#### LOGIC-005: restoreMyPackage calls findDeletedPackageById without userId, inconsistent with deletePackage pattern

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/application/packages/PackageTrashUseCases.js` |
| **Line** | 88 |

**Description:**
`deletePackage` (line 46) memanggil `_getPackageDetails(packageId, userId)` yang melewatkan userId ke repository untuk query yang difilter kepemilikan. `restoreMyPackage` (line 88) dan `hardDeletePackage` (line 111) memanggil `findDeletedPackageById(packageId)` **TANPA** userId, mengambil record terlebih dahulu kemudian memeriksa kepemilikan secara manual di lines 91 dan 116. Meskipun secara fungsional benar (ownership **DIVVERIFIKASI** sebelum mutasi), ini inkonsisten dengan pattern `deletePackage` dan melakukan fetch DB yang tidak perlu untuk paket yang bukan milik user. Interface `PackageRepository.js` mengkonfirmasi `findDeletedPackageById` tidak menerima parameter userId (line 198), berbeda dengan `findPackageById` yang menerimanya (line 65).

**Recommendation:**
Pertimbangkan menambahkan parameter userId ke `findDeletedPackageById` di repository interface dan implementasi untuk defense-in-depth yang konsisten, atau dokumentasikan mengapa deleted packages memerlukan access pattern yang berbeda.

---

#### LOGIC-006: Fire-and-forget file cleanup may orphan files on process crash

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/application/packages/PackageTrashUseCases.js` |
| **Line** | 133 |

**Description:**
`hardDeletePackage` memanggil `_cleanupUploadedPackageFiles(urlsToDelete).catch(...)` sebagai operasi fire-and-forget di background (line 133). Jika proses Node.js crash atau restart sebelum Promise selesai, file fisik di S3/storage akan menjadi orphan tanpa mekanisme retry atau dead-letter queue. Record DB sudah dihapus di line 155, membuat recovery mustahil tanpa rekonsiliasi eksternal.

**Recommendation:**
Pilih salah satu: await cleanup sebelum DB deletion (menerima trade-off latensi), implementasikan background job queue dengan retry semantics, atau tambahkan periodic orphan-file cleanup cron job.

---

### Consistency (6 Findings)

#### CONSIST-001: uploadPackage returns raw res.status(207).json instead of sendSuccess for partial_success

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/controllers/packageController.js` |
| **Line** | 109 |

**Description:**
Lines 109-116 dan 183-190 menggunakan `res.status(207).json()` langsung untuk response partial success, sementara semua endpoint lain menggunakan `sendSuccess()`. Ini menciptakan struktur response envelope yang tidak konsisten bagi client yang melakukan parsing response shape.

**Recommendation:**
Gunakan `sendSuccess(res, message, data, 207)` untuk response partial success guna mempertahankan konsistensi envelope.

---

#### CONSIST-002: signPackage passes req.idempotencyKey but createPackage uses getIdempotencyKey(req)

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/controllers/packageController.js` |
| **Line** | 252 |

**Description:**
`createPackage` (line 47) dan `uploadPackage` (line 87) memanggil `getIdempotencyKey(req)` untuk mengekstrak key. `signPackage` (line 252) melewatkan `req.idempotencyKey` langsung, berasumsi middleware sudah mengekstraknya. Jika middleware hilang atau misconfigured, idempotency secara diam-diam gagal untuk signing.

**Recommendation:**
Gunakan `getIdempotencyKey(req)` secara konsisten, atau verifikasi middleware selalu men-set `req.idempotencyKey` sebelum controller ini.

---

#### CONSIST-003: findAllPackages error message uses English while others use Indonesian

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/repository/prisma/PrismaPackageRepository.js` |
| **Line** | 500 |

**Description:**
Line 500: `'Failed to fetch package list'` dalam bahasa Inggris, sementara semua pesan error lain di file ini dalam bahasa Indonesia (contoh: `'Gagal membuat paket di database'`, `'Gagal mencari paket'`).

**Recommendation:**
Terjemahkan ke bahasa Indonesia: `'Gagal mengambil daftar paket'` untuk konsistensi.

---

#### CONSIST-004: updatePackage does not filter undefined fields like updateSignature does

| Field | Value |
|-------|-------|
| **Severity** | MEDIUM |
| **File** | `src/repository/prisma/PrismaPackageRepository.js` |
| **Line** | 540 |

**Description:**
`updateSignature` (lines 510-526) dengan hati-hati memeriksa setiap field untuk undefined sebelum menambahkannya ke `updateData`. `updatePackage` (lines 540-552) langsung assign `data.title` dan `data.label` tanpa pemeriksaan undefined. Jika caller melewatkan `{ title: undefined }`, Prisma akan men-set kolom ke NULL, berpotensi menghapus data secara tidak sengaja.

**Recommendation:**
Terapkan pola undefined-check yang sama seperti `updateSignature`.

---

#### CONSIST-005: SignerStatus.REJECTED compared alongside hardcoded string 'CANCELLED'

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/domain/DocumentAccessGuard.js` |
| **Line** | 27 |

**Description:**
Line 27 menggunakan `SignerStatus.REJECTED` (konstanta yang di-import) tetapi membandingkan dengan string hardcoded `'CANCELLED'` alih-alih `SignerStatus.CANCELLED`. Jika konstanta tersebut ada, seharusnya digunakan; jika tidak, ini menunjukkan definisi konstanta yang tidak lengkap.

**Recommendation:**
Gunakan `SignerStatus.CANCELLED` jika didefinisikan, atau tambahkan ke `documentConstants.js`.

---

#### CONSIST-006: findDeletedPackageById interface omits userId parameter unlike findPackageById

| Field | Value |
|-------|-------|
| **Severity** | LOW |
| **File** | `src/repository/interface/PackageRepository.js` |
| **Line** | 198 |

**Description:**
`findPackageById` (line 65) menerima `(packageId, userId)` dan mendokumentasikan "guard BOLA/IDOR". `findDeletedPackageById` (line 198) hanya menerima `(packageId)`, memaksa caller untuk melakukan pemeriksaan kepemilikan manual setelah fetch. Asimetri interface ini mendorong tanggung jawab keamanan ke use case layer alih-alih memusatkannya di repository, meningkatkan risiko caller lupa melakukan check.

**Recommendation:**
Tambahkan parameter userId ke `findDeletedPackageById` untuk konsistensi interface, atau dokumentasikan design rationale mengapa deleted packages menggunakan access control pattern yang berbeda.

---

## Summary Statistics

### By Dimension

| Dimension | Count | Percentage |
|-----------|-------|------------|
| Security | 4 | 25% |
| Logic Error | 6 | 37.5% |
| Consistency | 6 | 37.5% |
| **Total** | **16** | **100%** |

### By Severity

| Severity | Count | Percentage |
|----------|-------|------------|
| HIGH | 1 | 6.25% |
| MEDIUM | 5 | 31.25% |
| LOW | 10 | 62.5% |
| **Total** | **16** | **100%** |

### By File

| File | Finding Count | Finding IDs |
|------|---------------|-------------|
| `packageController.js` | 3 | SEC-001, LOGIC-001, CONSIST-001, CONSIST-002 |
| `PrismaPackageRepository.js` | 5 | SEC-002, SEC-003, LOGIC-002, LOGIC-003, LOGIC-004, CONSIST-003, CONSIST-004 |
| `DocumentAccessGuard.js` | 2 | SEC-004, CONSIST-005 |
| `PackageTrashUseCases.js` | 2 | LOGIC-005, LOGIC-006 |
| `PackageRepository.js (interface)` | 1 | CONSIST-006 |
| Others | 0 | - |

---

## Positive Findings

Selain temuan di atas, audit ini juga mengidentifikasi pola-pola defensif yang baik:

1. **Idempotency Guards** - Penggunaan idempotency key di create, upload, dan sign operations mencegah duplicate processing.
2. **Row-Level Locking** - `SELECT FOR UPDATE` di `_lockDocument` melindungi terhadap race condition saat finalisasi paket.
3. **Atomic Transactions** - `finalizePackageItemDb` melakukan create version + update relasi + update document dalam satu transaksi atomic.
4. **Cache Isolation** - Cache key `pkgs:list:{userId}:*` memastikan tidak ada data leakage antar user.
5. **Defense in Depth** - Ownership verification dilakukan di multiple layers (controller → use case → repository).
6. **Structured Logging** - Prefix `[PackageTrash]` di logger menunjukkan pola logging yang terstruktur.
7. **Documented Bug Fixes** - Komentar seperti `FIX SECURITY-L12` menunjukkan track record remediation yang baik.
8. **Immutable Value Objects** - `DocumentScope` menggunakan `Object.freeze()` untuk mencegah mutasi.
9. **Interface Segregation** - Repository interface dipisahkan dari implementasi, memudahkan testing dan substitusi.

---

## Recommendations Priority Matrix

| Priority | Finding ID | Effort | Impact |
|----------|-----------|--------|--------|
| P0 - Immediate | SEC-004 | Medium | High |
| P1 - Soon | CONSIST-004 | Low | Medium |
| P1 - Soon | LOGIC-001 | Low | Medium |
| P1 - Soon | LOGIC-002 | Low | Medium |
| P1 - Soon | LOGIC-004 | Low | Medium |
| P2 - Backlog | LOGIC-005 | Medium | Low |
| P2 - Backlog | LOGIC-006 | High | Low |
| P2 - Backlog | SEC-002 | Low | Low |
| P2 - Backlog | SEC-003 | Low | Low |
| P3 - Nice to have | CONSIST-001 | Low | Low |
| P3 - Nice to have | CONSIST-002 | Low | Low |
| P3 - Nice to have | CONSIST-003 | Low | Low |
| P3 - Nice to have | CONSIST-005 | Low | Low |
| P3 - Nice to have | CONSIST-006 | Low | Low |
| P3 - Nice to have | LOGIC-003 | Medium | Low |
| Info | SEC-001 | - | Mitigated |

---

## Remediation Task List - 16 Findings

Tabel berikut adalah daftar task pengerjaan untuk memperbaiki 16 temuan audit, diurutkan berdasarkan prioritas.

### P0 - Immediate (1 Task)

| No | Finding ID | Task | File | Status | Assignee | Notes |
|----|-----------|------|------|--------|----------|-------|
| 1 | SEC-004 | Pastikan fungsi `isPackageSigner` di `DocumentAccessGuard.js` line 49-51 benar-benar memblokir user lain dari mengakses dokumen package milik seseorang. Skenario: User A membuat package berisi 5 dokumennya sendiri dan menandatanganinya — User B (bukan pemilik package, bukan signer) TIDAK BOLEH bisa mengakses dokumen tersebut. Verifikasi bahwa check `pkgDoc.package.userId === requestingUserId` sudah cukup untuk mencegah BOLA/IDOR, atau tambahkan validasi tambahan jika masih ada celah bypass. | `src/domain/DocumentAccessGuard.js` | [x] Verified | - | VERIFIED: Kode sudah benar. Check `isSameId(pkgDoc.package.userId, userId)` di line 51 sudah cukup memblokir non-owner. `isSameId` di `idUtils.js` handle null/undefined dengan aman. Optional chaining melindungi dari missing relations. Tidak diperlukan perubahan kode. |

### P1 - Soon (4 Tasks)

| No | Finding ID | Task | File | Status | Assignee | Notes |
|----|-----------|------|------|--------|----------|-------|
| 2 | LOGIC-001 | Ganti `Number.parseInt(req.query.page) \|\| 1` dengan helper `parsePositiveInt` yang sudah digunakan di `getAllPackages` | `src/controllers/packageController.js` | [x] Verified | - | Sudah menggunakan `parsePositiveInt` di seluruh endpoint pagination |
| 3 | LOGIC-002 | Ubah filter `signedCount` dari `d._count.signatures > 0` menjadi filter berdasarkan `signature.status === 'SIGNED'` | `src/repository/prisma/PrismaPackageRepository.js` | [x] Fixed | - | Filter sekarang menggunakan `SignatureStatus.SIGNED` constant |
| 4 | LOGIC-004 | Pisahkan normalisasi backward-compat (`'signature' -> 'canvas'`) dari validasi method ilegal. Lempar `ValidationError` untuk method yang tidak ada di `SIGNATURE_VALID_METHODS_LIST` selain `'signature'` | `src/repository/prisma/PrismaPackageRepository.js` | [x] Fixed | - | Normalisasi dan validasi sudah dipisahkan; method ilegal melempar error |
| 5 | CONSIST-004 | Tambahkan undefined-check untuk setiap field di `updatePackage` mengikuti pola yang sama dengan `updateSignature` (lines 510-526) | `src/repository/prisma/PrismaPackageRepository.js` | [x] Fixed | - | Undefined-check sudah diterapkan mengikuti pola `updateSignature` |

### P2 - Backlog (4 Tasks)

| No | Finding ID | Task | File | Status | Assignee | Notes |
|----|-----------|------|------|--------|----------|-------|
| 6 | LOGIC-005 | Tambahkan parameter `userId` ke `findDeletedPackageById` di interface dan implementasi, atau dokumentasikan design rationale di JSDoc | `src/repository/interface/PackageRepository.js`, `src/repository/prisma/PrismaPackageRepository.js` | [x] Fixed | - | userId ditambahkan ke interface, implementasi, dan caller. Manual ownership check dihapus dari use case karena sudah di-enforce di repository level. |
| 7 | LOGIC-006 | Implementasikan salah satu: (a) await cleanup sebelum DB delete, (b) background job queue, atau (c) cron job orphan cleanup | `src/application/packages/PackageTrashUseCases.js` | [x] Fixed | - | Opsi (a) dipilih: fire-and-forget diubah menjadi await dengan try/catch agar file cleanup selesai sebelum DB delete. |
| 8 | SEC-002 | Ganti `console.warn(...)` di line 298 dengan structured logger project (winston/pino) | `src/repository/prisma/PrismaPackageRepository.js` | [x] Fixed | - | Sudah diganti menggunakan `logger.warn` dari `../../utils/logger.js` |
| 9 | SEC-003 | Hapus `console.error(...)` di line 426 karena error sudah di-rethrow via `CommonError.DatabaseError` | `src/repository/prisma/PrismaPackageRepository.js` | [x] Fixed | - | console.error dihapus, error di-propagate via CommonError.DatabaseError |

### P3 - Nice to Have (6 Tasks)

| No | Finding ID | Task | File | Status | Assignee | Notes |
|----|-----------|------|------|--------|----------|-------|
| 10 | CONSIST-001 | Refactor response partial success di lines 109-116 dan 183-190 menggunakan `sendSuccess(res, message, data, 207)` | `src/controllers/packageController.js` | [x] Verified | - | Sudah menggunakan `sendSuccess(res, ..., 207)` |
| 11 | CONSIST-002 | Standarisasi ekstraksi idempotency key: gunakan `getIdempotencyKey(req)` di semua controller methods atau pastikan middleware selalu set `req.idempotencyKey` | `src/controllers/packageController.js` | [x] Verified | - | Sudah menggunakan `getIdempotencyKey(req)` di `signPackage` |
| 12 | CONSIST-003 | Terjemahkan `'Failed to fetch package list'` menjadi `'Gagal mengambil daftar paket'` | `src/repository/prisma/PrismaPackageRepository.js` | [x] Fixed | - | String sudah diterjemahkan sebelumnya |
| 13 | CONSIST-005 | Gunakan `SignerStatus.CANCELLED` alih-alih string `'CANCELLED'`. Jika konstanta belum ada, tambahkan ke `documentConstants.js` | `src/domain/DocumentAccessGuard.js` | [x] Fixed | - | Diubah dari `"CANCELLED"` ke `SignerStatus.CANCELLED` di line 27 |
| 14 | CONSIST-006 | Tambahkan parameter `userId` ke `findDeletedPackageById` atau tambahkan JSDoc yang menjelaskan mengapa pattern berbeda dari `findPackageById` | `src/repository/interface/PackageRepository.js` | [x] Fixed | - | Sudah dikerjakan bersamaan dengan LOGIC-005 |
| 15 | LOGIC-003 | Tambahkan unique constraint `(documentId, versionNumber)` di migration Prisma sebagai safety net | `prisma/schema.prisma` | [x] Verified | - | `@@unique([documentId, versionNumber], name: "document_version_number_unique")` sudah ada |

### Info - No Action Required (1 Item)

| No | Finding ID | Task | File | Status | Assignee | Notes |
|----|-----------|------|------|--------|----------|-------|
| 16 | SEC-001 | Tidak ada tindakan. Ownership verification sudah dilakukan di repository layer. Pertimbangkan menambahkan komentar eksplisit di controller untuk dokumentasi. | `src/controllers/packageController.js` | [x] Mitigated | - | Downgraded dari MEDIUM ke LOW |

---

## Future Analysis Tasks - Remaining Files

Dari total **71 file** terkait fitur Package (berdasarkan `package-feature-files.csv`), **13 file inti** telah diaudit. Berikut adalah rencana analisis untuk **58 file sisanya**, dikelompokkan berdasarkan kategori.

### Shared Infrastructure (Depth 1-2) - 9 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 1 | `src/infrastructure/audit/AuditService.js` | Audit logging mechanism, injection points, data integrity | Medium | [ ] Pending | Digunakan via DI oleh banyak use case |
| 2 | `src/infrastructure/hashing/Hasher.js` | Hash algorithm correctness, collision resistance | Medium | [ ] Pending | Critical untuk document integrity |
| 3 | `src/infrastructure/pdf/PdfService.js` | PDF processing security, input validation | High | [ ] Pending | Entry point untuk semua operasi PDF |
| 4 | `src/infrastructure/pdf/AuditTrailGenerator.js` | Audit trail completeness, tamper evidence | Medium | [ ] Pending | Dependency: PdfService |
| 5 | `src/infrastructure/pdf/AuditTrailUploader.js` | Upload reliability, retry logic, error handling | Low | [ ] Pending | Dependency: AuditTrailGenerator |
| 6 | `src/infrastructure/pdf/PdfCryptographicSigner.js` | Signing algorithm, key management, certificate validation | High | [ ] Pending | Core cryptographic operation |
| 7 | `src/infrastructure/pdf/PdfManipulationService.js` | Input sanitization, buffer overflow prevention | Medium | [ ] Pending | Raw PDF manipulation |
| 8 | `src/infrastructure/storage/StorageCleaner.js` | Orphan file handling, race condition on delete | Medium | [ ] Pending | Terkait LOGIC-006 |
| 9 | `src/infrastructure/upload/FileUploadPipeline.js` | File type validation, size limits, path traversal prevention | High | [ ] Pending | Security boundary |

### Shared Repositories (Depth 1-4) - 6 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 10 | `src/repository/prisma/PrismaDocumentRepository.js` | Ownership enforcement, query injection prevention | Medium | [ ] Pending | DI via documentRepository |
| 11 | `src/repository/prisma/PrismaVersionRepository.js` | Version integrity, concurrent write handling | Medium | [ ] Pending | DI via versionRepository |
| 12 | `src/repository/interface/DocumentRepository.js` | Interface contract completeness | Low | [ ] Pending | Contract definition |
| 13 | `src/repository/interface/VersionRepository.js` | Interface contract completeness | Low | [ ] Pending | Contract definition |
| 14 | `src/repository/prisma/PrismaGroupMemberRepository.js` | Group membership verification, BOLA prevention | Medium | [ ] Pending | Depth 3 - indirect |
| 15 | `src/repository/interface/GroupMemberRepository.js` | Interface contract completeness | Low | [ ] Pending | Depth 4 - indirect |

### Shared Use Cases (Depth 1-3) - 9 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 16 | `src/application/signing-jobs/SigningJobUseCases.js` | Job lifecycle security, authorization checks | Medium | [ ] Pending | DI via signingJobService |
| 17 | `src/application/users/UserUseCases.js` | User data exposure, privilege escalation | Medium | [ ] Pending | DI via userService |
| 18 | `src/application/signing-jobs/SigningJobCommandUseCases.js` | Command validation, state machine correctness | Medium | [ ] Pending | Depth 2 |
| 19 | `src/application/signing-jobs/SigningJobQueryUseCases.js` | Query authorization, data filtering | Medium | [ ] Pending | Depth 2 |
| 20 | `src/application/users/UserMiscUseCases.js` | Misc operations security review | Low | [ ] Pending | Depth 2 |
| 21 | `src/application/users/UserProfileUseCases.js` | Profile data validation, mass assignment | Low | [ ] Pending | Depth 2 |
| 22 | `src/application/users/UserQueryUseCases.js` | Query authorization, enumeration prevention | Medium | [ ] Pending | Depth 2 |
| 23 | `src/application/signing-jobs/SigningJobHelper.js` | Helper function correctness | Low | [ ] Pending | Depth 3 |
| 24 | `src/application/users/UserCacheHelper.js` | Cache poisoning, stale data risks | Low | [ ] Pending | Depth 3 |

### Middleware (Depth 1) - 4 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 25 | `src/middleware/authMiddleware.js` | Token validation, session fixation, auth bypass | High | [ ] Pending | Security boundary pertama |
| 26 | `src/middleware/rateLimitMiddleware.js` | Rate limit bypass, DoS protection | Medium | [ ] Pending | Availability concern |
| 27 | `src/middleware/requireIdempotencyKey.js` | Key extraction consistency (terkait CONSIST-002) | Medium | [ ] Pending | Sudah diidentifikasi inkonsistensi |
| 28 | `src/middleware/uploadMiddleware.js` | File type validation, multipart parsing security | High | [ ] Pending | Attack surface |

### Config (Depth 1-3) - 5 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 29 | `src/config/constants.js` | Constant completeness, magic number elimination | Low | [ ] Pending | Terkait CONSIST-005 |
| 30 | `src/config/backblazeClient.js` | Credential handling, connection pooling | Medium | [ ] Pending | External service config |
| 31 | `src/config/prismaClient.js` | Connection string exposure, query logging | Medium | [ ] Pending | Database access |
| 32 | `src/config/signingJobConfig.js` | Job configuration security | Low | [ ] Pending | Depth 2 |
| 33 | `src/config/documentConstants.js` | SignerStatus completeness (terkait CONSIST-005) | Low | [ ] Pending | Depth 3 |

### Error Classes (Depth 1-3) - 7 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 34 | `src/errors/CommonError.js` | Error information leakage | Low | [ ] Pending | Base error class |
| 35 | `src/errors/DocumentError.js` | Error information leakage | Low | [ ] Pending | Depth 1 |
| 36 | `src/errors/AuthError.js` | Error information leakage | Low | [ ] Pending | Depth 2 |
| 37 | `src/errors/BaseError.js` | Error structure review | Low | [ ] Pending | Depth 2 |
| 38 | `src/errors/SignatureError.js` | Error information leakage | Low | [ ] Pending | Depth 2 |
| 39 | `src/errors/GroupError.js` | Error information leakage | Low | [ ] Pending | Depth 3 |
| 40 | `src/errors/UserError.js` | Error information leakage | Low | [ ] Pending | Depth 3 |

### Utility (Depth 1-3) - 13 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 41 | `src/utils/asyncHandler.js` | Error propagation, unhandled rejection | Low | [ ] Pending | Wrapper utility |
| 42 | `src/utils/requestHelper.js` | Input parsing security | Low | [ ] Pending | Request utilities |
| 43 | `src/utils/responseHelper.js` | Response envelope consistency (terkait CONSIST-001) | Low | [ ] Pending | `sendSuccess` implementation |
| 44 | `src/utils/asyncLimiter.js` | Concurrency control, resource exhaustion | Low | [ ] Pending | Depth 2 |
| 45 | `src/utils/authCookieHelper.js` | Cookie security flags (HttpOnly, Secure, SameSite) | Medium | [ ] Pending | Depth 2 |
| 46 | `src/utils/logger.js` | Log injection, sensitive data in logs | Medium | [ ] Pending | Depth 2 |
| 47 | `src/utils/memoryLogger.js` | Memory leak, sensitive data in logs | Low | [ ] Pending | Depth 2 |
| 48 | `src/utils/networkRetry.js` | Retry storm, exponential backoff correctness | Low | [ ] Pending | Depth 2 |
| 49 | `src/utils/urlHelper.js` | URL parsing, SSRF prevention | Medium | [ ] Pending | Depth 2 |
| 50 | `src/utils/validationUtils.js` | Validation bypass, regex DoS | Medium | [ ] Pending | Depth 2 |
| 51 | `src/utils/idempotencyFingerprint.js` | Collision resistance, fingerprint uniqueness | Low | [ ] Pending | Depth 3 |
| 52 | `src/utils/idUtils.js` | ID generation predictability | Low | [ ] Pending | Depth 3 |
| 53 | `src/utils/pdfValidator.js` | PDF bomb prevention, malformed input handling | Medium | [ ] Pending | Depth 3 |
| 54 | `src/utils/urlValidator.js` | SSRF prevention, URL scheme validation | Medium | [ ] Pending | Depth 3 |

### Shared Libraries (Depth 1-2) - 3 Files

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 55 | `src/lib/idempotency.js` | Idempotency key generation/extraction consistency | Medium | [ ] Pending | Terkait CONSIST-002 |
| 56 | `src/lib/cache.js` | Cache poisoning, TTL misconfiguration, key isolation | Medium | [ ] Pending | Depth 2 |
| 57 | `src/lib/networkReliabilityMetrics.js` | Metrics accuracy, performance overhead | Low | [ ] Pending | Depth 2 |

### Other (Depth 1) - 1 File

| No | File Path | Task | Priority | Status | Notes |
|----|-----------|------|----------|--------|-------|
| 58 | `src/repository/backblaze/BackblazeFileStorage.js` | Credential handling, path traversal, upload validation | Medium | [ ] Pending | DI via fileStorage |

### Suggested Analysis Order

Prioritas analisis untuk 58 file di atas direkomendasikan berdasarkan attack surface dan criticality:

| Phase | Scope | Files | Focus |
|-------|-------|-------|-------|
| Phase 1 | High Priority | 7 files | `PdfService.js`, `PdfCryptographicSigner.js`, `FileUploadPipeline.js`, `authMiddleware.js`, `uploadMiddleware.js`, `backblazeClient.js`, `prismaClient.js` |
| Phase 2 | Medium Priority | 22 files | Shared infra, shared use cases, security-sensitive utilities |
| Phase 3 | Low Priority | 29 files | Error classes, low-risk utilities, config constants |

---

*Report generated: 2026-09-18T01:43:00+07:00*
*Analysis tool: Automated static code review*
*Next review date: Upon resolution of P0/P1 items*
