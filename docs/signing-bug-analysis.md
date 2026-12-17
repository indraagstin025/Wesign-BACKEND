# Bug Analysis: Signing Features (Personal, Package, Group)

Dokumen ini menyajikan hasil audit mendalam mengenai potensi cacat logika (*bugs*) dan celah konkurensi lintas fitur pada tiga sistem penandatanganan utama di DigiSign: **Personal Signing**, **Package Signing**, dan **Group Signing**. Analisis difokuskan pada 4 kategori utama: **Idempotency**, **Race Condition**, **Orphan Resource**, dan **Transaction Boundary**.

---

## RINGKASAN EKSEKUTIF
- **Total bug ditemukan:** 8
- **Bug lintas fitur (T1/T2):** 6
- **Bug single-feature (T3):** 2
- **Fitur paling rentan:** **Package Signing** (Bypass validasi ukuran/format tanda tangan, missing cloud storage cleanup on error, inkonsistensi batas dokumen Multer vs konstanta, dan incomplete version linking pada retry skip).
- **Fitur paling mature:** **Group Signing** (Memiliki state-machine workflow eksplisit, transaksional ketat via `SELECT FOR UPDATE` pada `signWithTransaction`, dan status guard `finalizing` yang mencegah penghapusan saat proses berjalan).

---

## METODOLOGI & KLASIFIKASI DEPENDENSI

### Step 1 — Klasifikasi File (Dependency Matrix)
Berdasarkan arsitektur pada `docs/signing-system-design.md`:

| Tier | Deskripsi | Daftar File & Modul Kunci |
| :--- | :--- | :--- |
| **T1** | Dipakai oleh **3 Fitur** (Dampak Maksimum) | `PdfService.js`, `AuditTrailUploader.js`, `BackblazeFileStorage.js`, `Hasher.js`, `PrismaDocumentRepository.js`, `PrismaVersionRepository.js`, `SigningJobUseCases.js`, `signingOutcomeHandlers.js`, `signingJobProcessor.js`, `signingJobRunner.js`, `AuditService.js`, `requireIdempotencyKey.js`, `urlHelper.js` |
| **T2** | Dipakai oleh **2 Fitur** (Dampak Sedang / Asimetri Kontrak) | `SignatureValidator.js` (Personal, Group — *bypassed by Package*), `DocumentAccessGuard.js` (Package, Group), `StorageCleaner.js` (Personal, Package, Group varian), `uploadMiddleware.js` (Personal, Package, Group limit handling) |
| **T3** | Khusus **1 Fitur** (*Single-Feature*) | `PrismaSignatureRepository.js` (Personal), `PrismaPackageRepository.js` (Package), `PrismaGroupSignatureRepository.js` (Group), `PrismaGroupDocumentSignerRepository.js` (Group), `PrismaGroupDocumentWorkflowRepository.js` (Group), `GroupDocumentPolicy.js` (Group), `GroupDocumentSignatureSigningUseCases.js` (Group) |

---

## DAFTAR BUG LINTAS FITUR & ARSITEKTURAL

```
+====================================================================================================+
| ID      | JUDUL BUG                                       | KATEGORI        | FITUR TERDAMPAK | TIER|
+====================================================================================================+
| BUG-01  | Bypass Idempotency Guard pada Mode Synchronous   | Idempotency /   | Personal,       | T1  |
|         |                                                 | Race Condition  | Package         |     |
| BUG-02  | Orphan File di Cloud Storage pada Audit Trail &  | Orphan Resource | Personal,       | T1/ |
|         | Package Rollback Failure                        |                 | Package         | T2  |
| BUG-03  | Asimetri Validasi Gambar: Package Signing       | Asymmetry /     | Package         | T2  |
|         | Bypass SignatureValidator                       | Validation      |                 |     |
| BUG-04  | Ketiadaan Idempotency-Key pada Endpoint         | Idempotency /   | Group           | T2/ |
|         | Penandatanganan Dokumen Group                   | Race Condition  |                 | T3  |
| BUG-05  | Ketiadaan Status Guard Dokumen Saat Background  | Race Condition/ | Personal,       | T1  |
|         | Job Berjalan (Rentan Terhapus saat Diproses)   | Transaction     | Package         |     |
| BUG-06  | Diskrepansi Kuota File Paket dan Risiko Heap    | Race Condition/ | Package         | T1/ |
|         | Out-Of-Memory pada Multer MemoryStorage         | Resource Leak   |                 | T2  |
| BUG-07  | Incomplete Version Association pada Idempotent  | Idempotency /   | Package         | T1  |
|         | Retry Skip Dokumen Paket                        | Transaction     |                 |     |
| BUG-08  | Race Condition State Rejection vs Signing       | Race Condition/ | Group           | T3  |
|         | Simultan pada Group Document                    | Transaction     |                 |     |
+====================================================================================================+
```

---

## DETAIL BUG YANG DITEMUKAN

### BUG-01: Bypass Idempotency Guard pada Mode Synchronous
- **Fitur terdampak:** Personal Signing, Package Signing
- **Severity:** TINGGI
- **Kategori:** Idempotency / Race Condition
- **File + method:**
  - `src/application/documents/DocumentSignatureUseCases.js` → `signDocument`
  - `src/application/packages/PackageSigningUseCases.js` → `signPackage`
- **Skenario konkret:**
  1. Klien mengirim request HTTP POST untuk penandatanganan personal atau paket dengan header `Idempotency-Key: abc-123`.
  2. Middleware `requireIdempotencyKey` memvalidasi keberadaan header dan menyuntikkannya ke `extras.idempotencyKey`.
  3. Konfigurasi `SIGNING_JOB_ENABLED` bernilai `false` (mode synchronous default / fallback darurat worker mati).
  4. Variabel `wantsJob` dievaluasi menjadi `false`.
  5. Blok `if (wantsJob)` dilewati, sehingga fungsi `resolveExistingPersonalSigningJob` dan `resolveExistingPackageSigningJob` **TIDAK PERNAH DIPANGGIL**.
  6. Bila klien mengirimkan 2 request paralel (misalnya pengguna melakukan double-click atau network timeout retry otomatis dari browser/gateway), kedua request lolos tanpa pemeriksaan duplikasi.
  7. Keduanya mengeksekusi pembuatan PDF, mengunggah ke storage B2, membuat record tanda tangan baru, dan membuat versi dokumen ganda (`versionNumber` bertambah 2 kali secara tidak perlu).
- **Dampak:** Duplikasi data, pemborosan storage cloud (2 file PDF identik tersimpan), inkonsistensi histori dokumen, dan biaya resource CPU/RAM tinggi karena PDF di-generate 2 kali.
- **Alasan severity:** TINGGI karena merusak prinsip dasar idempotensi API: header `Idempotency-Key` diwajibkan oleh middleware namun sama sekali diabaikan implementasi intinya ketika sistem berjalan dalam mode sinkron.
- **Bukti kode:**
  ```js
  // src/application/documents/DocumentSignatureUseCases.js (baris 100-114)
  const wantsJob = extras.signingMode
    ? extras.signingMode === "job"
    : this.jobUseCases.shouldEnqueueJob();

  if (wantsJob) {
    const existingJobResponse = await this.jobUseCases.resolveExistingPersonalSigningJob({
      userId,
      document,
      documentVersionId,
      signatures,
      options,
      idempotencyKey: extras.idempotencyKey,
    });
    if (existingJobResponse) return existingJobResponse;
  }
  ```

---

### BUG-02: Orphan File di Cloud Storage pada Audit Trail & Package Rollback Failure
- **Fitur terdampak:** Personal Signing, Package Signing
- **Severity:** TINGGI
- **Kategori:** Orphan Resource
- **File + method:**
  - `src/application/documents/DocumentSignatureUseCases.js` → `_executePersonalSigningSync`
  - `src/application/packages/PackageSigningUseCases.js` → `_signSinglePackageItem`
- **Skenario konkret:**
  *Kasus Personal Signing:*
  1. PDF berhasil di-generate dan diunggah ke storage B2 (`publicUrl` terbuat).
  2. `AuditTrailUploader.upload` mengunggah berkas audit trail PDF ke storage B2 (`auditTrailUrl` terbuat di baris 340).
  3. Eksekusi berlanjut ke `_persistSignedVersionAtomically` (baris 343).
  4. Terjadi kegagalan basis data pada transaksi Prisma (misalnya deadlock, lock timeout, atau disk write error).
  5. Blok `catch (postPdfErr)` dieksekusi (baris 384).
  6. Handler membersihkan `[publicUrl]` menggunakan `_cleanupUploadedFiles`. Namun, `auditTrailUrl` **TIDAK DIMASUKKAN** ke daftar berkas yang dibersihkan. Berkas audit trail tertinggal di B2 selamanya.
  
  *Kasus Package Signing:*
  1. Pada `PackageSigningUseCases._signSinglePackageItem`, `pdfService.generateSignedPdf` berhasil mengunggah berkas signed PDF (`publicUrl`).
  2. `auditUploader.upload` berhasil mengunggah berkas audit trail (`auditTrailUrl`).
  3. Pemanggilan `finalizePackageItemDb` gagal (misal: validasi Prisma atau conflict DB).
  4. Blok `catch (err)` di baris 329 hanya memanggil `packageRepository.deleteSignaturesByIds`.
  5. **TIDAK ADA PEMBERSIHAN STORAGE APAPUN** (`publicUrl` maupun `auditTrailUrl` tidak dihapus).
- **Dampak:** Akumulasi file yatim piatu (*orphan resources*) di cloud storage Backblaze B2 yang tidak terhubung ke record database mana pun, menimbulkan tagihan storage yang bocor secara eksponensial.
- **Alasan severity:** TINGGI karena kebocoran resource eksternal storage bersifat permanen dan tidak memiliki mekanisme garbage collection otomatis (TTL) di storage bucket.
- **Bukti kode:**
  ```js
  // src/application/documents/DocumentSignatureUseCases.js (baris 384-394)
  } catch (postPdfErr) {
    // D-04 + N-09: Rollback signature + cleanup file via StorageCleaner
    await this._rollbackSignatures(createdSignatures, "post_pdf");

    if (publicUrl) {
      await this._cleanupUploadedFiles(
        [publicUrl],
        `personal_sign_rollback:${documentVersionId}`
      );
    }
    // auditTrailUrl TIDAK PERNAH DIBERSIHKAN DI SINI!
    throw postPdfErr;
  }
  ```
  ```js
  // src/application/packages/PackageSigningUseCases.js (baris 329-338)
  } catch (err) {
    logger.warn(`[PackageSigning] Rollback signatures for doc ${originalDocId}: ${err.message}`);
    await this.packageRepository.deleteSignaturesByIds(createdSignatureIds).catch(() => { });
    // publicUrl dan auditTrailUrl SAMA SEKALI TIDAK DIBERSIHKAN DARI B2!
    throw err;
  }
  ```

---

### BUG-03: Asimetri Validasi Gambar Tanda Tangan: Package Signing Bypass `SignatureValidator`
- **Fitur terdampak:** Package Signing
- **Severity:** KRITIS
- **Kategori:** Asymmetry / Input Validation / Resource Exhaustion
- **File + method:**
  - `src/domain/SignatureValidator.js` → `validateSignatureImageUrl`
  - `src/application/packages/PackageSigningUseCases.js` → `_signSinglePackageItem`
  - `src/application/packages/PackageSigningJobUseCases.js` → `_validateAndPrepareSingleItem`
- **Skenario konkret:**
  1. Personal Signing dan Group Signing secara ketat memanggil `validateSignatureImageUrl(sig.signatureImageUrl)` sebelum memproses tanda tangan. Fungsi ini memvalidasi protokol (`data:image/` atau `https://`) dan membatasi ukuran data URI maksimal ~500KB (`MAX_DATA_URI_BYTES = 700_000`).
  2. Pada modul Package Signing (`PackageSigningUseCases.js` baris 238-250 dan `PackageSigningJobUseCases.js` baris 211-226), `signaturesPayload` langsung dipetakan ke objek database tanpa melalui `validateSignatureImageUrl`.
  3. Klien dapat mengirimkan tanda tangan berupa base64 data URI raksasa (misal 15MB per tanda tangan) atau string protokol ilegal (`javascript:`, `file://`, dll.).
  4. Muatan data langsung disimpan ke tabel `package_signatures` dan di-serialize ke JSON kolom `payload_json` di tabel `signing_jobs`.
  5. Worker thread yang mencoba membaca job payload mengalami memory blowup atau V8 string allocation failure saat mem-parse megabytes data URI di dalam 50 item dokumen.
- **Dampak:** Kerentanan DoS (Denial of Service), pembengkakan ukuran database PostgreSQL (`package_signatures` & `signing_jobs`), dan potensi crash pada thread pool worker saat memanipulasi buffer gambar raksasa.
- **Alasan severity:** KRITIS karena merupakan *security bypass* dan *resource exhaustion vector* pada fitur paket akibat inkonsistensi penerapan domain validator antar fitur.
- **Bukti kode:**
  ```js
  // src/application/packages/PackageSigningUseCases.js (baris 238-243)
  const signaturesToCreate = signaturesForThisDoc.map((sig) => ({
    packageDocumentId: packageDoc.id,
    signerId: userId,
    signatureImageUrl: sig.signatureImageUrl, // LANGSUNG DIPAKAI TANPA VALIDASI!
    pageNumber: sig.pageNumber, positionX: sig.positionX, positionY: sig.positionY,
  }));
  ```
  Bandingkan dengan proteksi di Personal Signing:
  ```js
  // src/application/documents/DocumentSignatureUseCases.js (baris 83-85 & 178-180)
  _validatePersonalSignatureImages(signatures) {
    for (const sig of signatures) {
      this._validateSignatureImageUrl(sig.signatureImageUrl);
    }
  }
  ```

---

### BUG-04: Ketiadaan Idempotency-Key pada Endpoint Penandatanganan Dokumen Group
- **Fitur terdampak:** Group Signing
- **Severity:** SEDANG
- **Kategori:** Idempotency / Race Condition
- **File + method:**
  - `src/routes/groupSignatureRoutes.js` → Router definition `POST /:documentId/sign`
  - `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js` → `signDocument`
- **Skenario konkret:**
  1. Endpoint Personal (`POST /api/signatures/personal`) dan Package (`POST /api/packages/:packageId/sign`) dilindungi oleh middleware `requireIdempotencyKey`.
  2. Endpoint Group Signing (`POST /api/group-signatures/:documentId/sign`) didaftarkan tanpa middleware `requireIdempotencyKey`.
  3. Pengguna grup menandatangani dokumen dari UI. Terjadi lag jaringan sehingga pengguna menekan tombol "Sign Document" berulang kali dalam rentang 200 milidetik.
  4. Kedua request masuk secara konkuren melewati filter awal. Walaupun salah satu request pada akhirnya akan terhadang oleh status check atau transaksi DB, pemrosesan awal (validasi sertifikat, audit logging parsial, dan dispatch event Socket.io `group_document_update`) dapat terpicu ganda sebelum transaksi row-lock pertama selesai dievaluasi.
- **Dampak:** Duplikasi event real-time pada UI anggota grup lain, inkonsistensi log audit, dan beban CPU ganda pada server kriptografi.
- **Alasan severity:** SEDANG karena transaksi database `signWithTransaction` di layer dalam memiliki penguncian baris (`FOR UPDATE`), namun ketiadaan guard di pintu masuk HTTP menyebabkan asimetri arsitektur dan pemborosan komputasi.
- **Bukti kode:**
  ```js
  // src/routes/groupSignatureRoutes.js (baris 64-68)
  router.post(
    "/:documentId/sign",
    verifyToken, // TIDAK ADA requireIdempotencyKey!
    groupSignatureController.signDocument
  );
  ```

---

### BUG-05: Ketiadaan Status Guard Dokumen Saat Background Job Berjalan (Rentan Terhapus saat Diproses)
- **Fitur terdampak:** Personal Signing, Package Signing
- **Severity:** TINGGI
- **Kategori:** Race Condition / Transaction Boundary / Orphan Resource
- **File + method:**
  - `src/application/documents/DocumentTrashUseCases.js` → `moveToTrash`
  - `src/application/packages/PackageTrashUseCases.js` → `moveToTrash`
  - `src/workers/signingOutcomeHandlers.js` → `_handlePersonal`, `_handlePackage`
- **Skenario konkret:**
  1. Pada Group Signing, saat job finalisasi di-enqueue, status dokumen diubah menjadi `finalizing`. Aturan bisnis `GroupDocumentPolicy.assertCanDeleteDocument` secara eksplisit melarang dokumen berstatus `finalizing` dihapus atau dipindahkan ke trash.
  2. Pada Personal Signing dan Package Signing, status dokumen saat job di-enqueue tetap `draft` atau `pending`.
  3. Klien memicu penandatanganan via background job (job masuk queue dengan status `queued`/`processing`).
  4. Sebelum worker selesai me-render PDF (proses butuh waktu 3-10 detik), user membuka tab lain dan mengirim request `DELETE /api/documents/:id` (pindah ke trash/soft delete).
  5. `DocumentTrashUseCases` hanya memeriksa apakah dokumen milik user dan statusnya bukan `completed`. Karena status masih `draft`/`pending`, penghapusan diizinkan (`deletedAt` diisi timestamp).
  6. Worker thread selesai me-render PDF, mengunggah ke Backblaze B2, lalu memanggil `_persistSignedVersionAtomically` di `signingOutcomeHandlers.js`.
  7. Transaksi outcome handler menimpa status dokumen menjadi `completed` dan menyetel `currentVersionId`, sehingga membatalkan efek soft-delete secara siluman (*un-delete*) atau mengalami foreign key failure bila row telah di-hard delete.
- **Dampak:** Inkonsistensi status dokumen di basis data, dokumen yang seharusnya di tong sampah tiba-tiba aktif kembali dengan status `completed`, atau worker mengalami unhandled error yang meninggalkan orphan PDF di storage.
- **Alasan severity:** TINGGI karena merusak integritas *lifecycle* dokumen akibat asimetri state guard antara Group Signing (yang memiliki status `finalizing`) dengan Personal/Package.
- **Bukti kode:**
  ```js
  // src/application/documents/DocumentTrashUseCases.js (baris 16-25)
  const doc = await this.documentRepository.findById(documentId);
  if (!doc) throw DocumentError.NotFound(documentId);

  // BUG: Tidak ada verifikasi apakah ada signing_job berstatus 'processing'/'queued'!
  await this.documentRepository.softDelete(documentId);
  ```
  Bandingkan dengan proteksi ketat pada Group Signing:
  ```js
  // src/domain/group-documents/GroupDocumentPolicy.js
  if (document.status === DOCUMENT_STATUS.FINALIZING) {
    throw GroupDocumentError.DocumentFinalizing("Dokumen sedang dalam proses finalisasi tanda tangan.");
  }
  ```

---

### BUG-06: Diskrepansi Kuota File Paket dan Risiko Heap Out-Of-Memory pada Multer MemoryStorage
- **Fitur terdampak:** Package Signing
- **Severity:** TINGGI
- **Kategori:** Race Condition / Resource Exhaustion
- **File + method:**
  - `src/config/constants.js` → `DOCUMENT_LIMITS`
  - `src/middleware/uploadMiddleware.js` → `uploadPackageDocumentsArray`
- **Skenario konkret:**
  1. `src/config/constants.js` mendefinisikan limit dokumen paket:
     - `PACKAGE_MAX_FILE_SIZE: 50 * MB`
     - `MAX_PACKAGE_DOCUMENTS: 50`
  2. Middleware Multer dikonfigurasi menggunakan `multer.memoryStorage()`, yang artinya setiap byte file yang diunggah disimpan di dalam RAM (V8 heap) Node.js sebelum controller dipanggil.
  3. Di `uploadMiddleware.js` baris 130, array dibatasi 5 file:
     `uploadPackageDocument.array("documentFiles", 5)`
     Terdapat diskrepansi 10x lipat antara `MAX_PACKAGE_DOCUMENTS` (50 dokumen pada konstanta) dan limit Multer (5 dokumen).
  4. Jika seorang pengguna mengunggah 5 dokumen masing-masing berukuran 45 MB, satu request HTTP langsung mengonsumsi ~225 MB memori Buffer V8 di proses utama.
  5. Bila ada 3 pengguna bersamaan melakukan upload paket, memori Node.js melonjak >700 MB.
  6. Pada server dengan alokasi RAM standar (1 GB - 2 GB container), V8 garbage collector gagal mengklaim memori cukup cepat, memicu proses crash dengan `FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`.
- **Dampak:** Seluruh server backend crash seketika, memutus seluruh koneksi pengguna aktif dan menggagalkan semua proses penandatanganan personal maupun grup yang sedang berjalan.
- **Alasan severity:** TINGGI karena limit file 50 MB dengan buffer memory storage merupakan vektor instabilitas infrastruktur fatal bagi runtime Node.js single-threaded.
- **Bukti kode:**
  ```js
  // src/config/constants.js (baris 14 & 18)
  export const DOCUMENT_LIMITS = {
    PACKAGE_MAX_FILE_SIZE: 50 * MB,
    MAX_PACKAGE_DOCUMENTS: 50, // Diskrepansi: di constants 50, di middleware cuma 5
  };
  ```
  ```js
  // src/middleware/uploadMiddleware.js (baris 5, 124, 130)
  const storage = multer.memoryStorage(); // Disimpan di RAM V8!
  ...
  export const uploadPackageDocumentsArray = uploadPackageDocument.array("documentFiles", 5);
  ```

---

### BUG-07: Incomplete Version Association pada Idempotent Retry Skip Dokumen Paket
- **Fitur terdampak:** Package Signing
- **Severity:** SEDANG
- **Kategori:** Idempotency / Transaction Boundary
- **File + method:**
  - `src/workers/signingOutcomeHandlers.js` → `_skipCompletedPackageItemIfNeeded`
  - `src/repository/prisma/PrismaPackageRepository.js` → `finalizePackageItemDb`
- **Skenario konkret:**
  1. Sebuah paket dengan 3 dokumen diproses oleh background worker.
  2. Dokumen #1 selesai di-render dan `document` di-update statusnya menjadi `completed`.
  3. Tiba-tiba terjadi kegagalan jaringan basis data saat memperbarui relasi `PackageDocument` (`doc_version_id`). Worker melempar transient error dan job dijadwalkan ulang (*retry*).
  4. Pada putaran retry berikutnya, worker memanggil `_skipCompletedPackageItemIfNeeded(documentId, success, itemResults)` (baris 552).
  5. Karena `docNow.status === "completed"`, fungsi ini menganggap dokumen sudah beres, memasukkannya ke daftar `success`, dan langsung melakukan `continue`.
  6. Dokumen dilewati tanpa pernah mengeksekusi `_finalizePackageItem` atau memperbarui kolom `PackageDocument.doc_version_id` yang tertinggal di run sebelumnya.
  7. Status paket akhirnya diubah menjadi `completed`, tetapi metadata relasi `PackageDocument` memiliki pointer versi yang bernilai null atau menunjuk ke versi awal sebelum ditandatangani.
- **Dampak:** Unduhan paket melalui zip atau API detail paket menyajikan versi dokumen lama (belum bertanda tangan) untuk item yang sempat terputus koneksinya saat retry, meskipun dokumen individualnya sudah selesai ditandatangani.
- **Alasan severity:** SEDANG karena tidak menyebabkan crash runtime, namun merusak integritas konsistensi relasi data pada fitur paket.
- **Bukti kode:**
  ```js
  // src/workers/signingOutcomeHandlers.js (baris 631-638)
  async _skipCompletedPackageItemIfNeeded(documentId, success, itemResults) {
    const docNow = await this.documentRepository.findByIdSimple(documentId);
    if (docNow && docNow.status === "completed") {
      success.push(documentId);
      itemResults.push({ documentId, alreadySigned: true });
      return true; // Langsung skip tanpa memverifikasi PackageDocument.doc_version_id!
    }
    return false;
  }
  ```

---

### BUG-08: Race Condition State Rejection vs Signing Simultan pada Group Document
- **Fitur terdampak:** Group Signing
- **Severity:** SEDANG
- **Kategori:** Race Condition / Transaction Boundary
- **File + method:**
  - `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js` → `signDocument`
  - `src/application/group-documents/GroupDocumentRejectUseCases.js` → `rejectDocument`
- **Skenario konkret:**
  1. Dokumen grup memiliki 2 penandatangan: Signer A dan Signer B (mode parallel).
  2. Signer A memanggil endpoint penandatanganan `POST /:documentId/sign`. Validasi awal membaca status dokumen `pending` (valid).
  3. Tepat sebelum transaksi Signer A melakukan `SELECT FOR UPDATE` pada baris dokumen, Signer B memanggil `POST /:documentId/reject`.
  4. Request Signer B berhasil mengubah status dokumen di database menjadi `rejected`.
  5. Eksekusi Signer A berlanjut ke worker render PDF dan pembuatan baris tanda tangan. Jika Signer A adalah penandatangan terakhir yang ditunggu, proses finalisasi dapat menimpa status dokumen dari `rejected` menjadi `finalizing` atau `completed`.
  6. Hasil akhirnya adalah dokumen yang telah ditolak oleh salah satu pihak secara resmi tetap berubah status menjadi `completed` dengan sertifikat tertanam.
- **Dampak:** Pelanggaran integritas hukum penandatanganan grup di mana dokumen yang telah ditolak oleh anggota tetap disahkan sebagai dokumen sah bertanda tangan lengkap.
- **Alasan severity:** SEDANG karena jendela waktu race condition berada di antara validasi luar dan acquire lock transaksi, namun konsekuensi bisnisnya fatal terhadap keabsahan dokumen hukum.
- **Bukti kode:**
  ```js
  // src/application/group-documents/GroupDocumentSignatureSigningUseCases.js
  // Pengecekan status dokumen dilakukan di awal sebelum worker render PDF:
  const document = await this.groupDocumentRepository.findById(documentId);
  if (document.status !== DOCUMENT_STATUS.PENDING) {
    throw GroupDocumentError.InvalidStatus("Dokumen tidak dalam status pending.");
  }
  // Worker PDF berjalan asinkron di luar lock transaksi database...
  // Bila reject masuk di sela-sela waktu ini, dokumen yang di-reject tetap ditandatangani!
  ```

---

## MATRIKS ASIMETRI LINTAS FITUR

Tabel berikut merangkum kesenjangan (*asymmetry*) proteksi antar 3 fitur:

| Dimensi Proteksi | Personal Signing | Package Signing | Group Signing | Evaluasi Kesenjangan |
| :--- | :--- | :--- | :--- | :--- |
| **Pessimistic Lock (`SELECT FOR UPDATE`)** | ❌ Tidak ada (bergantung unique index Prisma) | ✅ Ada per dokumen item (`_lockDocument`) | ✅ Ada di level dokumen (`signWithTransaction`) | Asimetri: Personal rentan race condition P2002 pada multi-tab sign |
| **Validasi Gambar (`SignatureValidator`)** | ✅ Ya (data URI & HTTPS, cap ~500KB) | ❌ **TIDAK ADA** (Bypass total) | ✅ Ya (data URI & HTTPS, cap ~500KB) | **Celah kritis pada Package Signing** |
| **Enforce Idempotency-Key di Route** | ✅ Ya (`requireIdempotencyKey`) | ✅ Ya (`requireIdempotencyKey`) | ❌ **TIDAK ADA** | Asimetri: Group mengandalkan state check internal |
| **Idempotency Guard pada Sync Mode** | ❌ **Bypass total** (hanya dicek bila `wantsJob`) | ❌ **Bypass total** (hanya dicek bila `wantsJob`) | ⚠️ Partial (cek status signer) | Dua fitur utama membocorkan eksekusi ganda di mode sync |
| **Cleanup Cloud Storage on Failure** | ⚠️ Partial (`publicUrl` dibersihkan, `auditTrailUrl` bocor) | ❌ **TIDAK ADA** (Semua file di B2 bocor jika DB fail) | ✅ Terpusat via cleanups di outcome handler | Package paling rentan menimbulkan orphan files |
| **Status Guard saat Job Diproses** | ❌ Dokumen tetap `draft`/`pending` (bisa di-trash) | ❌ Dokumen tetap `draft`/`pending` (bisa di-trash) | ✅ Dokumen diubah ke `finalizing` (delete diblokir) | Personal & Package rentan konflik un-delete / foreign key fail |

---

## REKOMENDASI PERBAIKAN PRIORITAS

1. **Perbaikan Idempotensi Sync Mode (BUG-01):**
   Pindahkan pemeriksaan idempotensi dari `if (wantsJob)` ke layer terluar use case menggunakan `runIdempotentRequest` berbasis Redis / PostgreSQL lock, sehingga request sinkron maupun asinkron terlindungi secara seragam.
2. **Standardisasi SignatureValidator (BUG-03):**
   Wajibkan pemanggilan `validateSignatureImageUrl` di `PackageSigningUseCases` dan `PackageSigningJobUseCases` sebelum memproses item apa pun ke dalam database.
3. **Pembersihan Storage Lengkap (BUG-02):**
   Pastikan array cleanup pada blok `catch` mencakup `auditTrailUrl` dan integrasikan `StorageCleaner` ke dalam `PackageSigningUseCases._signSinglePackageItem`.
4. **Penerapan Status `finalizing` Lintas Fitur (BUG-05):**
   Terapkan mutasi status `finalizing` pada dokumen personal dan paket segera setelah job penandatanganan dimasukkan ke dalam antrean (*enqueued*), serta sesuaikan `DocumentTrashUseCases` agar menolak operasi hapus pada dokumen yang sedang diproses.
5. **Konfigurasi Streaming / Disk Storage untuk Upload Paket (BUG-06):**
   Ganti `multer.memoryStorage()` dengan `multer.diskStorage()` untuk upload paket atau sesuaikan limit `DOCUMENT_LIMITS.PACKAGE_MAX_FILE_SIZE` menjadi proporsional (misal 15 MB) guna mencegah lonjakan memori heap V8.
