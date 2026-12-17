# Audit Keamanan Modul Dokumen Grup (Group Document) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 3 - Dokumen Grup (Group Document) |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran alur route -> controller -> use case -> policy -> repository -> Prisma extension/storage, `npm audit --omit=dev`, dan Jest |
| Cakupan | `groupRoutes`, `groupSignatureRoutes`, `groupDocumentController`, `groupSignatureController`, seluruh use case Group Document, `GroupDocumentPolicy`, `PrismaGroupRepository` (bagian dokumen grup), `PrismaGroupDocumentWorkflowRepository`, `PrismaGroupDocumentSignerRepository`, `PrismaGroupSignatureRepository`, `PrismaSigningJobRepository` (group finalize), `PrismaDocumentRepository` (metode yang dipakai Group Document), upload middleware/pipeline, `BackblazeFileStorage`, `softDeleteMiddleware`, `PdfManipulationService`, `urlValidator`, socket handler, cron cleanup, schema, container, dan bagian Group Management yang memengaruhi keanggotaan/peran |
| Di luar cakupan | Package Document dan Package Signature sebagai modul tersendiri, signing worker/PDF generation secara mendalam, audit Group Management menyeluruh, admin panel, frontend, uji penetrasi dinamis, dan audit konfigurasi cloud/B2 |

> Dokumen ini adalah hasil Tahap 3. Authentication dan Single Document sudah diaudit pada dokumen terpisah. Group Management hanya dibahas sebatas peran, keanggotaan, dan penghapusan anggota/grup yang langsung memengaruhi otorisasi Group Document. Package Document tetap menjadi audit tersendiri; jalur bersama hanya dibahas bila benar-benar dipakai oleh Group Document.

---

## 1. Ringkasan Eksekutif

Group Document sudah memiliki fondasi yang cukup baik: seluruh route memakai autentikasi, ID divalidasi sebagai UUID sebelum menyentuh database, upload multipart melewati pipeline yang memeriksa MIME, magic bytes, PDF terenkripsi, dan PDF image-only, pembuatan/penugasan/perubahan signer/finalisasi dibungkus transaksi dengan row lock, signer memiliki unique constraint per dokumen, dan finalisasi menolak dokumen yang masih memiliki signer PENDING atau REJECTED. Idempotency key juga diwajibkan pada finalisasi, dan storage file bersifat privat.

Namun, batas antara "anggota grup", "uploader", "admin", dan "signer" belum ditegakkan secara konsisten. Lima prioritas utama:

1. **K-01 - Uploader yang sudah dikeluarkan tetap memegang hak mutasi.** `GroupDocumentPolicy` mengembalikan sukses untuk `document.userId` sebelum memeriksa keanggotaan saat ini. Mantan anggota yang dulu mengunggah dokumen tetap dapat memfinalisasi, menghapus, mengubah signer, me-restore, dan melepas dokumen dari grup.
2. **K-02 - Pemindahan dokumen grup membawa signer dan signature lama.** Penugasan ke grup lain hanya mensyaratkan status `DRAFT`, tidak mensyaratkan dokumen belum memiliki grup, dan tidak membersihkan `GroupDocumentSigner` maupun `SignatureGroup`. Signature dari grup lama dapat ikut dibakar ke PDF final grup baru, dan signer PENDING lama tetap dapat menandatangani tanpa menjadi anggota grup baru.
3. **H-01/H-02 - Viewer dapat menjadi uploader, dan soft delete dapat dilewati.** Viewer hanya dicek sebagai anggota, lalu setelah mengunggah dokumen ia memperoleh hak lifecycle sebagai uploader. Di sisi lain, `findUnique` tidak difilter `deletedAt`, sehingga dokumen grup yang sudah dihapus masih dapat ditandatangani, ditolak, dipindah, dan dihapus ulang.
4. **H-03/H-04 - Direct upload dan penolakan admin belum dapat dipercaya.** Jalur presigned/confirm memercayai hash dari client dan tidak memvalidasi isi file. Penolakan oleh admin yang bukan signer tidak menyimpan catatan penolakan; uploader dapat mengembalikan status ke `PENDING` dan memfinalisasi dengan signature lama.
5. **H-05/M-01 - Audit efektif tidak aktif dan PII signature terekspos.** `auditService` tidak pernah di-inject ke use case Group Document, sehingga signing dan seluruh mutasi lifecycle tidak tercatat. Parameter `includeSignatureImages=true` juga membuka IP address, user agent, access code, consent, public key, dan metadata internal kepada semua anggota, termasuk viewer.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 2 | K-01, K-02 |
| Tinggi | 5 | H-01 s.d. H-05 |
| Sedang | 9 | M-01 s.d. M-09 |
| Rendah | 5 | L-01 s.d. L-05 |
| **Total temuan** | **21** | |

Catatan: 19 kerentanan dependensi produksi tidak dihitung ulang sebagai temuan baru. Temuan tersebut sudah dicatat sebagai **H-07 pada `Audit-Authentication.md`** dan diringkas pada Bagian 9.

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai Group Document dibaca, termasuk route, controller, facade, sub-use-case, policy, repository, Prisma extension, upload pipeline, storage, worker finalization, socket, cron cleanup, dan schema.
- **Analisis otorisasi per-operasi:** setiap endpoint dipetakan ke guard/policy yang dipakai, lalu dibandingkan dengan operasi yang benar-benar dilakukan. Fokus pada perbedaan hak baca, hak tulis, hak finalisasi, dan hak destruktif.
- **Analisis lifecycle:** status `DRAFT`, `PENDING`, `FINALIZING`, `COMPLETED`, dan `ARCHIVED` diperiksa terhadap operasi yang diizinkan. Perhatian khusus pada transisi yang membuka kembali dokumen yang sudah memiliki signature.
- **Analisis soft delete:** perilaku `findUnique`, `findFirst`, `findMany`, `count`, `delete`, dan `deleteMany` diperiksa terhadap `softDeleteMiddleware`.
- **Analisis keanggotaan:** pengaruh `removeMember`, `deleteGroup`, perubahan role, dan pembersihan signer PENDING diperiksa terhadap hak uploader/admin dan jalur signing.
- **Targeted unit test:** menjalankan seluruh test Group Document yang tersedia untuk melihat kondisi awal dan kesesuaian kontrak.
- **Dependency audit:** `npm audit --omit=dev` untuk dependensi produksi.
- **Verifikasi schema:** constraint, index, foreign key, dan `onDelete` diperiksa di `prisma/schema.prisma` karena beberapa asumsi keamanan di kode bergantung pada constraint yang ternyata tidak ada.

### 2.2 Perintah yang Dijalankan

```bash
npx jest --coverage=false --runInBand --forceExit \
  --json --outputFile="$TEMP/groupdoc-jest.json" \
  __test__/unit/application/group-documents \
  __test__/unit/domain/GroupDocumentPolicy.test.js

npm audit --omit=dev
```

### 2.3 Catatan

- Audit ini **bukan penetration test**. Temuan otorisasi, soft delete, reassignment, direct upload, dan race condition perlu direproduksi di staging dengan data nyata.
- Nomor baris mengacu pada working tree saat audit dan dapat bergeser setelah perubahan kode.
- Tidak ada kode sumber yang diubah selama audit ini. Dokumen ini hanya berisi temuan dan rekomendasi.
- Nilai hash, storage key, access code, IP address, dan isi file tidak ditampilkan di dokumen ini.
- Unit test yang gagal tidak diperbaiki dalam audit ini; penyebabnya dianalisis sebagai contract drift.

### 2.4 Risiko Bersama dengan Modul Lain

- **Soft delete:** akar masalah `findUnique` yang tidak difilter sama dengan **H-01 pada `Audit-Document.md`**. Di Group Document dampaknya berbeda karena jalur sign/reject/assign/unassign/delete memakai `findByIdSimple`, sehingga dokumen yang sudah dihapus masih dapat ditandatangani.
- **Direct upload:** mekanisme presigned/confirm yang memercayai hash client sama dengan **H-02 pada `Audit-Document.md`**. Endpoint Group Document memiliki jalur sendiri dan tetap dicatat sebagai H-03 karena dampaknya langsung pada dokumen grup.
- **Audit:** ketidaklengkapan audit mirip dengan **M-07 pada `Audit-Document.md`**, tetapi pada Group Document audit signing dan lifecycle praktis tidak aktif karena dependency tidak pernah di-inject.
- **CSRF:** `csrfValidation` global berjalan sebelum `authMiddleware` (`src/app.js:175`). Ini adalah **M-01 pada `Audit-Authentication.md`** dan tidak dihitung ulang di sini. Dampak dokumenter: seluruh route tulis Group Document tetap membutuhkan `X-CSRF-Token`, tetapi binding user pada token CSRF belum efektif.
- **Dependensi:** temuan supply chain yang sama dengan **H-07 pada `Audit-Authentication.md`**. Bagian 9 hanya merangkum paket yang paling relevan dengan Group Document.
- **Group Management:** role `viewer` didefinisikan read-only di dokumentasi, tetapi policy Group Document tidak menegakkannya. Ini menjadi H-01, bukan temuan Group Management tersendiri.

---

## 3. Temuan Kritis

### K-01 - Uploader yang sudah dikeluarkan tetap dapat memfinalisasi, menghapus, dan mengubah dokumen grup

**Kategori:** Broken access control / lifecycle  
**Severitas:** Kritis  
**Komponen:** `src/domain/GroupDocumentPolicy.js`, `src/application/group-management/GroupMemberUseCases.js`, `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/application/group-documents/GroupDocumentSignerUseCases.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`

**Bukti:**

- `GroupDocumentPolicy.js:119-133` (`_assertUploaderOrAdmin`) melakukan pemeriksaan `document?.groupId`, lalu `if (isSameId(document.userId, userId)) return;` pada baris 124. Return ini terjadi **sebelum** query keanggotaan di baris 126-130. Uploader yang bukan anggota lagi selalu lolos.
- `GroupMemberUseCases.js:86-113` (`removeMember`) menghapus baris `GroupMember` pada baris 103. Pembersihan hanya menyentuh signer PENDING melalui `deletePendingSignersByGroupAndUser` (`:105-113`), dan itupun best-effort. Tidak ada transfer kepemilikan dokumen, pencabutan hak uploader, atau audit.
- Policy uploader/admin dipakai oleh operasi mutasi utama:
  - finalisasi: `GroupDocumentFinalizationUseCases.js:26`;
  - update signer: `GroupDocumentSignerUseCases.js:16`;
  - hapus: `GroupDocumentLifecycleUseCases.js:319`;
  - restore: `GroupDocumentLifecycleUseCases.js:400`;
  - unassign: `GroupDocumentLifecycleUseCases.js:282`.
- `assertCanUpdateSigners` (`GroupDocumentPolicy.js:63-71`) hanya memblokir status `FINALIZING`, `COMPLETED`, dan `ARCHIVED`; status `DRAFT`/`PENDING` tetap boleh diubah. `assertCanDeleteDocument` (`:88-100`) hanya memblokir `FINALIZING`, sehingga dokumen `COMPLETED`/`ARCHIVED` tetap dapat dihapus.
- `findGroupDocumentById` hanya memfilter `id` dan `groupId` (`PrismaDocumentRepository.js:584-593`), bukan keanggotaan. `findByIdSimple` (`:603-614`) dan `findById` (`:206-270`) memakai `findUnique` tanpa pemeriksaan akses. Mantan anggota yang masih mengetahui ID dokumen dapat melakukan mutasi tanpa pernah membaca detailnya.
- Tidak ada audit pada operasi tersebut (lihat H-05), sehingga pencabutan keanggotaan tidak meninggalkan jejak bahwa mantan anggota masih aktif.

**Dampak:**

- Mantan anggota yang dulu mengunggah dokumen tetap dapat:
  - memfinalisasi dokumen PENDING yang seluruh signer-nya sudah menandatangani;
  - mengubah daftar signer pada dokumen DRAFT/PENDING;
  - menghapus dokumen `COMPLETED`/`ARCHIVED` (soft delete) dan membiarkan cron menghapusnya permanen setelah 30 hari;
  - me-restore dokumen yang sudah dihapus;
  - melepas dokumen dari grup bila belum ada signer SIGNED.
- Admin grup tidak dapat mencabut kontrol mantan anggota hanya dengan mengeluarkannya dari grup. Satu-satunya cara adalah menghapus dokumen atau mengubah data langsung di database.
- Dokumen grup dapat dihapus atau diubah setelah anggota tidak lagi berhak, sehingga bukti tanda tangan dan status final tidak dapat dipercaya.
- Kombinasi dengan K-02 dan H-04 memungkinkan mantan uploader mengubah signer, mengembalikan status ke PENDING, lalu memfinalisasi dengan signature lama.

**Perbaikan:**

- Ubah `_assertUploaderOrAdmin` agar **selalu** memeriksa keanggotaan saat ini, termasuk untuk uploader:
  - ambil `member = findByGroupAndUser(document.groupId, userId)`;
  - tolak jika `member` null;
  - baru setelah itu izinkan uploader atau admin.
- Jangan menjadikan `document.userId` sebagai kapabilitas permanen. Tambahkan konsep `document.uploaderId` yang dapat dipindahkan, atau `GroupDocument.ownerGuard` yang mencabut hak saat anggota keluar.
- Saat `removeMember`, dalam satu transaksi:
  - pindahkan dokumen yang diunggah anggota tersebut ke admin grup, atau tandai `uploaderRemovedAt` dan wajibkan admin untuk mengelola;
  - batalkan signer PENDING milik anggota tersebut;
  - catat audit dan emit event.
- Tambahkan pemeriksaan keanggotaan di dalam transaksi repository untuk finalisasi, delete, update signer, restore, dan unassign, bukan hanya di policy sebelum transaksi.
- Tambahkan test regresi: keluarkan uploader, lalu panggil finalize/delete/update signers/restore/unassign -> 403.

**Verifikasi perbaikan:**

```text
1. Buat grup A, unggah dokumen sebagai user U, tambahkan signer, lalu keluarkan U dari grup.
2. Login sebagai U.
3. POST /api/groups/{A}/documents/{doc}/finalize -> 403.
4. DELETE /api/groups/{A}/documents/{doc}/delete -> 403.
5. PUT /api/groups/{A}/documents/{doc}/signers -> 403.
6. POST /api/groups/{A}/documents/trash/{doc}/restore -> 403.
7. DELETE /api/groups/{A}/documents/{doc} -> 403.
8. Pastikan admin grup tetap dapat melakukan operasi tersebut.
```

---

### K-02 - Pemindahan dokumen grup tidak membersihkan signer/signature lama; signature grup lama dapat dipakai di grup baru

**Kategori:** Broken access control / integritas bukti tanda tangan  
**Severitas:** Kritis  
**Komponen:** `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `prisma/schema.prisma`

**Bukti:**

- `assignDocumentToGroup` hanya mensyaratkan dokumen berstatus `DRAFT` (`GroupDocumentLifecycleUseCases.js:212-214`). Tidak ada syarat `document.groupId === null`, sehingga dokumen yang masih berada di grup A dapat dipindahkan ke grup B.
- `assignToGroupAtomic` juga hanya memeriksa `DRAFT` (`PrismaGroupDocumentWorkflowRepository.js:112-114`), lalu:
  - mengubah `groupId` dan status (`:124-129`);
  - menambahkan signer baru dengan `createMany` (`:131-140`);
  - **tidak** menghapus `GroupDocumentSigner` lama;
  - **tidak** menghapus atau menginvalidasi `SignatureGroup` lama;
  - **tidak** memeriksa keanggotaan pemilik di grup lama.
- `unassignFromGroupAtomic` memang menolak bila ada signer SIGNED (`:164-174`) dan menghapus semua baris signer (`:176`), tetapi tidak menyentuh `SignatureGroup`. Signature lama tetap tersimpan pada versi dokumen.
- `replaceSignersAndStatusAtomic` hanya menghapus signer yang statusnya PENDING (`:227-235`) dan selalu mengembalikan status ke `PENDING` bila daftar baru tidak kosong (`:248-253`). Signer SIGNED/REJECTED lama tidak dibersihkan.
- Jalur signing hanya memeriksa baris signer PENDING:
  - `GroupDocumentSignatureSigningUseCases.js:47-51` dan `:115-149`;
  - `PrismaGroupSignatureRepository.js:464-481` hanya melakukan `updateMany` pada `GroupDocumentSigner` dengan `documentId`, `userId`, dan `status: PENDING`.
  - Tidak ada pemeriksaan `document.groupId` atau keanggotaan grup saat signing.
- Finalisasi mengambil **semua** signature pada versi aktif dan memfilter yang berstatus SIGNED/final (`GroupDocumentFinalizationUseCases.js:46-53`). Daftar signer saat ini tidak dicocokkan dengan pemilik signature. `_dedupeSignaturesBySigner` hanya menghapus duplikat berdasarkan signer, bukan memvalidasi konteks grup.
- `SignatureGroup` terikat pada `documentVersionId`, bukan pada `groupId` (`prisma/schema.prisma:280-320`). Tidak ada pembeda apakah signature dibuat untuk grup A atau grup B.

**Skenario serangan:**

1. Dokumen grup A berstatus PENDING. Signer S menandatangani. Kemudian dokumen ditolak (signer atau admin), sehingga status menjadi `DRAFT` (`GroupDocumentSignatureRejectionUseCases.js:35`). Signature S tetap ada.
2. Uploader memanggil `PUT /api/groups/{B}/documents` dengan `documentId` dokumen tersebut. Karena status `DRAFT`, dokumen dipindahkan ke grup B.
3. `assignToGroupAtomic` menambahkan signer baru, tetapi signer PENDING lama dari grup A tetap ada dan signature S tetap tersimpan.
4. Signer PENDING lama dari grup A, yang bukan anggota B, masih dapat menandatangani karena jalur signing tidak memeriksa keanggotaan.
5. Uploader memfinalisasi dokumen B. Finalisasi membakar signature S (dari grup A) dan signature signer lama lainnya ke PDF final grup B.

**Dampak:**

- Signature yang dibuat untuk grup A dapat muncul sebagai bukti persetujuan di dokumen grup B. Ini merusak integritas bukti dan consent.
- Signer yang sudah tidak menjadi anggota grup B tetap dapat menandatangani dokumen B.
- Finalisasi dapat memuat signature dari orang yang tidak ada di daftar signer saat ini, sehingga PDF final tidak sesuai dengan daftar penanda tangan yang ditampilkan.
- Signer PENDING lama dapat memblokir finalisasi (`countPendingSigners`) sampai mereka menandatangani atau uploader mengubah daftar signer.
- Pemilik dokumen dapat memindahkan dokumen keluar dari grup A tanpa persetujuan admin grup A, membawa signature yang sudah ada.

**Perbaikan:**

- Larang `assignDocumentToGroup` untuk dokumen yang sudah memiliki `groupId`. Jika transfer antar-grup memang dibutuhkan, buat endpoint terpisah yang memerlukan persetujuan admin grup asal dan admin grup tujuan.
- Jika transfer tetap diizinkan, dalam satu transaksi:
  - hapus semua `GroupDocumentSigner` lama;
  - hapus atau tandai tidak berlaku semua `SignatureGroup` pada versi aktif;
  - buat versi baru atau reset `currentVersionId` agar consent dan signature harus dibuat ulang;
  - catat audit transfer.
- Tambahkan `groupId` atau `signatureContextId` pada `SignatureGroup`, lalu validasi konteks tersebut saat finalisasi.
- Di `signWithTransaction`, muat dokumen dan pastikan `document.groupId` sama dengan grup tempat signer PENDING terdaftar; tolak jika signer bukan anggota grup saat ini.
- Di finalisasi, validasi bahwa setiap signature yang akan dibakar memiliki signer yang ada di daftar `GroupDocumentSigner` saat ini dan berstatus SIGNED.
- Tambahkan test: dokumen yang pernah memiliki signature tidak dapat dipindah grup; jika dipindah, jumlah signature pada versi baru harus nol.

**Verifikasi perbaikan:**

```text
1. Buat dokumen grup A, tugaskan signer S, dan buat S menandatangani.
2. Tolak dokumen sehingga status menjadi DRAFT, atau selesaikan alur yang meninggalkan signature lama.
3. Pindahkan dokumen ke grup B.
4. Pastikan tidak ada SignatureGroup lama yang masih aktif pada versi dokumen.
5. Pastikan signer PENDING dari grup A tidak dapat memanggil /api/group-signatures/{doc}/sign -> 403.
6. Tambahkan signer baru di grup B, tanda tangani, lalu finalisasi.
7. Periksa PDF final: hanya signature dari signer grup B yang tercantum.
```

---

## 4. Temuan Tinggi

### H-01 - Viewer dapat mengunggah dan memindahkan dokumen, lalu memperoleh hak lifecycle sebagai uploader

**Kategori:** Broken access control / privilege escalation  
**Severitas:** Tinggi  
**Komponen:** `src/domain/GroupDocumentPolicy.js`, `src/routes/groupRoutes.js`, `src/docs/swagger/enums.swagger.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`

**Bukti:**

- `assertCanUploadGroupDocument` (`GroupDocumentPolicy.js:23-29`) hanya memanggil `_assertGroupMember`. Tidak ada pemeriksaan role, sehingga `viewer` lolos.
- `assertCanAssignDocumentToGroup` (`:31-43`) hanya memeriksa kepemilikan dokumen dan keanggotaan grup tujuan. Viewer yang memiliki dokumen personal dapat memindahkannya ke grup.
- `GroupRole` diimpor pada `GroupDocumentPolicy.js:1`, tetapi tidak dipakai untuk membedakan `ADMIN`, `MEMBER`, dan `VIEWER` pada upload/assign.
- Dokumentasi role menyatakan `viewer` adalah read-only (`src/docs/swagger/enums.swagger.js:75`). Route undangan juga mengizinkan role `viewer` (`groupRoutes.js:102`).
- Setelah viewer mengunggah, `userId` viewer menjadi pemilik dokumen (`PrismaGroupDocumentWorkflowRepository.js:52-56`). Policy `_assertUploaderOrAdmin` kemudian memberinya hak finalisasi, hapus, update signer, restore, dan unassign (`GroupDocumentPolicy.js:119-133`).
- Jalur signer juga hanya memeriksa keanggotaan (`GroupDocumentUseCases.js:167-177`; `PrismaGroupDocumentWorkflowRepository.js:410-428`). Viewer dapat ditugaskan sebagai signer dan menandatangani, meskipun role-nya read-only.
- Model role tidak konsisten: Swagger menyebut `signer`, sedangkan konstanta dan route memakai `member` (`documentConstants.js:89-93`, `groupRoutes.js:102`).

**Dampak:**

- Viewer, yang seharusnya hanya membaca, dapat membuat dokumen baru dan menjadi uploader dengan hak lifecycle penuh.
- Viewer dapat memindahkan dokumen personal ke grup, lalu mengelola signer, memfinalisasi, atau menghapusnya.
- Viewer dapat dijadikan signer dan menandatangani dokumen, melanggar kontrak role read-only.
- Privilege escalation ini sulit dideteksi karena tidak ada audit (H-05).

**Perbaikan:**

- Definisikan capability matrix yang eksplisit:
  - `viewer`: baca dokumen dan metadata saja;
  - `member`: upload, assign, menjadi signer, dan operasi lifecycle yang diizinkan;
  - `admin_group`: semua operasi member ditambah manajemen signer/penghapusan/finalisasi.
- Tambahkan role check pada `assertCanUploadGroupDocument` dan `assertCanAssignDocumentToGroup`; tolak `viewer` dengan 403.
- Pisahkan role `signer` dari `viewer` jika produk memang membutuhkannya, atau dokumentasikan bahwa `member` adalah signer.
- Tambahkan test policy untuk viewer pada upload, assign, sign, dan update signer.
- Pertimbangkan untuk tidak memberikan hak uploader berdasarkan `document.userId` saja; gunakan role dan keanggotaan saat ini (lihat K-01).

**Verifikasi perbaikan:**

```text
1. Undang user V sebagai viewer.
2. Login sebagai V, coba POST /api/groups/{id}/documents/upload -> 403.
3. Coba POST /api/groups/{id}/documents/presigned-url -> 403.
4. Coba PUT /api/groups/{id}/documents dengan dokumen milik V -> 403.
5. Coba jadikan V sebagai signer -> 400/403.
6. Pastikan member dan admin tetap dapat melakukan operasi sesuai matrix.
```

---

### H-02 - Soft delete dapat dilewati lewat `findUnique`; dokumen grup terhapus tetap dapat ditandatangani, ditolak, dipindah, dan dihapus ulang

**Kategori:** Broken access control / lifecycle data  
**Severitas:** Tinggi  
**Komponen:** `src/infrastructure/prisma/softDeleteMiddleware.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/application/group-documents/GroupDocumentSignatureRejectionUseCases.js`, `src/application/group-documents/GroupDocumentSignatureDraftUseCases.js`, `src/application/group-documents/GroupDocumentSignerUseCases.js`

**Bukti:**

- `softDeleteMiddleware.js:40-60` hanya menambahkan filter `deletedAt: null` pada `findFirst`, `findMany`, dan `count`. Tidak ada handler untuk `findUnique`.
- `PrismaDocumentRepository.js:603-614` (`findByIdSimple`) memakai `this.prisma.document.findUnique({ where: { id: documentId } })` tanpa filter `deletedAt`.
- `findByIdSimple` dipakai oleh:
  - assign: `GroupDocumentLifecycleUseCases.js:209`;
  - unassign: `:279`;
  - delete: `:312`;
  - sign: `GroupDocumentSignatureSigningUseCases.js:50`;
  - reject: `GroupDocumentSignatureRejectionUseCases.js:13`;
  - simpan draft: `GroupDocumentSignatureDraftUseCases.js:16`.
- `PrismaDocumentRepository.js:206-270` (`findById`) juga memakai `findUnique`. Metode ini dipakai `GroupDocumentSignerUseCases.js:13` untuk update daftar signer.
- `getGroupDocumentDetail` dan daftar dokumen memakai `findFirst`/`findMany` (`PrismaDocumentRepository.js:584-593`; `PrismaGroupRepository.js:233-350`), sehingga dokumen yang sudah dihapus tidak tampil di UI. Namun operasi mutasi langsung berdasarkan ID tetap berhasil.
- `deleteById` (`PrismaDocumentRepository.js:638-641`) memanggil `prisma.document.delete`, yang diubah menjadi soft delete oleh extension (`softDeleteMiddleware.js:27-33`). Memanggil delete lagi pada dokumen yang sudah `deletedAt` tetap mengubah timestamp, bukan menghasilkan 404.

**Dampak:**

- Setelah dokumen grup dihapus, signer yang masih memegang ID dapat:
  - menyimpan draft tanda tangan;
  - menandatangani dokumen;
  - menolak dokumen.
- Uploader/admin dapat:
  - memindahkan dokumen yang sudah dihapus ke grup lain;
  - melepasnya dari grup;
  - menghapusnya berulang kali;
  - mengubah daftar signer.
- Signature yang dibuat setelah soft delete dapat muncul kembali jika dokumen di-restore, sehingga terdapat signature yang dibuat saat dokumen "tidak ada".
- Soft delete tidak lagi menjadi batas keamanan; ia hanya menyembunyikan data dari daftar.

**Perbaikan:**

- Jangan bergantung pada extension untuk `findUnique`. Tambahkan `deletedAt: null` secara eksplisit pada semua query baca normal, atau ubah ke `findFirst` dengan filter tersebut.
- Tambahkan handler `findUnique` di `softDeleteMiddleware` jika pola `findUnique` tetap dipakai, atau buat helper terpusat `findActiveDocumentById`.
- Di policy dan use case, tolak dokumen dengan `deletedAt != null` untuk semua operasi selain restore/hard delete.
- Tambahkan test regresi: setelah soft delete, detail/file/sign/reject/draft/assign/unassign/delete/update signer harus 404, kecuali restore.
- Audit ulang pemakaian `findUnique` pada model lain yang memakai soft delete.

**Verifikasi perbaikan:**

```text
1. Soft delete dokumen grup.
2. POST /api/group-signatures/{doc}/sign -> 404.
3. POST /api/group-signatures/{doc}/reject -> 404.
4. POST /api/group-signatures/draft/{doc} -> 404.
5. PUT /api/groups/{g}/documents (assign) -> 404.
6. DELETE /api/groups/{g}/documents/{doc} (unassign) -> 404.
7. DELETE /api/groups/{g}/documents/{doc}/delete -> 404 atau idempotent tanpa efek.
8. PUT /api/groups/{g}/documents/{doc}/signers -> 404.
9. Restore tetap berhasil untuk uploader/admin yang sah.
```

---

### H-03 - Direct upload grup melewati validasi konten dan memercayai hash dari client

**Kategori:** Integritas file / validasi input  
**Severitas:** Tinggi  
**Komponen:** `src/routes/groupRoutes.js`, `src/controllers/groupDocumentController.js`, `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/repository/backblaze/BackblazeFileStorage.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`

**Bukti:**

- Rate limit upload hanya dipasang pada endpoint multipart (`groupRoutes.js:139-149`). Endpoint presigned (`:151-159`) dan confirm (`:161-170`) tidak memiliki rate limiter.
- `getGroupDocumentPresignedUrl` hanya memeriksa ekstensi `.pdf` (`GroupDocumentLifecycleUseCases.js:27-30`), lalu meneruskan `contentType` dari body request ke `getPresignedUploadUrl` (`:36-40`). Controller mengambil `contentType` mentah dari body (`groupDocumentController.js:144-158`).
- `BackblazeFileStorage.js:119-133` hanya menetapkan `ContentType` pada presigned PUT. Tidak ada `ContentLength`, `ContentLengthRange`, atau pembatasan checksum. Client dapat mengunggah objek berukuran besar atau tipe konten lain selama header cocok dengan yang ditandatangani.
- `confirmGroupDocumentDirectUpload` hanya:
  - memeriksa `filePath` diawali `documents/{userId}/` (`GroupDocumentLifecycleUseCases.js:61-63`);
  - memanggil `HeadObject` untuk memastikan objek ada (`:69-73`);
  - memeriksa `contentLength` terhadap batas ukuran (`:75-80`);
  - memakai `hash` dari client (`:82`).
- Controller hanya memvalidasi format hash SHA-256 64 karakter hex (`groupDocumentController.js:179-183`). Hash tidak pernah dihitung ulang dari isi objek.
- Tidak ada magic-byte, PDF terenkripsi, PDF image-only, atau pemeriksaan MIME yang dijalankan pada jalur confirm. Pipeline `FileUploadPipeline` yang melakukan pemeriksaan tersebut hanya dipakai pada upload multipart (`GroupDocumentUseCases.js:151-153`).
- `filePath` tidak diikat ke sesi presigned tertentu. User dapat mengonfirmasi objek lama mana pun di prefix `documents/{userId}/`, termasuk file yang diunggah untuk dokumen personal.
- `createGroupDocumentAtomic` memakai `hash` tersebut untuk pengecekan duplikasi (`PrismaGroupDocumentWorkflowRepository.js:48`), sehingga hash palsu dapat menghindari deteksi duplikat.

**Dampak:**

- File non-PDF, PDF berbahaya, atau PDF terenkripsi/image-only dapat didaftarkan sebagai dokumen grup tanpa melewati validasi konten.
- Client dapat mengirim hash palsu yang tidak sesuai dengan isi file, merusak integritas metadata, deduplikasi, dan audit chain.
- Penyerang dapat mengunggah objek besar berulang kali melalui presigned URL tanpa konfirmasi, menghabiskan storage/kapasitas B2.
- Objek yang tidak pernah dikonfirmasi menjadi orphan dan tidak dibersihkan.
- Jika file berbahaya nantinya diproses worker PDF, ada risiko kegagalan worker, konsumsi resource, atau output PDF yang tidak valid.

**Perbaikan:**

- Batasi presigned PUT dengan `ContentLength`/`ContentLengthRange`, `ContentType: application/pdf`, dan checksum jika provider mendukung.
- Saat confirm, unduh objek (atau salin ke temporary) dan jalankan `FileUploadPipeline.validate`; hitung SHA-256 di server, lalu bandingkan dengan hash client. Tolak jika berbeda.
- Tolak objek yang bukan PDF, PDF terenkripsi, atau PDF image-only, sama seperti jalur multipart.
- Ikat `filePath` ke sesi presign: buat record `PendingUpload` dengan user, group, nonce, expiry, dan hash yang diharapkan; confirm hanya boleh memakai record tersebut.
- Tambahkan rate limit pada presigned/confirm dan lifecycle cleanup untuk objek orphan.
- Pertimbangkan karantina file sampai validasi selesai.

**Verifikasi perbaikan:**

```text
1. Minta presigned URL dengan contentType text/html -> 400.
2. Upload file non-PDF ke URL tersebut, lalu confirm -> 400.
3. Upload PDF valid tetapi kirim hash acak -> 400, bukan 201.
4. Upload PDF valid dengan hash benar -> 201.
5. Upload objek > batas -> ditolak pada presigned atau confirm.
6. Confirm filePath milik user lain -> 403.
7. Confirm filePath lama yang bukan dari sesi presign saat ini -> 400.
```

---

### H-04 - Penolakan oleh admin tidak durable; status dapat dikembalikan ke PENDING tanpa jejak dan finalisasi tetap berjalan

**Kategori:** Integritas lifecycle / otorisasi  
**Severitas:** Tinggi  
**Komponen:** `src/application/group-documents/GroupDocumentSignatureRejectionUseCases.js`, `src/application/group-documents/GroupDocumentSignerUseCases.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`, `src/domain/GroupDocumentPolicy.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`

**Bukti:**

- `rejectDocument` mensyaratkan dokumen `PENDING` (`GroupDocumentSignatureRejectionUseCases.js:15-17`), lalu mengizinkan signer PENDING atau admin (`:22-28`).
- Jika `signerRequest` ada, baris signer diubah menjadi REJECTED (`:30-33`). Jika admin bukan signer, tidak ada baris yang diubah.
- Dokumen selalu diubah menjadi `DRAFT` (`:35`), tanpa menyimpan `rejectedAt`, `rejectedBy`, alasan penolakan di level dokumen, atau audit (`:37-49`).
- `updateGroupDocumentSigners` mengizinkan dokumen `DRAFT` (`GroupDocumentPolicy.js:63-71`). `replaceSignersAndStatusAtomic` kemudian mengubah status menjadi `PENDING` bila daftar signer baru tidak kosong (`PrismaGroupDocumentWorkflowRepository.js:248-253`), bahkan jika daftar signer tidak berubah.
- Finalisasi hanya memeriksa `countPendingSigners` dan `countRejectedSigners` (`GroupDocumentFinalizationUseCases.js:34-44`). Jika admin bukan signer, tidak ada baris REJECTED, sehingga penolakan tidak terlihat.
- Finalisasi kemudian mengambil semua signature SIGNED pada versi (`:46-53`) dan mengirimkannya ke job (`:60-70`), termasuk signature yang dibuat sebelum penolakan admin.
- Jika admin adalah signer, baris REJECTED tidak dapat dihapus oleh `replaceSignersAndStatusAtomic` karena `deleteMany` hanya menghapus status PENDING (`PrismaGroupDocumentWorkflowRepository.js:227-235`). Dokumen menjadi PENDING dengan signer REJECTED, dan finalisasi terus ditolak. Alur bisa macet.

**Skenario bypass:**

1. Dokumen PENDING, semua signer sudah menandatangani.
2. Admin grup, yang bukan signer, memanggil reject. Dokumen menjadi DRAFT; tidak ada baris REJECTED; alasan tidak tersimpan.
3. Uploader memanggil update signers dengan daftar signer yang sama. Status kembali PENDING.
4. Uploader memanggil finalize. Tidak ada PENDING, tidak ada REJECTED, signature lama masih ada, sehingga job finalisasi dibuat.
5. PDF final berisi signature yang seharusnya sudah dibatalkan oleh penolakan admin.

**Dampak:**

- Keputusan admin untuk menghentikan proses dapat dibatalkan diam-diam oleh uploader.
- Penolakan tidak memiliki bukti yang dapat diaudit; alasan hanya dikirim ke event realtime dan dapat hilang.
- Signature yang dibuat sebelum penolakan tetap dipakai, sehingga consent dan approval menjadi tidak valid.
- Jika admin adalah signer, workflow dapat macet karena baris REJECTED tidak dapat dibersihkan melalui API.
- Tidak ada cara sah untuk memulai ulang proses signing setelah penolakan.

**Perbaikan:**

- Simpan status penolakan di level dokumen: `rejectedAt`, `rejectedBy`, `rejectionReason`, dan `rejectionRound`.
- Saat admin menolak:
  - tandai dokumen `REJECTED` atau `DRAFT` dengan flag `rejectionPending`;
  - batalkan semua signer PENDING;
  - invalidasi signature dan consent pada versi tersebut, atau wajibkan versi baru;
  - catat audit.
- Larang update signers dan finalize selama penolakan belum diselesaikan. Hanya admin yang sah dapat "clear rejection" dengan alasan dan audit.
- Jangan mengembalikan status ke PENDING secara unconditional. Hitung status berdasarkan state signer dan rejection.
- Tangani penghapusan signer REJECTED secara eksplisit, bukan hanya PENDING.
- Tambahkan test: admin non-signer reject -> update signers -> finalize harus 409; admin signer reject -> state konsisten dan dapat dipulihkan lewat alur admin.

**Verifikasi perbaikan:**

```text
1. Buat dokumen PENDING dengan semua signer sudah SIGNED.
2. Admin non-signer memanggil reject dengan alasan.
3. Pastikan dokumen memiliki record penolakan dan audit.
4. Uploader memanggil update signers -> 409 atau status tetap terkunci.
5. Uploader memanggil finalize -> 409.
6. Admin memanggil clear rejection dengan alasan -> audit tercatat.
7. Signing baru memerlukan consent baru; signature lama tidak ikut final.
```

---

### H-05 - Audit trail Group Document efektif tidak aktif

**Kategori:** Auditability / kepatuhan  
**Severitas:** Tinggi  
**Komponen:** `src/application/group-documents/GroupDocumentUseCases.js`, `src/container.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/application/group-documents/GroupDocumentSignerUseCases.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/application/group-documents/GroupDocumentSignatureRejectionUseCases.js`, `src/workers/signingOutcomeHandlers.js`

**Bukti:**

- Constructor `GroupDocumentUseCases` tidak menerima `auditService` (`GroupDocumentUseCases.js:25-44`). Tidak ada `this.auditService = auditService`.
- Facade tetap mengirim `auditService: this.auditService` ke `GroupDocumentSignatureUseCases` (`:75`), tetapi nilainya `undefined`.
- `container.js:165-178` membuat `GroupDocumentUseCases` tanpa `auditService`.
- `GroupDocumentSignatureSigningUseCases.js:179-181` langsung `return` bila `ctx.auditService` tidak ada. Akibatnya audit signing tidak pernah ditulis.
- `GroupDocumentLifecycleUseCases` tidak memiliki pemanggilan audit untuk create, confirm, assign, unassign, delete, restore, atau presigned.
- `GroupDocumentSignerUseCases` tidak memiliki audit untuk perubahan daftar signer.
- `GroupDocumentFinalizationUseCases` tidak memiliki audit untuk enqueue finalisasi.
- `GroupDocumentSignatureRejectionUseCases` tidak memiliki audit untuk penolakan.
- Worker hanya menulis audit finalisasi (`signingOutcomeHandlers.js:471-484`), dan memakai `job.userId` (uploader), bukan masing-masing signer. Ini tidak mencatat siapa yang menandatangani, kapan, dengan consent apa, atau dari IP mana.
- Audit yang ada bersifat best-effort dan error-nya ditelan (`GroupDocumentSignatureSigningUseCases.js:191-195`). Tidak ada outbox atau retry.

**Dampak:**

- Tidak ada bukti yang dapat diandalkan untuk menjawab: siapa mengunggah, siapa mengubah signer, siapa menolak, siapa memfinalisasi, dan kapan dokumen dihapus/dipulihkan.
- K-01, K-02, dan H-04 dapat terjadi tanpa jejak.
- Kepatuhan bukti tanda tangan elektronik (UU ITE dan PP 71/2019) tidak terpenuhi karena consent dan riwayat signer tidak terhubung ke audit yang utuh.
- Investigasi insiden dan sengketa tidak dapat merekonstruksi keadaan dokumen.
- Kegagalan audit tidak terdeteksi; sistem dapat tampak patuh padahal log tidak pernah ditulis.

**Perbaikan:**

- Inject `auditService` ke `GroupDocumentUseCases` dan teruskan ke seluruh sub-use-case.
- Gunakan `AuditAction` yang konsisten dan `AUDIT_TARGET_TYPE` untuk `DOCUMENT`, `DOCUMENT_VERSION`, `SIGNATURE`, dan `GROUP`.
- Catat minimal:
  - upload/confirm/assign/unassign;
  - perubahan daftar signer (sebelum dan sesudah);
  - signing (signer, versi, consent, IP/UA, timestamp);
  - reject (actor, alasan, signer yang terdampak);
  - finalize (job id, versi, signatures);
  - delete/restore dan alasan.
- Untuk operasi destruktif, tulis audit di transaksi yang sama atau gunakan transactional outbox. Jangan menelan error tanpa alert.
- Tambahkan `requestId` dan `groupId` pada setiap entri audit.
- Tambahkan test yang memeriksa audit untuk setiap aksi, termasuk kasus gagal.

**Verifikasi perbaikan:**

```text
1. Lakukan upload, assign, update signer, sign, reject, finalize, delete, dan restore.
2. Query audit log untuk dokumen tersebut.
3. Pastikan setiap aksi memiliki actor, groupId, documentId, timestamp, dan metadata yang relevan.
4. Matikan audit service sementara; operasi kritis harus gagal atau masuk outbox, bukan sukses tanpa jejak.
5. Pastikan audit signing mencatat masing-masing signer, bukan hanya uploader.
```

---

## 5. Temuan Sedang

### M-01 - Detail/list dokumen grup mengekspos PII signature dan metadata internal ke seluruh anggota, termasuk viewer

**Kategori:** Privasi data / information disclosure  
**Severitas:** Sedang  
**Komponen:** `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/repository/prisma/PrismaGroupRepository.js`, `src/application/group-management/GroupQueryUseCases.js`, `prisma/schema.prisma`

**Bukti:**

- `getGroupDocumentDetail` memakai `includeSignatureImages` dari query string dan, jika `true`, mengirim `signatureGroupInclude = true` (`GroupDocumentLifecycleUseCases.js:340-355`).
- `true` berarti seluruh kolom `SignatureGroup` dimuat, termasuk `ipAddress`, `userAgent`, `accessCode`, `consentText`, `consentTimestamp`, `signerPublicKey`, `signatureImageUrl`, dan `storageKey` (`prisma/schema.prisma:280-310`).
- Pemeriksaan akses hanya keanggotaan (`GroupDocumentLifecycleUseCases.js:335-338`); tidak ada pembatasan role. Viewer dapat memakai parameter yang sama.
- Detail juga memuat `currentVersion: true` dan seluruh scalar `Document` (`:357-368`), sehingga `signedStorageKey`, `signedFileUrl`, `storageKey`, `hash`, `signedFileHash`, dan `auditTrailUrl` ikut terekspos.
- Daftar dokumen grup memuat `currentVersion: true` dan seluruh `signerRequests` (`PrismaGroupRepository.js:318-333`), dengan opsi yang sama untuk signature penuh (`:258-274`).
- `getGroupById` juga memuat seluruh dokumen grup dan signature opsional (`PrismaGroupRepository.js:59-121`); guard-nya hanya keanggotaan (`GroupQueryUseCases.js:55-62`).
- Access code pada signature dapat menjadi kode akses dokumen final; IP/UA adalah data pribadi; public key dan consent text bukan untuk konsumsi semua anggota.

**Dampak:**

- Setiap anggota, termasuk viewer, dapat mengumpulkan IP address, user agent, access code, consent, public key, dan URL gambar tanda tangan semua signer.
- Metadata internal storage (`storageKey`, `signedStorageKey`) dan hash dapat dipakai untuk rekonsiliasi atau serangan lanjutan.
- Data pribadi signer terekspos tanpa dasar kebutuhan; berpotensi melanggar prinsip minimisasi data.
- Access code yang bocor dapat mempermudah akses ke dokumen final atau halaman verifikasi.

**Perbaikan:**

- Buat DTO ketat untuk detail/list. Jangan pernah mengembalikan seluruh row Prisma.
- Pisahkan field publik, field signer, dan field admin. `ipAddress`, `userAgent`, `accessCode`, `consentText`, `signerPublicKey`, dan `storageKey` hanya untuk admin/audit berwenang.
- `includeSignatureImages` sebaiknya hanya mengizinkan gambar milik signer sendiri, atau memakai signed URL berumur pendek, bukan URL mentah.
- Jangan sertakan `signedStorageKey`, `signedFileUrl`, `storageKey`, `hash`, `signedFileHash`, dan `auditTrailUrl` di response anggota biasa.
- Tambahkan test role matrix untuk detail/list dengan dan tanpa `includeSignatureImages`.

---

### M-02 - Dokumen COMPLETED/ARCHIVED dapat di-soft-delete dan dihapus permanen oleh cron 30 hari

**Kategori:** Integritas bukti / retensi data  
**Severitas:** Sedang  
**Komponen:** `src/domain/GroupDocumentPolicy.js`, `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/cron/cleanupDeletedRecords.js`, `prisma/schema.prisma`

**Bukti:**

- `assertCanDeleteDocument` hanya memblokir status `FINALIZING` (`GroupDocumentPolicy.js:88-100`). `COMPLETED` dan `ARCHIVED` lolos.
- `deleteGroupDocument` memanggil `documentRepository.deleteById` (`GroupDocumentLifecycleUseCases.js:310-331`), yang menjadi soft delete melalui extension (`PrismaDocumentRepository.js:638-641`; `softDeleteMiddleware.js:27-33`).
- `cleanupDeletedRecords.js:15` menetapkan retensi 30 hari. `:59-86` mengambil semua dokumen dengan `deletedAt < cutoff`, menghapus file versi/audit trail, lalu melakukan hard delete baris dokumen.
- Cron tidak memfilter status, tipe, kepemilikan, atau legal hold. Dokumen `COMPLETED` yang di-soft-delete akan ikut dihapus permanen.
- Tidak ada audit untuk delete/restore (H-05), sehingga penghapusan bukti tidak tercatat.

**Dampak:**

- Uploader atau admin dapat menyembunyikan dokumen bertanda tangan dari grup, lalu membiarkan cron menghapusnya permanen setelah 30 hari.
- Bukti tanda tangan, versi final, dan audit trail dapat hilang tanpa persetujuan anggota lain.
- Tidak ada mekanisme legal hold atau retensi khusus untuk dokumen yang sudah final.
- Jika terjadi sengketa, dokumen tidak dapat dipulihkan setelah cron berjalan.

**Perbaikan:**

- Jadikan `COMPLETED` sebagai state immutable: tidak boleh delete, hanya archive.
- Batasi delete ke `DRAFT`/`PENDING` yang belum memiliki signature final.
- Tambahkan legal hold dan kebijakan retensi per grup/dokumen.
- Cron harus mengecualikan dokumen `COMPLETED`, `ARCHIVED`, dan yang memiliki legal hold.
- Wajibkan alasan, dual approval (uploader + admin), dan audit untuk penghapusan dokumen final.
- Simpan audit trail minimal selama periode retensi yang ditentukan.

---

### M-03 - Penghapusan grup meninggalkan dokumen dan signer yatim; signer lama masih dapat menandatangani

**Kategori:** Lifecycle / otorisasi  
**Severitas:** Sedang  
**Komponen:** `src/application/group-management/GroupAdminUseCases.js`, `prisma/schema.prisma`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`

**Bukti:**

- Relasi `Document.group` memakai `onDelete: SetNull` (`prisma/schema.prisma:184`). Saat grup dihapus, dokumen tidak dihapus; `groupId` menjadi null.
- `GroupAdminUseCases.js:55-70` hanya memanggil `groupRepository.deleteById(groupId)`. Tidak ada penanganan dokumen, signer, signature, atau signing job.
- Baris `GroupDocumentSigner` tetap ada karena dokumen tetap ada. Signer PENDING tidak dibatalkan.
- Jalur signing hanya memeriksa status dokumen dan baris signer PENDING (`GroupDocumentSignatureSigningUseCases.js:47-51`, `:166-173`; `PrismaGroupSignatureRepository.js:464-481`). Tidak ada syarat `document.groupId` atau keanggotaan grup.
- Setelah grup dihapus, dokumen menjadi "personal" secara relasi, tetapi status dan signature grup tetap ada. Signer PENDING masih dapat memanggil endpoint sign dengan documentId yang mereka ketahui.

**Dampak:**

- Signer lama dapat menandatangani dokumen setelah grup tempat mereka diberi akses sudah tidak ada.
- Dokumen grup menjadi yatim dan menjadi milik uploader secara efektif, tanpa persetujuan admin atau anggota lain.
- Admin grup kehilangan kontrol atas dokumen dan signature yang terkait.
- Finalisasi tidak dapat dilakukan melalui endpoint grup karena `groupId` sudah null, sehingga dokumen dapat tertahan dalam status PENDING dengan signature yang tidak everifikasi.
- Tidak ada audit untuk penghapusan grup dan dampaknya pada dokumen.

**Perbaikan:**

- Saat menghapus grup, dalam satu transaksi:
  - arsipkan atau pindahkan dokumen ke pemilik yang sah;
  - batalkan semua signer PENDING;
  - tandai signature sebagai tidak berlaku atau bekukan dokumen;
  - hapus/hentikan signing job yang terkait;
  - catat audit.
- Larang penghapusan grup yang masih memiliki dokumen aktif, atau minta konfirmasi eksplisit dengan konsekuensi yang jelas.
- Tambahkan pemeriksaan `document.groupId` dan keanggotaan di jalur signing (lihat M-07).
- Tambahkan test: hapus grup, lalu signer lama mencoba sign -> 403/404.

---

### M-04 - Restore dokumen grup tidak memeriksa kapasitas/konflik, tidak transaksional, dan tidak tercatat

**Kategori:** Integritas data / lifecycle  
**Severitas:** Sedang  
**Komponen:** `src/application/group-documents/GroupDocumentLifecycleUseCases.js`, `src/repository/prisma/PrismaDocumentRepository.js`, `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`

**Bukti:**

- `restoreGroupDocument` mengambil dokumen dengan `findDeletedById`, mencocokkan `groupId`, memanggil policy, lalu `restore` (`GroupDocumentLifecycleUseCases.js:391-413`).
- Tidak ada pemeriksaan kapasitas grup (`_assertGroupCapacity`), duplikasi judul (`_assertGroupTitleAvailable`), atau duplikasi hash (`_assertGroupHashAvailable`).
- `restore` memakai raw SQL `UPDATE ... RETURNING *` (`PrismaDocumentRepository.js:661-668`), bukan transaksi dengan row lock. Tidak ada pengecekan apakah grup masih ada atau berubah.
- Response restore mengembalikan row mentah snake_case, termasuk field internal.
- Tidak ada audit untuk restore (H-05).

**Dampak:**

- Restore dapat membuat jumlah dokumen grup melebihi `MAX_DOCS_PER_GROUP` (100).
- Restore dapat menghasilkan judul atau hash duplikat di grup yang sama.
- Dua restore/delete bersamaan dapat menimbulkan race condition dan state yang tidak konsisten.
- Response mentah membocorkan `signed_storage_key`, `deleted_at`, dan field internal lain.
- Tidak ada jejak siapa yang me-restore dan kapan.

**Perbaikan:**

- Bungkus restore dalam transaksi, lock grup dan dokumen, lalu jalankan pemeriksaan kapasitas/judul/hash yang sama dengan create/assign.
- Kembalikan DTO yang sudah dinormalisasi, bukan `RETURNING *`.
- Tolak restore jika grup sudah tidak ada atau pengguna bukan anggota/uploader/admin yang sah.
- Catat audit restore.
- Tambahkan test restore saat kapasitas penuh, judul duplikat, dan restore bersamaan.

---

### M-05 - Dua finalize job dapat dibuat untuk dokumen yang sama

**Kategori:** Race condition / resource exhaustion  
**Severitas:** Sedang  
**Komponen:** `src/repository/prisma/PrismaSigningJobRepository.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`

**Bukti:**

- `_createOrReuseGroupFinalizeJobAndMarkFinalizing` membuat baris `SigningJob` (`PrismaSigningJobRepository.js:159-171`), lalu memanggil `_markGroupDocumentFinalizing` (`:173`).
- `_markGroupDocumentFinalizing` mengembalikan sukses jika dokumen sudah `finalizing` atau `completed` (`:217-226`), tetapi job yang baru dibuat tetap ada dan transaksi tetap commit.
- Idempotency lookup hanya berdasarkan `userId + idempotencyKey` (`:141-155`). Dua request dengan key berbeda untuk dokumen yang sama akan membuat dua job.
- Tidak ada unique constraint parsial atau lock yang membatasi satu job aktif per dokumen.
- Worker mungkin idempotent, tetapi dua job tetap mengonsumsi CPU/queue, mengirim notifikasi, dan berpotensi berebut access code/versi final.

**Dampak:**

- Duplikasi job finalisasi dan beban worker.
- Dua proses dapat menulis access code atau versi final secara bersamaan.
- Audit menjadi ganda atau tidak konsisten.
- Penyerang dengan akses finalisasi dapat membanjiri queue dengan idempotency key berbeda.

**Perbaikan:**

- Tambahkan unique partial index untuk satu job aktif per `documentId` dan `type = 'group_finalize'`, atau gunakan advisory lock per dokumen.
- Jika dokumen sudah `finalizing`, kembalikan job aktif yang ada, jangan membuat job baru.
- Buat job dan transisi status dalam satu operasi yang dijaga constraint/lock.
- Tambahkan test dua request paralel dengan idempotency key berbeda.

---

### M-06 - Rate limit dan kuota belum menutup endpoint direct upload, signing, dan query berat

**Kategori:** Abuse / resource exhaustion  
**Severitas:** Sedang  
**Komponen:** `src/routes/groupRoutes.js`, `src/routes/groupSignatureRoutes.js`, `src/middleware/rateLimitMiddleware.js`, `src/repository/prisma/PrismaGroupRepository.js`, `src/config/constants.js`

**Bukti:**

- Hanya upload multipart yang memakai `documentUploadRateLimiter` (`groupRoutes.js:143`). Presigned, confirm, assign, unassign, update signer, dan finalize tidak memakai rate limiter (`:151-232`).
- Endpoint signing (`draft`, `sign`, `reject`) tidak memakai rate limiter (`groupSignatureRoutes.js:24-81`). Finalize hanya memakai `requireIdempotencyKey` (`:93-100`).
- Presigned URL tidak memesan kuota atau ukuran; confirm baru memeriksa ukuran setelah objek diunggah. Tidak ada kuota byte per grup/user.
- `MAX_DOCS_PER_GROUP` hanya membatasi jumlah dokumen (100), bukan total byte.
- `sortBy=status` memuat seluruh dokumen grup ke memori (`PrismaGroupRepository.js:285-298`), lalu memotong hasil di aplikasi. Grup dengan banyak dokumen dapat memicu memori/CPU tinggi per request.
- Tidak ada rate limit pada endpoint baca daftar/detail yang memuat signature images.

**Dampak:**

- Storage B2 dapat dibanjiri objek orphan melalui presigned URL.
- Queue finalisasi dan layanan notifikasi dapat dibanjiri request sign/reject/finalize.
- `sortBy=status` dapat menjadi vektor DoS aplikasi untuk grup besar.
- Kuota grup tidak mencerminkan biaya penyimpanan sebenarnya.

**Perbaikan:**

- Tambahkan rate limit per user dan per grup untuk semua endpoint mutasi, termasuk presigned/confirm, sign, reject, draft, dan finalize.
- Reservasi kuota byte saat presign; tolak jika melebihi kuota grup/user.
- Bersihkan objek orphan secara berkala.
- Ganti `sortBy=status` dengan ordering di database atau materialized column; tetap gunakan pagination.
- Tambahkan rate limit pada endpoint baca yang memuat PII/gambar.

---

### M-07 - Jalur signing tidak memeriksa ulang keanggotaan grup

**Kategori:** Broken access control / lifecycle  
**Severitas:** Sedang  
**Komponen:** `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/application/group-management/GroupMemberUseCases.js`, `src/repository/prisma/PrismaGroupDocumentSignerRepository.js`

**Bukti:**

- `signDocument` hanya memanggil `_resolvePendingGroupSignerOrRetry` (`GroupDocumentSignatureSigningUseCases.js:47-51`) yang mencari baris signer PENDING (`:115-122`).
- `_assertGroupDocumentSignable` hanya memeriksa keberadaan dokumen, `currentVersionId`, dan status PENDING (`:166-173`). Tidak ada pemeriksaan `groupMemberRepository`.
- `signWithTransaction` hanya mengunci dokumen dan mengubah baris signer PENDING (`PrismaGroupSignatureRepository.js:387-493`); tidak memuat `groupId` atau mengecek keanggotaan.
- `removeMember` menghapus keanggotaan dan hanya membersihkan signer PENDING secara best-effort (`GroupMemberUseCases.js:103-113`; `PrismaGroupDocumentSignerRepository.js:306-324`). Jika cleanup gagal, baris signer tetap ada.
- Penghapusan grup juga meninggalkan baris signer (M-03).

**Dampak:**

- Anggota yang sudah dikeluarkan tetap dapat menandatangani jika baris signer PENDING-nya belum terhapus.
- Signer dari grup yang sudah dihapus tetap dapat menandatangani.
- Signer yang kehilangan role/akses karena perubahan organisasi tetap dianggap sah.
- Baris signer menjadi kapabilitas permanen, bukan cerminan keanggotaan saat ini.

**Perbaikan:**

- Di dalam transaksi signing, muat dokumen dan pastikan `document.groupId` tidak null.
- Panggil `groupMemberRepository.findByGroupAndUser(document.groupId, userId)` di dalam transaksi; tolak jika tidak ada.
- Jika anggota sudah keluar, ubah signer menjadi CANCELLED dan tolak signing.
- Saat removeMember/deleteGroup, batalkan signer PENDING secara transaksional, bukan best-effort.
- Tambahkan test: keluarkan anggota, lalu sign -> 403; hapus grup, lalu sign -> 403.

---

### M-08 - Socket room grup tidak mencabut anggota yang dikeluarkan; event finalisasi dapat dipalsukan

**Kategori:** Otorisasi realtime / information disclosure  
**Severitas:** Sedang  
**Komponen:** `src/socket/socketHandler.js`, `src/application/group-management/GroupMemberUseCases.js`, `src/infrastructure/realtime/RealtimeEmitter.js`

**Bukti:**

- `join_group_room` memeriksa keanggotaan hanya saat join (`socketHandler.js:314-322`). Setelah bergabung, socket tetap berada di room `group_{id}` sampai disconnect.
- `removeMember` menghapus keanggotaan (`GroupMemberUseCases.js:103`) dan mengirim event `group_member_update`, tetapi tidak memaksa socket user keluar dari room. Tidak ada pemanggilan `socketsLeave`, `disconnectSockets`, atau mekanisme sejenis di seluruh `src`.
- Anggota yang dikeluarkan tetap menerima `group_document_update`, `signature_saved`, dan event grup lain.
- `document_finalized` menerima `groupId` dari client dan langsung mengirim ke room tersebut (`socketHandler.js:328-344`). Tidak ada pemeriksaan apakah socket adalah anggota grup atau berhak memfinalisasi.
- `join_room` menerima `documentId` apa pun dan langsung `socket.join(documentId)` (`:175-177`), tanpa otorisasi dokumen. Ini memungkinkan user yang tahu ID dokumen bergabung ke room signing dan menerima event/presence.

**Dampak:**

- Mantan anggota tetap memiliki visibilitas realtime terhadap aktivitas grup.
- User mana pun yang terautentikasi dapat memalsukan notifikasi "dokumen telah difinalisasi" ke grup mana pun, menyebabkan kebingungan atau phishing internal.
- User dapat bergabung ke room dokumen yang bukan miliknya dan mengamati presence/event.
- Data yang sudah dicabut aksesnya tetap mengalir lewat socket.

**Perbaikan:**

- Saat removeMember, paksa semua socket user tersebut keluar dari room grup (`io.in(group_room).socketsLeave` atau equivalent untuk multi-instance).
- Jangan hanya mengandalkan pengecekan saat join; verifikasi keanggotaan pada setiap event sensitif.
- Untuk `document_finalized`, jangan percaya client. Emit hanya dari server setelah job/aksi sah selesai, atau verifikasi membership dan hak finalisasi.
- Untuk `join_room`, verifikasi akses dokumen (personal/group/package) sebelum join.
- Tambahkan test socket untuk user yang dikeluarkan dan user yang bukan anggota.

---

### M-09 - URL gambar tanda tangan tidak diikat ke konten immutable; gambar dapat berubah setelah consent

**Kategori:** Integritas bukti tanda tangan  
**Severitas:** Sedang  
**Komponen:** `src/domain/SignatureValidator.js`, `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js`, `src/repository/prisma/PrismaGroupSignatureRepository.js`, `src/application/group-documents/GroupDocumentFinalizationUseCases.js`, `src/infrastructure/pdf/PdfManipulationService.js`, `src/utils/urlValidator.js`

**Bukti:**

- `validateSignatureImageUrl` menerima data URI atau **URL HTTPS apa pun** (`SignatureValidator.js:29-47`). Untuk URL remote, tidak ada validasi host, hash, atau kepemilikan asset.
- Saat signing, `signatureImageUrl` dari client disimpan apa adanya (`GroupDocumentSignatureSigningUseCases.js:74`; `PrismaGroupSignatureRepository.js:414` dan `:442`).
- Finalisasi mengirim `signatureImageUrl` ke worker (`GroupDocumentFinalizationUseCases.js:114-129`).
- Worker mengambil gambar saat finalisasi, bukan saat consent (`PdfManipulationService.js:44-67`, `:83-107`). Tidak ada hash atau snapshot yang disimpan; `storageKey` ada tetapi fetch memakai URL.
- Host allowlist outbound mencakup `backblazeb2.com` dan Supabase (`urlValidator.js:11-56`). Signer dapat menempatkan konten yang dapat diubah pada penyedia yang diizinkan.
- Jika fetch gagal, gambar dilewati secara diam-diam (`PdfManipulationService.js:59-61`). PDF final dapat tetap dibuat tanpa gambar tanda tangan, sementara metadata menyatakan signature SIGNED.
- URL eksternal juga dirender di halaman detail (`includeSignatureImages`), sehingga dapat menjadi tracking pixel yang mengirim IP/UA penonton ke host signer.

**Dampak:**

- Signer dapat menampilkan gambar A saat consent, lalu mengganti isi URL menjadi gambar B sebelum finalisasi. PDF final berisi tanda tangan yang tidak pernah disetujui.
- Jika URL tidak dapat diakses saat finalisasi, tanda tangan visual hilang dari PDF, tetapi dokumen tetap dianggap final.
- URL eksternal dapat dipakai untuk melacak anggota yang membuka halaman detail.
- Non-repudiation melemah karena bukti visual tidak terikat pada konten yang di-hash.

**Perbaikan:**

- Wajibkan upload gambar tanda tangan ke storage aplikasi yang immutable; simpan `storageKey` dan SHA-256 gambar.
- Saat signing, snapshot gambar dan hash; saat finalisasi, fetch berdasarkan storage key dan verifikasi hash.
- Tolak URL eksternal, atau izinkan hanya bucket aplikasi dengan prefix yang dikontrol.
- Jika gambar tidak ditemukan atau hash tidak cocok, gagalkan finalisasi, jangan lewati diam-diam.
- Gunakan signed URL berumur pendek untuk menampilkan gambar, bukan URL mentah.
- Tambahkan test: ganti konten URL antara sign dan finalize -> finalisasi gagal.

---

## 6. Temuan Rendah

| ID | Temuan | Bukti | Dampak | Perbaikan |
|---|---|---|---|---|
| L-01 | Elemen `signerUserIds` tidak divalidasi sebagai UUID; input invalid menjadi error 500 | `groupDocumentController.js:31-40` hanya memastikan array; elemen diteruskan ke `_validateSignerMembership` (`GroupDocumentUseCases.js:167-177`) dan `_assertAllMembers` (`PrismaGroupDocumentWorkflowRepository.js:410-428`); query Prisma dengan UUID invalid melempar error database | Response 500 dan log noise; input validation tidak konsisten; permukaan abuse kecil | Validasi setiap elemen dengan `isUUID`, deduplikasi, batasi jumlah signer, kembalikan 400 |
| L-02 | Alasan penolakan tidak memiliki batas panjang | `groupSignatureController.js:188-196` meneruskan `reason` mentah; `PrismaGroupDocumentSignerRepository.js:334-355` menyimpannya ke `rejectionReason`; `schema.prisma:468` bertipe `String?`; alasan juga di-emit ke socket (`GroupDocumentSignatureRejectionUseCases.js:41-49`) | Row/response/log membengkak; risiko UI injection di frontend; storage abuse | Batasi panjang (mis. 500-1000 karakter), buang karakter kontrol, escape saat render, audit |
| L-03 | Response detail/list tidak menetapkan `Cache-Control: no-store` | `securityMiddleware.js:26-49` tidak menetapkan `Cache-Control`; detail/list berisi PII dan metadata internal (`groupDocumentController.js:280-297`, `groupController.js:296-305`) | Data sensitif dapat tersimpan di cache browser/proxy, terutama di perangkat bersama | Set `Cache-Control: no-store` dan `Pragma: no-cache` untuk response detail/list/audit |
| L-04 | Restore mengembalikan row mentah snake_case | `PrismaDocumentRepository.js:661-668` memakai `RETURNING *`; controller mengembalikan langsung (`groupDocumentController.js:366-378`) | Field internal seperti `signed_storage_key` dan `deleted_at` bocor; kontrak API tidak konsisten | Kembalikan DTO yang dinormalisasi; pilih kolom aman; jangan gunakan `RETURNING *` |
| L-05 | `saveDraft` race dapat membuat baris signature duplikat | `GroupDocumentSignatureDraftUseCases.js:30-51` melakukan read-then-create/update tanpa lock; `schema.prisma:280-320` tidak memiliki unique `(documentVersionId, signerId)` | Dua draft untuk signer yang sama; baris orphan; update posisi/hapus bisa mengenai baris yang salah | Tambahkan unique constraint dan gunakan upsert/transaksi; bersihkan draft orphan; test konkurensi |

---

## 7. Kontrol Keamanan yang Sudah Baik

- **Autentikasi seluruh route:** `groupRoutes.js:19` dan `groupSignatureRoutes.js:13` memakai `authMiddleware`; socket memverifikasi JWT/cookie dan user database sebelum koneksi (`socketHandler.js:95-167`).
- **Validasi UUID parameter:** `groupId` divalidasi integer dan `documentId`/`signatureId` divalidasi UUID sebelum masuk service (mis. `groupRoutes.js:132-136`, `:184-187`, `:194-197`; `groupSignatureRoutes.js:7-8`).
- **Pemeriksaan keanggotaan untuk baca/upload/assign:** upload, detail, daftar, dan assign memeriksa keanggotaan (`GroupDocumentPolicy.js:23-43`; `GroupDocumentLifecycleUseCases.js:335-338`; `GroupQueryUseCases.js:99-100`).
- **Policy uploader/admin untuk lifecycle normal:** finalisasi, delete, restore, update signer, dan unassign memakai `_assertUploaderOrAdmin` (`GroupDocumentPolicy.js:119-133`), meskipun masih memiliki celah K-01.
- **Transaksi atomik dan row lock:** create dokumen grup mengunci grup dan memeriksa kapasitas/judul/hash (`PrismaGroupDocumentWorkflowRepository.js:44-50`); assign mengunci grup+dokumen (`:100-122`); update signer mengunci dokumen (`:197-210`); finalisasi masuk melalui job transaksional (`PrismaSigningJobRepository.js:140-175`).
- **Unique signer per dokumen:** `@@unique([documentId, userId])` mencegah duplikasi signer (`prisma/schema.prisma:476`).
- **Signing transaksional:** `signWithTransaction` mengunci dokumen, membuat/mengubah signature, dan hanya mengubah signer PENDING (`PrismaGroupSignatureRepository.js:387-493`). Signer yang sudah SIGNED tidak dapat menandatangani ulang.
- **Finalisasi ketat:** finalisasi menolak signer PENDING dan REJECTED, serta mewajibkan minimal satu signature SIGNED (`GroupDocumentFinalizationUseCases.js:34-51`).
- **Idempotency finalisasi:** `Idempotency-Key` wajib (`GroupDocumentFinalizationUseCases.js:108-112`; `groupRoutes.js:230`), dan fingerprint payload dibandingkan (`PrismaSigningJobRepository.js:141-155`).
- **Kapasitas/judul/hash grup:** create/assign memeriksa `MAX_DOCS_PER_GROUP`, judul unik, dan hash unik (`PrismaGroupDocumentWorkflowRepository.js:47-50`, `:117-121`).
- **Unassign menolak signer SIGNED:** `unassignFromGroupAtomic` memeriksa signer SIGNED sebelum menghapus (`PrismaGroupDocumentWorkflowRepository.js:164-174`).
- **Update signer menolak penghapusan signer SIGNED:** `replaceSignersAndStatusAtomic` memeriksa status SIGNED (`:220-225`) dan memblokir status FINALIZING/COMPLETED/ARCHIVED (`:476-483`).
- **Kepemilikan draft:** update posisi dan hapus draft memeriksa `signerId` dan status DRAFT (`GroupDocumentSignatureDraftUseCases.js:62-107`).
- **Upload multipart tervalidasi:** pipeline memeriksa MIME PDF, magic bytes, PDF terenkripsi, PDF image-only, dan ukuran; hash dihitung server (`FileUploadPipeline.js:54-119`).
- **Path upload langsung dibatasi:** `filePath` harus diawali `documents/{userId}/` (`GroupDocumentLifecycleUseCases.js:61-63`).
- **Rate limit upload multipart:** 20 upload/jam/user (`rateLimitMiddleware.js:115-124`; `groupRoutes.js:143`).
- **CSRF global:** seluruh route tulis terkena `csrfValidation` (`app.js:175`), meskipun binding user masih bermasalah (Audit-Authentication M-01).
- **Storage privat dan signed URL berumur pendek:** bucket B2 privat; URL file memakai TTL 60 detik pada jalur dokumen yang memakai signed URL.
- **Query parameterisasi:** raw SQL memakai tagged template Prisma (`$queryRaw`/`$executeRaw`) dengan parameter, bukan string interpolation.
- **Soft delete pada daftar/detail:** daftar dan detail memakai `findFirst`/`findMany` yang difilter extension, sehingga dokumen terhapus tidak tampil di UI.

---

## 8. Hasil Pengujian

### 8.1 Unit Test Terarah

Perintah:

```bash
npx jest --coverage=false --runInBand --forceExit \
  --json --outputFile="$TEMP/groupdoc-jest.json" \
  __test__/unit/application/group-documents \
  __test__/unit/domain/GroupDocumentPolicy.test.js
```

Hasil:

```text
Test Suites: 5 failed, 8 passed, 13 total
Tests:       11 failed, 161 passed, 172 total
Snapshots:   0 total
```

Rincian per suite:

| Suite | Test | Lulus | Gagal | Penyebab utama |
|---|---:|---:|---:|---|
| `GroupDocumentUseCases.test.js` | 9 | 7 | 2 | Mock mengharapkan delegasi dengan signature argumen lama; facade sekarang mengirim argumen tambahan |
| `controller/groupDocumentController.test.js` | 21 | 17 | 4 | Tiga test confirm belum mengirim `hash`; satu test finalize mengharapkan respons lama, bukan `202 Accepted` |
| `PrismaGroupSignatureRepository.test.js` | 20 | 17 | 3 | Fixture memakai `documentId` non-UUID; repository sekarang memanggil `assertUuid` |
| `GroupDocumentSignatureSigningUseCases.test.js` | 5 | 4 | 1 | Ekspektasi `consentText` dan payload belum diperbarui |
| `GroupDocumentSignatureUseCases.test.js` | 5 | 4 | 1 | Mock mengharapkan delegasi dengan signature argumen lama |
| `PrismaGroupDocumentWorkflowRepository.test.js` | 21 | 21 | 0 | - |
| `PrismaGroupDocumentSignerRepository.test.js` | 23 | 23 | 0 | - |
| `GroupDocumentLifecycleUseCases.test.js` | 14 | 14 | 0 | - |
| `GroupDocumentFinalizationUseCases.test.js` | 6 | 6 | 0 | - |
| `GroupDocumentSignatureRejectionUseCases.test.js` | 7 | 7 | 0 | - |
| `GroupDocumentPolicy.test.js` | 24 | 24 | 0 | - |
| `GroupDocumentSignerUseCases.test.js` | 7 | 7 | 0 | - |
| `GroupDocumentSignatureDraftUseCases.test.js` | 10 | 10 | 0 | - |

### 8.2 Interpretasi

- Kegagalan di atas berasal dari **stale mock/contract drift**, bukan bukti langsung adanya regresi runtime:
  - controller sekarang mewajibkan `hash` SHA-256;
  - finalisasi sekarang mengembalikan `202 Accepted` untuk mode job;
  - repository sekarang memvalidasi UUID sebelum query;
  - teks consent berubah;
  - facade meneruskan argumen tambahan.
- Meskipun demikian, suite yang merah adalah risiko rilis: CI tidak dapat dijadikan gate, dan regresi keamanan baru dapat lolos tanpa terdeteksi.
- Test yang lulus juga tidak membuktikan tidak ada K-01, K-02, H-01, H-02, H-03, H-04, atau H-05. Tidak ada test untuk:
  - uploader yang sudah dikeluarkan;
  - viewer pada upload/assign/sign;
  - pemindahan dokumen yang sudah memiliki signature;
  - akses/mutasi setelah soft delete;
  - perhitungan hash server-side pada confirm direct upload;
  - durability penolakan admin;
  - audit signing/lifecycle;
  - pencabutan socket dan spoofing `document_finalized`;
  - restore saat kapasitas penuh/konflik;
  - substitusi gambar tanda tangan.

### 8.3 Celah Test

- `GroupDocumentPolicy.test.js` menguji uploader, admin, dan non-anggota, tetapi tidak menguji `viewer` dan tidak menguji uploader yang sudah dikeluarkan.
- `GroupDocumentLifecycleUseCases.test.js` menguji assign dokumen DRAFT, tetapi tidak menguji dokumen yang sudah memiliki `groupId` atau signature lama.
- Tidak ada test `findUnique` vs soft delete untuk Group Document.
- Tidak ada test integrasi presigned/confirm dengan B2 mock yang memverifikasi hash server-side.
- Tidak ada test konkurensi `saveDraft`, finalize job ganda, atau restore bersamaan.
- Tidak ada test audit untuk aksi apa pun di Group Document.
- `collectCoverageFrom` di `package.json:88-93` hanya mencakup `src/application/**`, `src/domain/**`, dan `src/controllers/**`; `src/repository/**` dan `src/infrastructure/**` tidak diukur, padahal banyak logika kunci ada di sana.

---

## 9. Audit Dependensi

Perintah:

```bash
npm audit --omit=dev
```

Ringkasan snapshot:

```text
vulnerabilities: critical 6, high 12, moderate 1, low 0, info 0, total 19
```

Temuan ini **sama dengan H-07 pada `Audit-Authentication.md`** dan tidak diberi ID baru di dokumen ini. Tabel berikut memetakan seluruh paket pada snapshot agar relevansi dengan Group Document terlihat.

| Severity | Paket | Jalur | Perbaikan tersedia |
|---|---|---|---|
| Kritis | `@signpdf/placeholder-pdfkit010` | transitive | Tidak ada |
| Kritis | `@signpdf/placeholder-plain` | direct | Tidak ada |
| Kritis | `crypto-js` | transitive | Tidak ada |
| Kritis | `pdfkit` | transitive | Tidak ada |
| Kritis | `proxy-addr` | transitive | Ya |
| Kritis | `tar` | transitive | Ya |
| Tinggi | `@mapbox/node-pre-gyp` | transitive | Ya |
| Tinggi | `@prisma/config` | transitive | Major upgrade |
| Tinggi | `@signpdf/signer-p12` | direct | Tidak ada |
| Tinggi | `body-parser` | transitive | Ya |
| Tinggi | `canvas` | transitive | Ya |
| Tinggi | `deepmerge-ts` | transitive | Major upgrade |
| Tinggi | `follow-redirects` | transitive | Ya |
| Tinggi | `multer` | direct | Ya |
| Tinggi | `node-forge` | direct | Tidak ada |
| Tinggi | `pdfjs-dist` | direct | Ya |
| Tinggi | `prisma` | direct | Major upgrade |
| Tinggi | `sharp` | direct | Major upgrade |
| Sedang | `ip-address` | transitive | Ya |

Dampak untuk Group Document:

- `@signpdf/*`, `pdfkit`, `pdfjs-dist`, dan `sharp` berada di jalur pemrosesan PDF/gambar; kerentanan di paket ini dapat memengaruhi finalisasi dokumen grup dan validasi PDF.
- `multer` berada di jalur upload multipart; `node-forge` dan `crypto-js` terkait kriptografi/sertifikat.
- `prisma`/`@prisma/config` memengaruhi layer database dan migrasi.
- `tar`, `proxy-addr`, `body-parser`, `follow-redirects`, dan `ip-address` adalah dependensi transitif yang tetap perlu dipantau.

Rekomendasi:

- Upgrade paket yang memiliki fix, terutama `multer`, `pdfjs-dist`, `proxy-addr`, `tar`, dan `body-parser`.
- Isolasi `@signpdf`, `pdfkit`, `pdfjs-dist`, dan `sharp` di worker dengan resource limit, sandbox, dan timeout.
- Jalankan `npm audit` di CI dan review manual untuk paket tanpa fix.
- Jangan mengekspos error parser PDF ke client.

---

## 10. Rencana Remediasi

### P0 - Hari Ini

1. **K-01:** Wajibkan keanggotaan saat ini untuk uploader pada semua operasi mutasi. Cabut/transfer hak uploader saat `removeMember`.
2. **K-02:** Larang assign untuk dokumen yang sudah memiliki `groupId`, atau bersihkan signer/signature dan buat versi baru dalam transaksi. Validasi konteks signature saat finalisasi.
3. **H-02:** Tambahkan filter `deletedAt: null` pada semua query baca/mutasi normal; jangan gunakan `findUnique` tanpa filter.
4. **H-03:** Hitung ulang hash server-side, validasi isi file pada confirm, dan batasi presigned dengan ukuran/content type.

### P1 - 1-3 Hari

5. **H-01:** Tegakkan role `viewer` read-only pada upload, assign, sign, dan update signer.
6. **H-04:** Simpan penolakan di level dokumen, kunci update signers/finalize selama penolakan, dan sediakan alur clear rejection dengan audit.
7. **H-05:** Inject `auditService` ke seluruh use case Group Document dan catat semua mutasi serta signing.
8. **M-01:** Buat DTO ketat; sembunyikan PII signature dan metadata storage dari anggota biasa.
9. **M-07:** Recheck keanggotaan di dalam transaksi signing; batalkan signer PENDING saat anggota keluar.

### P2 - 1-2 Minggu

10. **M-02:** Jadikan `COMPLETED` immutable, tambahkan legal hold, dan kecualikan dokumen final dari cron hard delete.
11. **M-03:** Tangani dokumen/signer/signature saat grup dihapus; larang delete grup dengan dokumen aktif tanpa konfirmasi.
12. **M-04:** Restore transaksional dengan cek kapasitas/judul/hash dan audit.
13. **M-05:** Satu job finalisasi aktif per dokumen; kembalikan job yang sudah ada.
14. **M-06:** Rate limit semua endpoint mutasi, kuota byte, dan perbaiki `sortBy=status`.
15. **M-08:** Paksa socket keluar saat anggota dikeluarkan; validasi membership pada event; jangan percaya `document_finalized` dari client.
16. **M-09:** Simpan gambar tanda tangan sebagai asset immutable dengan hash; tolak URL eksternal.
17. **L-01 s.d. L-05:** Validasi UUID signer, batasi alasan penolakan, `Cache-Control: no-store`, DTO restore, dan unique constraint draft.
18. **Dependensi:** Upgrade paket yang dapat di-fix; isolasi parser PDF/gambar di worker dengan resource limit.
19. **Test/CI:** Perbaiki 11 test yang stale; tambahkan regression test untuk K-01, K-02, H-01 s.d. H-05, M-05, M-07, dan M-09.

---

## 11. Checklist Verifikasi Perbaikan

| ID | Item verifikasi | Status |
|---|---|---|
| K-01 | Mantan uploader mendapat 403 pada finalize/delete/update signers/restore/unassign; admin grup tetap dapat | [ ] |
| K-02 | Dokumen dengan signature tidak dapat dipindah grup; jika dipindah, signature dan signer lama bersih dan wajib consent baru | [ ] |
| H-01 | Viewer mendapat 403 pada upload/assign/sign; role matrix ditegakkan dan diuji | [ ] |
| H-02 | Dokumen soft-deleted menghasilkan 404 pada sign/reject/draft/assign/unassign/delete/update signers; restore tetap berfungsi | [ ] |
| H-03 | Hash dihitung ulang server-side; file non-PDF/terenkripsi/image-only ditolak; presigned dibatasi ukuran dan tipe | [ ] |
| H-04 | Penolakan admin tersimpan durable; update signers/finalize terkunci; clear rejection memerlukan admin dan audit | [ ] |
| H-05 | Upload/assign/update signer/sign/reject/finalize/delete/restore tercatat di audit dengan actor dan metadata | [ ] |
| M-01 | Detail/list tidak mengekspos IP/UA/access code/consent/public key/storage key kepada anggota biasa | [ ] |
| M-02 | Dokumen COMPLETED/ARCHIVED tidak dapat dihapus; cron mengecualikan legal hold | [ ] |
| M-03 | Penghapusan grup membatalkan signer PENDING dan menangani dokumen/signature | [ ] |
| M-04 | Restore transaksional, memeriksa kapasitas/judul/hash, dan tercatat di audit | [ ] |
| M-05 | Hanya satu job finalisasi aktif per dokumen; request paralel mengembalikan job yang sama | [ ] |
| M-06 | Semua endpoint mutasi memiliki rate limit; kuota byte ditegakkan; `sortBy=status` tidak memuat seluruh tabel | [ ] |
| M-07 | Signing memeriksa keanggotaan saat ini; anggota yang keluar tidak dapat menandatangani | [ ] |
| M-08 | Socket anggota yang keluar dipaksa leave; event finalisasi hanya dari server/anggota sah | [ ] |
| M-09 | Gambar tanda tangan immutable dan ter-hash; URL eksternal ditolak; finalisasi gagal jika gambar hilang/berubah | [ ] |
| L-01 | Elemen `signerUserIds` invalid menghasilkan 400, bukan 500 | [ ] |
| L-02 | Alasan penolakan dibatasi panjang dan dibersihkan | [ ] |
| L-03 | Response detail/list memiliki `Cache-Control: no-store` | [ ] |
| L-04 | Restore mengembalikan DTO yang aman, bukan row mentah | [ ] |
| L-05 | `saveDraft` konkuren tidak membuat baris duplikat | [ ] |

---

## 12. Batasan Audit

- Ini **bukan penetration test**. Temuan berbasis review statis, unit test yang ada, dan `npm audit`; race condition, soft delete, reassignment, direct upload, dan socket perlu direproduksi di staging.
- Tidak memeriksa data database nyata, konfigurasi bucket B2/lifecycle, Cloudflare, pipeline CI/CD, atau frontend.
- Package Document dan Package Signature tidak diaudit menyeluruh; temuan yang menyentuhnya di sini hanya yang memakai endpoint/guard/repository/pipeline bersama.
- Signing worker, PDF generation, verifikasi sertifikat, dan sandbox parser tidak dianalisis mendalam.
- Unit test yang gagal tidak diperbaiki dalam audit ini; kegagalan dianalisis sebagai contract drift.
- Nomor baris dapat bergeser setelah perubahan kode.
- Prioritas dapat berubah setelah mempertimbangkan konteks bisnis, retensi legal, dan paparan deployment sebenarnya.
- Tidak ada uji beban atau uji konkurensi nyata terhadap PostgreSQL/B2/Redis.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/groupRoutes.js` | Definisi endpoint Group Document, middleware, rate limit, dan urutan route |
| `src/routes/groupSignatureRoutes.js` | Endpoint draft, sign, reject, dan finalize signature grup |
| `src/controllers/groupDocumentController.js` | Validasi request, parsing signer/hash, response |
| `src/controllers/groupController.js` | Daftar dokumen grup dan detail grup |
| `src/controllers/groupSignatureController.js` | Validasi request signing/rejection |
| `src/application/group-documents/GroupDocumentUseCases.js` | Facade dan context helper |
| `src/application/group-documents/GroupDocumentLifecycleUseCases.js` | Presigned, confirm, upload, assign, unassign, delete, restore, detail, trash |
| `src/application/group-documents/GroupDocumentSignerUseCases.js` | Update daftar signer |
| `src/application/group-documents/GroupDocumentFinalizationUseCases.js` | Gating finalisasi dan enqueue job |
| `src/application/group-documents/GroupDocumentSignatureUseCases.js` | Facade signature grup dan wiring audit |
| `src/application/group-documents/GroupDocumentSignatureSigningUseCases.js` | Signing, consent, audit, notifikasi |
| `src/application/group-documents/GroupDocumentSignatureRejectionUseCases.js` | Penolakan signer/admin |
| `src/application/group-documents/GroupDocumentSignatureDraftUseCases.js` | Draft, update posisi, hapus draft |
| `src/domain/GroupDocumentPolicy.js` | Aturan keanggotaan, uploader/admin, status lifecycle |
| `src/domain/SignatureValidator.js` | Validasi format gambar tanda tangan |
| `src/repository/prisma/PrismaGroupRepository.js` | Query grup, daftar dokumen, signature images |
| `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js` | Create/assign/replace/finalize atomik, lock, kapasitas/judul/hash |
| `src/repository/prisma/PrismaGroupDocumentSignerRepository.js` | Signer, rejection, cleanup PENDING |
| `src/repository/prisma/PrismaGroupSignatureRepository.js` | Signing transaction, draft, signature reads |
| `src/repository/prisma/PrismaDocumentRepository.js` | findById, findByIdSimple, delete, restore, findDeleted |
| `src/repository/prisma/PrismaSigningJobRepository.js` | Group finalize job, transisi FINALIZING |
| `src/repository/backblaze/BackblazeFileStorage.js` | Presigned PUT, HeadObject, signed URL |
| `src/infrastructure/upload/FileUploadPipeline.js` | Validasi MIME, magic bytes, PDF, hash server-side |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Prisma extension soft delete |
| `src/infrastructure/pdf/PdfManipulationService.js` | Fetch dan embed gambar signature |
| `src/infrastructure/realtime/RealtimeEmitter.js` | Emit event ke room grup |
| `src/application/group-management/GroupMemberUseCases.js` | Remove member dan cleanup signer PENDING |
| `src/application/group-management/GroupAdminUseCases.js` | Delete group |
| `src/application/group-management/GroupQueryUseCases.js` | Detail grup dan daftar dokumen |
| `src/socket/socketHandler.js` | Auth socket, join room, event grup, finalize |
| `src/middleware/uploadMiddleware.js` | Multer, filter MIME, magic bytes single file |
| `src/middleware/rateLimitMiddleware.js` | Rate limit upload dokumen |
| `src/middleware/securityMiddleware.js` | Security header, CSP, HSTS |
| `src/utils/urlValidator.js` | Allowlist outbound dan SSRF guard |
| `src/utils/validationUtils.js` | UUID, pagination, group ID |
| `src/cron/cleanupDeletedRecords.js` | Retensi dan hard delete dokumen |
| `src/workers/signingOutcomeHandlers.js` | Outcome finalisasi grup dan audit |
| `src/container.js` | Wiring dependency |
| `src/app.js` | Urutan middleware global/CSRF |
| `prisma/schema.prisma` | Model, relasi, constraint, index, onDelete |
| `src/config/constants.js` | Limit ukuran dan kuota |
| `src/config/documentConstants.js` | Status, role, audit action, TTL cache |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method dan path | Middleware | Guard/otorisasi aktual | Risiko terkait |
|---|---|---|---|
| `GET /api/groups/:groupId/documents` | auth | anggota grup | M-01, L-03 |
| `GET /api/groups/:groupId/documents/trash` | auth | anggota grup; non-admin hanya miliknya | M-01, M-02, L-03 |
| `POST /api/groups/:groupId/documents/trash/:documentId/restore` | auth | uploader/admin; uploader tidak harus masih anggota | K-01, M-04 |
| `POST /api/groups/:groupId/documents/upload` | auth, upload rate limit, multer | anggota grup; tidak ada role check | H-01, M-06 |
| `POST /api/groups/:groupId/documents/presigned-url` | auth | anggota grup; tidak ada role check | H-01, H-03, M-06 |
| `POST /api/groups/:groupId/documents/confirm` | auth | anggota grup; hash client | H-03, M-06 |
| `PUT /api/groups/:groupId/documents` | auth | pemilik dokumen + anggota grup tujuan; status DRAFT | K-02, M-06 |
| `DELETE /api/groups/:groupId/documents/:documentId` | auth | uploader/admin; tidak harus masih anggota | K-01, H-02 |
| `GET /api/groups/:groupId/documents/:documentId` | auth | anggota grup | M-01, L-03 |
| `DELETE /api/groups/:groupId/documents/:documentId/delete` | auth | uploader/admin; hanya blokir FINALIZING | K-01, H-02, M-02 |
| `PUT /api/groups/:groupId/documents/:documentId/signers` | auth | uploader/admin; DRAFT/PENDING | K-01, H-04 |
| `POST /api/groups/:groupId/documents/:documentId/finalize` | auth, idempotency | uploader/admin; tidak harus masih anggota | K-01, H-04, M-05 |
| `POST /api/group-signatures/draft/:documentId` | auth | signer PENDING | H-02, M-07, L-05 |
| `PATCH /api/group-signatures/:signatureId/position` | auth | pemilik draft | - |
| `DELETE /api/group-signatures/:signatureId` | auth | pemilik draft | - |
| `POST /api/group-signatures/:documentId/sign` | auth | signer PENDING; tidak cek membership | H-02, M-07, M-09 |
| `POST /api/group-signatures/:documentId/reject` | auth | signer PENDING atau admin | H-02, H-04 |
| `POST /api/group-signatures` | auth, idempotency | uploader/admin melalui service finalisasi | K-01, M-05 |
| `DELETE /api/groups/:groupId/members/:userIdToRemove` | auth | admin grup | K-01, M-08 |
| `DELETE /api/groups/:groupId` | auth | pemilik grup | M-03 |
| `GET /api/groups/:groupId` | auth | anggota grup | M-01 |
| Socket `join_group_room` | auth socket | anggota saat join; tidak dicek ulang | M-08 |
| Socket `document_finalized` | auth socket | tidak ada; client dapat memilih groupId | M-08 |
| Socket `join_room` | auth socket | tidak ada; client dapat memilih documentId | M-08 |

Catatan: seluruh route tulis juga terkena `csrfValidation` global di `app.js:175`, tetapi binding user pada CSRF memiliki masalah urutan middleware yang dibahas di `Audit-Authentication.md` M-01. Endpoint Group Document tidak memakai rate limiter kecuali upload multipart.
