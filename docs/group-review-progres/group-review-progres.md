# Review Progres Modul Group Backend DigiSign

Tanggal review: 2026-06-09

## Ringkasan

Review ini fokus pada modul `group` di backend DigiSign, terutama area:

- Keamanan API dan data
- Manajemen dan optimasi database
- Desain API yang konsisten
- Arsitektur dan pemisahan struktur kode
- Performa, caching, dan asynchronous processing
- Penanganan error dan logging terpusat

Secara umum modul group sudah cukup matang. Route utama sudah dilindungi authentication, authorization dokumen group sudah dipusatkan di domain policy, workflow dokumen penting sudah memakai transaksi database, finalisasi dokumen group sudah berjalan melalui queue, dan beberapa data read-heavy sudah memakai Redis cache.

Risiko yang masih perlu dibereskan terutama ada di hardening API kecil tapi penting: rate limiter upload dokumen group belum dipasang, pagination/filter belum konsisten divalidasi, invalidasi cache belum ikut seluruh mutation dokumen group, dan beberapa test group sudah tertinggal dari refactor terbaru.

## 1. Keamanan API dan Data

### Hal yang sudah baik

- Semua route `/api/groups` memakai `authMiddleware` lewat `router.use(authMiddleware)`.
- Middleware CSRF aktif secara global setelah body parser.
- Security header seperti CSP, `X-Frame-Options`, `X-Content-Type-Options`, dan HSTS sudah tersedia.
- Akses dokumen group sudah dipusatkan di `GroupDocumentPolicy`.
- Signature group tidak lagi percaya penuh ke client untuk `signatureId`; backend memakai draft existing atau generate sendiri.
- `signatureImageUrl` divalidasi melalui `validateSignatureImageUrl`.
- Finalisasi dokumen group wajib `Idempotency-Key`.

### Catatan risiko

- Upload dokumen personal sudah memakai `documentUploadRateLimiter`, tetapi upload dokumen group belum memakai limiter tersebut.
- Upload middleware memakai memory storage. Tanpa limiter di route group upload, endpoint ini lebih rentan abuse resource.
- Role invitation belum konsisten antara route dan controller. Route mengizinkan `signer`, controller hanya mengizinkan `member`, `admin_group`, dan `viewer`.
- `x-forwarded-for` dipakai untuk IP audit. Karena `trust proxy` aktif, ini cukup wajar, tetapi sebaiknya tetap pastikan deployment hanya menerima proxy tepercaya.

### Rekomendasi

1. Tambahkan `documentUploadRateLimiter` pada route:

   `POST /api/groups/:groupId/documents/upload`

2. Samakan whitelist role invitation di route dan controller.
3. Tambahkan test route/middleware untuk memastikan upload group terkena rate limit.

## 2. Manajemen dan Optimasi Database

### Hal yang sudah baik

- Schema Prisma sudah memiliki index penting pada `Document`, `DocumentVersion`, `SignatureGroup`, `GroupMember`, dan `GroupDocumentSigner`.
- `GroupMember` memiliki unique constraint `groupId + userId`.
- `GroupDocumentSigner` memiliki unique constraint `documentId + userId`.
- Workflow penting sudah atomic:
  - Create group document
  - Assign document to group
  - Unassign document from group
  - Replace signer list
  - Finalize group outcome
- Repository workflow memakai row lock pada group/document untuk mengurangi race condition.
- Signing flow memakai transaksi di `signWithTransaction`.

### Catatan risiko

- `getGroupDocuments` membaca `limit` dari query dengan `parseInt` langsung, lalu repository memakai `take: limit`.
- `getGroupMembers` memang clamp `take` di repository, tetapi response pagination masih memakai `limit` asli sehingga metadata bisa tidak akurat jika client mengirim limit sangat besar.
- Query `findById` group masih heavy karena include admin, members, documents, currentVersion, owner, signerRequests, dan signatureGroup. Sudah ada `take: 100`, tetapi endpoint ini tetap mahal untuk view yang tidak butuh semua data.

### Rekomendasi

1. Pakai helper `parsePagination` yang sudah tersedia di semua controller group list.
2. Whitelist `sortBy` dan `status` sebelum masuk repository.
3. Dorong frontend memakai endpoint ringan:
   - `GET /groups/:groupId/summary`
   - `GET /groups/:groupId/members`
   - `GET /groups/:groupId/documents`
4. Perlahan jadikan `GET /groups/:groupId` sebagai endpoint legacy/detail penuh, bukan default utama.

## 3. Desain API yang Konsisten

### Hal yang sudah baik

- Response sukses sudah terpusat melalui `sendSuccess`.
- Error sudah memakai custom error class dan global error handler.
- Endpoint summary, members, documents, trash, restore, upload, signers, dan finalize sudah cukup jelas.
- Finalisasi group pada endpoint utama mengembalikan `202 Accepted` ketika job masuk queue.

### Catatan risiko

- Ada legacy alias `POST /api/group-signatures` untuk finalisasi group, sementara endpoint utama ada di `/api/groups/:groupId/documents/:documentId/finalize`.
- Ada test lama yang masih menganggap handler dokumen group berada di `groupController`, padahal sekarang sudah dipisah ke `groupDocumentController`.
- Response helper menambahkan `success: true`; beberapa test lama masih mengharapkan hanya `status`.

### Rekomendasi

1. Dokumentasikan endpoint finalisasi utama sebagai canonical.
2. Tandai alias legacy sebagai deprecated di Swagger.
3. Update test controller agar mengikuti response helper terbaru dan pemisahan controller.

## 4. Arsitektur dan Pemisahan Struktur Kode

### Hal yang sudah baik

- Struktur sudah relatif bersih:
  - Route
  - Controller
  - Service/use case
  - Domain policy
  - Repository Prisma
  - Infrastructure helper
- `GroupDocumentUseCases` sudah menjadi facade yang memecah logic ke:
  - `GroupDocumentLifecycleUseCases`
  - `GroupDocumentSignerUseCases`
  - `GroupDocumentFinalizationUseCases`
- Authorization dokumen group sudah berada di `GroupDocumentPolicy`.
- Workflow repository mengisolasi transaksi Prisma yang kompleks.

### Catatan risiko

- `GroupService` masih memegang beberapa tanggung jawab sekaligus: group CRUD, invitation, member management, cache invalidation, socket emit, dan document list.
- Cache invalidation group masih berada di `GroupService`, sehingga mutation dokumen di `GroupDocumentUseCases` belum otomatis menghapus cache group.

### Rekomendasi

1. Buat helper/cache module khusus group, misalnya `GroupCacheKeys` atau `GroupCacheService`.
2. Pakai helper yang sama dari `GroupService` dan `GroupDocumentUseCases`.
3. Pertahankan `GroupDocumentPolicy` sebagai pusat authorization agar controller tetap tipis.

## 5. Performa, Caching, dan Asynchronous Processing

### Hal yang sudah baik

- Summary group, members page, dan list group per user sudah memakai Redis cache-aside.
- Redis cache fallback aman: jika Redis tidak tersedia, app tetap berjalan tanpa cache.
- Invalidasi cache memakai `SCAN`, bukan `KEYS`.
- Update posisi draft signature sudah memakai atomic conditional update, bukan pola scan Redis lama.
- Finalisasi dokumen group sudah queue-only melalui `signingJobService`.
- Notifikasi admin ketika dokumen siap finalisasi sudah parallel dengan `Promise.allSettled`.

### Catatan risiko

- Cache group belum terlihat di-invalidasi saat dokumen group berubah, misalnya upload, assign, unassign, delete, restore, atau finalize outcome.
- `getGroupDocuments` belum memakai cache, walaupun endpoint ini bisa read-heavy.
- Sorting `status` dilakukan client-side setelah fetch page, sehingga hasil sort status hanya benar untuk data di page tersebut, bukan seluruh dataset.

### Rekomendasi

1. Invalidate cache `group:{groupId}:*` dan `groups:user:*:list` pada mutation dokumen group.
2. Pertimbangkan cache untuk `getGroupDocuments` dengan TTL pendek dan key berdasarkan filter.
3. Jika sorting status penting secara global, buat kolom/order mapping di database atau sorting expression yang konsisten di query.

## 6. Penanganan Error dan Logging Terpusat

### Hal yang sudah baik

- `errorHandler` sudah memetakan:
  - JSON syntax error
  - Prisma known request error
  - Prisma validation error
  - Prisma initialization error
  - Multer error
  - BaseError
  - Internal server error
- Error log sudah structured JSON.
- Auth error umum seperti token hilang/expired di-suppress agar log production tidak berisik.

### Catatan risiko

- Beberapa service masih memakai `console.warn`, `console.info`, atau `console.error` langsung.
- Error upload custom dari `uploadMiddleware` dikirim langsung dari middleware, sehingga tidak selalu lewat global `errorHandler`.

### Rekomendasi

1. Arahkan logging service ke `src/utils/logger.js`.
2. Pertimbangkan agar upload middleware meneruskan error ke `next(err)` dan biarkan global error handler membentuk response.
3. Tambahkan request id/correlation id jika nanti masuk observability production.

## Hasil Verifikasi Test

Command yang dijalankan:

```bash
npm test -- --runInBand --coverage=false __test__/controllers/groupController.test.js __test__/controllers/groupSignatureController.test.js __test__/services/groupService.test.js __test__/services/groupDocumentService.test.js __test__/services/groupSignatureService.test.js __test__/services/idempotentFinalizationGuards.test.js
```

Hasil:

- Test suites: 2 passed, 4 failed, 6 total
- Tests: 85 passed, 151 failed, 236 total

Suite yang lulus:

- `__test__/services/groupDocumentService.test.js`
- `__test__/services/idempotentFinalizationGuards.test.js`

Penyebab utama kegagalan:

- Test controller lama belum mengikuti format response `sendSuccess` yang sekarang menambahkan `success: true`.
- Beberapa test masih menganggap handler dokumen group berada di `groupController`, padahal sudah dipindah ke `groupDocumentController`.
- Beberapa test `groupSignatureService` masih memanggil method verification yang sudah tidak ada di service saat ini.
- Ekspektasi pesan error lama belum disesuaikan dengan pesan error baru.

Update eksekusi critical 2026-06-09:

- `documentUploadRateLimiter` sudah dipasang pada `POST /api/groups/:groupId/documents/upload`.
- Whitelist role invitation sudah disamakan antara route, controller, dan Swagger: `member`, `admin_group`, `viewer`.
- `getGroupMembers`, `getGroupDocuments`, dan `getDeletedGroupDocuments` sudah memakai helper `parsePagination`.
- Filter `status` dan `sortBy` dokumen group sudah divalidasi/di-whitelist sebelum masuk service/repository.
- Verifikasi syntax dengan `node --check` untuk `groupRoutes.js`, `groupController.js`, dan `groupDocumentController.js` lulus.
- `__test__/controllers/groupController.test.js` masih gagal karena test suite lama belum mengikuti response helper/refactor controller dokumen group; ini sudah tercatat sebagai pekerjaan High.

Update kontrak limit upload 2026-06-09:

- Limit upload dokumen personal dan group sudah disamakan menjadi 10 MB di backend middleware, service pipeline, Swagger, dan validasi frontend terkait.
- Limit upload package document tetap 50 MB dan memakai middleware/pipeline terpisah agar tidak tertukar dengan flow personal/group.
- Alias lama `uploadDocument` tetap tersedia untuk kompatibilitas import lama, tetapi kontrak default dokumen tunggal sekarang mengikuti limit personal/group 10 MB.

Update eksekusi high 2026-06-09:

- Helper cache group bersama sudah dibuat di `src/services/groupCacheService.js`.
- Mutation dokumen group sekarang menghapus cache `group:{groupId}:*` dan `groups:user:*:list` setelah upload, assign, unassign, delete, restore, update signer, enqueue finalize, dan outcome worker `group_finalize`.
- Worker finalisasi group sekarang ikut invalidasi cache group setelah status dokumen final benar-benar tersimpan.
- Regression test baru memastikan upload group tetap memakai `documentUploadRateLimiter` sebelum handler upload.
- Swagger endpoint legacy `POST /api/group-signatures` sudah ditandai deprecated dan diarahkan ke endpoint canonical `POST /api/groups/{groupId}/documents/{documentId}/finalize`.
- Verifikasi `node --check` untuk file High lulus.
- Test relevan lulus: `groupDocumentService.test.js`, `signingOutcomeHandlers.test.js`, dan `groupRoutes.test.js`.

Update eksekusi medium 2026-06-09:

- `getGroupDocuments` sekarang memakai cache TTL pendek 45 detik dengan key berdasarkan `groupId`, pagination, search, status, sort, dan opsi include signature image.
- Cache list dokumen group memakai namespace `group:{groupId}:documents:*`, sehingga invalidasi High pada `group:{groupId}:*` otomatis membersihkan cache dokumen.
- Logging warning/info di `GroupService`, `GroupDocumentUseCases`, dan `groupSignatureService` sudah diarahkan ke `src/utils/logger.js`.
- Upload middleware sekarang meneruskan error ke `next(err)` dan global `errorHandler` membentuk response upload secara konsisten.
- Sorting `status` dokumen group sekarang dilakukan secara global di repository sebelum pagination, bukan hanya pada data di halaman aktif.
- Verifikasi `node --check` untuk file Medium lulus.
- Test relevan tetap lulus: `groupDocumentService.test.js`, `signingOutcomeHandlers.test.js`, dan `groupRoutes.test.js`.
- Endpoint ringan `GET /api/groups/:groupId/documents/:documentId` sudah ditambahkan untuk mengambil satu dokumen grup tanpa payload detail grup penuh.
- Frontend preview dokumen group sudah diarahkan ke `getGroupSummary` + `getGroupDocumentDetail`, bukan lagi `getGroupDetail` penuh.
- Test tambahan `GD-21` memastikan member bisa mengambil detail dokumen group dan non-member ditolak sebelum query dokumen.

Update eksekusi low 2026-06-10:

- Helper cache group lintas service/use case sudah tersedia di `src/services/groupCacheService.js`.
- Request/correlation id sudah dipasang lewat `requestIdMiddleware`; response mengirim header `X-Request-Id`.
- Error log dan response error global sekarang membawa `requestId` untuk memudahkan tracing.
- Swagger group/document/group-signature sudah diperbarui mengikuti role invitation, limit upload, endpoint detail dokumen group, dan deprecation endpoint legacy finalize.
- Manual test guide group document ditambah checklist hardening untuk request id, rate limit upload, limit ukuran upload, endpoint detail ringan, dan cache invalidation.

## Tabel Progres Pengerjaan

Status yang dipakai:

- `Belum dikerjakan`: belum ada perubahan kode untuk item tersebut.
- `Sebagian`: fondasi sudah ada, tetapi belum lengkap atau belum tersambung di semua alur.
- `Perlu validasi`: implementasi terlihat ada, tetapi butuh test manual/otomatis tambahan.
- `Selesai`: sudah terimplementasi dan sudah tervalidasi.

### Critical

| No | Pekerjaan | Status | Alasan Prioritas | Target Output | File Terkait |
|---:|---|---|---|---|---|
| 1 | Pasang `documentUploadRateLimiter` pada upload dokumen group | Perlu validasi | Endpoint upload group memakai memory storage dan belum punya limiter seperti upload personal | `POST /api/groups/:groupId/documents/upload` terlindungi rate limit per user/IP | `src/routes/groupRoutes.js`, `src/middleware/rateLimitMiddleware.js` |
| 2 | Pakai `parsePagination` dan clamp `limit/page` di endpoint list group | Perlu validasi | Query `limit` dari client bisa langsung masuk ke Prisma `take`, berisiko query berat | `getGroupMembers`, `getGroupDocuments`, dan trash memakai batas pagination terpusat | `src/controllers/groupController.js`, `src/controllers/groupDocumentController.js`, `src/utils/validationUtils.js` |
| 3 | Samakan whitelist role invitation antara route dan controller | Perlu validasi | Route mengizinkan `signer`, controller menolak; ini membuat kontrak API membingungkan | Role invitation hanya satu sumber kebenaran dan konsisten di route/controller/docs | `src/routes/groupRoutes.js`, `src/controllers/groupController.js`, `src/docs/swagger/group.swagger.js` |

### High

| No | Pekerjaan | Status | Alasan Prioritas | Target Output | File Terkait |
|---:|---|---|---|---|---|
| 1 | Invalidate cache group saat mutation dokumen group | Selesai | Cache group sudah ada, tetapi perubahan dokumen group belum terlihat menghapus cache summary/list | Upload, assign, unassign, delete, restore, update signer, enqueue finalize, dan finalize outcome menghapus cache terkait | `src/services/groupCacheService.js`, `src/services/groupService.js`, `src/application/group-documents/*`, `src/workers/signingOutcomeHandlers.js`, `src/lib/cache.js` |
| 2 | Update test group yang tertinggal refactor | Sebagian | Subset test group gagal karena ekspektasi lama terhadap response/helper dan pemisahan controller | Test controller/service group sesuai struktur terbaru dan kembali hijau | `__test__/controllers/groupController.test.js`, `__test__/controllers/groupSignatureController.test.js`, `__test__/services/groupSignatureService.test.js`, `__test__/services/groupDocumentService.test.js` |
| 3 | Tambahkan test untuk rate limit upload group | Selesai | Setelah limiter dipasang, perlu regression guard agar tidak lepas lagi | Test memastikan upload group memakai `documentUploadRateLimiter` sebelum handler upload | `__test__/routes/groupRoutes.test.js`, `src/routes/groupRoutes.js` |
| 4 | Pastikan finalisasi canonical hanya lewat endpoint group document | Selesai | Ada legacy alias `POST /api/group-signatures` yang masih aktif | Endpoint utama terdokumentasi jelas, alias legacy diberi status deprecated | `src/routes/groupRoutes.js`, `src/routes/groupSignatureRoutes.js`, `src/docs/swagger/groupSignature.swagger.js` |

### Medium

| No | Pekerjaan | Status | Alasan Prioritas | Target Output | File Terkait |
|---:|---|---|---|---|---|
| 1 | Pertimbangkan cache untuk list dokumen group | Selesai | Endpoint dokumen group berpotensi read-heavy dan payload cukup besar | Cache pendek berdasarkan `groupId`, page, limit, search, status, sort | `src/services/groupCacheService.js`, `src/services/groupService.js`, `src/repository/prisma/PrismaGroupRepository.js` |
| 2 | Pecah atau batasi penggunaan endpoint heavy `GET /groups/:id` | Selesai | Endpoint detail masih include members, documents, signerRequests, signatureGroup | Frontend diarahkan ke summary/members/documents/detail dokumen; detail penuh tetap tersedia hanya saat benar-benar perlu | `src/routes/groupRoutes.js`, `src/controllers/groupDocumentController.js`, `src/application/group-documents/*`, `src/repository/prisma/PrismaGroupRepository.js`, `WeSign_Frontend-version2/src/features/groups/*` |
| 3 | Pindahkan logging service dari `console.*` ke logger terpusat | Selesai | Log service belum seragam dengan structured logger global | Warning/info/error service group memakai `src/utils/logger.js` | `src/services/groupService.js`, `src/services/groupSignatureService.js`, `src/application/group-documents/*` |
| 4 | Rapikan error upload agar lewat global `errorHandler` | Selesai | Upload middleware mengembalikan response sendiri sehingga format error bisa berbeda | Multer/custom upload error diteruskan via `next(err)` dan diformat global | `src/middleware/uploadMiddleware.js`, `src/middleware/errorHandler.js` |
| 5 | Evaluasi sorting `status` agar benar secara global | Selesai | Sorting status sebelumnya dilakukan setelah fetch page, bukan seluruh dataset | Sorting status dilakukan sebelum pagination dengan urutan bisnis yang eksplisit | `src/services/groupService.js`, `src/repository/prisma/PrismaGroupRepository.js` |

### Low

| No | Pekerjaan | Status | Alasan Prioritas | Target Output | File Terkait |
|---:|---|---|---|---|---|
| 1 | Buat helper cache group lintas service/use case | Selesai | Saat ini cache key dan invalidasi masih melekat di `GroupService` | Helper reusable untuk key, TTL, dan invalidasi group | `src/services/groupCacheService.js`, `src/services/groupService.js`, `src/application/group-documents/*`, `src/workers/signingOutcomeHandlers.js` |
| 2 | Tambahkan request id/correlation id untuk observability | Selesai | Berguna untuk tracing production, tetapi bukan blocker fitur group | Setiap request/error log punya id pelacakan | `src/app.js`, `src/middleware/requestIdMiddleware.js`, `src/middleware/errorHandler.js` |
| 3 | Update dokumentasi Swagger setelah perubahan route/role | Selesai | Dokumentasi perlu mengikuti kontrak API final | Swagger sinkron dengan route, role, limit upload, endpoint detail dokumen, dan deprecation note | `src/docs/swagger/group.swagger.js`, `src/docs/swagger/document.swagger.js`, `src/docs/swagger/enums.swagger.js`, `src/docs/swagger/groupSignature.swagger.js` |
| 4 | Tambahkan catatan manual test khusus group hardening | Selesai | Membantu QA mengecek limiter, pagination, cache, dan finalisasi | Checklist manual test baru atau update dokumen manual test yang ada | `docs/group-document-manual-test-guide.md` |

## File Penting yang Direview

- `src/routes/groupRoutes.js`
- `src/routes/groupSignatureRoutes.js`
- `src/controllers/groupController.js`
- `src/controllers/groupDocumentController.js`
- `src/controllers/groupSignatureController.js`
- `src/services/groupService.js`
- `src/services/groupSignatureService.js`
- `src/application/group-documents/GroupDocumentUseCases.js`
- `src/application/group-documents/GroupDocumentLifecycleUseCases.js`
- `src/application/group-documents/GroupDocumentSignerUseCases.js`
- `src/application/group-documents/GroupDocumentFinalizationUseCases.js`
- `src/domain/GroupDocumentPolicy.js`
- `src/repository/prisma/PrismaGroupRepository.js`
- `src/repository/prisma/PrismaGroupMemberRepository.js`
- `src/repository/prisma/PrismaGroupDocumentSignerRepository.js`
- `src/repository/prisma/PrismaGroupDocumentWorkflowRepository.js`
- `src/repository/prisma/PrismaGroupSignatureRepository.js`
- `src/middleware/errorHandler.js`
- `src/middleware/rateLimitMiddleware.js`
- `src/middleware/securityMiddleware.js`
- `src/lib/cache.js`
- `prisma/schema.prisma`
