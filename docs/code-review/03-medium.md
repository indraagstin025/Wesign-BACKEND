# 🟡 Medium Issues (11)

Konsistensi & UX bugs, security hardening, dan beberapa edge case. Tidak blocking, tapi sebaiknya ditangani sebelum scale-up.

[← Kembali ke index](./README.md)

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
