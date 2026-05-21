# 🟡 Medium Issues (11)

Konsistensi & UX bugs, security hardening, dan beberapa edge case. Tidak blocking, tapi sebaiknya ditangani sebelum scale-up.

[← Kembali ke index](./README.md)

---

## Progress Tracker

**Branch:** `fix/sprint3-medium`
**Target merge:** `fix/sprint2-high` → `main`

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| [M-1](#m-1) | Hapus token query string di socket | ✅ Selesai | `socket/socketHandler.js` | 15 min | `3a43368` |
| [M-2](#m-2) | CSRF bind userId + Redis store | ✅ Selesai | `middleware/csrfMiddleware.js` | 4 jam | `c0f7fe2` |
| [M-3](#m-3) | Refresh signer list dari DB sebelum diff | ✅ Selesai | `application/group-documents/GroupDocumentUseCases.js` | 30 min | `aa4609e` |
| [M-4](#m-4) | Dokumentasi perilaku verifikasi multi-type | ✅ Selesai | `services/verificationService.js` | 30 min | `90f21ae` |
| [M-5](#m-5) | Hapus debug `console.log` di hot path | ✅ Selesai | `services/pdfService.js` + `repository/prisma/PrismaSignatureRepository.js` | 15 min | `5ed3627` |
| [M-6](#m-6) | Notifikasi multi-admin saat ready finalize | ✅ Selesai | `services/groupSignatureService.js` | 1 jam | `ea88ee6` |
| [M-7](#m-7) | Emit socket di `deleteDocument` untuk dokumen grup | ✅ Selesai | `application/documents/DocumentUseCases.js` | 30 min | `88a9e89` |
| [M-8](#m-8) | Filter trash grup berdasarkan adminship | ✅ Selesai | `application/group-documents/GroupDocumentUseCases.js` | 1 jam | `e785488` |
| [M-9](#m-9) | Standardize `findByIdForVerification` | ✅ Selesai | `services/verificationService.js` | 30 min | `66e6467` |
| [M-10](#m-10) | Cron hapus file audit trail | ✅ Selesai | `cron/cleanupDeletedRecords.js` | 30 min | `b7deb11` |
| [M-11](#m-11) | `pdfService` heavy version fetch | ✅ Selesai | `services/pdfService.js` | 30 min | `3e34f39` |

**Legend:** ⬜ Belum · 🟡 Progress · ✅ Selesai · ⛔ Blocked

### Validation Checklist

- [ ] Connect socket dengan token query string → reject
- [ ] Buka 2 window dengan akun berbeda → CSRF token user A tidak bisa dipakai user B
- [ ] Edit signer list saat signer concurrent → state konsisten
- [ ] Dokumen group dengan 3 admin → semua dapat notif WhatsApp saat ready finalize
- [ ] Hapus dokumen group via personal delete endpoint → semua member group dapat socket event
- [ ] Member non-admin akses group trash → hanya lihat dokumen miliknya sendiri
- [ ] Cron cleanup → file audit trail ikut terhapus
- [ ] Verify any signature ID → log Prisma query kurang heavy include
- [ ] Sign dokumen dengan banyak signature → tidak ada `console.log` di output

### Catatan Pengerjaan

Update kolom **Status** dan **Commit** saat masing-masing fix selesai. Strategi: dari termudah (M-5, M-1, M-7, M-10, M-11) ke yang butuh refactor lebih dalam (M-2, M-8, M-6, M-3, M-9, M-4).

### Yang Perlu Dilakukan Operator (saat deploy)

#### 1. Database Migration

Sprint 3 **tidak ada** migration baru. Semua perubahan murni code-level.

#### 2. Frontend / Client Changes

- **Socket connection**: client wajib pakai `socket.handshake.auth.token` saja. Yang masih pakai query param `?token=...` akan ditolak (M-1).
- **CSRF token**: tidak ada perubahan API call dari frontend — token tetap di-issue di `/auth/me` dan dikirim via header `X-CSRF-Token`. Hanya saja sekarang token bound ke user — kalau frontend cache token user A lalu user logout dan login sebagai B di tab yang sama, token harus di-refresh dari `/auth/me` setelah login (sudah jadi pattern normal).

#### 3. Behavior Changes (non-breaking)

- **Concurrent group sign**: tidak ada perubahan flow user, hanya Document Owner di group trash sekarang lebih ketat (M-8). Member non-admin hanya lihat dokumen miliknya sendiri di trash.
- **Multi-admin notification**: grup dengan 2+ admin sekarang semua dapat WhatsApp notif saat dokumen ready finalize (sebelumnya hanya 1 admin pertama, M-6).

#### 4. Smoke Test setelah Deploy

| # | Aksi | Expected |
|---|------|----------|
| 1 | Connect socket dengan `?token=...` query string | Connection rejected (token missing) |
| 2 | User A request `/auth/me` → ambil CSRF token. Login sebagai User B di tab lain. Pakai CSRF A untuk request POST | Reject "tidak terkait dengan user saat ini" |
| 3 | Edit signer list saat user lain juga edit concurrent | State akhir konsisten (no stale diff) |
| 4 | Group dengan 3 admin, dokumen ready finalize | Semua 3 admin dapat WhatsApp |
| 5 | User non-owner hapus dokumen group via `/api/documents/:id` (kalau diizinkan) | Semua member group dapat socket event `removed_document` |
| 6 | Member non-admin akses `/api/groups/:id/documents/trash` | Hanya lihat dokumen miliknya di response |
| 7 | Cron cleanup expired docs | File audit trail (auditTrailUrl) ikut terhapus dari Backblaze |
| 8 | Verify any signature ID via discovery mode | Query log Prisma menunjukkan light select (no signaturesPersonal/Group full include) |
| 9 | Sign 5 dokumen via package | Tidak ada `console.log [PrismaSignatureRepository] Processing` di output |

#### 5. Rollback Plan

- **M-1, M-3, M-5, M-7, M-9, M-10, M-11** — revert commit, redeploy. Tidak ada side effect.
- **M-2** — revert commit + frontend tidak butuh perubahan (CSRF API stay same). In-memory token akan hilang saat restart, user perlu refresh halaman sekali (UX penalty kecil).
- **M-4** — pure docs, aman.
- **M-6** — bila WhatsApp gateway rate limit terlalu ketat untuk multi-admin, revert komit. Atau deduplicate via `notificationService` queue.
- **M-8** — bila ada complain admin grup tidak lihat dokumen lain di trash, cek apakah role mereka benar `admin_group`. Bila perlu rollback, revert commit.

---

<a id="m-1"></a>
## M-1 · `socket.handshake.query.token` fallback expose token via URL

- **Kategori:** Security
- **Lokasi:** `Backend-DigiSign/src/socket/socketHandler.js:90-94`

**Deskripsi:** Token JWT bisa dikirim via query string. Query string biasanya ter-log di proxy log, browser history, server access log.

**Dampak:** Token leakage ke log infrastructure.

**Saran:** Hapus fallback `socket.handshake.query.token`. Frontend wajib via `auth.token`.

---

<a id="m-2"></a>
## M-2 · CSRF token tidak terikat ke user (in-memory token tidak bind userId)

- **Kategori:** Security
- **Lokasi:** `Backend-DigiSign/src/middleware/csrfMiddleware.js:35-49`

**Deskripsi:** `validTokens` Map cuma simpan `{ issuedAt, expiresAt }`, tidak ada `userId`. Token CSRF user A bisa dipakai oleh request user B (jika somehow leak). Plus, in-memory store tidak survive restart server, tidak share antar instance (deployment multi-pod).

**Dampak:** CSRF protection lemah pada deployment cluster + restart server invalidate semua token.

**Saran:** Bind token ke userId saat issue, validasi user matches saat verify. Migrasi store ke Redis (sudah ada di stack).

---

<a id="m-3"></a>
## M-3 · Stale signer list di `replacePendingSigners`

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/application/group-documents/GroupDocumentUseCases.js:228-235`

**Deskripsi:** Method `updateGroupDocumentSigners` sudah panggil `_validateSignerMembership` untuk `toAdd`. Tapi tidak ada validasi bahwa user yang `toRemove` masih signer PENDING (cek ada tapi via `currentSigners.find` → bila signer sudah re-assign manual via DB, list bisa stale). Edge case kecil.

**Saran:** Refresh signer list dari DB sebelum kalkulasi diff, jangan trust `document.signerRequests` dari fetch awal.

---

<a id="m-4"></a>
## M-4 · `verifyUploadedSignature` semantic ambiguous untuk multiple types

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/services/verificationService.js:174-185`

**Deskripsi:** Loop iterates `[PERSONAL, PACKAGE, GROUP]` dan return first match. Bila ada 2 signature dengan ID yang sama (collision UUID — extremely rare), hanya tipe pertama yang di-resolve. Kalau ID dari Group fail karena belum finalisasi, throw langsung — sehingga PACKAGE dan PERSONAL tidak diperiksa.

**Saran:** Akan sangat jarang terjadi (UUID v4 collision). Tetap, dokumentasikan perilaku ini eksplisit dan mungkin search berdasarkan tipe yang dikirim FE saja, bukan trial-error.

---

<a id="m-5"></a>
## M-5 · `pdfService` console.log debugging di hot path

- **Kategori:** Quality
- **Lokasi:** `Backend-DigiSign/src/services/pdfService.js:198-201` & `Backend-DigiSign/src/repository/prisma/PrismaSignatureRepository.js:54-58`

**Deskripsi:**
```js
console.log(`[AuditTrail-Filter] method="${sig.method}", category="${cat}", included=${cat === 'signing'}`);
console.log(`[PrismaSignatureRepository] Processing: method="${data.method}", ...`);
```
Logging per signature di setiap signing — produksi dapat banyak noise.

**Saran:** Pindah ke debug-level logger atau hapus.

---

<a id="m-6"></a>
## M-6 · `notifyAdminReadyToFinalize` hanya ke 1 admin (asumsi 1 admin per grup)

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/services/groupSignatureService.js:194-198`

**Deskripsi:** `groupMemberRepository.findAdminByGroupId` return 1 admin. Schema `GroupMemberRole` boleh multiple `admin_group` per grup. Hanya 1 admin yang dapat notif.

**Saran:** Loop semua admin atau gunakan pesan broadcast ke `group_<id>` socket room (sudah ada).

---

<a id="m-7"></a>
## M-7 · `_emitToGroup` tidak emit di `deleteDocument` (personal delete) untuk dokumen grup

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/application/documents/DocumentUseCases.js:166-189`

**Deskripsi:** `deleteDocument` (personal delete via `/api/documents/:id`) tidak emit socket meskipun dokumen punya `groupId`. Member grup lain tidak tahu dokumen baru saja dihapus.

**Saran:** Setelah soft delete, jika `document.groupId`, emit:
```js
if (document.groupId) {
  this._emitToGroup(document.groupId, "group_document_update", { action: "removed_document", documentId, ... });
}
```

---

<a id="m-8"></a>
## M-8 · `getDeletedGroupDocuments` tidak filter by group adminship

- **Kategori:** Security (low impact)
- **Lokasi:** `Backend-DigiSign/src/application/group-documents/GroupDocumentUseCases.js:325-333`

**Deskripsi:** Semua member grup bisa lihat list trash (termasuk dokumen orang lain). Mungkin desain intentional, tapi konsisten dengan rekomendasi roadmap (Document Owner Access), seharusnya member non-admin hanya bisa lihat trash dokumennya sendiri.

**Saran:** Filter `where.userId` tambahan jika bukan admin grup.

---

<a id="m-9"></a>
## M-9 · `signaturePersonal.findById` di `findByIdForVerification` masih include relasi yang tidak perlu

- **Kategori:** Performance
- **Lokasi:** `Backend-DigiSign/src/repository/prisma/PrismaSignatureRepository.js:130-160`

**Deskripsi:** Sudah dibuat variant light, tapi dalam `verificationService` masih ada fallback `findById` (full include) untuk path non-PERSONAL.

**Saran:** Audit semua call site verifikasi → pakai `findByIdForVerification` exclusively.

---

<a id="m-10"></a>
## M-10 · `cleanupDeletedRecords` cron tidak hapus file audit trail

- **Kategori:** Bug (ringan)
- **Lokasi:** `Backend-DigiSign/src/cron/cleanupDeletedRecords.js:25-50`

**Deskripsi:** Loop hapus `version.url` (file PDF), tapi tidak hapus `version.auditTrailUrl`. Jika audit trail di-generate sebagai PDF terpisah, akan jadi orphan di Backblaze.

**Saran:** Tambahkan delete:
```js
if (version.auditTrailUrl) {
  await fileStorage.deleteFile(version.auditTrailUrl).catch(...);
}
```

---

<a id="m-11"></a>
## M-11 · `pdfService.generateSignedPdf` panggil `versionRepository.findById` (heavy include) padahal hanya butuh metadata

- **Kategori:** Performance
- **Lokasi:** `Backend-DigiSign/src/services/pdfService.js:60-65`

**Deskripsi:** `version = await this.versionRepository.findById(documentVersionId)` — versi heavy yang include `signaturesPersonal`, `signaturesGroup`, `packages.signatures`. Padahal pdfService hanya butuh `url`, `hash`, `documentId`, dan `document.title`.

**Saran:** Pakai `findMetadataById` atau buat custom select. Akan kurangi payload signifikan saat finalisasi dokumen yang punya banyak signature.

---

[← High](./02-high.md) · [Index](./README.md) · [Lanjut ke Low →](./04-low.md)
