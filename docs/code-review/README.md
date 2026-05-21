# Code Review — Backend DigiSign

**Branch:** `fix/schema-cleanup`
**Tanggal Review:** 18 Mei 2026
**Scope:** Controllers, Services, Repositories, Use Cases, Cron Jobs, Domain Guards, Middleware

---

## Executive Summary

Review menyeluruh terhadap perubahan di branch `fix/schema-cleanup` mengungkap **5 isu kritikal** yang harus diperbaiki sebelum merge ke main, terutama:

1. **Endpoint `POST /api/packages` 100% rusak** akibat signature mismatch antara service dan repository.
2. **Admin "force delete" tidak benar-benar hard-delete** karena ter-intercept oleh soft-delete extension.
3. **Fallback JWT secret hardcoded** di Socket auth — risiko bypass autentikasi jika env miss-config.
4. **`AuditAction` enum tidak punya nilai `DELETE_VERSION`** — query audit log akan throw saat user delete versi.
5. **SSRF vulnerability** di `pdfService.generateSignedPdf` — fetch external URL tanpa whitelist.

Sisanya berupa race condition pada flow signing/refresh-token, query N+1, over-fetch, dan beberapa duplikasi kode yang perlu dibersihkan. Soft-delete extension dan refactor signing flow secara umum sudah cukup matang, tapi masih ada lubang konsistensi state pada operasi multi-step yang belum dibungkus transaksi.

---

## Statistik Temuan

| Severity | Jumlah | Estimasi Effort |
|----------|--------|-----------------|
| 🔴 Critical | 5 | 1-2 hari |
| 🟠 High | 11 | 3-5 hari |
| 🟡 Medium | 11 | 2-3 hari |
| 🟢 Low | 5 | 1-2 hari |
| **Total** | **32** | **~7-12 hari** |

---

## Daftar Dokumen

| File | Isi |
|------|-----|
| [01-critical.md](./01-critical.md) | 5 isu Critical — wajib fix sebelum merge |
| [02-high.md](./02-high.md) | 11 isu High — atomicity, performance, security |
| [03-medium.md](./03-medium.md) | 11 isu Medium — konsistensi & UX |
| [04-low.md](./04-low.md) | 5 isu Low — refactor & cleanup |
| [05-action-plan.md](./05-action-plan.md) | Rencana sprint perbaikan |

---

## Indeks Cepat (per Kategori)

### Bug
- [CR-1](./01-critical.md#cr-1) Endpoint `createPackage` rusak — argumen tidak sinkron
- [CR-2](./01-critical.md#cr-2) `forceDeleteDocument` tidak benar-benar hard-delete
- [CR-4](./01-critical.md#cr-4) `AuditAction` enum tidak punya `DELETE_VERSION`
- [H-1](./02-high.md#h-1) Race condition di `signDocument`
- [H-2](./02-high.md#h-2) `signDocument` tidak atomic
- [H-3](./02-high.md#h-3) `useOldVersion` tidak pakai transaksi
- [H-4](./02-high.md#h-4) `signPackage` tidak atomic per dokumen
- [H-8](./02-high.md#h-8) Race pada `setDefault` signature asset
- [H-10](./02-high.md#h-10) Refresh token rotation terlalu agresif
- [M-3](./03-medium.md#m-3) Stale signer list di `replacePendingSigners`
- [M-4](./03-medium.md#m-4) `verifyUploadedSignature` ambiguous
- [M-6](./03-medium.md#m-6) Notifikasi finalize hanya ke 1 admin
- [M-7](./03-medium.md#m-7) `deleteDocument` tidak emit socket untuk dokumen grup
- [M-10](./03-medium.md#m-10) Cron tidak hapus file audit trail

### Performance
- [H-5](./02-high.md#h-5) N+1 query di `validateSignerMembership`
- [H-6](./02-high.md#h-6) Over-fetch di `documentRepository.findById`
- [H-7](./02-high.md#h-7) Regenerasi signed URL tiap request asset
- [H-11](./02-high.md#h-11) `findAllDocuments` admin tanpa pagination
- [M-9](./03-medium.md#m-9) Verification fallback `findById` heavy
- [M-11](./03-medium.md#m-11) `pdfService` panggil heavy include version

### Security
- [CR-3](./01-critical.md#cr-3) Fallback JWT secret hardcoded
- [CR-5](./01-critical.md#cr-5) SSRF di pdfService
- [H-9](./02-high.md#h-9) Mass-assignment di `documentRepository.update`
- [M-1](./03-medium.md#m-1) Token via socket query string
- [M-2](./03-medium.md#m-2) CSRF token tidak bind userId
- [M-8](./03-medium.md#m-8) Trash grup terlihat semua member

### Quality
- [M-5](./03-medium.md#m-5) Debug log noisy di hot path
- [L-1](./04-low.md#l-1) Duplikasi `_validateSignatureImageUrl`
- [L-2](./04-low.md#l-2) Duplikasi upload audit trail
- [L-3](./04-low.md#l-3) Duplikasi build verification URL
- [L-4](./04-low.md#l-4) `dummyTrends` hardcoded
- [L-5](./04-low.md#l-5) `cleanupExpiredLocks` belum diimplementasikan

---

## Hal-hal yang Sudah Baik

Hindari regresi pada area-area berikut:

- Soft delete extension dengan auto-filter sudah konsisten di 4 model.
- Pattern `_verifyAccess` via `DocumentAccessGuard` memisahkan otorisasi dari repo.
- Repo punya variant light (`findMetadataById`, `findByIdForVerification`, `findHistoryByDocumentId`).
- Refresh token reuse detection sudah terimplementasi (meski perlu grace period — [H-10](./02-high.md#h-10)).
- `replacePendingSigners` dan `createWithFirstVersion` sudah pakai `$transaction` + race-safe checks.
- File storage rate limiter per-user (post-auth) sudah benar.
- `withErrorHandling` wrapper untuk Multer error sudah konsisten.

## Pola yang Perlu Dipertahankan

- Service melempar domain error (`DocumentError`, `GroupError`) — repo melempar `CommonError.DatabaseError`.
- Object DI lewat constructor — memudahkan testing.
- Inkonsistensi route param `:id` vs `:documentId` sudah di-handle dengan helper `pickDocumentId` — lanjutkan migrasi ke satu nama saja saat ada kesempatan.

---

**Review Method:** Static analysis + cross-file flow tracing
**Files Reviewed:** ~40 file (controllers, services, repositories, use cases, cron, schema)
