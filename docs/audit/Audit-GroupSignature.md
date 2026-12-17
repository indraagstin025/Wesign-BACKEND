# Audit Keamanan Modul Tanda Tangan Grup (Group Signature) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 7 - Tanda Tangan Grup (Group Signature) |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran route -> controller -> facade -> use case -> repository -> worker -> PDF/storage -> verifikasi publik, `npm audit --omit=dev`, dan Jest |
| Cakupan | `groupSignatureRoutes`, `groupSignatureController`, `groupDocumentController` (finalize), `GroupDocumentSignatureUseCases`, `GroupDocumentSignatureDraftUseCases`, `GroupDocumentSignatureSigningUseCases`, `GroupDocumentSignatureRejectionUseCases`, `GroupDocumentFinalizationUseCases`, `GroupDocumentPolicy`, `PrismaGroupSignatureRepository`, `PrismaGroupDocumentSignerRepository`, `PrismaGroupDocumentWorkflowRepository`, `PrismaSigningJobRepository` (group finalize), `signingOutcomeHandlers` (`group_finalize`), `signingJobProcessor`, `PdfService`, `PdfManipulationService`, `VerificationHelper`, `VerificationQueryUseCases`, `signatureController` (verifikasi), rate limit, idempotency, schema, dan test grup |
| Di luar cakupan | Audit ulang Authentication, Single Document, Group Document, Package Document, Signature, dan Package Signature; frontend; konfigurasi B2/Redis/PostgreSQL produksi; uji penetrasi dinamis; audit hukum PP 71/2019; dan uji beban |

---

## 1. Ringkasan Eksekutif

Modul Group Signature adalah jalur finalisasi dokumen grup: setiap anggota yang ditunjuk menandatangani versi aktif, lalu uploader atau admin grup memfinalisasi dokumen melalui job `group_finalize`. Job membakar seluruh signature ke satu PDF final, membuat `DocumentVersion` baru, dan mengubah dokumen menjadi `completed`. Setelah itu verifikasi publik dilakukan lewat QR/access code dan unggah PDF ke `/api/signatures/verify-file`.

Audit ini menemukan **16 temuan**: 2 kritis, 5 tinggi, 5 sedang, dan 4 rendah. Dua temuan kritis membuat verifikasi publik tidak dapat dipercaya:

1. **K-01** - baris `SignatureGroup` tetap menempel pada versi sumber, sedangkan PDF final disimpan pada versi baru. Verifikasi memakai hash versi sumber, sehingga **PDF final yang benar dinyatakan INVALID dan PDF asli tanpa tanda tangan dinyatakan VALID**.
2. **K-02** - metadata verifikasi grup menampilkan **pemilik dokumen** sebagai penanda tangan dan memakai `document.createdAt` sebagai `signedAt`, bukan signer dan waktu tanda tangan yang sebenarnya.

Jalur finalisasi memiliki beberapa kontrol positif: seluruh route memakai autentikasi, finalisasi dibatasi uploader/admin, header idempotency wajib, dokumen dikunci dengan `SELECT ... FOR UPDATE`, dan jumlah signer PENDING/REJECTED diperiksa sebelum enqueue. Namun kontrol tersebut belum menutup masalah lifecycle: worker tidak memeriksa versi aktif, kuorum dapat dikurangi setelah sebagian signer menandatangani, hanya signature pertama yang mendapat PIN/QR, dan response finalisasi yang sudah selesai dapat membocorkan baris admin grup beserta hash password.

**Status kesiapan:** modul ini belum siap produksi untuk dokumen grup yang mengandalkan verifikasi publik, bukti hukum, atau audit trail. Prioritas P0 adalah memperbaiki binding signature ke versi final, metadata verifikasi, filter status/soft delete, dan kebocoran response finalisasi.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 2 | K-01 s.d. K-02 |
| Tinggi | 5 | H-01 s.d. H-05 |
| Sedang | 5 | M-01 s.d. M-05 |
| Rendah | 4 | L-01 s.d. L-04 |
| **Total temuan** | **16** | |

Catatan: 19 kerentanan dependensi produksi tidak dihitung ulang sebagai temuan baru. Temuan tersebut sudah dicatat sebagai **H-07 pada `Audit-Authentication.md`** dan diringkas pada Bagian 9.

### Temuan Prioritas

| Prioritas | ID | Ringkasan | Dampak utama |
|---|---|---|---|
| P0 | K-01 | Signature grup tetap di versi sumber | PDF final INVALID; PDF asli VALID |
| P0 | K-02 | Verifikasi memakai owner dan `createdAt` | Atribusi dan waktu tanda tangan palsu |
| P0 | H-05 | Response finalisasi membocorkan admin + `password` | Kebocoran hash kredensial |
| P0 | H-01 | DRAFT/soft-deleted tetap dapat diverifikasi | Bukti palsu dan kebocoran metadata |
| P1 | H-02 | Worker tidak memeriksa versi/lifecycle | Job lama menimpa revisi baru |
| P1 | H-03 | Kuorum dapat dikurangi setelah signing | Finalisasi tanpa jumlah signer yang disepakati |
| P1 | H-04 | PIN/QR hanya pada signature pertama | Signer lain dapat diverifikasi tanpa kunci |
| P1 | M-01 | Geometri signature tidak divalidasi | Tanda tangan visual hilang/rusak |

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai Group Signature dibaca, termasuk route, controller, facade, sub-use-case, policy, repository, Prisma extension, worker finalization, PDF service, storage, dan jalur verifikasi publik.
- **Analisis lifecycle:** transisi `DRAFT`, `PENDING`, `FINALIZING`, `COMPLETED`, `ARCHIVED`, dan `REJECTED` diperiksa terhadap operasi sign, reject, update signers, finalize, delete, dan restore. Perhatian khusus diberikan pada pekerjaan worker yang berjalan setelah status dokumen berubah.
- **Analisis versi dan hash:** alur `SignatureGroup.documentVersionId`, `Document.currentVersionId`, `DocumentVersion.hash`, `signedFileHash`, dan `VerificationHelper.extractStoredHash` ditelusuri untuk memastikan file mana yang sebenarnya diverifikasi.
- **Analisis otorisasi per-operasi:** setiap endpoint dipetakan ke middleware autentikasi, policy, dan repository yang dipakai. Fokus pada perbedaan hak uploader, admin grup, member, viewer, dan signer.
- **Analisis transaksi dan idempotency:** `signWithTransaction`, `finalizeGroupOutcomeAtomic`, `replaceSignersAndStatusAtomic`, `_createOrReuseGroupFinalizeJobAndMarkFinalizing`, dan guard retry worker diperiksa terhadap race condition serta duplikasi baris.
- **Analisis soft delete:** perilaku `findUnique`, `findFirst`, `findMany`, `count`, `delete`, dan `deleteMany` dibandingkan dengan `softDeleteMiddleware`.
- **Analisis output verifikasi:** field yang dikembalikan `formatVerificationMetadata` dan `verifyUploadedFile` diperiksa terhadap data pribadi, hash, URL storage, dan status signature.
- **Pengujian terarah:** unit test grup dijalankan tanpa coverage untuk mengukur kondisi test saat ini. Hasil lengkap ada di Bagian 8.
- **Audit dependensi:** `npm audit --omit=dev` dijalankan untuk memotret risiko rantai pasok produksi.

### 2.2 Perintah yang Dijalankan

```text
npx jest __test__/unit/application/group-documents __test__/unit/domain/GroupDocumentPolicy.test.js --coverage=false
npm audit --omit=dev
```

Pemeriksaan tambahan dilakukan dengan pembacaan langsung dan pencarian kode untuk simbol berikut:

```text
SignatureGroup, documentVersionId, finalizeGroupOutcomeAtomic, findByIdForVerification,
extractStoredHash, requestData, accessCode, displayQrCode, qrCodeDataUrl,
replaceSignersAndStatusAtomic, updateSignatureId, storageKey, signedStorageKey
```

### 2.3 Catatan

- Audit ini bersifat read-only. Tidak ada perubahan kode sumber, schema, test, atau konfigurasi yang dilakukan.
- Nomor baris mengacu pada working tree saat audit tanggal 25 Oktober 2026. Perubahan kode setelah tanggal tersebut dapat menggeser referensi.
- Kegagalan unit test yang dilaporkan di Bagian 8 sebagian besar merupakan **contract drift** antara test dan implementasi, bukan bukti adanya regresi runtime. Namun test tersebut tetap tidak dapat dipakai sebagai bukti bahwa jalur kritis aman.
- Tidak ada pengujian dinamis terhadap database, Redis, Backblaze B2, atau worker production. Temuan diverifikasi dari kode dan kontrak repository.

### 2.4 Risiko Bersama dengan Modul Lain

Temuan berikut memiliki akar masalah yang sama dengan modul lain. Temuan tersebut **tidak dihitung ulang** sebagai temuan baru, tetapi relevansinya terhadap Group Signature dicatat.

| Modul | Temuan | Keterkaitan dengan Group Signature |
|---|---|---|
| `Audit-Signature.md` | K-02 | Signature menempel pada versi sumber; Group Signature mengalami manifestasi yang sama (K-01) |
| `Audit-Signature.md` | H-02, H-03 | Verifikasi tidak memeriksa status dan soft delete; Group Signature memiliki varian pada H-01 |
| `Audit-Signature.md` | H-04 | Access code 24 bit, plaintext, tanpa lockout di `verify-file`; Group Signature mewarisi kontrol PIN yang sama (H-04) |
| `Audit-Signature.md` | M-02, M-03 | `auditTrailMode`, `displayQrCode`, dan `category` dikendalikan client; finalisasi grup meneruskan `auditTrailMode` dari body |
| `Audit-Signature.md` | M-07 | Metadata verifikasi mengekspos email/IP/storage key; Group Signature mengembalikan metadata yang sama |
| `Audit-GroupDocument.md` | K-01 | Uploader yang sudah dikeluarkan tetap dapat memfinalisasi; memperbesar dampak H-05 |
| `Audit-GroupDocument.md` | H-02 | Soft delete dapat dilewati lewat `findUnique`; Group Signature menambah varian verifikasi publik (H-01) |
| `Audit-GroupDocument.md` | H-04 | Penolakan tidak durable dan status dapat kembali PENDING; berhubungan dengan H-03 |
| `Audit-GroupDocument.md` | H-05 | Audit trail Group Document efektif tidak aktif; memperkuat M-05 |
| `Audit-GroupDocument.md` | M-01 | Detail dokumen mengekspos PII/signature ID ke seluruh anggota; memperbesar H-04 |
| `Audit-GroupDocument.md` | M-05 | Dua finalize job dapat dibuat; berhubungan dengan H-02 |
| `Audit-GroupDocument.md` | M-06 | Rate limit belum menutup endpoint signing; tidak diulang sebagai temuan baru |
| `Audit-GroupDocument.md` | M-07 | Jalur signing tidak memeriksa ulang keanggotaan; tidak diulang sebagai temuan baru |
| `Audit-PackageSignature.md` | M-02 | Client mengontrol `auditTrailMode`; finalisasi grup juga menerima nilai dari body |
| `Audit-Authentication.md` | H-07 | 19 kerentanan dependensi produksi; snapshot yang sama dengan Bagian 9 |

---

## 3. Temuan Kritis

### K-01 - Signature grup tetap menempel pada versi sumber; PDF final ditolak dan PDF asli dinyatakan VALID

**Kategori:** Integritas bukti tanda tangan / kesalahan verifikasi  
**Severitas:** Kritis  
**Komponen:** `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/application/verification/VerificationHelper.js`, `src/application/verification/VerificationQueryUseCases.js`, `prisma/schema.prisma`

**Bukti:**

- Finalisasi membaca signature pada versi aktif saat itu: `findAllByVersionId(document.currentVersionId)` (`GroupDocumentFinalizationUseCases.js:46`). Payload job membawa `documentVersionId: document.currentVersionId` (`:60-70`).
- Worker membuat `DocumentVersion` baru dengan `url` = PDF final, `hash` = `signedFileHash`, dan `signedFileHash` = hash PDF final (`signingOutcomeHandlers.js:370-377`). Dokumen kemudian diubah ke versi baru tersebut (`:383-387`).
- Repository atomik melakukan hal yang sama: `tx.documentVersion.create` (`PrismaGroupDocumentWorkflowRepository.js:332-344`) lalu `tx.document.update` dengan `currentVersionId: version.id` (`:354-362`). Satu-satunya update pada `SignatureGroup` adalah pemasangan `accessCode` ke `firstSignatureId` (`:347-352`). Tidak ada kode yang memindahkan `SignatureGroup.documentVersionId` ke versi final.
- `SignatureGroup.documentVersionId` adalah relasi wajib ke versi sumber (`prisma/schema.prisma:282`). Schema tidak memiliki `signedVersionId` atau `finalVersionId` pada `SignatureGroup` (`:280-319`).
- Verifikasi mengambil relasi `documentVersion` dari baris signature, bukan dari `Document.currentVersionId` (`PrismaGroupSignatureRepository.js:211-244`).
- `extractStoredHash` mengembalikan `docVersion.signedFileHash || docVersion.hash` (`VerificationHelper.js:30-33`). Versi sumber tidak memiliki `signedFileHash`, sehingga yang dipakai adalah hash PDF asli yang belum ditandatangani.
- `verifyUploadedFile` menghitung SHA-256 file yang diunggah dan membandingkannya dengan hash tersebut (`VerificationQueryUseCases.js:51-65`). Metadata juga mengembalikan `originalDocumentUrl` dari versi sumber (`VerificationHelper.js:79`).

**Skenario serangan:**

1. Dokumen grup diunggah sebagai versi sumber V1. Hash V1 adalah hash PDF asli.
2. Semua signer menandatangani. Finalisasi membuat versi V2 berisi PDF bertanda tangan dan mengubah `currentVersionId` ke V2.
3. QR pada PDF final menunjuk ke `SignatureGroup` yang masih memiliki `documentVersionId = V1`.
4. Verifier mengunggah PDF final V2 ke `POST /api/signatures/verify-file`. Server membandingkan hash V2 dengan hash V1 dan mengembalikan `INVALID`.
5. Verifier mengunggah PDF asli V1 tanpa tanda tangan. Hash-nya cocok dengan V1 dan server mengembalikan `VALID`.

**Dampak:**

- Fungsi utama verifikasi terbalik: file yang benar ditolak, file yang salah diterima.
- PDF asli tanpa tanda tangan dapat dipresentasikan sebagai dokumen terverifikasi.
- Bukti legal, audit trail, dan hash yang tercetak di PDF tidak konsisten dengan hash yang dipakai server.
- Integrasi pihak ketiga yang memercayai endpoint verifikasi akan mengambil keputusan berdasarkan status yang salah.
- Backfill diperlukan karena data lama juga menyimpan signature pada versi sumber.

**Perbaikan:**

- Tambahkan kolom eksplisit `signedVersionId` pada `SignatureGroup`, isi dengan versi final saat finalisasi, lalu gunakan kolom itu di seluruh jalur verifikasi.
- Alternatif yang lebih kuat: buat `DocumentVersion` final terlebih dahulu, lalu buat atau pindahkan seluruh signature ke versi final dalam satu transaksi. Jangan biarkan signature menunjuk ke versi sumber setelah finalisasi.
- Verifikasi harus membaca versi final yang ditunjuk signature atau `Document.currentVersionId` yang sudah diverifikasi konsisten, bukan versi sumber.
- Jangan pernah fallback ke `DocumentVersion.hash` untuk signature yang diklaim final. Jika `signedFileHash` tidak ada, kembalikan `PENDING`/`UNVERIFIED`, bukan `REGISTERED`.
- Tambahkan backfill untuk signature grup lama dan test integrasi yang mengunggah PDF final serta PDF asli.

**Verifikasi perbaikan:**

```text
1. Buat dokumen grup, tandatangani semua signer, lalu finalisasi.
2. Unduh PDF final dari response/history.
3. POST /api/signatures/verify-file dengan PDF final -> VALID dan hash cocok.
4. POST /api/signatures/verify-file dengan PDF asli -> INVALID.
5. Periksa SignatureGroup.documentVersionId/signedVersionId -> menunjuk versi final.
6. Ulangi untuk data lama setelah backfill.
```

---

### K-02 - Verifikasi publik menampilkan pemilik dokumen sebagai penanda tangan dan waktu dibuat dokumen sebagai `signedAt`

**Kategori:** Integritas bukti tanda tangan / salah atribusi  
**Severitas:** Kritis  
**Komponen:** `src/application/verification/VerificationHelper.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/group-documents/GroupDocumentLifecycleUseCases.js`

**Bukti:**

- `formatVerificationMetadata` menentukan `mainSigner` sebagai berikut: `const mainSigner = (type === 'GROUP' && docVersion?.document?.owner) ? docVersion.document.owner : signer;` (`VerificationHelper.js:68`). Untuk tipe `GROUP`, signer sebenarnya diabaikan.
- `signedAt` untuk tipe `GROUP` diisi dengan `docVersion?.document?.createdAt` (`VerificationHelper.js:75`), yaitu waktu dokumen dibuat, bukan waktu tanda tangan.
- `_allSigners` hanya dibaca jika ada (`VerificationHelper.js:58-66`), tetapi tidak ada kode di `src` yang pernah mengisi field tersebut. Pencarian `_allSigners` hanya menemukan dua baris di helper itu.
- `findByIdForVerification` sebenarnya memilih `signer` (`PrismaGroupSignatureRepository.js:221-223`), tetapi hasilnya tidak dipakai untuk tipe `GROUP` karena percabangan di atas.
- Detail dokumen grup mengembalikan `signatureGroup.id` dan `signerId` kepada seluruh anggota grup, termasuk viewer (`GroupDocumentLifecycleUseCases.js:333-370`). Ini memudahkan enumerasi signature ID yang kemudian dapat diverifikasi publik.

**Skenario serangan:**

1. Anggota grup atau pihak yang memperoleh signature ID membuka `GET /api/signatures/verify/:signatureId`.
2. Server mengembalikan nama/email pemilik dokumen sebagai `signerName`/`signerEmail`, bukan nama signer yang menandatangani.
3. `signedAt` menunjukkan waktu dokumen dibuat, sehingga tanda tangan tampak terjadi sebelum proses signing dimulai.
4. Pemilik dokumen dapat mengklaim atau menyangkal tanda tangan karena bukti publik tidak menunjukkan siapa yang benar-benar menandatangani.
5. `groupSigners` tidak pernah muncul karena `_allSigners` tidak diisi, sehingga verifier tidak dapat melihat daftar lengkap penanda tangan.

**Dampak:**

- Atribusi tanda tangan salah secara sistematis untuk seluruh dokumen grup.
- Waktu tanda tangan yang dipublikasikan tidak benar dan dapat merusak urutan peristiwa hukum.
- Daftar signer lengkap tidak tersedia, sehingga verifikasi tidak dapat membuktikan kuorum.
- Pemilik dokumen menjadi pihak yang secara otomatis dianggap menandatangani, meskipun ia tidak menandatangani.
- Bukti tidak dapat dipertanggungjawabkan dalam sengketa atau audit kepatuhan.

**Perbaikan:**

- Untuk `GROUP`, gunakan `sig.signer` sebagai `mainSigner`, bukan `docVersion.document.owner`.
- Set `signedAt` dari `sig.signedAt || sig.createdAt`, bukan `document.createdAt`.
- Kembalikan daftar seluruh signer grup dari signature SIGNED pada versi final, lengkap dengan `signedAt` masing-masing. Jangan mengandalkan `_allSigners` yang tidak pernah diisi.
- Tampilkan pemilik dokumen pada field terpisah, misalnya `documentOwner`, agar tidak tercampur dengan `signer`.
- Tambahkan test verifikasi grup yang memeriksa nama signer, email, `signedAt`, dan daftar signer.

**Verifikasi perbaikan:**

```text
1. Buat dokumen grup dengan owner A dan signer B.
2. B menandatangani, lalu dokumen difinalisasi.
3. GET /api/signatures/verify/:signatureId milik B.
4. Pastikan signerName = B, signerEmail = email B, signedAt = waktu B menandatangani.
5. Pastikan groupSigners berisi seluruh signer SIGNED, bukan owner.
6. Pastikan document.createdAt tidak dipakai sebagai signedAt.
```

---

## 4. Temuan Tinggi

### H-01 - DRAFT dan signature grup yang di-soft-delete tetap dapat diverifikasi publik

**Kategori:** Integritas bukti tanda tangan / information disclosure  
**Severitas:** Tinggi  
**Komponen:** `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/application/verification/VerificationQueryUseCases.js`, `src/application/verification/VerificationHelper.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`, `src/routes/signatureRoutes.js`, `prisma/schema.prisma`

**Bukti:**

- `SignatureGroup.status` default `DRAFT` (`prisma/schema.prisma:306`). Draft dibuat sebelum signer menekan tombol tanda tangan final (`GroupDocumentSignatureDraftUseCases.js:30-51`).
- `findByIdForVerification` memakai `prisma.signatureGroup.findUnique` tanpa filter `status`, `deletedAt`, atau status dokumen (`PrismaGroupSignatureRepository.js:211-244`).
- Extension soft delete hanya menambahkan `deletedAt: null` pada `findFirst`, `findMany`, dan `count`; `findUnique` tidak difilter (`softDeleteMiddleware.js:8-12`). Blok `signatureGroup` juga tidak menangani `findUnique` (`:62-95`).
- `deleteDrafts` memakai `deleteMany` (`PrismaGroupSignatureRepository.js:354-364`), yang oleh extension diubah menjadi `updateMany { deletedAt: new Date() }` (`softDeleteMiddleware.js:70-73`). Baris tidak hilang dan statusnya tetap `DRAFT`.
- Endpoint verifikasi bersifat publik dan hanya dibatasi rate limit: `GET /api/signatures/verify/:signatureId` (`signatureRoutes.js:41-45`) dan `POST /api/signatures/verify-file` (`:63-68`).
- `formatVerificationMetadata` menetapkan `verificationStatus: "REGISTERED"` hanya berdasarkan keberadaan `storedHash` (`VerificationHelper.js:77`). Tidak ada pemeriksaan `sig.status`, `sig.deletedAt`, atau `document.status`.
- `verifyUploadedFile` juga tidak memeriksa status/soft delete sebelum membandingkan hash (`VerificationQueryUseCases.js:43-65`).

**Skenario serangan:**

1. Signer membuka dokumen dan melakukan drag-and-drop. `saveDraft` membuat baris `SignatureGroup` berstatus `DRAFT` dan mengaitkannya ke signer PENDING.
2. Signature ID terlihat di response draft atau detail dokumen grup yang dapat dibaca seluruh anggota (`GroupDocumentLifecycleUseCases.js:333-370`).
3. Penyerang memanggil `GET /api/signatures/verify/:signatureId`. Karena `status` tidak difilter, server mengembalikan `REGISTERED` dan metadata pemilik/signer.
4. Penyerang mengunggah PDF asli ke `/verify-file`. Hash versi sumber cocok dan server mengembalikan `VALID`, meskipun signer belum pernah menekan tanda tangan final.
5. Draft yang dihapus tetap dapat diverifikasi karena soft delete tidak terlihat oleh `findUnique`.

**Dampak:**

- Draft yang belum disetujui dapat dipresentasikan sebagai tanda tangan terdaftar.
- Signature yang sudah dibatalkan atau dihapus tetap menjadi bukti yang dapat ditemukan.
- Metadata dan hash dokumen dapat dienumerasi tanpa memandang status.
- Status `SIGNED`/`DRAFT` tidak dapat dipercaya oleh verifier.
- Risiko privasi meningkat karena signature ID dibagikan ke seluruh anggota grup.

**Perbaikan:**

- Ganti `findByIdForVerification` menjadi query yang eksplisit memfilter `status = SIGNED`, `deletedAt = null`, dan dokumen/versi final sudah `completed`.
- Jangan gunakan `findUnique` untuk verifikasi; gunakan `findFirst` dengan filter lengkap atau query khusus `findVerifiedById`.
- Hapus draft secara hard delete saat dibatalkan, atau ubah statusnya menjadi `CANCELLED` dan filter status tersebut di semua jalur.
- Tolak verifikasi jika signature berada pada versi yang bukan versi final dokumen.
- Tambahkan test: DRAFT, REJECTED, soft-deleted, dan signature pada versi lama harus menghasilkan 404/403, bukan `REGISTERED`.

**Verifikasi perbaikan:**

```text
1. Buat draft grup, catat signatureId.
2. GET /api/signatures/verify/:signatureId -> 404.
3. POST /api/signatures/verify-file dengan PDF asli -> 404.
4. Hapus draft, ulangi -> tetap 404.
5. Tandatangani final dan finalisasi, ulangi -> baru VALID.
```

---

### H-02 - Outcome worker finalisasi tidak memeriksa versi aktif, status, atau soft delete; job lama dapat menimpa revisi baru

**Kategori:** Integritas lifecycle / race condition  
**Severitas:** Tinggi  
**Komponen:** `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`, `src/workers/signingOutcomeHandlers.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/domain/GroupDocumentPolicy.js`, `src/repository/prisma/PrismaSigningJobRepository.js`

**Bukti:**

- `GroupDocumentPolicy.assertCanFinalize` hanya memblokir `FINALIZING` dan `ARCHIVED` (`GroupDocumentPolicy.js:73-86`). Dokumen `DRAFT`, `PENDING`, dan `REJECTED` dapat masuk ke finalisasi selama tidak ada signer PENDING/REJECTED.
- `finalizeGroupDocument` memeriksa `pendingCount` dan `rejectedCount` sebelum enqueue (`GroupDocumentFinalizationUseCases.js:34-44`), lalu mengirim `documentVersionId` saat itu (`:60-70`). Tidak ada snapshot versi atau lifecycle yang dibawa sebagai syarat di worker.
- `finalizeGroupOutcomeAtomic` mengunci dokumen (`PrismaGroupDocumentWorkflowRepository.js:281`; `_lockDocument` `:387-397`), lalu hanya memeriksa `id` dan `groupId` (`:295-297`). Tidak ada perbandingan `document.currentVersionId` dengan `payload.documentVersionId`.
- Satu-satunya guard lifecycle adalah `document.status === COMPLETED` (`:299-309`). Tidak ada pemeriksaan `deletedAt`, `status = REJECTED`, atau `status = DRAFT`.
- `_lockDocument` memakai raw SQL `SELECT ... FROM documents WHERE id = ... FOR UPDATE` (`:387-397`), yang tidak memfilter `deleted_at`. Dokumen yang sudah di-soft-delete tetap dapat dikunci dan difinalisasi.
- Worker memanggil repository tanpa membawa versi yang diharapkan (`signingOutcomeHandlers.js:337-346`). Payload `documentVersionId` hanya dipakai untuk metadata hasil (`:505`), bukan untuk guard.
- Jika `signedFileHash` belum pernah ada, repository membuat versi baru dan langsung mengubah `Document.currentVersionId` (`:324-362`). Jika dokumen sudah memiliki revisi baru, revisi itu tertimpa.

**Skenario serangan:**

1. Admin memfinalisasi dokumen pada versi V2. Job `group_finalize` masuk queue.
2. Sebelum worker selesai, uploader mengunggah revisi V3 atau mengembalikan dokumen ke `PENDING`/`DRAFT`.
3. Worker memproses job lama. Repository melihat status bukan `COMPLETED` dan `groupId` cocok, lalu membuat versi final dari signature V2 dan mengubah `currentVersionId` ke versi itu.
4. Revisi V3 hilang dari `currentVersionId`; dokumen kembali ke keadaan finalisasi lama.
5. Jika dokumen sudah di-soft-delete, worker tetap menyelesaikannya dan mengubah status menjadi `completed`.

**Dampak:**

- Job lama dapat menimpa revisi yang lebih baru dan merusak riwayat versi.
- Dokumen yang dihapus, ditolak, atau dikembalikan ke draft dapat berubah menjadi `completed` tanpa persetujuan baru.
- Signature pada versi lama dapat dipakai untuk memfinalisasi dokumen yang sudah berubah.
- Retry job setelah perubahan lifecycle menghasilkan bukti yang tidak konsisten.
- Tidak ada audit yang mencatat bahwa finalisasi terjadi pada versi yang sudah usang.

**Perbaikan:**

- Bawa `expectedDocumentVersionId` dan `expectedStatus` dalam payload job. Sebelum membuat versi baru, pastikan `document.currentVersionId === expectedDocumentVersionId`, `document.deletedAt == null`, dan status berada pada nilai yang diizinkan (`FINALIZING` atau `PENDING`).
- Tolak finalisasi jika dokumen sudah `REJECTED`, `DRAFT` baru, `ARCHIVED`, atau sudah memiliki versi yang lebih baru.
- Filter `deleted_at IS NULL` pada `_lockDocument` dan semua query finalisasi.
- Simpan `finalizationAttemptId`/`jobId` pada dokumen atau versi untuk mencegah dua job menulis hasil yang berbeda.
- Tambahkan test: finalize V2 -> upload V3 -> worker V2 selesai -> harus 409 dan V3 tetap menjadi `currentVersionId`.

**Verifikasi perbaikan:**

```text
1. Enqueue finalize dokumen versi V2.
2. Sebelum worker selesai, unggah V3 atau ubah status ke DRAFT/REJECTED.
3. Selesaikan worker V2.
4. Pastikan currentVersionId tetap V3 dan status tidak berubah menjadi completed.
5. Ulangi untuk dokumen yang di-soft-delete -> worker harus gagal, bukan completed.
```

---

### H-03 - Admin dapat mengurangi kuorum setelah sebagian signer menandatangani dan menyelesaikan dokumen dengan jumlah tanda tangan lebih sedikit

**Kategori:** Integritas lifecycle / otorisasi  
**Severitas:** Tinggi  
**Komponen:** `src/application/group-documents/GroupDocumentSignerUseCases.js`, `src/domain/GroupDocumentPolicy.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`

**Bukti:**

- `updateGroupDocumentSigners` memanggil `assertCanUpdateSigners` (`GroupDocumentSignerUseCases.js:11-16`).
- `assertCanUpdateSigners` hanya menolak status `FINALIZING`, `COMPLETED`, dan `ARCHIVED` (`GroupDocumentPolicy.js:63-71`, `_assertWorkflowEditable` `:135-151`). Status `PENDING` setelah sebagian signer menandatangani tetap dapat diubah.
- `replaceSignersAndStatusAtomic` hanya menolak penghapusan signer yang sudah `SIGNED` (`PrismaGroupDocumentWorkflowRepository.js:220-225`). Signer `PENDING` dihapus (`:227-235`), lalu status dokumen diubah menjadi `PENDING` atau `DRAFT` (`:248-253`).
- Finalisasi hanya menghitung signer PENDING/REJECTED yang tersisa (`GroupDocumentFinalizationUseCases.js:34-44`). Tidak ada snapshot daftar signer awal atau jumlah kuorum yang disepakati.
- Perubahan daftar signer tidak menulis audit (lihat `Audit-GroupDocument.md` H-05), sehingga penghapusan signer tidak memiliki jejak.

**Skenario serangan:**

1. Dokumen memiliki 5 signer. Dua signer sudah menandatangani, tiga masih PENDING.
2. Admin atau uploader memanggil `PUT /api/groups/:groupId/documents/:documentId/signers` dengan daftar hanya 2 signer yang sudah SIGNED.
3. Repository menghapus 3 signer PENDING dan mengubah status dokumen menjadi `PENDING`.
4. `pendingCount` menjadi 0 dan `rejectedCount` menjadi 0. Finalisasi berhasil dengan 2 tanda tangan, bukan 5.
5. PDF final dan audit trail tidak menunjukkan bahwa 3 signer pernah ditunjuk atau dihapus.

**Dampak:**

- Kuorum yang disepakati dapat dikurangi secara diam-diam setelah proses berjalan.
- Signer yang belum menandatangani kehilangan kesempatan untuk menolak atau menandatangani.
- Dokumen dapat difinalisasi dengan jumlah persetujuan yang tidak sesuai kesepakatan awal.
- Tidak ada bukti audit untuk perubahan komposisi signer.
- Integritas consent dan hasil voting grup rusak.

**Perbaikan:**

- Bekukan daftar signer setelah signature SIGNED pertama dibuat. Perubahan setelah titik itu harus memerlukan versi baru dan consent baru.
- Simpan snapshot kuorum (`requiredSignerCount`, `signerSnapshotHash`) saat dokumen masuk `PENDING`.
- Tolak penghapusan signer PENDING jika sudah ada minimal satu signature SIGNED, kecuali melalui alur pembatalan eksplisit dengan alasan dan audit.
- Jangan mengubah status dokumen secara unconditional di `replaceSignersAndStatusAtomic`; hitung status dari state signer dan rejection.
- Tambahkan audit untuk setiap perubahan daftar signer dan finalisasi.
- Tambahkan test: 2 dari 5 signer SIGNED -> hapus 3 PENDING -> finalize harus 409.

**Verifikasi perbaikan:**

```text
1. Buat dokumen dengan 5 signer.
2. Tandatangani oleh 2 signer.
3. Coba ubah daftar signer menjadi 2 -> 409.
4. Coba finalize -> 400 karena masih ada 3 PENDING.
5. Setelah semua 5 SIGNED, finalize -> berhasil dan audit mencatat 5 signer.
```

---

### H-04 - Hanya signature pertama yang menerima PIN/QR; signature grup lain dapat diverifikasi tanpa kunci

**Kategori:** Information disclosure / kontrol akses verifikasi  
**Severitas:** Tinggi  
**Komponen:** `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/workers/signingOutcomeHandlers.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`, `src/infrastructure/pdf/PdfService.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/application/verification/VerificationQueryUseCases.js`

**Bukti:**

- Finalisasi memilih satu `firstSignatureId` dari `allSignatures[0]` dan satu `verificationUrl` (`GroupDocumentFinalizationUseCases.js:66-67`).
- Worker meneruskan satu `firstSignatureId` ke repository (`signingOutcomeHandlers.js:337-346`). Repository hanya memasang `accessCode` pada baris tersebut (`PrismaGroupDocumentWorkflowRepository.js:347-352`).
- `PdfService` membuat satu access code untuk satu verification URL (`PdfService.js:202-219`), lalu menempelkan satu QR/audit trail ke PDF final.
- Saat signing, setiap signature diinisialisasi dengan `accessCode: null` (`GroupDocumentSignatureSigningUseCases.js:82`). Hanya signature pertama yang kemudian diisi oleh worker.
- `getVerificationDetails` hanya meminta PIN jika `sig.accessCode` ada (`VerificationQueryUseCases.js:26-40`). Signature lain tidak memiliki access code, sehingga metadata langsung terbuka.
- `verifyUploadedFile` juga hanya memeriksa `sig.accessCode` (`VerificationQueryUseCases.js:47-49`); tanpa access code, file dapat diverifikasi tanpa PIN.
- Detail dokumen grup mengembalikan seluruh `signatureGroup.id` kepada setiap anggota, termasuk viewer (`GroupDocumentLifecycleUseCases.js:333-370`), sehingga ID signature non-pertama mudah diperoleh.

**Skenario serangan:**

1. Dokumen grup ditandatangani oleh A, B, dan C. Hanya signature A yang mendapat access code.
2. Anggota grup atau pihak yang memperoleh detail dokumen mengambil ID signature B dan C.
3. `GET /api/signatures/verify/:idB` mengembalikan nama, email, IP, waktu, hash, dan URL dokumen tanpa PIN.
4. `POST /api/signatures/verify-file` dengan ID B juga tidak meminta PIN.
5. Penyerang dapat mengenumerasi seluruh signer dan metadata mereka, sementara hanya A yang terlindungi.

**Dampak:**

- PIN hanya melindungi satu dari beberapa tanda tangan dalam dokumen yang sama.
- Metadata pribadi signer lain (nama, email, IP, waktu) dapat diakses tanpa kunci.
- QR pada PDF final hanya mewakili satu signature, bukan keseluruhan dokumen.
- Verifikasi publik tidak konsisten: beberapa signature meminta PIN, yang lain tidak.
- Access code 24 bit dan plaintext (lihat `Audit-Signature.md` H-04) memperburuk dampak pada signature pertama.

**Perbaikan:**

- Gunakan access code di level dokumen/versi, bukan per signature. Simpan pada `DocumentVersion` atau tabel verifikasi dokumen, lalu gunakan PIN yang sama untuk semua signature dalam versi tersebut.
- Pasang access code ke seluruh signature SIGNED pada versi final, atau lebih baik lakukan pengecekan PIN di level dokumen sebelum metadata apa pun dikembalikan.
- Buat QR di PDF final menunjuk ke verifikasi dokumen/versi, bukan ke satu signature.
- Hash access code dan bandingkan secara constant-time; terapkan lockout yang sama pada `GET /verify` dan `/verify-file`.
- Tambahkan test: setiap signature dalam dokumen yang sama harus meminta PIN yang sama dan menolak akses tanpa PIN.

**Verifikasi perbaikan:**

```text
1. Finalisasi dokumen dengan 3 signer.
2. GET /verify/:id untuk masing-masing signature -> semuanya isLocked=true.
3. POST /verify-file tanpa PIN untuk masing-masing -> ditolak.
4. Masukkan PIN yang sama -> metadata dan hash tersedia untuk dokumen yang sama.
5. Pastikan QR pada PDF final mengarah ke verifikasi dokumen, bukan signature pertama.
```

---

### H-05 - Response finalisasi yang sudah selesai mengembalikan baris admin grup lengkap termasuk hash password

**Kategori:** Information disclosure / kebocoran kredensial  
**Severitas:** Tinggi  
**Komponen:** `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/controllers/groupDocumentController.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/domain/GroupDocumentPolicy.js`, `prisma/schema.prisma`

**Bukti:**

- `finalizeGroupDocument` memuat dokumen dengan `include: { currentVersion: true, group: { include: { admin: true } } }` (`GroupDocumentFinalizationUseCases.js:20-22`). `admin: true` mengambil seluruh field scalar `User`, termasuk `password`.
- Jika dokumen sudah `COMPLETED`, `_buildAlreadyCompletedResponse` mengembalikan objek `document` apa adanya (`GroupDocumentFinalizationUseCases.js:83-88`).
- Controller mengirim `document: result.document` ke client (`groupDocumentController.js:336-341`).
- `findGroupDocumentById` memakai `findFirst` tanpa `select` (`PrismaDocumentRepository.js:584-597`), sehingga seluruh relasi yang di-include ikut dikembalikan.
- `User.password` adalah field scalar (`prisma/schema.prisma:23`). Tidak ada sanitasi atau `omit` pada jalur ini.
- `assertCanFinalize` memakai `_assertUploaderOrAdmin` (`GroupDocumentPolicy.js:73-78`), yang mengizinkan uploader **sebelum** query keanggotaan (`:119-133`). Uploader yang sudah dikeluarkan tetap dapat memanggil finalize (lihat `Audit-GroupDocument.md` K-01).

**Skenario serangan:**

1. Dokumen grup sudah difinalisasi. Uploader A pernah mengunggah dokumen, lalu dikeluarkan dari grup.
2. A masih mengetahui `groupId` dan `documentId`, lalu memanggil `POST /api/groups/:groupId/documents/:documentId/finalize` dengan `Idempotency-Key`.
3. `_assertUploaderOrAdmin` meloloskan A karena `document.userId === A`.
4. Dokumen berstatus `COMPLETED`, sehingga `_buildAlreadyCompletedResponse` mengembalikan `document` lengkap.
5. Response berisi `group.admin` dengan hash password admin grup. A dapat melakukan offline cracking atau credential stuffing.

**Dampak:**

- Hash password admin grup bocor ke pengguna yang seharusnya tidak lagi memiliki akses.
- Jika admin memakai password yang sama di layanan lain, dampaknya meluas ke luar aplikasi.
- Kebocoran terjadi pada endpoint yang tampak aman karena hanya mengembalikan status "sudah selesai".
- Data pribadi admin lain (email, telepon, alamat) juga ikut terekspos.
- Melanggar prinsip least privilege dan kebutuhan perlindungan kredensial.

**Perbaikan:**

- Jangan pernah meng-include `admin: true` pada query yang hasilnya dikirim ke client. Gunakan `select` minimal: `{ id, name, email }` atau hanya `{ id, name }`.
- Buat DTO response finalisasi yang hanya berisi `url`, `accessCode`, `alreadyFinalized`, `documentId`, `status`, dan metadata dokumen yang aman.
- Terapkan `omit: { password: true }` pada Prisma Client atau serializer global sebagai defense-in-depth.
- Periksa ulang keanggotaan grup untuk jalur "already completed", bukan hanya kepemilikan uploader.
- Tambahkan test yang memastikan response finalisasi tidak mengandung `password`, `googleId`, `userIdentity`, atau field sensitif lain.

**Verifikasi perbaikan:**

```text
1. Finalisasi dokumen grup.
2. Panggil finalize lagi sebagai uploader/admin.
3. Periksa response JSON: tidak ada field password, googleId, atau data sensitif lain.
4. Keluarkan uploader dari grup, panggil finalize lagi -> 403.
5. Periksa log/response tidak mengandung hash password.
```

---

## 5. Temuan Sedang

### M-01 - Geometri signature tidak divalidasi; tanda tangan visual dapat hilang, rusak, atau berada di halaman yang tidak ada

**Kategori:** Integritas dokumen / validasi input  
**Severitas:** Sedang  
**Komponen:** `src/controllers/groupSignatureController.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/infrastructure/pdf/PdfManipulationService.js`, `src/infrastructure/pdf/PdfService.js`

**Bukti:**

- Controller memvalidasi `width` dan `height` sebagai angka minimal 0 dan opsional (`groupSignatureController.js:34-38`; draft `:77-81`). Nilai 0 atau field yang tidak dikirim diterima.
- Use case mengganti nilai kosong menjadi 0: `width: signatureData.width || 0` dan `height: signatureData.height || 0` (`GroupDocumentSignatureSigningUseCases.js:78-79`).
- Repository juga memakai `Number.parseFloat(payload.width || 0)` dan `payload.height || 0` (`PrismaGroupSignatureRepository.js:411-412`, `:440-441`).
- `pageNumber` hanya divalidasi minimal 1 (`groupSignatureController.js:36`, `:79`); tidak ada pengecekan terhadap jumlah halaman PDF.
- `drawVisualSignatures` melewati signature tanpa gambar atau dengan halaman di luar rentang (`PdfManipulationService.js:169-172`), lalu menghitung `boxWidth = sig.width * pw` dan `boxHeight = sig.height * ph` (`:177-178`). Jika salah satu 0, `boxRatio = boxWidth / boxHeight` menjadi 0, Infinity, atau NaN (`:182`), dan `finalWidth`/`finalHeight` ikut menjadi NaN (`:184-191`).
- `createLockedStampAnnotation` tetap dipanggil dengan nilai tersebut (`:200`), sehingga annotation dapat tidak terlihat, berukuran nol, atau menghasilkan koordinat tidak valid. Finalisasi tidak memeriksa apakah setiap signature berhasil digambar.
- PDF tetap ditandatangani secara kriptografis dan dokumen tetap `completed`, meskipun tanda tangan visual tidak ada.

**Skenario serangan:**

1. Signer mengirim `POST /api/group-signatures/:documentId/sign` tanpa `width`/`height` atau dengan nilai 0.
2. Baris signature tersimpan dengan `width = 0`, `height = 0`, dan status `SIGNED`.
3. Finalisasi memasukkan signature tersebut ke payload. `drawVisualSignatures` menghasilkan `NaN` atau melewati halaman yang tidak valid.
4. PDF final tidak menampilkan tanda tangan visual, tetapi hash, status, dan audit trail menyatakan signing berhasil.
5. Verifier melihat PDF tanpa tanda tangan; bukti visual dan bukti kriptografis tidak konsisten.

**Dampak:**

- Tanda tangan visual dapat hilang dari PDF final tanpa error.
- Koordinat/ukuran tidak valid dapat menghasilkan annotation rusak atau PDF yang sulit dibuka.
- Signer dapat menandatangani halaman yang tidak ada; signature tidak akan pernah muncul.
- Dokumen legal dapat kehilangan tanda tangan yang dianggap sah.
- Tidak ada feedback ke signer bahwa tanda tangannya tidak akan terlihat.

**Perbaikan:**

- Wajibkan `width` dan `height` > 0 dan <= 1 (koordinat relatif), dengan batas maksimum yang masuk akal.
- Validasi `pageNumber` terhadap `DocumentVersion.pageCount` sebelum signing dan sebelum enqueue finalisasi.
- Tolak finalisasi jika ada signature SIGNED yang tidak berhasil digambar; kumpulkan error per signature.
- Tambahkan fallback visual (misalnya stamp teks) atau hentikan proses jika gambar tidak valid.
- Tambahkan test PDF: width/height 0, halaman 0, halaman melebihi jumlah halaman, dan gambar rusak.

**Verifikasi perbaikan:**

```text
1. Kirim sign tanpa width/height -> 400.
2. Kirim width=0 atau height=-1 -> 400.
3. Kirim pageNumber=999 -> 400.
4. Finalisasi dokumen dengan gambar valid -> tanda tangan terlihat di halaman yang benar.
5. Periksa PDF final: jumlah annotation sama dengan jumlah signature SIGNED.
```

---

### M-02 - `storageKey` PDF final tidak dipersistensi; file final tidak dapat dilacak untuk retensi/cleanup

**Kategori:** Maintainability / kehilangan bukti storage  
**Severitas:** Sedang  
**Komponen:** `src/workers/signingOutcomeHandlers.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`, `src/infrastructure/pdf/PdfService.js`, `prisma/schema.prisma`

**Bukti:**

- Worker memanggil `finalizeGroupOutcomeAtomic` dengan `publicUrl`, `signedFileHash`, `auditTrailUrl`, `firstSignatureId`, dan `accessCode` (`signingOutcomeHandlers.js:337-346`). Parameter `storageKey` tidak dikirim.
- Repository mendefinisikan `storageKey = null` (`PrismaGroupDocumentWorkflowRepository.js:274`) dan menyimpannya ke `DocumentVersion.storageKey` (`:338`) serta `Document.signedStorageKey` (`:360`). Karena tidak dikirim, keduanya menjadi `null`.
- Hasil akhir worker menyertakan `signedPdfKey` (`signingOutcomeHandlers.js:500`), tetapi nilai itu hanya masuk ke `resultJson`, bukan ke database.
- `PdfService._uploadSignedPdf` membangun `signedPath` (`PdfService.js:280`) lalu mengembalikan hasil `uploadFile` (`:281`). Tidak ada jalur yang mengembalikan `signedPath` sebagai `storageKey` ke outcome handler.
- `DocumentVersion.storageKey` dan `Document.signedStorageKey` tersedia di schema, tetapi tidak terisi untuk group finalize.

**Skenario serangan:**

1. Dokumen grup difinalisasi dan PDF final diunggah ke storage.
2. `DocumentVersion.storageKey` dan `Document.signedStorageKey` bernilai `null`.
3. Cron retensi atau operasi delete tidak dapat menemukan objek final berdasarkan key.
4. File final tertinggal di storage, atau sebaliknya dokumen dihapus tanpa menghapus file.
5. Regenerasi signed URL untuk audit/unduh tidak dapat dilakukan karena key tidak tersimpan.

**Dampak:**

- File final menjadi yatim di storage dan sulit dibersihkan.
- Kebijakan retensi dan hak penghapusan data tidak dapat dijalankan secara akurat.
- Audit storage tidak dapat mencocokkan database dengan objek B2.
- Biaya penyimpanan meningkat karena file tidak pernah dihapus.
- Jika URL publik berubah atau bucket dimigrasikan, file tidak dapat ditemukan kembali.

**Perbaikan:**

- Teruskan `signedPdfKey` dari worker ke `finalizeGroupOutcomeAtomic` sebagai `storageKey`.
- Simpan key di `DocumentVersion.storageKey` dan `Document.signedStorageKey` dalam transaksi yang sama.
- Pastikan `PdfService` mengembalikan `{ publicUrl, storageKey }`, bukan hanya URL.
- Tambahkan job rekonsiliasi storage untuk data lama yang `storageKey` null.
- Tambahkan test yang memastikan kedua field terisi setelah finalisasi.

**Verifikasi perbaikan:**

```text
1. Finalisasi dokumen grup.
2. Periksa DocumentVersion.storageKey dan Document.signedStorageKey -> tidak null.
3. Gunakan key untuk mengunduh file dari storage -> berhasil.
4. Hapus dokumen -> file pada key tersebut ikut terhapus atau masuk retensi.
```

---

### M-03 - Dedupe dilakukan setelah pemilihan `firstSignatureId`; race signing dapat membuat signature duplikat dan QR menunjuk baris yang salah

**Kategori:** Idempotency / integritas bukti  
**Severitas:** Sedang  
**Komponen:** `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `prisma/schema.prisma`

**Bukti:**

- Finalisasi mengambil semua signature pada versi (`GroupDocumentFinalizationUseCases.js:46-49`), lalu melakukan dedupe per signer (`:53`, `_dedupeSignaturesBySigner` `:157-163`).
- Namun `firstSignatureId` dan `verificationUrl` dipilih dari `allSignatures[0]`, yaitu array **sebelum** dedupe (`:66-67`).
- `findAllByVersionId` mengurutkan berdasarkan `signedAt: "asc"` (`PrismaGroupSignatureRepository.js:259-270`), sehingga baris duplikat tertua dapat menjadi `firstSignatureId`, meskipun payload final memakai baris lain setelah dedupe.
- `signDocument` mencari signature yang sudah ada di luar transaksi (`GroupDocumentSignatureSigningUseCases.js:55-58`), lalu memanggil `signWithTransaction` (`:87-92`).
- `signWithTransaction` hanya melakukan update jika `existingSignatureId` dikirim; jika tidak, ia membuat baris baru (`PrismaGroupSignatureRepository.js:405-462`).
- Schema tidak memiliki unique constraint pada `(signerId, documentVersionId)` (`prisma/schema.prisma:316-319`). Dua request sign bersamaan dapat sama-sama tidak menemukan baris, lalu sama-sama membuat baris SIGNED.
- `findAllByVersionId` membatasi 100 baris (`:263`), sehingga duplikat juga dapat mendorong signature lain keluar dari payload final.

**Skenario serangan:**

1. Signer mengirim dua request sign bersamaan (retry, double click, atau dua tab).
2. Keduanya membaca `findBySignerAndVersion` sebelum ada baris, lalu keduanya membuat signature SIGNED.
3. Finalisasi melihat dua baris untuk signer yang sama. Dedupe memilih salah satu untuk payload, tetapi `firstSignatureId` memakai baris pertama menurut `signedAt`.
4. Access code/QR dipasang pada baris yang mungkin tidak dipakai di PDF final, atau metadata verifikasi menunjuk ke salinan yang berbeda.
5. Signer lain atau verifier melihat signature ganda dengan waktu berbeda.

**Dampak:**

- Signature duplikat membuat jumlah signer dan kuorum tidak akurat.
- QR/PIN dapat menunjuk ke baris yang tidak mewakili PDF final.
- Verifikasi dapat menampilkan metadata dari attempt yang salah.
- Payload final dapat kehilangan signature karena batas 100 baris.
- Audit trail dan database tidak konsisten.

**Perbaikan:**

- Tambahkan unique constraint parsial pada `(signerId, documentVersionId)` untuk status SIGNED, atau unique constraint penuh dan gunakan upsert.
- Lakukan `findBySignerAndVersion` di dalam transaksi yang sama dengan create/update, atau gunakan `upsert` dengan konflik pada unique constraint.
- Lakukan dedupe sebelum memilih `firstSignatureId` dan `verificationUrl`. Pilih baris final secara deterministik (misalnya `signedAt` terbaru atau `id` yang benar-benar ada di payload).
- Ikat QR ke dokumen/versi final, bukan ke satu baris signature.
- Tambahkan test konkurensi: dua request sign paralel hanya menghasilkan satu baris SIGNED.

**Verifikasi perbaikan:**

```text
1. Kirim dua request sign paralel untuk signer yang sama.
2. Periksa jumlah baris SignatureGroup SIGNED -> 1.
3. Finalisasi -> payload hanya berisi satu signature per signer.
4. QR/access code menunjuk baris yang sama dengan yang ada di payload final.
5. Ulangi 100+ kali untuk memastikan tidak ada duplikat.
```

---

### M-04 - Penyimpanan draft tidak transaksional; kegagalan linking meninggalkan baris DRAFT yatim yang dapat diverifikasi

**Kategori:** Integritas data / error handling  
**Severitas:** Sedang  
**Komponen:** `src/application/group-documents/GroupDocumentSignatureDraftUseCases.js`, `src/repository/prisma/PrismaGroupDocumentSignerRepository.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`

**Bukti:**

- `saveDraft` membuat atau mengubah `SignatureGroup` (`GroupDocumentSignatureDraftUseCases.js:47-49`), lalu memanggil `updateSignatureId` secara terpisah (`:51`). Tidak ada `$transaction`.
- `updateSignatureId` memakai `updateMany` dengan filter `status: PENDING` dan mengembalikan hasilnya (`PrismaGroupDocumentSignerRepository.js:158-173`).
- `saveDraft` tidak memeriksa `result.count`. Jika signer sudah tidak PENDING (misalnya dihapus, ditolak, atau sudah SIGNED), update gagal secara diam-diam dan baris draft tetap ada.
- Draft yang dibuat juga tidak memiliki unique constraint pada `(signerId, documentVersionId)`; dua request draft bersamaan dapat membuat dua baris DRAFT.
- Baris draft tersebut kemudian dapat ditemukan oleh verifikasi publik karena H-01.

**Skenario serangan:**

1. Signer membuka dokumen dan menyimpan draft.
2. Sebelum linking selesai, admin menghapus signer tersebut atau signer lain menolak dokumen.
3. `updateSignatureId` tidak menemukan baris PENDING (count 0), tetapi `saveDraft` tetap mengembalikan sukses.
4. Baris DRAFT yatim tetap ada dan dapat diverifikasi lewat ID-nya.
5. Finalisasi tidak memakai draft tersebut, tetapi verifikasi publik dapat menampilkannya sebagai signature terdaftar.

**Dampak:**

- Data draft yatim menumpuk dan membingungkan UI.
- Draft yang tidak terkait ke signer tetap dapat menjadi bukti palsu.
- Storage gambar tanda tangan dapat menjadi yatim.
- Retry draft dapat membuat duplikat.
- Tidak ada error yang terlihat oleh client, sehingga masalah sulit didiagnosis.

**Perbaikan:**

- Bungkus create/update signature dan update signer link dalam satu transaksi.
- Periksa `count` dari `updateSignatureId`; jika 0, rollback dan kembalikan 409/403.
- Tambahkan unique constraint pada `(signerId, documentVersionId)` atau gunakan upsert.
- Tambahkan cleanup untuk draft yatim dan draft yang lebih lama dari TTL.
- Tambahkan test: signer dihapus di tengah draft -> tidak ada baris DRAFT yang tersisa.

**Verifikasi perbaikan:**

```text
1. Mulai draft, lalu hapus signer sebelum request selesai.
2. Response harus 409/403, bukan 201.
3. Tidak ada baris SignatureGroup DRAFT yatim.
4. GET /verify/:id untuk draft yang gagal -> 404.
5. Ulangi dengan dua request draft paralel -> hanya satu baris.
```

---

### M-05 - Audit trail PDF memakai waktu finalisasi sebagai `createdAt` dan signer pertama sebagai proposer

**Kategori:** Audit dan logging  
**Severitas:** Sedang  
**Komponen:** `src/infrastructure/pdf/PdfService.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- `_buildAuditDataFactory` menetapkan `proposerName: signaturesToEmbed[0]?.signerName` dan `proposerEmail: signaturesToEmbed[0]?.signerEmail` (`PdfService.js:183-184`), serta `requestId: signaturesToEmbed[0]?.id` (`:185`). Proposer adalah signer pertama, bukan uploader atau admin yang memfinalisasi.
- `createdAt: options.createdAt || new Date()` (`PdfService.js:188`). Finalisasi grup tidak mengirim `options.createdAt` (`GroupDocumentFinalizationUseCases.js:137-146`), sehingga yang tercatat adalah waktu worker/finalisasi, bukan waktu dokumen dibuat.
- `completedAt: new Date()` (`PdfService.js:189`) juga diisi saat PDF dibuat, bukan waktu yang konsisten dengan audit aplikasi.
- Signature diurutkan berdasarkan `signedAt: "asc"` (`PrismaGroupSignatureRepository.js:259-270`), sehingga "signer pertama" bergantung pada urutan tanda tangan, bukan pada peran uploader/proposer.
- Audit aplikasi untuk group finalize hanya menulis satu log `SIGN_DOCUMENT_GROUP` (`signingOutcomeHandlers.js:472-480`), tanpa metadata versi, jumlah signer, atau perubahan signer.

**Skenario serangan:**

1. Uploader A membuat dokumen, signer B menandatangani lebih dulu, lalu signer C.
2. Finalisasi dilakukan oleh admin D.
3. Audit trail PDF mencantumkan B sebagai proposer dan waktu finalisasi sebagai `createdAt`.
4. Auditor menyimpulkan B yang mengajukan dokumen dan dokumen dibuat pada hari finalisasi.
5. Tidak ada catatan bahwa D yang memfinalisasi atau A yang mengunggah.

**Dampak:**

- Metadata audit trail menyesatkan dan tidak dapat dipertanggungjawabkan.
- Waktu pembuatan dokumen dan waktu finalisasi tercampur.
- Proposer yang sebenarnya (uploader/admin) tidak tercatat.
- Audit aplikasi tidak cukup untuk merekonstruksi alur.
- Sengketa mengenai siapa yang mengajukan dokumen sulit diselesaikan.

**Perbaikan:**

- Kirim `createdAt` dari `document.createdAt` dan `proposer` dari uploader/admin ke payload job/PDF.
- Gunakan field terpisah: `documentCreatedAt`, `finalizedAt`, `finalizedBy`, `uploadedBy`, dan `firstSignerAt`.
- Jangan memakai `signaturesToEmbed[0]` sebagai proposer; proposer adalah pihak yang mengunggah atau memfinalisasi.
- Catat `versionId`, `documentVersionId`, jumlah signer, dan hash dokumen di audit aplikasi.
- Tambahkan test yang memeriksa field audit trail untuk skenario uploader berbeda dari signer pertama.

**Verifikasi perbaikan:**

```text
1. Uploader A membuat dokumen, B menandatangani lebih dulu, admin D memfinalisasi.
2. Buka audit trail PDF: proposer = A/D, createdAt = waktu dokumen dibuat, completedAt = waktu finalisasi.
3. Audit aplikasi mencantumkan versionId dan jumlah signer.
4. Tidak ada field yang menyebut B sebagai proposer hanya karena ia signer pertama.
```

---

## 6. Temuan Rendah

### L-01 - `SignatureStatus.FINAL` dan `CANCELLED` tidak ada di enum Prisma; beberapa pengecekan status menjadi dead code

**Kategori:** Konsistensi status / maintainability  
**Severitas:** Rendah  
**Komponen:** `prisma/schema.prisma`, `src/config/documentConstants.js`, `src/config/constants.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`

**Bukti:**

- Enum Prisma `SignatureStatus` hanya berisi `DRAFT`, `PENDING`, `SIGNED`, dan `REJECTED` (`prisma/schema.prisma:642-647`).
- Konstanta aplikasi menambahkan nilai yang tidak ada di database: `FINAL: "final"` dan `CANCELLED: "CANCELLED"` (`src/config/documentConstants.js:38-44`).
- Finalisasi memfilter `signature.status === "SIGNED" || signature.status === "final"` (`GroupDocumentFinalizationUseCases.js:47-49`). Nilai `"final"` tidak dapat disimpan oleh Prisma, sehingga cabang tersebut tidak pernah benar.
- Pengecekan retry signer memakai `existingSignature?.status === SignatureStatus.FINAL` (`GroupDocumentSignatureSigningUseCases.js:130-134`), yang juga tidak pernah benar untuk data Prisma.
- `resolveUpdateSignedAt` memeriksa `rawStatus === SignatureStatus.FINAL` (`PrismaGroupSignatureRepository.js:80-87`), dead code dengan alasan yang sama.
- `normalizeSignatureStatus` memetakan input `"FINAL"` menjadi `SIGNED` (`src/config/constants.js:69-75`), sehingga nilai `"final"` tidak pernah lolos ke database.

**Dampak:**

- Logika status membingungkan dan mudah salah dipahami oleh pengembang berikutnya.
- Jika suatu saat kode mencoba menulis `FINAL` atau `CANCELLED`, Prisma akan melempar error runtime.
- Cabang pengecekan yang mati memberi rasa aman palsu bahwa status final/cancelled didukung.
- Perbedaan sumber kebenaran status menyulitkan migrasi dan audit data.

**Perbaikan:**

- Jadikan enum Prisma sebagai satu-satunya sumber kebenaran. Hapus `FINAL`/`CANCELLED` dari konstanta aplikasi, atau tambahkan ke enum Prisma beserta migrasi dan backfill.
- Ganti semua string literal `"final"`, `"SIGNED"`, dan `"DRAFT"` dengan konstanta yang berasal dari enum.
- Hapus pengecekan dead code setelah status dinormalisasi.
- Tambahkan test yang memastikan setiap status yang ditulis aplikasi valid menurut enum Prisma.

**Verifikasi perbaikan:**

```text
1. Cari semua referensi FINAL/CANCELLED di src -> tidak ada yang tidak terdefinisi.
2. Prisma validate/migrate berhasil.
3. Test status DRAFT/PENDING/SIGNED/REJECTED berjalan.
4. Tidak ada cabang status yang tidak dapat dijangkau.
```

---

### L-02 - Field `qrCodeDataUrl`, `displayQrCode`, dan `signerPublicKey` tidak berfungsi sebagai kontrol yang diklaim

**Kategori:** Dead code / false control  
**Severitas:** Rendah  
**Komponen:** `prisma/schema.prisma`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/application/verification/VerificationHelper.js`

**Bukti:**

- Schema menyediakan `qrCodeDataUrl` (`prisma/schema.prisma:289`), `displayQrCode` (`:290`), dan `signerPublicKey` (`:301`).
- `qrCodeDataUrl` tidak pernah ditulis oleh kode Group Signature. Pencarian di `src` hanya menemukan deklarasi schema.
- Finalisasi mengirim `displayQrCode: true` secara hardcode ke PDF service (`GroupDocumentFinalizationUseCases.js:141-145`), tetapi tidak menyimpan nilai itu ke `SignatureGroup.displayQrCode`.
- `signerPublicKey` diterima dari payload signing (`GroupDocumentSignatureSigningUseCases.js:70`) dan disimpan ke repository (`PrismaGroupSignatureRepository.js:420`, `:448`), tetapi tidak pernah dibaca oleh verifikasi atau PDF service.
- `VerificationHelper.formatVerificationMetadata` tidak memakai `signerPublicKey` untuk memverifikasi tanda tangan kriptografis; verifikasi hanya membandingkan hash file (`VerificationQueryUseCases.js:51-55`).
- `displayQrCode` yang dipakai di jalur personal berasal dari controller personal (`signatureController.js:44`, `:55`, `:64`), bukan dari Group Signature.

**Dampak:**

- Field dan opsi terlihat seperti kontrol keamanan, tetapi tidak memiliki efek.
- `signerPublicKey` dapat memberi kesan verifikasi kriptografis per signer, padahal tidak ada yang memakainya.
- Schema menyimpan data yang tidak diperlukan dan menambah beban maintenance.
- Pengembang berikutnya dapat salah mengira bahwa QR code atau public key sudah dikelola.

**Perbaikan:**

- Hapus field yang tidak dipakai, atau implementasikan secara lengkap:
  - simpan `qrCodeDataUrl` jika QR memang dihasilkan server;
  - simpan `displayQrCode` per signature jika opsi ini benar-benar didukung;
  - gunakan `signerPublicKey` untuk verifikasi signature kriptografis, bukan hanya hash file.
- Jika `signerPublicKey` hanya untuk masa depan, tandai jelas di schema dan tolak input yang tidak diproses.
- Tambahkan test yang memastikan field yang diterima API benar-benar memengaruhi output verifikasi/PDF.

**Verifikasi perbaikan:**

```text
1. Kirim displayQrCode=false -> PDF/verifikasi tidak memiliki QR.
2. Kirim signerPublicKey valid -> verifikasi memakai public key tersebut.
3. Periksa qrCodeDataUrl tersimpan jika QR dihasilkan server.
4. Tidak ada field schema yang tidak memiliki pembaca/penulis.
```

---

### L-03 - Test grup tidak stabil dan tidak mencakup jalur verifikasi/finalisasi kritis; coverage mengecualikan repository, worker, dan verification

**Kategori:** Kualitas pengujian / regresi  
**Severitas:** Rendah  
**Komponen:** `__test__/unit/application/group-documents`, `__test__/unit/domain/GroupDocumentPolicy.test.js`, `package.json`

**Bukti:**

- Perintah `npx jest __test__/unit/application/group-documents __test__/unit/domain/GroupDocumentPolicy.test.js --coverage=false` menghasilkan 5 suite gagal dari 13 suite, serta 11 test gagal dari 172 test (Bagian 8).
- Tiga kegagalan `PrismaGroupSignatureRepository` disebabkan fixture memakai `mockDocId = "doc-100"` (`__test__/unit/application/group-documents/prisma/PrismaGroupSignatureRepository.test.js:13`), sedangkan repository sekarang memanggil `assertUuid` (`PrismaGroupSignatureRepository.js:387-389`).
- Kegagalan lain berasal dari ekspektasi payload/argumen yang sudah usang (signing use case, facade, controller, use case). Tidak ada kegagalan yang membuktikan bug runtime baru, tetapi suite tidak lagi menjadi sinyal regresi yang dapat dipercaya.
- Konfigurasi Jest hanya mengumpulkan coverage dari `src/application/**/*.js`, `src/domain/**/*.js`, dan `src/controllers/**/*.js` (`package.json:88-93`). `src/repository`, `src/workers`, `src/infrastructure`, dan `src/application/verification` tidak diukur.
- Tidak ada test untuk: verifikasi signature GROUP, DRAFT/soft-deleted verification, hash PDF final vs sumber, guard versi worker, kebocoran `password` admin, `storageKey`, dedupe/QR binding, geometri 0, dan draft transaksional.

**Dampak:**

- Regresi pada jalur verifikasi dan finalisasi tidak terdeteksi oleh CI.
- Test yang gagal membuat tim mengabaikan hasil test secara umum.
- Coverage terlihat tinggi pada application/controller, tetapi modul yang paling berisiko tidak diukur.
- Temuan K-01, K-02, H-01, H-02, dan H-05 tidak memiliki test penahan regresi.

**Perbaikan:**

- Perbaiki fixture UUID dan ekspektasi payload yang usang.
- Tambahkan test integrasi untuk verifikasi GROUP, finalisasi, dan lifecycle.
- Perluas `collectCoverageFrom` ke `src/repository`, `src/workers`, `src/infrastructure`, dan `src/application/verification`.
- Tambahkan test keamanan khusus untuk temuan di laporan ini.
- Jadikan suite grup wajib lulus sebelum merge.

**Verifikasi perbaikan:**

```text
1. npx jest __test__/unit/application/group-documents -> semua lulus.
2. Coverage repository/worker/verification > 0 dan jalur kritis tercakup.
3. Test baru gagal jika K-01/K-02/H-01/H-02/H-05 diperkenalkan kembali.
4. CI menjalankan suite grup pada setiap pull request.
```

---

### L-04 - Lookup access code bergantung pada relasi `requestData` dan status SIGNED; PIN dapat hilang pada response "sudah difinalisasi"

**Kategori:** Konsistensi data / availability  
**Severitas:** Rendah  
**Komponen:** `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/repository/prisma/PrismaGroupDocumentSignerRepository.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `prisma/schema.prisma`

**Bukti:**

- `findFinalAccessCodeByDocumentId` mencari `SignatureGroup` dengan `status: SIGNED`, `accessCode: { not: null }`, dan relasi `requestData: { is: { documentId } }` (`PrismaGroupSignatureRepository.js:275-289`).
- `requestData` adalah relasi balik dari `GroupDocumentSigner.signatureGroupId` (`prisma/schema.prisma:312`, `:465-474`).
- Link `signatureGroupId` hanya diisi saat signer masih PENDING (`PrismaGroupDocumentSignerRepository.js:158-173`). Jika signer dihapus, ditolak, atau draft yatim (M-04), link dapat bernilai null.
- `_buildAlreadyCompletedResponse` memakai lookup ini dan mengembalikan `accessCode: accessCode || null` (`GroupDocumentFinalizationUseCases.js:77-87`). Jika lookup gagal, response sukses tetapi PIN tidak ada.
- Lookup juga memerlukan status tepat `SIGNED`; baris yang statusnya berubah atau berada pada versi lama tidak ditemukan.

**Dampak:**

- Pengguna yang memfinalisasi ulang dokumen tidak menerima access code meskipun PDF sudah memiliki PIN.
- Frontend menampilkan dokumen tanpa kunci atau meminta PIN yang tidak diketahui.
- Dukungan pengguna meningkat karena PIN harus dicari manual di database.
- Tidak ada jalur pemulihan yang terdokumentasi.
- Data access code tidak terikat pada dokumen/versi secara eksplisit.

**Perbaikan:**

- Simpan access code pada level dokumen/versi (misalnya `DocumentVersion.accessCodeHash`), bukan hanya pada satu baris signature.
- Lookup berdasarkan `documentId`/`versionId` dan status dokumen, bukan join ke `GroupDocumentSigner`.
- Sediakan endpoint admin untuk merotasi atau mengambil ulang access code dengan audit.
- Backfill access code untuk dokumen lama dan pastikan link signer konsisten.
- Tambahkan test: finalize dua kali -> access code sama dan tidak null.

**Verifikasi perbaikan:**

```text
1. Finalisasi dokumen, catat accessCode.
2. Panggil finalize lagi -> accessCode sama, bukan null.
3. Hapus link signer atau ubah status signer -> lookup tetap menemukan access code.
4. Rotasi access code -> PDF/verifikasi memakai nilai baru dan audit tercatat.
```

---

## 7. Kontrol Keamanan yang Sudah Baik

- **Autentikasi seluruh route:** `groupSignatureRoutes` memasang `authMiddleware` untuk semua endpoint (`groupSignatureRoutes.js:13`), dan `groupRoutes` juga (`groupRoutes.js:19`). Tidak ada endpoint sign/draft/reject yang dapat diakses anonim.
- **Finalisasi dibatasi uploader/admin:** `assertCanFinalize` memakai `_assertUploaderOrAdmin` (`GroupDocumentPolicy.js:73-86`). Status `FINALIZING` dan `ARCHIVED` ditolak.
- **Idempotency wajib:** endpoint finalisasi kanonik memakai `requireIdempotencyKey` (`groupRoutes.js:223-232`), begitu juga alias legacy (`groupSignatureRoutes.js:93-100`). Middleware memvalidasi panjang dan karakter ASCII (`requireIdempotencyKey.js:43-86`).
- **Row lock dan transaksi finalisasi:** `finalizeGroupOutcomeAtomic` mengunci dokumen (`PrismaGroupDocumentWorkflowRepository.js:281`) dan menjalankan create version, update access code, serta update dokumen dalam satu transaksi (`:332-368`).
- **Signing atomik:** `signWithTransaction` mengunci baris dokumen dengan `SELECT ... FOR UPDATE` (`PrismaGroupSignatureRepository.js:391-397`), membuat/mengubah signature, lalu mengubah signer PENDING menjadi SIGNED secara kondisional (`:465-480`). Jika `count = 0`, transaksi gagal.
- **Pemeriksaan kuorum sebelum enqueue:** finalisasi menolak jika masih ada signer PENDING atau REJECTED (`GroupDocumentFinalizationUseCases.js:34-44`).
- **Validasi gambar dan URL:** jalur signing memanggil `_validateSignatureImageUrl` (`GroupDocumentSignatureSigningUseCases.js:45`), dan PDF service memakai `assertSafeOutboundUrl`/`safeFetchBuffer` serta batas 512 KB (`PdfManipulationService.js:3-8`).
- **Audit trail dibuat sebelum signing kriptografis:** `PdfService` menyiapkan audit trail/access code sebelum `_signPdfBuffer`, lalu menyimpan `signedFileHash` (`PdfService.js:66-97`).
- **Guard retry worker:** `_handleGroupFinalize` memiliki guard hasil sebelumnya, status completed, dan hash (`signingOutcomeHandlers.js:332-367`).
- **Rate limit verifikasi publik:** `GET /verify/:id`, `POST /verify/:id/unlock`, dan `POST /verify-file` memakai `verificationRateLimiter` 30 request/menit per IP (`signatureRoutes.js:41-68`; `rateLimitMiddleware.js:163-172`).
- **Validasi input dasar:** UUID dokumen/signature dan angka posisi/ukuran divalidasi (`groupSignatureController.js:30-38`; `groupSignatureRoutes.js:7-8`).
- **Soft delete untuk query list:** extension menambahkan filter `deletedAt: null` pada `findFirst`, `findMany`, dan `count` (`softDeleteMiddleware.js:75-95`).

Kontrol di atas mengurangi risiko penyalahgunaan langsung, tetapi belum menutup masalah integritas versi, status, dan metadata yang dibahas pada Bagian 3-6.

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```text
npx jest __test__/unit/application/group-documents __test__/unit/domain/GroupDocumentPolicy.test.js --coverage=false
```

Hasil agregat:

| Metrik | Nilai |
|---|---:|
| Test suite | 13 |
| Suite lulus | 8 |
| Suite gagal | 5 |
| Test total | 172 |
| Test lulus | 161 |
| Test gagal | 11 |

Rincian per suite:

| Suite | Test | Lulus | Gagal |
|---|---:|---:|---:|
| `PrismaGroupDocumentWorkflowRepository.test.js` | 21 | 21 | 0 |
| `PrismaGroupSignatureRepository.test.js` | 20 | 17 | 3 |
| `GroupDocumentLifecycleUseCases.test.js` | 14 | 14 | 0 |
| `GroupDocumentPolicy.test.js` | 24 | 24 | 0 |
| `GroupDocumentSignerUseCases.test.js` | 7 | 7 | 0 |
| `GroupDocumentSignatureDraftUseCases.test.js` | 10 | 10 | 0 |
| `GroupDocumentSignatureSigningUseCases.test.js` | 5 | 4 | 1 |
| `GroupDocumentFinalizationUseCases.test.js` | 6 | 6 | 0 |
| `PrismaGroupDocumentSignerRepository.test.js` | 23 | 23 | 0 |
| `GroupDocumentSignatureUseCases.test.js` | 5 | 4 | 1 |
| `GroupDocumentSignatureRejectionUseCases.test.js` | 7 | 7 | 0 |
| `groupDocumentController.test.js` | 21 | 17 | 4 |
| `GroupDocumentUseCases.test.js` | 9 | 7 | 2 |

Ringkasan kegagalan:

- **`PrismaGroupSignatureRepository.test.js` (3 gagal):** fixture memakai `mockDocId = "doc-100"` (`:13`), sedangkan `signWithTransaction` sekarang memanggil `assertUuid(documentId, "documentId")` (`PrismaGroupSignatureRepository.js:387-389`). Test berhenti sebelum logika bisnis diuji.
- **`GroupDocumentSignatureSigningUseCases.test.js` (1 gagal):** ekspektasi payload/consent sudah usang dibanding implementasi saat ini.
- **`GroupDocumentSignatureUseCases.test.js` (1 gagal):** ekspektasi jumlah/argumen facade tidak sesuai lagi.
- **`groupDocumentController.test.js` (4 gagal):** mock request tidak menyediakan `hash`/header idempotency yang sekarang dibutuhkan controller.
- **`GroupDocumentUseCases.test.js` (2 gagal):** ekspektasi argumen use case sudah bergeser.

### 8.2 Interpretasi

Kegagalan di atas bukan bukti adanya exploit baru pada runtime. Sebagian besar merupakan **contract drift** antara test dan implementasi yang lebih baru. Namun kondisi ini memiliki dua konsekuensi:

1. Suite grup tidak dapat dipakai sebagai gerbang regresi. Kegagalan yang disengaja dan tidak disengaja bercampur.
2. Jalur yang paling berisiko justru tidak diuji: verifikasi GROUP, hash PDF final, guard versi worker, DRAFT/soft-deleted verification, kebocoran response finalisasi, dan geometri PDF.

### 8.3 Celah Test

Tidak ada test untuk:

- Verifikasi `SignatureGroup` dengan tipe `GROUP` dan atribusi signer.
- Perbandingan hash PDF final vs PDF sumber.
- Signature DRAFT, REJECTED, atau soft-deleted pada endpoint verifikasi.
- Worker `group_finalize` yang berjalan setelah versi dokumen berubah atau dokumen dihapus.
- Response finalisasi "sudah selesai" yang harus bebas dari `password` dan data sensitif.
- `storageKey`/`signedStorageKey` setelah finalisasi.
- Dedupe dan pemilihan `firstSignatureId`/QR.
- Draft transaksional dan signer yang dihapus di tengah proses.
- Geometri `width`/`height` 0 dan `pageNumber` di luar rentang.
- Rate limit dan idempotency pada endpoint sign/draft/reject.

---

## 9. Audit Dependensi

Perintah:

```text
npm audit --omit=dev
```

Snapshot:

| Metrik | Nilai |
|---|---:|
| Dependensi produksi | 487 |
| Total kerentanan | 19 |
| Kritis | 6 |
| Tinggi | 12 |
| Sedang | 1 |
| Rendah | 0 |

Kerentanan utama:

| Paket | Severitas | Direct | Catatan |
|---|---|---|---|
| `@signpdf/placeholder-plain` | Kritis | Ya | Dipakai untuk placeholder PDF |
| `@signpdf/placeholder-pdfkit010` | Kritis | Tidak | Transitif dari `@signpdf` |
| `crypto-js` | Kritis | Tidak | Transitif |
| `pdfkit` | Kritis | Tidak | Transitif |
| `proxy-addr` | Kritis | Tidak | Transitif |
| `tar` | Kritis | Tidak | Transitif |
| `@signpdf/signer-p12` | Tinggi | Ya | Signing certificate |
| `node-forge` | Tinggi | Ya | Kriptografi |
| `pdfjs-dist` | Tinggi | Ya | Parsing PDF |
| `multer` | Tinggi | Ya | Upload verifikasi/PDF |
| `sharp` | Tinggi | Ya | Pemrosesan gambar |
| `prisma` / `@prisma/config` | Tinggi | Ya/Tidak | Tooling dan client |
| `canvas` | Tinggi | Tidak | Transitif |
| `body-parser` | Tinggi | Tidak | Transitif |
| `follow-redirects` | Tinggi | Tidak | Transitif |
| `ip-address` | Sedang | Tidak | Transitif |

Catatan:

- Snapshot ini identik dengan **H-07 pada `Audit-Authentication.md`**. Temuan tidak dihitung ulang sebagai temuan baru Group Signature.
- Kerentanan pada `@signpdf/*`, `pdfkit`, `pdfjs-dist`, `sharp`, dan `multer` berada langsung di jalur pemrosesan PDF/upload, sehingga relevan untuk modul ini.
- Perbaikan memerlukan upgrade mayor dan regression test PDF, bukan sekadar `npm audit fix`.
- Tambahkan `npm audit --omit=dev --audit-level=high` ke CI dan review lockfile.

---

## 10. Rencana Remediasi

| Prioritas | ID | Tindakan | Estimasi |
|---|---|---|---|
| P0 | K-01 | Tambahkan `signedVersionId`/binding ke versi final; verifikasi memakai versi final; backfill data lama | 1-2 hari |
| P0 | K-02 | Gunakan `sig.signer` dan `sig.signedAt`; kembalikan daftar signer lengkap | 0,5 hari |
| P0 | H-05 | Hapus `admin: true` dari response; buat DTO finalisasi; omit `password` | 0,5 hari |
| P0 | H-01 | Filter `status = SIGNED`, `deletedAt = null`, dan dokumen completed pada verifikasi | 0,5 hari |
| P1 | H-02 | Guard `expectedDocumentVersionId`/status di worker; filter soft delete | 1 hari |
| P1 | H-03 | Bekukan daftar signer setelah signature pertama; snapshot kuorum | 1 hari |
| P1 | H-04 | PIN di level dokumen/versi; QR dokumen; lockout konsisten | 1-2 hari |
| P1 | M-01 | Validasi width/height/pageNumber; gagal jika gambar tidak tertanam | 0,5 hari |
| P1 | M-04 | Transaksi draft + cek `count`; cleanup draft yatim | 0,5 hari |
| P2 | M-02 | Teruskan `signedPdfKey`; isi `storageKey`/`signedStorageKey` | 0,5 hari |
| P2 | M-03 | Unique constraint `(signerId, documentVersionId)`; upsert; dedupe sebelum QR | 1 hari |
| P2 | M-05 | Kirim `document.createdAt`, uploader, dan finalizer ke audit trail | 0,5 hari |
| P2 | L-01 | Sinkronkan enum Prisma dan konstanta; hapus dead code | 0,5 hari |
| P2 | L-02 | Hapus/implementasikan `qrCodeDataUrl`, `displayQrCode`, `signerPublicKey` | 0,5 hari |
| P2 | L-03 | Perbaiki test, tambah test keamanan, perluas coverage | 2-3 hari |
| P2 | L-04 | Simpan access code di level dokumen/versi | 0,5 hari |
| P3 | H-07 | Upgrade dependensi kritis/tinggi dan regression test PDF | 1-2 minggu |

Urutan yang disarankan:

1. **P0 verifikasi dan kebocoran:** K-01, K-02, H-01, H-05. Tanpa ini, hasil verifikasi tidak dapat dipercaya dan kredensial admin dapat bocor.
2. **P1 lifecycle:** H-02, H-03, H-04, M-01, M-04. Ini mencegah finalisasi yang tidak sah dan PDF tanpa tanda tangan visual.
3. **P2 konsistensi:** M-02, M-03, M-05, L-01 s.d. L-04, test, dan dependensi.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Verifikasi | Status |
|---|---|---|
| K-01 | PDF final lolos `verify-file`; PDF asli gagal; signature menunjuk versi final | [ ] |
| K-02 | `signerName`/`signerEmail` adalah signer sebenarnya; `signedAt` = waktu tanda tangan; `groupSigners` lengkap | [ ] |
| H-01 | DRAFT, REJECTED, dan soft-deleted signature menghasilkan 404/403 di semua endpoint verifikasi | [ ] |
| H-02 | Job lama tidak menimpa versi baru; dokumen deleted/rejected tidak menjadi completed | [ ] |
| H-03 | Penghapusan signer PENDING setelah ada SIGNED ditolak; kuorum awal dipertahankan | [ ] |
| H-04 | Semua signature dalam satu dokumen meminta PIN yang sama; QR menunjuk dokumen | [ ] |
| H-05 | Response finalisasi tidak mengandung `password`, `googleId`, atau data sensitif lain; non-member mendapat 403 | [ ] |
| M-01 | width/height 0 dan pageNumber di luar rentang ditolak; semua signature SIGNED terlihat di PDF | [ ] |
| M-02 | `DocumentVersion.storageKey` dan `Document.signedStorageKey` terisi dan dapat dipakai cleanup | [ ] |
| M-03 | Dua request sign paralel hanya menghasilkan satu baris SIGNED; QR menunjuk baris final | [ ] |
| M-04 | Kegagalan linking draft melakukan rollback; tidak ada DRAFT yatim | [ ] |
| M-05 | Audit trail memakai uploader/finalizer dan waktu dokumen yang benar | [ ] |
| L-01 | Tidak ada status FINAL/CANCELLED yang tidak ada di enum Prisma; tidak ada dead branch | [ ] |
| L-02 | `qrCodeDataUrl`/`displayQrCode`/`signerPublicKey` berfungsi atau dihapus | [ ] |
| L-03 | Suite grup lulus; test keamanan baru ada; coverage repository/worker/verification > 0 | [ ] |
| L-04 | Finalize ulang mengembalikan access code yang sama; lookup tidak bergantung pada `requestData` | [ ] |

Perintah verifikasi minimum:

```text
npx jest __test__/unit/application/group-documents __test__/unit/domain/GroupDocumentPolicy.test.js --coverage=false
npm audit --omit=dev --audit-level=high
```

Skenario manual minimum:

```text
1. Buat grup dengan owner A, admin D, signer B dan C.
2. B dan C menandatangani dokumen grup.
3. Finalisasi oleh D.
4. Verifikasi PDF final -> VALID.
5. Verifikasi PDF asli -> INVALID.
6. Verifikasi signature B dan C -> meminta PIN yang sama.
7. Finalize ulang -> tidak ada password di response.
8. Hapus draft/soft-delete signature -> verifikasi 404.
9. Ubah versi dokumen saat job berjalan -> job lama tidak menimpa versi baru.
```

---

## 12. Batasan Audit

- **Statis, bukan uji penetrasi:** temuan diverifikasi dari kode, schema, dan kontrak repository. Tidak ada eksploitasi dinamis terhadap API production.
- **Tidak ada akses database/Redis/B2 production:** efek soft delete, isi tabel, dan objek storage tidak diperiksa langsung. Perilaku dinilai dari kode dan Prisma extension.
- **Tidak ada pengujian frontend:** alur UI, penyimpanan QR, dan penanganan access code di client tidak diperiksa.
- **Tidak ada audit hukum:** laporan ini tidak menilai kepatuhan penuh terhadap PP 71/2019, UU ITE, atau standar tanda tangan elektronik tertentu.
- **Tidak ada uji beban:** race condition dinilai dari kode dan transaksi, bukan dari stress test konkurensi nyata.
- **Test tidak stabil:** 11 test gagal karena contract drift. Kegagalan tersebut tidak boleh dianggap sebagai bukti tunggal adanya atau tidak adanya bug runtime.
- **Snapshot dependensi:** hasil `npm audit` berubah seiring waktu dan mirror registry.
- **Nomor baris:** dapat bergeser setelah perubahan kode.
- **Tidak ada perubahan kode:** audit ini tidak memperbaiki temuan; seluruh perbaikan harus melalui perubahan terpisah dengan test.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/groupSignatureRoutes.js` | Route draft, position, delete, sign, reject, dan alias finalize |
| `src/routes/groupRoutes.js` | Route finalize kanonik, update signers, detail dokumen grup |
| `src/routes/signatureRoutes.js` | Route verifikasi publik dan `verify-file` |
| `src/controllers/groupSignatureController.js` | Validasi input dan response draft/sign/reject/finalize legacy |
| `src/controllers/groupDocumentController.js` | Finalize kanonik dan response dokumen |
| `src/controllers/signatureController.js` | Verifikasi publik, unlock, dan upload file |
| `src/application/group-documents/GroupDocumentUseCases.js` | Facade Group Signature |
| `src/application/group-documents/GroupDocumentSignatureUseCases.js` | Komposisi sub-use-case signature |
| `src/application/group-documents/GroupDocumentSignatureDraftUseCases.js` | Simpan/update/hapus draft |
| `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js` | Signing final, retry, audit, emit |
| `src/application/group-documents/GroupDocumentSignatureRejectionUseCases.js` | Penolakan signer/admin |
| `src/application/group-documents/GroupDocumentFinalizationUseCases.js` | Pemeriksaan kuorum, payload job, already-completed |
| `src/domain/GroupDocumentPolicy.js` | Aturan uploader/admin, update signers, finalize |
| `src/repository/prisma/PrismaGroupSignatureRepository.js` | Create/update/query signature, verifikasi, access code |
| `src/repository/prisma/PrismaGroupDocumentSignerRepository.js` | Status signer, link signature, hitung PENDING |
| `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js` | Finalize atomik dan replace signers |
| `src/repository/prisma/PrismaDocumentRepository.js` | `findGroupDocumentById` |
| `src/repository/prisma/PrismaSigningJobRepository.js` | Enqueue/reuse job `group_finalize` |
| `src/workers/signingJobProcessor.js` | Worker loop, storage key, outcome |
| `src/workers/signingOutcomeHandlers.js` | `_handleGroupFinalize`, audit, access code |
| `src/infrastructure/pdf/PdfService.js` | Audit trail, access code, signing kriptografis, upload |
| `src/infrastructure/pdf/PdfManipulationService.js` | Embed gambar, geometri, stamp annotation |
| `src/application/verification/VerificationHelper.js` | Metadata, hash, tipe GROUP |
| `src/application/verification/VerificationQueryUseCases.js` | Detail verifikasi dan `verify-file` |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Perilaku soft delete Prisma |
| `prisma/schema.prisma` | `SignatureGroup`, `GroupDocumentSigner`, enum, `User.password` |
| `__test__/unit/application/group-documents/**` | Unit test grup |
| `__test__/unit/domain/GroupDocumentPolicy.test.js` | Unit test policy |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method | Path | Auth | Guard utama | Idempotency | Rate limit | Catatan |
|---|---|---|---|---|---|---|
| POST | `/api/group-signatures/draft/:documentId` | Ya | Signer PENDING | Tidak | Tidak | Membuat DRAFT sebelum signing |
| PATCH | `/api/group-signatures/:signatureId/position` | Ya | Owner + status DRAFT | Tidak | Tidak | Update posisi/ukuran |
| DELETE | `/api/group-signatures/:signatureId` | Ya | Owner + status DRAFT | Tidak | Tidak | Soft delete draft |
| POST | `/api/group-signatures/:documentId/sign` | Ya | Signer PENDING | Tidak | Tidak | Signing final per signer |
| POST | `/api/group-signatures/:documentId/reject` | Ya | Signer PENDING atau admin | Tidak | Tidak | Menolak dokumen |
| POST | `/api/group-signatures` | Ya | Uploader/admin | Wajib | Tidak | Alias legacy finalize |
| POST | `/api/groups/:groupId/documents/:documentId/finalize` | Ya | Uploader/admin | Wajib | Tidak | Finalize kanonik |
| PUT | `/api/groups/:groupId/documents/:documentId/signers` | Ya | Uploader/admin | Tidak | Tidak | Mengubah daftar signer |
| GET | `/api/groups/:groupId/documents/:documentId` | Ya | Anggota grup | Tidak | Tidak | Mengekspos signature ID/status |
| GET | `/api/signatures/verify/:signatureId` | Tidak | Access code jika ada | Tidak | Verifikasi 30/menit | Verifikasi publik |
| POST | `/api/signatures/verify/:signatureId/unlock` | Tidak | Access code + lockout | Tidak | Verifikasi 30/menit | Unlock PIN |
| POST | `/api/signatures/verify-file` | Tidak | Access code jika ada | Tidak | Verifikasi 30/menit | Verifikasi unggah PDF |

Catatan: tidak ada rate limiter khusus pada endpoint sign/draft/reject/finalize. Risiko ini sudah dicatat sebagai **M-06 pada `Audit-GroupDocument.md`** dan tidak dihitung ulang sebagai temuan baru.
