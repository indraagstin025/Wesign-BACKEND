# SonarQube Fix Plan: PackageUseCases

Dokumen ini mencatat issue SonarQube pada `src/application/packages/PackageUseCases.js` dan rencana implementasi perbaikannya. Tujuannya agar perubahan nanti terarah, kecil, dan tetap menjaga behavior existing package signing/multi-upload.

## Status Implementasi (update terakhir)

Semua 26 issue sudah diimplementasikan (refactor behavior-preserving + ekstraksi helper). Verifikasi: `npm run lint` clean dan seluruh modul yang diubah lolos import check. Catatan: sebagian suite test lama (`packageService`, `signatureService`, `groupSignatureService`, `pdfService`) sudah gagal di baseline karena outdated terhadap kode (mock/dependency lama seperti `node-signpdf`, method yang sudah dihapus), bukan akibat refactor ini — jumlah pass/fail-nya identik sebelum dan sesudah perubahan.

| # | Target | Status |
|---|--------|--------|
| 1 | import `node:crypto` (PackageUseCases) | ✅ Done |
| 2 | `createPackageMultiUpload` | ✅ Done |
| 3 | `signPackage` | ✅ Done |
| 4 | `_enqueuePackageSigningJob` (+ `_buildPackageSigningJobItem`) | ✅ Done |
| 5 | `normalizeGroupAvatars` | ✅ Done |
| 6 | `cleanupDeletedRecords` | ✅ Done |
| 7 | `_drawParticipantsPage` (AuditTrailGenerator) | ✅ Done |
| 8 | `stableStringify` sort (`localeCompare`) | ✅ Done |
| 9 | `csrfValidation` | ✅ Done |
| 10 | `invalidateUserTokens` | ✅ Done |
| 11 | `errorHandler` | ✅ Done |
| 12 | `PrismaAuthRepository.refreshToken` | ✅ Done |
| 13 | `groupSignatureService.signDocument` | ✅ Done |
| 14 | `PDFService._generateSignedPdf` | ✅ Done |
| 15 | `PDFService` local `resolveSignatureImage` | ✅ Done |
| 16 | `pdfSigningCore.signPdfDocument` | ✅ Done |
| 17 | `pdfSigningCore` `resolveSignatureImage` | ✅ Done |
| 18 | `signatureAssetService.uploadAsset` (+ `node:crypto`) | ✅ Done |
| 19 | `signatureService.addPersonalSignature` | ✅ Done |
| 20 | `verificationService.searchUnlock` | ✅ Done |
| 21 | `verificationService.searchVerifyFile` | ✅ Done |
| 22 | `urlValidator.isPrivateIp` | ✅ Done |
| 23 | `signingJobProcessor.process` | ✅ Done |
| 24 | `signingOutcomeHandlers._handlePersonal` | ✅ Done |
| 25 | `signingOutcomeHandlers._handleGroupFinalize` | ✅ Done |
| 26 | `signingOutcomeHandlers._handlePackage` | ✅ Done |

> Catatan: nomor baris di bawah ini mengacu pada kondisi dokumen awal dan bisa berbeda dengan kode terkini setelah refactor. Gunakan nama fungsi sebagai rujukan utama.

## Scope

File utama:

- `src/application/packages/PackageUseCases.js`

File tambahan yang juga masuk batch SonarQube complexity cleanup:

- `src/lib/idempotency.js`
- `src/middleware/csrfMiddleware.js`
- `src/middleware/errorHandler.js`
- `src/repository/prisma/PrismaAuthRepository.js`
- `src/services/groupSignatureService.js`
- `src/services/pdfService.js`
- `src/services/pdfSigningCore.js`
- `src/services/signatureAssetService.js`
- `src/services/signatureService.js`
- `src/services/verificationService.js`
- `src/utils/urlValidator.js`
- `src/workers/signingJobProcessor.js`
- `src/workers/signingOutcomeHandlers.js`
- `src/controllers/groupController.js`
- `src/cron/cleanupDeletedRecords.js`
- `src/infrastructure/pdf/AuditTrailGenerator.js`

Issue dari SonarQube:

- Prefer `node:crypto` over `crypto`.
- Cognitive Complexity `createPackageMultiUpload`: 18, batas 15.
- Cognitive Complexity `signPackage`: 21, batas 15.
- Cognitive Complexity `_enqueuePackageSigningJob`: 16, batas 15.

## Issue 1: Import Node Built-in Crypto

Lokasi:

- `PackageUseCases.js:3`

Saat ini:

```js
import crypto from "crypto";
```

Perbaikan:

```js
import crypto from "node:crypto";
```

Alasan:

- `node:` prefix memperjelas bahwa modul yang dipakai adalah Node.js built-in module.
- Menghindari ambiguitas dengan package bernama sama dari dependency eksternal.
- Perubahan ini aman dan tidak mengubah runtime behavior.

## Issue 2: `createPackageMultiUpload` Cognitive Complexity

Lokasi:

- `PackageUseCases.js:194`

Masalah:

- Fungsi melakukan terlalu banyak hal sekaligus:
  - logging memory upload
  - validasi jumlah file
  - validasi file kosong
  - deteksi duplikat berdasarkan hash
  - upload dan validasi per file
  - cleanup file jika semua gagal
  - create package dengan dokumen
  - cleanup orphan document/file jika create package gagal
  - invalidasi cache

Target:

- Turunkan complexity dari 18 ke <= 15.
- Jangan ubah response shape:

```js
{
  package,
  uploaded,
  failed,
  status: "success" | "partial_success"
}
```

Rencana refactor:

1. Buat helper private `_validatePackageUploadFiles(files, limit)`.
   - Cek jumlah file.
   - Cek buffer/size file.
   - Cek duplikasi hash.
   - Throw `CommonError.BadRequest` dengan pesan yang sama seperti sekarang.

2. Buat helper private `_cleanupUploadedPackageFiles(uploadedPaths)`.
   - Loop `uploadedPaths`.
   - Panggil `_safeDeleteUploadedFile(path)`.
   - Dipakai saat semua file gagal dan saat create package gagal.

3. Buat helper private `_cleanupPackageUploadDocuments(uploaded)`.
   - Untuk setiap item uploaded:
     - set `currentVersionId: null`
     - delete document by id
   - Pertahankan warning log jika cleanup gagal.

4. Pertahankan `processFile` lokal jika masih butuh akses closure `uploaded`, `failed`, dan `uploadedPaths`.
   - Alternatif lebih bersih: ekstrak ke `_processPackageUploadFile(...)`, tapi ini lebih berisiko karena banyak dependency lokal.

Expected result:

- `createPackageMultiUpload` menjadi orchestration function:
  - log start
  - validate files
  - process files
  - handle zero uploaded
  - create package
  - invalidate cache
  - return result

Risiko:

- Cleanup harus tetap jalan untuk semua path yang sudah berhasil upload.
- Jangan mengubah urutan validasi error yang sudah diandalkan test.
- Jangan mengubah isi `failed` karena kemungkinan dipakai frontend.

## Issue 3: `signPackage` Cognitive Complexity

Lokasi:

- `PackageUseCases.js:428`

Masalah:

- Fungsi memegang banyak alur:
  - already completed shortcut
  - idempotency existing job shortcut
  - cleanup retry `partial_failure`
  - validasi user
  - job mode enqueue
  - direct signing mode
  - audit/result handling

Target:

- Turunkan complexity dari 21 ke <= 15.
- Behavior idempotency tidak boleh berubah.
- Cleanup `partial_failure` tetap dilakukan setelah idempotent shortcut.

Rencana refactor:

1. Buat helper private `_buildAlreadyCompletedPackageResponse(packageId, pkg)`.
   - Mengembalikan response yang saat ini dibuat inline saat `pkg.status === "completed"`.
   - Tetap panggil log/metrics di `signPackage` atau pindahkan ke helper dengan nama jelas.

2. Buat helper private `_resolveExistingPackageSigningJob({ userId, packageId, idempotencyKey })`.
   - Hanya dipanggil jika `wantsJob && idempotencyKey && signingJobService?.findByIdempotencyKey`.
   - Mengembalikan `null` jika tidak ada existing job.
   - Throw `CommonError.Conflict` jika idempotency key dipakai untuk request berbeda.
   - Mengembalikan response job jika existing cocok.

3. Buat helper private `_cleanupPartialFailurePackageSignatures(pkg)`.
   - Jalankan hanya jika `pkg.status === "partial_failure"`.
   - Loop dokumen.
   - Skip dokumen yang sudah `completed`.
   - Delete signature lama jika ada.

4. Di `signPackage`, pertahankan urutan penting:
   - get package
   - completed shortcut
   - compute wantsJob
   - existing idempotent job shortcut
   - partial failure cleanup
   - user validation
   - job/direct path

Expected result:

- `signPackage` hanya menjadi coordinator dari alur utama.
- Detail idempotency dan cleanup pindah ke helper yang bisa diuji terpisah.

Risiko:

- Jangan memindahkan cleanup `partial_failure` sebelum idempotent shortcut.
- Jangan mengubah payload conflict idempotency.
- Jangan mengubah status `202` untuk job mode.

## Issue 4: `_enqueuePackageSigningJob` Cognitive Complexity

Lokasi:

- `PackageUseCases.js:569`

Masalah:

- Fungsi mengerjakan:
  - validasi dependency/service
  - validasi idempotency key
  - validasi version limit
  - filter dokumen completed
  - validasi signature payload per dokumen
  - create package signatures
  - build job items
  - handle semua dokumen completed
  - create/reuse job
  - cleanup orphan signature jika race lost

Target:

- Turunkan complexity dari 16 ke <= 15, idealnya lebih rendah.
- Jaga transaksi/logika signature row dan job item tetap sama.

Rencana refactor:

1. Buat helper private `_assertPackageSigningJobReady(idempotencyKey)`.
   - Cek `this.signingJobService`.
   - Cek `idempotencyKey`.
   - Throw error yang sama seperti sekarang.

2. Buat helper private `_buildPackageSigningJobItem({ packageDoc, signaturesPayload, user, userIpAddress, auditTrailMode, signedAt, versionLimit })`.
   - Return `null` jika dokumen sudah completed.
   - Cek version count.
   - Filter signatures untuk package doc terkait.
   - Throw jika signature config kosong.
   - Create signature rows.
   - Return:

```js
{
  item,
  createdSignatureIds
}
```

3. Buat helper private `_markPackageCompletedWhenNoJobItems(pkg, userId)`.
   - Update package status ke `completed`.
   - Invalidate package list cache.
   - Return response completed yang sudah ada.

4. Buat helper private `_cleanupReusedPackageSigningJobSignatures(enqueueResult, allCreatedSignatureIds)`.
   - Hanya delete signatures jika `enqueueResult.reused && allCreatedSignatureIds.length > 0`.
   - Pertahankan warning log.

Expected result:

- `_enqueuePackageSigningJob` menjadi:
  - assert ready
  - loop build items
  - handle no items
  - enqueue job
  - cleanup race
  - return response

Risiko:

- Helper `_buildPackageSigningJobItem` tetap async karena butuh `countByDocumentId` dan create signature.
- Pastikan `allCreatedSignatureIds` tetap mengumpulkan semua signature row yang dibuat sebelum enqueue.
- Jangan mengubah fingerprint/idempotency payload jika ada di bagian bawah fungsi.

## Suggested Implementation Order

1. Ubah import `crypto` ke `node:crypto`.
2. Refactor `_enqueuePackageSigningJob` dulu karena hanya turun sedikit dari 16 ke 15 dan helper-nya jelas.
3. Refactor `signPackage`, terutama idempotency shortcut dan partial failure cleanup.
4. Refactor `createPackageMultiUpload`, fokus pada validasi dan cleanup.
5. Refactor issue tambahan:
   - `stableStringify` sort compare function di `idempotency.js`
   - `csrfValidation`
   - `invalidateUserTokens`
   - `errorHandler`
   - `PrismaAuthRepository.refreshToken`
   - `groupSignatureService.signDocument`
   - `PDFService._generateSignedPdf`
   - `PDFService` local `resolveSignatureImage`
   - `pdfSigningCore.signPdfDocument`
   - `pdfSigningCore` local `resolveSignatureImage`
   - `signatureAssetService.uploadAsset`
   - `signatureService.addPersonalSignature`
   - `verificationService.searchUnlock`
   - `verificationService.searchVerifyFile`
   - `urlValidator.isPrivateIp`
   - `signingJobProcessor.process`
   - `signingOutcomeHandlers._handlePersonal`
   - `signingOutcomeHandlers._handleGroupFinalize`
   - `signingOutcomeHandlers._handlePackage`
   - `normalizeGroupAvatars`
   - `cleanupDeletedRecords`
   - `_drawParticipantsPage`
6. Jalankan:

```powershell
npm run lint
npm test
```

7. Jalankan ulang Sonar analysis.

## Acceptance Criteria

- Tidak ada perubahan response contract untuk package multi-upload/signing.
- Semua test existing tetap pass.
- ESLint tetap clean.
- SonarQube tidak lagi melaporkan issue:
  - `Prefer node:crypto`
  - Cognitive Complexity pada tiga fungsi di atas.

## Additional Issue 5: `normalizeGroupAvatars` Cognitive Complexity

Lokasi:

- `src/controllers/groupController.js:18`

Issue:

- Cognitive Complexity 23, batas 15.

Masalah:

- Fungsi melakukan traversal nested langsung:
  - admin
  - members -> user
  - documents -> signerRequests -> user
- Banyak `if` dan nested loop membuat complexity tinggi, walaupun logic sebenarnya sederhana.

Target:

- Turunkan complexity ke <= 15.
- Tetap mutasi object `group` seperti behavior sekarang.
- Tidak mengubah response shape controller.

Rencana refactor:

1. Buat helper kecil `normalizeUserAvatar(user)`.
   - Jika `user` ada, format `user.profilePictureUrl`.

2. Buat helper `normalizeMemberAvatars(members = [])`.
   - Loop members.
   - Panggil `normalizeUserAvatar(member.user)`.

3. Buat helper `normalizeSignerRequestAvatars(documents = [])`.
   - Loop documents.
   - Untuk setiap `doc.signerRequests || []`, panggil `normalizeUserAvatar(sr.user)`.

4. `normalizeGroupAvatars(group)` menjadi orchestration:

```js
function normalizeGroupAvatars(group) {
  if (!group) return;
  normalizeUserAvatar(group.admin);
  normalizeMemberAvatars(group.members);
  normalizeSignerRequestAvatars(group.documents);
}
```

Risiko:

- Pastikan helper tahan terhadap `undefined`/`null`.
- Jangan ubah nama field `profilePictureUrl`.

## Additional Issue 6: `cleanupDeletedRecords` Cognitive Complexity

Lokasi:

- `src/cron/cleanupDeletedRecords.js`

Issue:

- Cognitive Complexity 25, batas 15.

Masalah:

- Fungsi utama mengerjakan dua cleanup berbeda dalam satu body:
  - dokumen expired + file versions/audit trail
  - paket expired
- Nested loop file deletion membuat complexity tinggi.
- `try/catch` besar membuat fungsi utama makin berat.

Target:

- Turunkan complexity ke <= 15.
- Summary return tetap sama:

```js
{
  deleted: summary.documents,
  files: summary.files,
  packages: summary.packages
}
```

Rencana refactor:

1. Buat helper `getCutoffDate()`.
   - Menghitung retention cutoff.

2. Buat helper async `deleteDocumentVersionFiles(expiredDocs, fileStorage)`.
   - Loop `expiredDocs`.
   - Loop `doc.versions`.
   - Loop `[version.url, version.auditTrailUrl]`.
   - Return jumlah file yang berhasil dihapus.
   - Pertahankan best-effort warning log per file.

3. Buat helper async `cleanupExpiredDocuments(prisma, fileStorage, cutoffDate)`.
   - Query expired documents.
   - Jika kosong, log pesan lama dan return `{ documents: 0, files: 0 }`.
   - Delete files via helper.
   - Hard delete dokumen via raw query.
   - Return jumlah dokumen dan files.
   - Tangani error dengan log dan return nol agar behavior tidak crash.

4. Buat helper async `cleanupExpiredPackages(prisma, cutoffDate)`.
   - Query expired packages.
   - Jika kosong, log pesan lama dan return `0`.
   - Hard delete package via raw query.
   - Tangani error dengan log dan return nol.

5. `cleanupDeletedRecords` menjadi coordinator:

```js
export async function cleanupDeletedRecords(prisma, fileStorage) {
  const cutoffDate = getCutoffDate();
  const docs = await cleanupExpiredDocuments(prisma, fileStorage, cutoffDate);
  const packages = await cleanupExpiredPackages(prisma, cutoffDate);
  return {
    deleted: docs.documents,
    files: docs.files,
    packages,
  };
}
```

Risiko:

- Jangan ubah raw query delete.
- Jangan membuat cleanup gagal total hanya karena file delete gagal.
- Pastikan log existing tetap cukup informatif.

## Additional Issue 7: `_drawParticipantsPage` Cognitive Complexity

Lokasi:

- `src/infrastructure/pdf/AuditTrailGenerator.js:270`

Issue:

- Cognitive Complexity 36, batas 15.

Masalah:

- Fungsi menggambar halaman participants dan sekaligus menangani:
  - header/intro
  - owner table
  - loop signer
  - preview signature image
  - parsing data URI
  - validasi ukuran image
  - deteksi PNG/JPG
  - fallback embed image
  - hitung box image aspect ratio
  - render signer metadata dan verification checks
- Bagian signature preview adalah penyumbang complexity terbesar.

Target:

- Turunkan complexity ke <= 15.
- Output PDF tetap sama.
- Signature preview tetap best-effort dan tidak menggagalkan audit trail jika image invalid.

Rencana refactor:

1. Buat helper async `_embedSignaturePreviewImage(pdfDoc, signatureImageUrl)`.
   - Return `null` jika tidak ada URL.
   - Throw/return `null` untuk non-data URI dan invalid size.
   - Strip prefix base64.
   - Detect PNG/JPG magic bytes.
   - Fallback PNG -> JPG.
   - Return embedded image atau `null`.

2. Buat helper `_getFittedImageBox(embedded, pageWidth, yPos)`.
   - Hitung `drawW`, `drawH`, `boxW`, `boxH`, `boxX`, `boxY`, `boxPad`.
   - Mengisolasi aspect-ratio branching.

3. Buat helper `_drawSignaturePreview(page, fonts, embedded, width, yPos)`.
   - Draw label, rectangle, dan image.
   - Tidak melakukan parsing image.

4. Buat helper async `_tryDrawSignerSignaturePreview(pdfDoc, page, fonts, width, yPos, signer)`.
   - Orchestrate embed + draw.
   - Catch error.
   - Pertahankan skip untuk `non-data-uri-skip` dan `invalid-size`.
   - Pertahankan warning log untuk error lain.

5. Buat helper `_drawSignerIdentity(page, fonts, yPos, signer)`.
   - Draw name, role, email, phone, verification check text, signature format, signer id.
   - Return `yPos` terbaru.

6. `_drawParticipantsPage` tetap mengatur flow utama:
   - draw title/intro
   - draw owner table
   - loop signers
   - call preview helper
   - call identity/details helper
   - return final `yPos`

Risiko:

- Perhatikan `checkOverflow(140)` tetap dipanggil sebelum render signer.
- Helper yang menggambar perlu return `yPos` bila mengubah posisi.
- Jangan mengubah limit image `512 * 1024`.
- Jangan membuat generator fetch URL remote; tetap hanya data URI.

## Additional Issue 8: `stableStringify` Sort Compare Function

Lokasi:

- `src/lib/idempotency.js:20`

Issue:

- SonarQube meminta compare function yang bergantung pada `String.localeCompare` untuk sort alfabetis yang reliabel.

Saat ini:

```js
Object.keys(value)
  .sort()
```

Perbaikan:

```js
Object.keys(value)
  .sort((a, b) => a.localeCompare(b))
```

Alasan:

- Memenuhi rule Sonar untuk sorting string eksplisit.
- Tetap menjaga stable stringify berdasarkan key alfabetis.

Risiko:

- Hash idempotency payload bisa berubah bila urutan sort berbeda untuk karakter tertentu.
- Untuk key ASCII umum, hasilnya praktis sama.
- Jika ingin deterministik lintas locale, pertimbangkan:

```js
.sort((a, b) => a.localeCompare(b, "en"))
```

Namun implementasi awal cukup mengikuti permintaan Sonar dengan `a.localeCompare(b)`.

## Additional Issue 9: `csrfValidation` Cognitive Complexity

Lokasi:

- `src/middleware/csrfMiddleware.js:141`

Issue:

- Cognitive Complexity 16, batas 15.

Masalah:

- Fungsi melakukan beberapa tanggung jawab:
  - skip safe method
  - skip public path
  - validasi header token
  - lookup token dari Redis atau memory fallback
  - handling expired token fallback
  - binding token ke user authenticated

Target:

- Turunkan complexity ke <= 15.
- Behavior keamanan tetap fail-closed saat cache error.
- Public path dan safe methods tetap sama.

Rencana refactor:

1. Buat helper `shouldSkipCsrfValidation(req)`.
   - Return true untuk `GET`, `HEAD`, `OPTIONS`.
   - Return true untuk public paths.

2. Buat helper async `getStoredCsrfTokenData(csrfToken)`.
   - Jika Redis ready, return `getJSON(cacheKey(csrfToken))`.
   - Jika fallback memory, delegasikan ke helper `getMemoryCsrfTokenData(csrfToken)`.

3. Buat helper `getMemoryCsrfTokenData(csrfToken)`.
   - Ambil dari `memoryStore`.
   - Delete jika expired.
   - Return `{ userId, issuedAt }` atau `null`.

4. Buat helper `getAuthenticatedUserId(req)`.
   - Return `String(req.user.id)` jika ada.
   - Jika tidak, decode dari Authorization header.

5. `csrfValidation` menjadi:
   - skip check
   - read header
   - lookup token
   - reject jika null
   - validate binding
   - next

Risiko:

- Jangan mengubah daftar `publicPaths`.
- Jangan membuat cache error dianggap valid.
- Jangan mengubah pesan error karena bisa dipakai test/frontend.

## Additional Issue 10: `invalidateUserTokens` Cognitive Complexity

Lokasi:

- `src/middleware/csrfMiddleware.js:238`

Issue:

- Cognitive Complexity 18, batas 15.

Masalah:

- Satu fungsi menangani dua storage strategy:
  - Redis SCAN + delete
  - in-memory fallback
- Nested `for await` dan loop array key menambah complexity.

Target:

- Turunkan complexity ke <= 15.
- Behavior delete token utama + index key tetap sama.

Rencana refactor:

1. Buat helper async `collectCsrfTokensFromRedisIndex(client, indexPattern)`.
   - Loop `scanIterator`.
   - Normalisasi `key` menjadi array.
   - Extract token dari key.
   - Return array `cacheKey(token)`.

2. Buat helper async `invalidateRedisUserTokens(safeUserId)`.
   - Build `indexPattern`.
   - Import `getClient`.
   - Return `0` jika client tidak ada.
   - Collect token keys.
   - Delete index pattern.
   - Delete token keys jika ada.
   - Return `Math.max(idxDeleted, tokensToDelete.length)`.
   - Catch error dan return `0`.

3. Buat helper `invalidateMemoryUserTokens(safeUserId)`.
   - Loop `memoryStore`.
   - Delete token yang userId cocok.
   - Return count.

4. `invalidateUserTokens(userId)` menjadi:

```js
export const invalidateUserTokens = async (userId) => {
  const safeUserId = String(userId);
  return isReady()
    ? invalidateRedisUserTokens(safeUserId)
    : invalidateMemoryUserTokens(safeUserId);
};
```

Risiko:

- Pastikan `client.del(tokensToDelete)` hanya dipanggil saat array tidak kosong.
- Pertahankan warning log `[csrf] invalidateUserTokens fail:`.

## Additional Issue 11: `errorHandler` Cognitive Complexity

Lokasi:

- `src/middleware/errorHandler.js:81`

Issue:

- Cognitive Complexity 18, batas 15.

Masalah:

- Fungsi global error handler memuat semua mapping error inline:
  - JSON syntax error
  - Prisma known request error
  - Prisma validation error
  - Prisma initialization error
  - Multer error
  - BaseError
  - fallback 500

Target:

- Turunkan complexity ke <= 15.
- Response payload dan status code tetap sama.

Rencana refactor:

1. Buat helper `handleJsonSyntaxError(err, res)`.
   - Return response jika cocok.
   - Return `null` jika bukan jenis error ini.

2. Buat helper `handlePrismaKnownRequestError(err, res)`.
   - Tangani `P2002`.
   - Tangani `P2025`.
   - Default database request error.

3. Buat helper `handlePrismaError(err, res)`.
   - Delegasi known request error.
   - Tangani validation error.
   - Tangani initialization error.
   - Return `null` jika bukan Prisma error.

4. Buat helper `handleMulterError(err, res)`.
   - Tangani `LIMIT_FILE_SIZE`.
   - Tangani multer error lain.

5. Buat helper `handleBaseError(err, res)`.

6. Buat helper `sendInternalServerError(err, res)`.

7. `errorHandler` menjadi chain guard:

```js
const handled =
  handleJsonSyntaxError(err, res) ||
  handlePrismaError(err, res) ||
  handleMulterError(err, res) ||
  handleBaseError(err, res);

if (handled) return handled;
return sendInternalServerError(err, res);
```

Risiko:

- Helper yang mengirim response harus mengembalikan value truthy agar chain berhenti.
- Jangan mengubah `process.env.MAX_FILE_SIZE_MB || 5`.
- Jangan mengubah production/development stack behavior.

## Additional Issue 12: `PrismaAuthRepository.refreshToken` Cognitive Complexity

Lokasi:

- `src/repository/prisma/PrismaAuthRepository.js:220`

Issue:

- Cognitive Complexity 16, batas 15.

Masalah:

- Fungsi refresh token menangani:
  - verify JWT + mapping error
  - fetch stored token
  - revoked token reuse detection dengan grace period
  - replacement token lookup
  - revoke all sessions jika token theft
  - rotate refresh token normal
  - sync Redis best-effort
  - catch fallback

Target:

- Turunkan complexity ke <= 15.
- Jangan ubah behavior security refresh token rotation.

Rencana refactor:

1. Buat helper `_verifyRefreshJwt(oldToken)`.
   - Wrap `jwt.verify`.
   - Jika `TokenExpiredError`, throw `AuthError.SessionExpired`.
   - Jika error lain, throw `AuthError.InvalidToken`.
   - Return decoded.

2. Buat helper async `_findStoredRefreshToken(oldToken)`.
   - Query `refreshToken.findUnique`.
   - Include user.
   - Throw `AuthError.InvalidToken` jika tidak ditemukan.

3. Buat helper `_isWithinRefreshReuseGrace(storedToken, graceSeconds)`.
   - Return boolean.

4. Buat helper async `_tryBuildReplacementRefreshSession(storedToken, graceSeconds)`.
   - Jika tidak within grace atau tidak ada `replacedById`, return `null`.
   - Cari replacement token.
   - Jika replacement valid, return session response.
   - Jika tidak valid, return `null`.

5. Buat helper async `_handleRevokedRefreshToken(storedToken)`.
   - Coba replacement session.
   - Jika ada, return response.
   - Jika tidak, revoke semua sesi user dan throw suspicious activity error.

6. Di `refreshToken`:
   - verify JWT
   - load stored token
   - if revoked, return await `_handleRevokedRefreshToken(storedToken)`
   - lanjut rotation normal existing code

Risiko:

- Jangan mengubah grace period `10` detik.
- Jangan mengubah wording error suspicious activity.
- Jangan mengubah response shape:

```js
{
  session: { access_token, refresh_token, expires_in: 900 },
  user: { id, email, name, isSuperAdmin }
}
```

- Pastikan `AuthError` tetap dilempar ulang di catch utama.

## Additional Issue 13: `GroupSignatureService.signDocument` Cognitive Complexity

Lokasi:

- `src/services/groupSignatureService.js:188`

Issue:

- Cognitive Complexity 17, batas 15.

Masalah:

- Fungsi menangani banyak branch dalam satu flow:
  - validate signature image URL
  - cek signer pending
  - retry path untuk signer yang sudah signed
  - validasi dokumen dan current version
  - create signature/final signature
  - audit best-effort
  - emit realtime
  - notify semua admin grup jika ready finalize
  - build response final

Target:

- Turunkan complexity ke <= 15.
- Behavior idempotent retry `alreadySigned` tetap sama.
- Notification admin tetap best-effort dan parallel.

Rencana refactor:

1. Buat helper async `_resolvePendingGroupSignerOrRetry(safeUserId, documentId)`.
   - Cari pending signer.
   - Jika ada, return `{ signerRequest }`.
   - Jika tidak ada, cek existing request dan existing final signature.
   - Jika already signed final, return `{ alreadySignedResponse }`.
   - Jika bukan signer/telah signed tapi tidak final, throw forbidden.

2. Buat helper `_buildAlreadySignedGroupResponse(existingSignature, pendingCount)`.
   - Return object response yang saat ini inline.
   - Tetap set:
     - `isComplete: false`
     - `readyToFinalize`
     - `remainingSigners`
     - `alreadySigned: true`
     - message conditional.

3. Buat helper `_assertGroupDocumentSignable(document)`.
   - Throw not found jika document null.
   - Throw jika tidak ada `currentVersionId`.
   - Throw jika status bukan `pending`.

4. Buat helper async `_notifyAdminsReadyToFinalize(document, finalSignature)`.
   - Jalankan hanya jika `this.notificationService`.
   - Ambil semua admin.
   - Warning jika kosong.
   - `Promise.allSettled` notify admin.
   - Pertahankan log failure/success existing.

5. Buat helper `_buildGroupSignatureResponse(finalSignature, isReadyToFinalize, pendingCount)`.

Risiko:

- Jangan memindahkan metrics/log `group_sign.already_signed` sehingga observability tetap sama.
- Jangan mengubah timing audit log dan emit realtime.
- Notification error tidak boleh menggagalkan signing.

## Additional Issue 14: `PDFService._generateSignedPdf` Cognitive Complexity

Lokasi:

- `src/services/pdfService.js:122`

Issue:

- Cognitive Complexity 32, batas 15.

Masalah:

- Fungsi melakukan pipeline lengkap PDF signing:
  - validasi env dan input
  - load version
  - download/load PDF
  - resolve/embed signature image
  - draw visual signature
  - build audit trail data
  - embed/generate audit trail
  - add placeholder
  - cryptographic signing
  - regenerate separate audit trail with signed hash
  - upload result/audit trail

Target:

- Turunkan complexity ke <= 15.
- Output signed PDF, audit trail, access code, dan hash tetap sama.
- Memory cleanup tetap dijaga.

Rencana refactor:

1. Buat helper async `_loadPdfVersionForSigning(documentVersionId)`.
   - Wrap `versionRepository.findForPdfGeneration`.
   - Throw database/not found seperti sekarang.

2. Buat helper async `_loadPdfDocument(version, documentVersionId, pdfStartMemory)`.
   - Download file.
   - Log memory after download.
   - `PDFDocument.load`.
   - Map encrypted error ke `DocumentError.EncryptedFileNotAllowed`.
   - Return `pdfDoc`.

3. Pindahkan local `resolveSignatureImage` menjadi method private:
   - `_resolveSignatureImageForPdf(pdfDoc, signatureImageCache, sig)`
   - Atau lebih baik ekstrak shared helper bila nanti juga dipakai `pdfSigningCore`.

4. Buat helper async `_prepareSignaturesWithImages(pdfDoc, signaturesToEmbed)`.
   - Loop signatures.
   - Skip jika tidak ada image/width/height.
   - Return array `signaturesToEmbedWithImages`.
   - Clear cache setelah selesai.

5. Buat helper `_drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages)`.
   - Handle page bounds.
   - Hitung fit image ke box.
   - Panggil `createLockedStampAnnotation`.

6. Buat helper `_buildSignatureDataUriMap(signaturesToEmbedWithImages)`.

7. Buat helper `_buildAuditDataFactory(...)`.
   - Return function `buildAuditData({ signedHash } = {})`.
   - Menjaga mapping signer dan data URI existing.

8. Buat helper async `_prepareAuditTrailBeforeSigning(pdfDoc, options, buildAuditData)`.
   - Return `{ accessCode, auditTrailBuffer, auditMode }`.
   - Handle embedded/separate/none.

9. Buat helper async `_signPdfBuffer(pdfWithPlaceholder, certPassword)`.
   - Wrap P12Signer/SignPdf try-catch.

10. Buat helper async `_generateSeparateAuditTrailAfterSigning(...)`.

Risiko:

- Jangan mengubah `auditTrailMode` semantics: `embedded`, `separate`, `none`.
- Jangan mengubah access code generation.
- Jangan membuat remote fetch tambahan untuk audit image.
- Perhatikan `pdfWithPlaceholder = null` dan buffer cleanup.

## Additional Issue 15: `PDFService` Local `resolveSignatureImage` Cognitive Complexity

Lokasi:

- `src/services/pdfService.js:172`

Issue:

- Cognitive Complexity 17, batas 15.

Masalah:

- Local function menangani:
  - cache lookup
  - data URI parsing
  - HTTPS SSRF guard
  - safe fetch
  - size validation
  - PNG/JPEG detection
  - fallback embed
  - cache write

Target:

- Turunkan complexity ke <= 15.
- Pertahankan SSRF guard untuk HTTPS.
- Pertahankan max size `MAX_SIGNATURE_IMAGE_BYTES`.

Rencana refactor:

1. Buat helper `_getSignatureImageBytes(url)`.
   - Data URI -> Buffer.
   - HTTPS -> `assertSafeOutboundUrl` + `safeFetchBuffer`.
   - Unknown format -> log warning dan return `null`.

2. Buat helper `_isPngBytes(bytes)` dan `_isJpegBytes(bytes)`.

3. Buat helper async `_embedSignatureImageBytes(pdfDoc, imageBytes)`.
   - Return `{ embeddedImage, imageMime }`.
   - PNG/JPEG magic bytes first.
   - Fallback PNG -> JPG.

4. Main resolver:
   - cache lookup
   - get bytes
   - size check
   - embed
   - build dataUri
   - cache set

Risiko:

- Warning log prefix tetap `[PDFService]`.
- Unknown URL tetap return `null`, bukan throw.

## Additional Issue 16: `pdfSigningCore.signPdfDocument` Cognitive Complexity

Lokasi:

- `src/services/pdfSigningCore.js:133`

Issue:

- Cognitive Complexity 35, batas 15.

Masalah:

- Fungsi core signing adalah versi fungsional dari pipeline PDFService:
  - validasi dependency
  - load version
  - load PDF
  - resolve/embed signatures
  - draw visual signatures
  - audit trail
  - signing cryptographic
  - upload signed PDF/audit trail

Target:

- Turunkan complexity ke <= 15.
- Jangan ubah return contract:

```js
{
  publicUrl,
  accessCode,
  signedFileHash,
  auditTrailUrl
}
```

Rencana refactor:

1. Buat helper `assertPdfSigningDependencies({ versionRepository, fileStorage })`.

2. Buat helper `getPdfSigningCertPassword()`.

3. Buat helper async `loadVersionForPdfSigning(versionRepository, documentVersionId)`.

4. Buat helper async `loadPdfDocForSigning(fileStorage, version, memoryContext, pdfStartMemory)`.

5. Ekstrak local `resolveSignatureImage` seperti issue berikutnya.

6. Buat helper async `prepareSignaturesWithImages({ pdfDoc, signaturesToEmbed, signatureImageCache })`.

7. Buat helper `drawVisualSignatures(pdfDoc, signaturesToEmbedWithImages)`.

8. Buat helper `buildAuditDataFactory(...)`.

9. Buat helper async `prepareAuditTrailBeforeSigning(...)`.

10. Buat helper async `signPdfWithCertificate(...)`.

11. Buat helper async `uploadSigningOutputs(...)`.

Risiko:

- `pdfSigningCore` tidak menyimpan state kelas, helper sebaiknya tetap pure/module-level.
- Jangan mengubah deterministic `storageKeys`.
- Jangan mengubah memory cleanup array/buffer di akhir.

## Additional Issue 17: `pdfSigningCore` Local `resolveSignatureImage` Cognitive Complexity

Lokasi:

- `src/services/pdfSigningCore.js:205`

Issue:

- Cognitive Complexity 17, batas 15.

Masalah:

- Sama dengan resolver di `PDFService`, tetapi prefix log berbeda:
  - `[pdfSigningCore]`

Target:

- Turunkan complexity ke <= 15.
- Pertahankan SSRF guard, safe fetch, dan cache behavior.

Rencana refactor:

1. Ekstrak helper module-level:
   - `getSignatureImageBytes(url, logPrefix)`
   - `embedSignatureImageBytes(pdfDoc, imageBytes)`
   - `resolveSignatureImage({ pdfDoc, sig, signatureImageCache, logPrefix })`

2. Karena `PDFService` punya logic hampir sama, pertimbangkan shared helper di:

```text
src/services/pdfSignatureImageResolver.js
```

atau:

```text
src/infrastructure/pdf/signatureImageResolver.js
```

3. Jika membuat shared helper terlalu besar untuk batch ini, lakukan extraction lokal dulu di masing-masing file.

Risiko:

- Shared helper harus mempertahankan log prefix agar debugging tetap jelas.
- Jangan mengubah allowed URL behavior dari `assertSafeOutboundUrl`.

## Additional Issue 18: `SignatureAssetService.uploadAsset` Cognitive Complexity

Lokasi:

- `src/services/signatureAssetService.js:53`

Issue:

- Cognitive Complexity 17, batas 15.

Masalah:

- Fungsi melakukan:
  - validasi type
  - cek quota
  - validasi data URI
  - decode base64
  - validasi ukuran
  - optional compress
  - build deterministic storage key
  - idempotent existing asset handling
  - upload file
  - create DB row
  - cleanup orphan file jika DB gagal

Target:

- Turunkan complexity ke <= 15.
- Deterministic storage key tetap sama.
- Idempotent retry behavior tetap sama.

Rencana refactor:

1. Pindahkan `VALID_TYPES` ke constant module-level:

```js
const VALID_SIGNATURE_ASSET_TYPES = Object.freeze(["signature", "initial", "stamp", "text", "date"]);
```

2. Buat helper `_assertValidAssetType(type)`.

3. Buat helper async `_assertAssetQuota(userId, type)`.
   - Return `count`.
   - Throw jika count >= 10.

4. Buat helper `_decodeSignatureAssetImage(image)`.
   - Validasi `data:image/`.
   - Regex match.
   - Return `{ ext, mimeSubtype, originalBuffer }`.

5. Buat helper async `_prepareSignatureAssetBuffer(originalBuffer, mimeSubtype, type, userId)`.
   - Validasi size 2MB.
   - Skip compression untuk `svg+xml`.
   - Compress raster.
   - Log saving jika `savedKB > 5`.
   - Return `{ buffer, uploadMime }`.

6. Buat helper `_buildSignatureAssetStorageKey(userId, type, buffer, uploadMime, ext)`.
   - Hash SHA-256.
   - Tentukan upload extension.
   - Return `{ storageKey, contentHash }`.

7. Buat helper async `_returnExistingAssetIfReusable(existingAsset, shouldBeDefault, userId, type)`.

Risiko:

- Jangan mengubah max asset count 10.
- Jangan mengubah max input size 2MB.
- Jangan mengubah storage path `signatures/${userId}/${uniqueName}`.
- Cleanup orphan storage tetap wajib jika DB create gagal.

## Additional Issue 19: `SignatureService.addPersonalSignature` Cognitive Complexity

Lokasi:

- `src/services/signatureService.js:86`

Issue:

- Cognitive Complexity 26, batas 15.

Penilaian:

- Valid. Ini bukan false positive.
- Fungsi ini memegang flow security dan idempotency penting:
  - validasi signature image URL
  - load user
  - load document version
  - ownership check
  - already-completed retry shortcut
  - version limit check
  - job/sync mode branching
  - idempotency existing job validation
  - batch create signature rows
  - enqueue job + cleanup orphan rows saat race
  - sync signing fallback

Target:

- Turunkan complexity ke <= 15.
- Behavior idempotency dan race cleanup tidak berubah.

Rencana refactor:

1. Buat helper `_validatePersonalSignatureImages(signatures)`.
   - Loop signatures.
   - Panggil `_validateSignatureImageUrl`.

2. Buat helper async `_loadPersonalSigningContext(userId, documentVersionId)`.
   - Load user.
   - Load document version.
   - Assert user/document version ada.
   - Assert ownership.
   - Return `{ user, documentVersion, document }`.

3. Buat helper async `_buildAlreadyCompletedPersonalResponse(document, documentVersion)`.
   - Load final version metadata.
   - Load final access code.
   - Return response currently inline.
   - Metrics/log tetap di helper atau sebelum helper.

4. Buat helper async `_assertPersonalVersionLimit(documentVersion)`.

5. Buat helper async `_resolveExistingPersonalSigningJob({ userId, document, documentVersionId, signatures, options, idempotencyKey })`.
   - Return `null` jika tidak ada job existing.
   - Strict type/document check.
   - Build incoming fingerprint.
   - Assert fingerprint match.
   - Return reused job response.

6. Buat helper `_buildPersonalSignatureRows(...)`.

7. Buat helper `_buildPersonalSignaturesForPdf(...)`.

8. Buat helper async `_cleanupPersonalSignatureRowsAfterJobRace(createdSignatures)`.

Risiko:

- Jangan membuat signature rows sebelum existing idempotent job shortcut.
- Jangan menghapus cleanup orphan saat `jobResp.reused`.
- Jangan mengubah response for already completed signing retry.

## Additional Issue 20: `VerificationService.searchUnlock` Cognitive Complexity

Lokasi:

- `src/services/verificationService.js:234`

Issue:

- Cognitive Complexity 18, batas 15.

Penilaian:

- Valid sebagai maintainability issue.
- Behavior sekarang intentional: cached type dicoba dulu, lalu discovery mode PERSONAL -> PACKAGE -> GROUP.
- Error PIN salah/locked harus fail-fast.

Target:

- Turunkan complexity ke <= 15.
- Urutan discovery dan fail-fast tetap sama.

Rencana refactor:

1. Buat constant module-level:

```js
const VERIFICATION_TYPES = Object.freeze(["PERSONAL", "PACKAGE", "GROUP"]);
```

2. Buat helper `_isUnlockFailFastError(error)`.
   - Return true jika `statusCode === 400 || statusCode === 403`.

3. Buat helper async `_tryUnlockWithType(signatureId, type, inputCode)`.
   - Wrap `unlockVerification`.
   - Return result atau `null`.
   - Re-throw fail-fast errors.

4. Buat helper `_typesExcept(cachedType)`.

5. `searchUnlock` menjadi:
   - try cached type.
   - loop remaining types.
   - cache type on success.

Risiko:

- Jangan swallowing PIN salah/locked.
- Jangan mengubah order discovery.

## Additional Issue 21: `VerificationService.searchVerifyFile` Cognitive Complexity

Lokasi:

- `src/services/verificationService.js:268`

Issue:

- Cognitive Complexity 20, batas 15.

Penilaian:

- Valid. Mirip `searchUnlock`, tetapi ada special-case error group belum finalized.

Target:

- Turunkan complexity ke <= 15.
- Preserve behavior:
  - cached type first.
  - PERSONAL -> PACKAGE -> GROUP.
  - untuk GROUP dan error "belum difinalisasi", re-throw.

Rencana refactor:

1. Buat helper `_isGroupNotFinalizedError(type, error)`.

2. Buat helper async `_tryVerifyFileWithType(signatureId, type, fileBuffer, accessCode)`.
   - Return result atau `null`.
   - Re-throw jika group not finalized.

3. Reuse `_typesExcept(cachedType)` dan `VERIFICATION_TYPES`.

Risiko:

- Jangan swallow error group not finalized karena itu informasi penting untuk user.
- Jangan mengubah cache write TTL.

## Additional Issue 22: `urlValidator.isPrivateIp` Cognitive Complexity

Lokasi:

- `src/utils/urlValidator.js:110`

Issue:

- Cognitive Complexity 26, batas 15.

Penilaian:

- Valid dan security-relevant.
- Fungsi ini bagian SSRF defense. Logic-nya tampak benar secara umum, tapi terlalu padat sehingga susah diaudit.

Target:

- Turunkan complexity ke <= 15.
- Preserve behavior untuk private/loopback/link-local/reserved IPv4/IPv6.

Rencana refactor:

1. Buat helper `parseIpv4(ip)`.
   - Return array `[a, b, c, d]`.
   - Return `null` untuk invalid format.

2. Buat helper `isPrivateIpv4(ip)`.
   - Invalid IPv4-like input tetap dianggap private/unsafe.
   - Check:
     - `10.0.0.0/8`
     - `172.16.0.0/12`
     - `192.168.0.0/16`
     - `127.0.0.0/8`
     - `169.254.0.0/16`
     - `0.0.0.0/8`
     - `a >= 224`

3. Buat helper `isPrivateIpv6(ip)`.
   - Check:
     - `::1`
     - `fe80::/10` current prefix style
     - `fc00::/7`
     - `::`
     - IPv4-mapped `::ffff:`

4. `isPrivateIp(ip)` menjadi:

```js
const isPrivateIp = (ip) => {
  if (!ip) return false;
  return ip.includes(".") ? isPrivateIpv4(ip) : isPrivateIpv6(ip);
};
```

Risiko:

- Jangan melemahkan SSRF guard.
- Invalid IPv4-like input saat ini return `true`; preserve.
- Tambahkan/cek test untuk private/public IP contoh.

## Additional Issue 23: `SigningJobProcessor.process` Cognitive Complexity

Lokasi:

- `src/workers/signingJobProcessor.js:120`

Issue:

- Cognitive Complexity 48, batas 15.

Penilaian:

- Valid dan prioritas tinggi.
- Ini bukan false positive: method ini adalah state machine besar yang mengatur:
  - heartbeat lifecycle
  - progress update
  - worker pool run
  - transient/permanent error mapping
  - requeue
  - mark failed
  - outcome handler
  - mark completed
  - post-run persistence failure handling

Target:

- Turunkan complexity ke <= 15.
- Jangan ubah state transition job.
- Jangan ubah return outcomes:
  - `completed`
  - `requeued`
  - `failed`
  - `lost_lock`

Rencana refactor:

1. Buat helper `_startHeartbeat(job)`.
   - Return function `stopHeartbeat`.
   - Memuat interval heartbeat dan warning logs.

2. Buat helper async `_runWorkerForJob(job, payload, storageKeys, isPackage)`.
   - Untuk package return `null`.
   - Untuk non-package call `this.pool.run`.
   - Tidak menangani error requeue di sini atau bisa throw ke caller.

3. Buat helper async `_handleWorkerRunError(job, payload, err)`.
   - Map worker error.
   - Hitung attempt/reachedMax.
   - Jika transient dan belum max, call `_requeueMappedError`.
   - Jika permanent/max, call `_markFailedMappedError`.
   - Return outcome object.

4. Buat helper async `_buildOutcomeResult(job, workerResult, storageKeys, isPackage)`.
   - Jika `this.outcomeHandlers`, call handler.
   - Build `handlerWorkerResult` dan `handlerExtras`.
   - Else fallback `_buildSuccessResult`.

5. Buat helper async `_handleOutcomeError(job, workerResult, storageKeys, isPackage, err)`.
   - Map error.
   - Try requeue if transient.
   - Build base failure result.
   - Mark failed.
   - Return outcome object.

6. Buat helper async `_markJobCompletedOrRecover(job, resultJson, storageKeys)`.
   - Try `repo.markCompleted`.
   - If lost lock, return lost lock.
   - Catch DB error and delegate to `_handleMarkCompletedError`.

7. Buat helper async `_handleMarkCompletedError(job, resultJson, storageKeys, err)`.
   - Requeue if attempts remain.
   - If requeue failed/max, mark failed with `postRunPersistenceError`.

8. `process(job)` becomes:

```js
async process(job) {
  const startedAt = Date.now();
  const stopHeartbeat = this._startHeartbeat(job);
  try {
    await this._safeUpdateProgress(...);
    const payload = job.payloadJson || {};
    const isPackage = job.type === "package";
    const storageKeys = isPackage ? null : buildStorageKeys({ job, payload });
    const workerResult = await this._runWorkerForJob(...).catch(...);
    const resultJson = await this._buildOutcomeResult(...).catch(...);
    const completion = await this._markJobCompletedOrRecover(...);
    if (completion) return completion;
    log completed;
    return { outcome: "completed" };
  } finally {
    stopHeartbeat();
  }
}
```

Risiko:

- Jangan mengubah exact error codes untuk requeue/failed.
- Jangan mengubah deterministic storage key handling.
- Jangan mengubah package behavior: package handler harus tetap receive `runWorker`.
- Jangan menghilangkan lost lock handling.
- Ini perlu test minimal untuk:
  - worker transient requeue
  - worker permanent fail
  - outcome transient requeue
  - markCompleted lost lock
  - markCompleted DB error -> requeue

## Additional Issue 24: `SigningOutcomeHandlers._handlePersonal` Cognitive Complexity

Lokasi:

- `src/workers/signingOutcomeHandlers.js:106`

Issue:

- Cognitive Complexity 18, batas 15.

Penilaian:

- Valid. Bukan false positive.
- Fungsi ini benar secara niat, tetapi memuat beberapa idempotent guard dan side-effect DB dalam satu body.

Masalah:

- Flow saat ini:
  - validasi payload/worker result
  - reuse dari `previousResult.versionId`
  - reuse dari document state yang sudah completed
  - reuse dari `signedFileHash`
  - create `DocumentVersion`
  - update access code signature best-effort
  - update document completed
  - audit best-effort
  - invalidate cache

Target:

- Turunkan complexity ke <= 15.
- Preserve idempotent guard order.
- Preserve result shape dari `_buildPersonalResult`.

Rencana refactor:

1. Buat helper `_assertPersonalOutcomePayload(payload, workerResult)`.
   - Validate `documentVersionId`.
   - Validate `workerResult.signedFileHash`.

2. Buat helper async `_reusePersonalVersionFromPreviousResult(previousResult, workerResult, payload)`.
   - Return result jika reusable.
   - Return `null` jika tidak ada/versi tidak ditemukan.

3. Buat helper async `_reusePersonalVersionFromCompletedDocument(job, documentVersionId, workerResult, payload)`.
   - Load source version.
   - Load document current state.
   - Jika completed dan currentVersionId beda dari source, load final version.
   - Return `{ result, sourceVersion }` atau `{ result: null, sourceVersion }`.

4. Buat helper async `_reusePersonalVersionFromSignedHash(workerResult, payload)`.

5. Buat helper async `_updatePersonalAccessCode(firstSignatureId, accessCode)`.

6. Buat helper async `_auditPersonalOutcome(job, sourceVersion)`.

Risiko:

- Jangan mengubah fallback reuse order. Reuse by previous result harus tetap paling awal.
- Jangan membuat audit failure menggagalkan outcome.
- Jangan mengubah idempotent semantics saat `markCompleted` job gagal tapi DB sudah commit.

## Additional Issue 25: `SigningOutcomeHandlers._handleGroupFinalize` Cognitive Complexity

Lokasi:

- `src/workers/signingOutcomeHandlers.js:296`

Issue:

- Cognitive Complexity 18, batas 15.

Penilaian:

- Valid. Polanya sangat mirip `_handlePersonal`.

Masalah:

- Flow:
  - validasi `job.documentId`, payload, worker result
  - reuse previous result
  - reuse current completed document state
  - reuse signed hash
  - create final version
  - update group signature access code best-effort
  - update document completed
  - audit best-effort
  - invalidate cache

Target:

- Turunkan complexity ke <= 15.
- Preserve group finalize result shape.
- Preserve access code loading via `_loadGroupAccessCode`.

Rencana refactor:

1. Buat helper `_assertGroupFinalizeOutcomePayload(job, payload, workerResult)`.

2. Buat helper async `_reuseGroupFinalizeFromPreviousResult(job, previousResult, workerResult, payload)`.

3. Buat helper async `_reuseGroupFinalizeFromCompletedDocument(job, documentVersionId, workerResult, payload)`.

4. Buat helper async `_reuseGroupFinalizeFromSignedHash(job, workerResult, payload)`.

5. Buat helper async `_updateGroupFinalizeAccessCode(firstSignatureId, accessCode)`.

6. Buat helper async `_auditGroupFinalizeOutcome(job)`.

7. Optional follow-up: unify personal/group idempotent guard pattern with shared helper only if it stays readable.

Risiko:

- Jangan mengubah `documentId` source: group finalize memakai `job.documentId`.
- Jangan mengubah best-effort access code update behavior.
- Jangan mengubah cache invalidation.

## Additional Issue 26: `SigningOutcomeHandlers._handlePackage` Cognitive Complexity

Lokasi:

- `src/workers/signingOutcomeHandlers.js:475`

Issue:

- Cognitive Complexity 37, batas 15.

Penilaian:

- Valid dan high priority.
- Fungsi ini adalah state machine package item signing. Complexity tinggi memang mencerminkan banyak responsibility.

Masalah:

- Flow saat ini:
  - validate dependency + extras
  - validate payload package/items
  - loop items sequentially
  - idempotent skip completed doc
  - build deterministic storage keys
  - run worker per item
  - finalize package item DB atomically
  - update access code best-effort
  - collect success/item results
  - classify per-item errors
  - transient item error -> update partial status + invalidate cache + throw requeue error
  - permanent item error -> collect failed and continue
  - update package status
  - audit best-effort
  - invalidate cache
  - throw if all items failed
  - return package result

Target:

- Turunkan complexity ke <= 15.
- Preserve package state machine and partial success behavior.
- Preserve transient item requeue behavior.

Rencana refactor:

1. Buat helper `_assertPackageOutcomeReady(extras)`.
   - Check `packageRepository`.
   - Check `extras.runWorker`.

2. Buat helper `_parsePackageOutcomePayload(job)`.
   - Return `{ payload, items, packageId }`.
   - Validate packageId dan non-empty items.

3. Buat helper `_buildPackageItemStorageKeys(job, documentId)`.

4. Buat helper async `_skipCompletedPackageItemIfNeeded(documentId, success, itemResults)`.
   - Return true jika skip.

5. Buat helper async `_runPackageItemWorker(job, item, storageKeys, runWorker)`.

6. Buat helper async `_finalizePackageItem({ packageId, item, job, itemResult })`.
   - Call `packageRepository.finalizePackageItemDb`.

7. Buat helper async `_updatePackageItemAccessCode(item, itemResult)`.

8. Buat helper `_recordPackageItemSuccess(...)`.

9. Buat helper async `_handlePackageItemTransientFailure({ job, packageId, documentId, mapped, err, success, failed, itemResults })`.
   - If success exists, update package status to `partial_failure`.
   - Invalidate affected caches.
   - Build transient error with `code`, `transient`, and `packageResult`.
   - Throw transient error.

10. Buat helper `_recordPackageItemPermanentFailure(...)`.

11. Buat helper async `_finalizePackageOutcomeStatus(job, packageId, packageStatus, success, failed)`.
   - Update package status best-effort.
   - Audit best-effort.
   - Invalidate package caches.

12. Buat helper `_throwIfAllPackageItemsFailed(packageId, packageStatus, success, failed)`.

Risiko:

- Jangan ubah sequential processing. Ini sengaja memory-friendly.
- Jangan ubah transient behavior: transient item harus throw supaya processor requeue seluruh job.
- Jangan ubah permanent behavior: permanent item gagal tapi item lain lanjut.
- Jangan ubah result shape:

```js
{
  packageId,
  status,
  success,
  failed,
  items
}
```

- Jangan ubah deterministic storage key:

```js
signed-documents/${job.userId}/jobs/${job.id}/${documentId}.pdf
audit-trails/${job.userId}/jobs/${job.id}/${documentId}.pdf
```
