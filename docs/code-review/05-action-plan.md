# 🗓️ Action Plan — Rencana Sprint Perbaikan

Pembagian sprint untuk menyelesaikan 32 temuan review. Total estimasi ~7-12 hari kerja.

[← Kembali ke index](./README.md)

---

## Sprint 1 — Blocker (1-2 hari)

**Wajib selesai sebelum merge ke `main`.** Setiap item di sini menyebabkan endpoint rusak total atau security hole nyata.

| # | Issue | File Utama | Effort |
|---|-------|------------|--------|
| 1 | [CR-1](./01-critical.md#cr-1) Fix `createPackage` argument signature | `application/packages/PackageUseCases.js` | 15 min |
| 2 | [CR-2](./01-critical.md#cr-2) Fix `forceDeleteDocument` agar benar-benar hard-delete | `repository/prisma/PrismaAdminRepository.js` | 30 min |
| 3 | [CR-3](./01-critical.md#cr-3) Hapus fallback JWT secret di socket auth | `socket/socketHandler.js` | 15 min |
| 4 | [CR-4](./01-critical.md#cr-4) Tambah enum value `DELETE_VERSION` & `DELETE_DOCUMENT` + migration | `prisma/schema.prisma` + `application/documents/DocumentUseCases.js` | 1 jam |
| 5 | [CR-5](./01-critical.md#cr-5) Whitelist host di SSRF pdfService | `services/pdfService.js` | 2 jam |

**Validasi sprint 1:**
- [ ] `POST /api/packages` (legacy) berhasil membuat paket
- [ ] Admin force delete benar-benar hapus row + file
- [ ] Server gagal boot bila `ACCESS_TOKEN_SECRET` tidak diset
- [ ] User delete versi → audit log entry tercatat di DB
- [ ] Test SSRF: kirim `signatureImageUrl: "https://example.com/foo.png"` → ditolak

---

## Sprint 2 — High (3-5 hari)

Atomicity & Performance. Bisa dipecah jadi beberapa PR independen.

### 2.1 Atomicity (1-2 hari)
| # | Issue | Pendekatan |
|---|-------|-----------|
| 6 | [H-1](./02-high.md#h-1) Race di `signDocument` — pendingCount stale | Bungkus update + count di `$transaction`, tambah flag `notifiedReadyAt` |
| 7 | [H-2](./02-high.md#h-2) `signDocument` partial state | `$transaction` step 1+2, audit log di luar |
| 8 | [H-3](./02-high.md#h-3) `useOldVersion` non-atomic | DB ops di transaksi, file delete di akhir |
| 9 | [H-4](./02-high.md#h-4) `signPackage` non-atomic per dok | `$transaction` step 3+4, rollback step 1 jika gagal |

### 2.2 Performance (1-2 hari)
| # | Issue | Pendekatan |
|---|-------|-----------|
| 10 | [H-5](./02-high.md#h-5) N+1 di `validateSignerMembership` | Tambah `findManyByGroupAndUserIds` di repo |
| 11 | [H-6](./02-high.md#h-6) Over-fetch `findById` document | Variant light vs full, audit call sites |
| 12 | [H-11](./02-high.md#h-11) Admin `findAllDocuments` no pagination | Tambah pagination + count, ikuti pattern `findDeletedDocuments` |
| 13 | [M-9](./03-medium.md#m-9) Verification fallback heavy include | Standardize ke `findByIdForVerification` |
| 14 | [M-11](./03-medium.md#m-11) `pdfService` heavy version fetch | Ganti ke `findMetadataById` atau custom select |

### 2.3 Bug & Security (1 hari)
| # | Issue | Pendekatan |
|---|-------|-----------|
| 15 | [H-7](./02-high.md#h-7) Regenerasi signed URL tiap request | Lazy generate atau public-read bucket untuk asset |
| 16 | [H-8](./02-high.md#h-8) `setDefault(null)` race | Method `unsetDefaults` terpisah |
| 17 | [H-9](./02-high.md#h-9) Mass-assignment di update document | Pisah `updateUserFields` & `updateSystemFields` |
| 18 | [H-10](./02-high.md#h-10) Refresh token agresif | Grace period 5-10 detik atau token family |

---

## Sprint 3 — Medium (2-3 hari)

Konsistensi & UX, security hardening.

| # | Issue | Effort |
|---|-------|--------|
| 19 | [M-1](./03-medium.md#m-1) Hapus token query string di socket | 15 min |
| 20 | [M-2](./03-medium.md#m-2) CSRF bind ke userId + Redis store | 4 jam |
| 21 | [M-3](./03-medium.md#m-3) Refresh signer list dari DB sebelum diff | 30 min |
| 22 | [M-4](./03-medium.md#m-4) Dokumentasi perilaku verifikasi multi-type | 30 min |
| 23 | [M-5](./03-medium.md#m-5) Hapus debug `console.log` di hot path | 15 min |
| 24 | [M-6](./03-medium.md#m-6) Notifikasi multi-admin saat ready finalize | 1 jam |
| 25 | [M-7](./03-medium.md#m-7) Emit socket di `deleteDocument` untuk dokumen grup | 30 min |
| 26 | [M-8](./03-medium.md#m-8) Filter trash grup berdasarkan adminship | 1 jam |
| 27 | [M-10](./03-medium.md#m-10) Cron hapus file audit trail | 30 min |

---

## Sprint 4 — Quality (1-2 hari)

Refactor & cleanup. Bisa dikerjakan paralel atau saat ada idle time.

| # | Issue | Effort |
|---|-------|--------|
| 28 | [L-1](./04-low.md#l-1) Extract `validateSignatureImageUrl` helper | 30 min |
| 29 | [L-2](./04-low.md#l-2) Extract `AuditTrailUploader` | 45 min |
| 30 | [L-3](./04-low.md#l-3) Extract `buildVerificationUrl` helper | 15 min |
| 31 | [L-4](./04-low.md#l-4) Replace `dummyTrends` dengan kalkulasi real | 2 jam |
| 32 | [L-5](./04-low.md#l-5) Implement `cleanupExpiredLocks` cron (jika lock feature dipakai) | 1 jam |

---

## Strategi Branching

Rekomendasi PR strategy untuk meminimalkan konflik merge:

```
fix/schema-cleanup (current)
├── fix/sprint1-critical          ← Sprint 1, urgent merge
│   ├── CR-1, CR-2, CR-3, CR-4, CR-5
├── fix/sprint2a-atomicity        ← H-1..H-4
├── fix/sprint2b-performance      ← H-5..H-7, H-11, M-9, M-11
├── fix/sprint2c-security         ← H-8..H-10
├── fix/sprint3-medium            ← M-1..M-10
└── chore/sprint4-quality         ← L-1..L-5
```

Setiap PR sebaiknya:
- Mengandung 1 sprint section
- Punya test untuk perubahan critical (atomicity, security)
- Reference issue ID dari dokumen ini di description (mis. "Fixes CR-1")

---

## Validation Checklist (sebelum production)

Setelah semua sprint selesai, pastikan:

### Critical Path
- [ ] `POST /api/packages` (legacy) — buat paket dari dokumen existing
- [ ] `POST /api/packages/upload` — multi-upload + partial success
- [ ] Personal signing → finalisasi → verifikasi via QR
- [ ] Group signing 3 signer → finalisasi → notifikasi
- [ ] Admin force delete → file fisik hilang dari Backblaze
- [ ] User delete versi → audit log entry tercatat
- [ ] Refresh token rotation di multi-tab tidak revoke sesi

### Security
- [ ] Server boot fail jika env secret missing
- [ ] CSRF reject request lintas-user
- [ ] Socket auth reject token query string (jika sudah dihapus)
- [ ] SSRF: signature image dari host non-whitelist ditolak
- [ ] Rate limit per-user (post-auth) untuk upload aktif

### Performance
- [ ] Endpoint `GET /api/documents/:id` < 200ms untuk dokumen 5 versi
- [ ] Admin `GET /api/admin/documents` dengan pagination < 300ms
- [ ] Group document list 100 item dengan pagination < 200ms
- [ ] No log spam dari `console.log` debug

### Cleanup
- [ ] Cron `cleanupDeletedRecords` hapus file PDF + audit trail
- [ ] Tidak ada `setDefault(null)` errors di log

---

[← Low](./04-low.md) · [Index](./README.md)
