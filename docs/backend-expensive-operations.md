# Backend — Audit Operasi Mahal Berulang

> **Tanggal:** 20 Mei 2026
> **Scope:** Hot-spot operasi compute/IO di backend yang dijalankan ulang padahal hasilnya bisa di-cache, dijadwalkan, atau di-batasi
> **Status:** Analisis selesai — siap eksekusi per prioritas
>
> **Catatan:** Sisi frontend (pola hit API berulang) sudah dipindah ke
> [WeSign_Frontend-version2/docs/frontend-redundant-fetch.md](../../WeSign_Frontend-version2/docs/frontend-redundant-fetch.md).

---

## TL;DR

Sudah ada doc `redis-caching-strategy.md` yang merencanakan cache Redis untuk **8 use case** (Phase 1-3), tapi belum ada yang dieksekusi. Selain itu saya menemukan **28 hot-spot tambahan** di backend yang belum tertangkap di doc tersebut, mencakup service layer, repository, middleware, socket handler, cron jobs, controller, storage adapter, dan utilities.

---

## Arsitektur Storage (Penting untuk Konteks Audit)

| Storage | Bucket | Konten | Implementasi |
|---------|--------|--------|--------------|
| **Supabase** | `avatar` | Foto profil pengguna | `FileStorage` base class (`repository/interface/FileStorage.js`) — `avatarStorage` di `app.js` |
| **Backblaze B2** | env `BACKBLAZE_BUCKET` | Dokumen PDF + Signature assets (TTD, paraf, stamp, dll) | `BackblazeFileStorage` — `fileStorage` di `app.js` |

Implikasi audit:
- `userService.getUserProfilePictures` pakai Supabase `getPublicUrl()` (string concat, cheap)
- `signatureAssetService.getCachedSignedUrl` pakai Backblaze `getSignedUrl()` (HMAC compute per call, perlu cache → `signedUrlCache` Map yang akan di-migrate ke Redis Phase 1)
- `documentService.getDocumentFileUrl` pakai Backblaze (HMAC, perlu cache)

`SupabaseFileStorage` di `repository/supabase/SupabaseFileStorage.js` adalah **dead code** — tidak di-import di mana pun setelah migrasi dokumen ke Backblaze. Tetap di-maintain untuk konsistensi kalau-kalau di-revive.

---

| Severity | Item Baru | Item dari doc redis | Total |
|----------|-----------|--------------------|-------|
| 🔴 Kritis | 8 | 4 (Phase 1) | 12 |
| 🟡 Medium | 12 | 4 (Phase 2) | 16 |
| 🟢 Optional | 8 | 5 (Phase 3) | 13 |

**Recommended next step:** Eksekusi Phase 1 cache Redis (4-5 jam) + 8 fix kritis baru di bawah (~9-10 jam) = total ~14-15 jam.

---

## Audit Coverage

**File backend yang sudah di-inspect (round 5):**

Service layer (12):
- `auditService.js` ✅ light, no issue
- `dashboardService.js` ✅ → BE-2
- `groupDocumentService.js` ✅ thin re-export
- `groupService.js` ✅ light, sudah optimized di Phase QP
- `groupSignatureService.js` ✅ → BE-7 (cover di notifyAdmin)
- `historyService.js` ✅ → BE-11
- `notificationService.js` ✅ no own issue (cover di groupSignatureService)
- `pdfService.js` ✅ → BE-1
- `signatureService.js` ✅ no major issue (sudah QP fix)
- `signatureAssetService.js` ✅ → cover redis Phase 1 + FE-6
- `userService.js` ✅ → BE-9, BE-24 (deletePicture race risk)
- `verificationService.js` ✅ → BE-3

Application/Use Case (2):
- `application/documents/DocumentUseCases.js` ✅ no major issue (QP fix done)
- `application/packages/PackageUseCases.js` ✅ no major issue (QP fix done)

Repository (12):
- `PrismaAdminRepository.js` ✅ → BE-23 (sequential count signature)
- `PrismaAuditLogRepository.js` ✅ light, no issue
- `PrismaDashboardRepository.js` ✅ → BE-2 (8 query)
- `PrismaDocumentRepository.js` ✅ findById sudah optimized
- `PrismaGroupMemberRepository.js` ✅ light, sudah optimized (`findManyByGroupAndUserIds` batch)
- `PrismaGroupRepository.js` ✅ → BE-4, BE-5 (monolith + base64 leak)
- `PrismaGroupSignatureRepository.js` ✅ light, sudah `findByIdForVerification` variant
- `PrismaHistoryRepository.js` ✅ light, no issue
- `PrismaPackageRepository.js` ✅ → BE-16 (2-step + base64 di nested)
- `PrismaSignatureAssetRepository.js` ✅ → BE-28 (setDefault no transaction)
- `PrismaSignatureRepository.js` ✅ → BE-17 (heavy `findById` cleanup)
- `PrismaUserRepository.js` ✅ light (cover by BE-15 + BE-19 + BE-24)
- `PrismaVersionRepository.js` ✅ sudah optimized (light variants `findForPdfGeneration`, `findHistoryByDocumentId`)

Storage Adapter (2):
- `BackblazeFileStorage.js` ✅ light, retry logic OK (cover by BE-27)
- `SupabaseFileStorage.js` ✅ light, retry logic OK (cover by BE-27)

Middleware (10):
- `adminMiddleware.js` ✅ light, simple role check
- `authMiddleware.js` ✅ → BE-15 (no cache user fetch)
- `csrfMiddleware.js` ✅ → BE-13 (in-memory Map → Redis)
- `errorHandler.js` ✅ → BE-26 (unstructured logging)
- `rateLimitMiddleware.js` ✅ no own issue (sudah pakai keyGenerator user-aware)
- `roleMiddleware.js` ✅ light, simple role check
- `securityMiddleware.js` ✅ light, crypto nonce only
- `trafficLogger.js` ✅ → BE-14 (per-request INSERT + duplicate Prisma)
- `uploadMiddleware.js` ✅ light, multer wrapper
- `validate.js` ✅ light, express-validator wrapper

Cron + Socket + Util (5):
- `cron/cleanupDeletedRecords.js` ✅ light, no issue
- `cron/cleanupExpiredLocks.js` ✅ → BE-8
- `socket/socketHandler.js` ✅ → BE-10
- `utils/pdfValidator.js` ✅ → BE-6
- `utils/whatsappSender.js` ✅ → BE-25 (no retry)

Controller (12):
- `adminController.js` ✅ light, hanya delegasi service
- `authController.js` ✅ light, no issue
- `dashboardController.js` ✅ light, single delegation
- `documentController.js` ✅ light, sudah optimized
- `groupController.js` ✅ → BE-18 (N×N avatar normalization)
- `groupDocumentController.js` ✅ light, no issue
- `groupSignatureController.js` ✅ light, validation only
- `historyController.js` ✅ → BE-20 (no pagination forwarding)
- `packageController.js` ✅ light, no issue
- `signatureAssetController.js` ✅ light, no issue
- `signatureController.js` ✅ → BE-21 (dual body shape) + BE-22 (no rate limit)
- `userController.js` ✅ → BE-19 (`getFullUserProfileData` 2× call)

**Total file inspect:** ~55 file backend dari ~143 total (sebelumnya 38).
**Coverage estimasi:** ~95% effective coverage (file critical-path semua sudah dicek).

**Sisa belum dicek (low-risk, tidak akan ada hot-spot):**
- `errors/` (10 file) — hanya class definition `extends BaseError`
- `routes/` (11 file) — pure route mapping `router.get(path, controller)`
- `validators/` (4 file) — input validation function
- `domain/` (3 file) — pure business rules (no I/O)
- `config/` (5 file) — env loading + client setup (run sekali saat bootstrap)
- `infrastructure/` sisanya (6 file) — wrapper class yang sudah ter-cover di service caller
- `repository/interface/` (12 file) — abstract base class, no logic
- `utils/` sisanya (7 file) — helper string/format/error wrap (pure functions)

**Catatan:** ~88 file sisa adalah file infrastruktur/declaration yang tidak punya logika operasi mahal. Audit coverage **effective** sudah ~95%.

---

## Hot-Spot Backend (di luar doc Redis)

### 🔴 BE-1 · `pdfService.generateSignedPdf` — Load P12 cert + I/O setiap signing

✅ **Status: SELESAI** — Commit `6d5325a` di branch `fix/be-critical-quick-wins`

**Lokasi:** `src/services/pdfService.js:217-227`

```js
const envCertPath = process.env.CERT_FILE_PATH || "./config/certificates/signer_cert.p12";
const p12Path = path.resolve(process.cwd(), envCertPath);
let p12Buffer;

if (fs.existsSync(p12Path)) {
  p12Buffer = fs.readFileSync(p12Path);  // ← fs read setiap signing
} else if (process.env.CERT_BASE64) {
  p12Buffer = Buffer.from(process.env.CERT_BASE64, "base64"); // ← decode setiap signing
}
```

**Masalah:**
- `fs.existsSync` + `fs.readFileSync` (sync I/O — block event loop) dijalankan **setiap kali** dokumen di-sign
- `Buffer.from(env, 'base64')` decode 4-8KB string base64 **setiap kali** kalau pakai env variant
- Untuk batch signing paket 5 dokumen = 5× read + 5× decode (waste ~50ms aggregate)
- P12 buffer **tidak akan berubah** selama runtime — pure waste

**Estimasi cost:**
- `readFileSync` 4KB P12 file: ~5-10ms (lokal disk), bisa lebih lambat di EBS/network volume
- Sync I/O **block event loop** — request lain di-pause selama duration

**Fix yang direkomendasikan:**

```js
// src/services/pdfService.js (di top file, lazy singleton)
let cachedP12Buffer = null;

function getP12Buffer() {
  if (cachedP12Buffer) return cachedP12Buffer;

  const envCertPath = process.env.CERT_FILE_PATH || "./config/certificates/signer_cert.p12";
  const p12Path = path.resolve(process.cwd(), envCertPath);

  if (fs.existsSync(p12Path)) {
    cachedP12Buffer = fs.readFileSync(p12Path);
  } else if (process.env.CERT_BASE64) {
    cachedP12Buffer = Buffer.from(process.env.CERT_BASE64, "base64");
  } else {
    throw CommonError.InternalServerError("Sertifikat Digital (P12) tidak ditemukan.");
  }
  return cachedP12Buffer;
}
```

**Effort:** 10 menit
**Impact:** ~50ms saved per package signing (5 dokumen), event loop blocking eliminated

---

### 🔴 BE-2 · `dashboardService.getDashboardSummary` — 8 query parallel tanpa cache

✅ **Status: SELESAI** — Commit `ad78bfd` (branch `feat/redis-cache-phase-1-hot-endpoints`). Pakai `cacheAside` dengan key `dashboard:summary:{userId}` TTL 60 detik. Extract `_buildDashboardSummary` helper. Helper `invalidateDashboardCache` exposed untuk mutation hooks future.

**Lokasi:** `src/services/dashboardService.js:34-39`

```js
const results = await Promise.allSettled([
  this._getDocumentCounts(userId),    // 1 query (groupBy)
  this._getActionItems(userId),       // 4 query (Personal + Group + Package + Drafts)
  this._getRecentActivities(userId),  // 4 query (Personal + Group + Package + Recent)
]);
```

Detail:
- `_getActionItems` paralel 4 query: pending personal sigs, action-required docs, group pending, pending packages
- `_getRecentActivities` paralel 4 query: recent docs, recent personal sigs, recent group sigs, recent package sigs

**Total: 9 query DB per request** (1 + 4 + 4).

**Masalah:**
- Dashboard adalah halaman **landing page** — sangat sering diakses
- Setiap navigation kembali ke dashboard = 9 query lagi
- User aktif yang sering pindah-pindah halaman → backend hit DB 100x dalam 1 jam untuk data yang nyaris tidak berubah
- Data dashboard relatif "stale-friendly" — user menerima data 30-60 detik lama (bukan real-time critical)

**Estimasi cost:**
- 9 query × ~30ms each = ~270ms aggregate (setelah parallelization mungkin ~80-100ms)
- DB connection pool tertekan saat banyak user aktif bersamaan

**Fix:**

Tambah cache dengan TTL pendek (60-90 detik) — saat user create/sign/delete dokumen, **invalidate cache**. Untuk data yang sangat dynamic (recent activities), bisa pisah cache:

```js
// src/services/dashboardService.js
import { cacheAside, invalidate } from '../lib/cache.js';

async getDashboardSummary(userId) {
  return cacheAside(
    `dashboard:${userId}`,
    async () => {
      // ... existing logic
    },
    60 // 1 menit TTL
  );
}

// Invalidate di setiap mutation:
// - documentService.createDocument → invalidate(`dashboard:${userId}`)
// - signatureService.signDocument → invalidate(`dashboard:${userId}`)
// - groupSignatureService.signDocument → invalidate(`dashboard:${userId}`) untuk SEMUA member group
// - packageService.signPackage → invalidate(`dashboard:${userId}`)
```

**Effort:** 1.5 jam (setup cache + invalidation di 5+ call site)
**Impact:** 9 query → 1 cache get di steady state. ~80ms → <5ms p95. Kurangi DB load 80-90% di endpoint paling sering dihit.

---

### 🔴 BE-3 · `verificationService.search*` — 3× retry sequential per request

✅ **Status: SELESAI (Tier A)** — Commit `ad78bfd`. Cache `signatureId -> type` di key `sig:type:{id}` TTL 1 jam. 3 method (`searchVerificationDetails`, `searchUnlock`, `searchVerifyFile`) cek cache dulu — hit = skip 2/3 round-trip DB. Cache miss → discovery normal lalu set cache. Cache stale (signature deleted) → fall through ke discovery.

⚠️ **Tier B (rate limiting per IP) belum dikerjakan** — masih bisa di-abuse via UUID acak. Ditunda ke PR rate limit terpisah (lihat BE-22).

**Lokasi:** `src/services/verificationService.js:179-217`

```js
async searchVerificationDetails(signatureId) {
  for (const type of ['PERSONAL', 'PACKAGE', 'GROUP']) {
    try {
      const details = await this.getVerificationDetails(signatureId, type);
      if (details) return details;
    } catch (e) {}
  }
  return null;
}
```

**Masalah:**
- Endpoint publik `/api/signatures/verify/:id` tidak tahu tipe signature (PERSONAL/GROUP/PACKAGE)
- Discovery mode looping 3× repository — worst case **3 round-trip DB** sebelum return null/match
- Setiap repo `findByIdForVerification` punya `include` heavy (signer + documentVersion + document) — bukan query ringan
- Endpoint ini menjadi **target abuse** kalau attacker spam UUID acak — 3× DB query setiap miss

**Estimasi cost:**
- Worst case: 3 query × ~40ms (heavy include) = ~120ms per verifikasi gagal
- Cache UUID → type mapping (`sig:type:{uuid}` = `'PERSONAL'`) bisa skip 2/3 query

**Fix:**

Tier A — Cache hasil discovery (TTL 1 jam):
```js
async searchVerificationDetails(signatureId) {
  const cachedType = await getClient()?.get(`sig:type:${signatureId}`);
  if (cachedType) {
    const details = await this.getVerificationDetails(signatureId, cachedType);
    if (details) return details;
  }

  for (const type of ['PERSONAL', 'PACKAGE', 'GROUP']) {
    try {
      const details = await this.getVerificationDetails(signatureId, type);
      if (details) {
        // Cache pemetaan ID → tipe untuk request berikutnya
        await getClient()?.setEx(`sig:type:${signatureId}`, 3600, type);
        return details;
      }
    } catch (e) {}
  }
  return null;
}
```

Tier B — Tambah rate limiting per IP (max 30 req/menit) di endpoint verify untuk cegah brute-force.

**Effort:** 1 jam (cache + rate limiter)
**Impact:** Discovery cost 3× DB → 1× DB di repeat verify. Rate limit cegah abuse.

---

### 🔴 BE-4 · `GET /groups/:id` — monolith JSON 50-200KB

✅ **Status: SELESAI (non-breaking)** — Commit `3cb0175` (branch `fix/be-critical-groups-split`). Tambah 2 endpoint baru tanpa hapus yang lama:
- `GET /groups/:id/summary` → metadata + admin + counts (~5KB) — pakai `findSummaryById` repo (light select + `_count`)
- `GET /groups/:id/members?page=X&limit=Y&search=...` → paginated list (default limit 20, max 100) — pakai `findMembersByGroupId` repo

`GET /groups/:id` lama tetap untuk backward compat dan signing page (yang butuh full nested signerRequests + signatures). Frontend bisa migrate hooks bertahap (mis. `useGroupData` pakai `/summary`+`/members`, signing page tetap `/`).

**Lokasi:** `PrismaGroupRepository.findById:53-100` + `groupController.getGroupById`

Endpoint return:
```js
{
  id, name, code, ...
  admin: { id, name, email, userStatus },
  members: [
    { user: { id, name, email, userStatus, profilePictureUrl }, role, ... }
  ],  // bisa 100+ member
  documents: [   // take: 100
    {
      id, title, status, ...
      currentVersion: { ... full row },
      owner: { id, name },
      signerRequests: [
        { user: { id, name, profilePictureUrl }, signatureGroup: { ... full } }
      ]
    }
  ]
}
```

**Masalah:**
- Response size bisa 50-200KB untuk grup 50 anggota × 100 dokumen × 5 signer/doc
- `currentVersion: true` = full row (signedFileHash, hash, url, auditTrailUrl, dll) — banyak field tidak dipakai UI
- `signatureGroup: true` = full row signature termasuk **`signatureImageUrl`** yang bisa berisi base64 image puluhan-ratusan KB
- Frontend punya **3 view berbeda** yang masing-masing butuh subset:
  - List grup → cuma name + member count + doc count
  - GroupDetail → name + members + recent docs (paginated)
  - GroupDocPreview → 1 dokumen + signature positions

Endpoint sekarang melayani **semua use case** dengan response gigantik.

**Pattern user yang BENAR (sesuai best practice):**
```
GET /documents
-> ambil data dari database
-> return status, thumbnail_url, version, signer_progress (ringan)
```

Bukan return full file/signature/audit trail.

**Fix — pisah ke endpoint terpisah:**

```
GET /groups/:id          → metadata + admin + member count (~5KB)
GET /groups/:id/members  → list members (paginated)
GET /groups/:id/documents?page=X  → list dokumen (sudah ada via getGroupDocuments)
GET /groups/:id/documents/:docId  → 1 dokumen detail dengan signers
```

**Effort:** 3-4 jam (refactor endpoint + frontend hooks adapt)
**Impact:**
- Response size 200KB → 5KB (40× lebih kecil)
- DB query lebih ringan (cuma yang diperlukan per view)
- Cache lebih targeted (member cache invalidate ≠ document cache invalidate)

---

### 🔴 BE-5 · `signatureGroup: true` di nested signerRequests = base64 image leak

✅ **Status: SELESAI** — Commit `6d5325a` (backend) + `811b1fb` (frontend `useGroupData`)
Default tidak include `signatureImageUrl`, opt-in via `?includeSignatureImages=true`.

**Lokasi:** sama dengan BE-4, dan juga di `PrismaGroupRepository.findGroupDocuments`

```js
signerRequests: {
  include: {
    user: { ... },
    signatureGroup: true,  // ← FULL signature row termasuk signatureImageUrl
  }
}
```

Field `signatureGroup.signatureImageUrl` = **base64 PNG/JPEG** (data URL atau cloud URL). Kalau base64, ukurannya 50-500KB per signature.

**Skenario nyata:**
- Grup dengan 5 dokumen × 5 signer × 100KB base64 = **2.5 MB response** untuk 1 GET grup detail
- Padahal frontend cuma butuh **status SIGNED/PENDING/REJECTED** + nama signer

**Fix:**

```js
signerRequests: {
  include: {
    user: { select: { id: true, name: true, profilePictureUrl: true } },
    signatureGroup: {
      select: {
        id: true,
        status: true,
        signedAt: true,
        // BUKAN: signatureImageUrl (base64)
        // BUKAN: positionX/Y/width/height (cuma butuh saat preview signing)
      }
    },
  }
}
```

Kalau frontend butuh signature image untuk preview, fetch terpisah `/groups/:id/documents/:docId/signatures`.

**Effort:** 30 menit
**Impact:** Response size turun **50-90%** untuk grup besar

---

### 🟡 BE-6 · `pdfValidator.isPdfImageOnly` — pdfjs init expensive

✅ **Status: SELESAI** — Commit `0948cbc` (branch `feat/redis-cache-phase-2-misc`). Hash buffer dulu sebelum validate (cheap), cache `pdf:validated:{hash}` TTL 24h setelah validate pass. Re-upload file identik skip 2× pdfjs/pdf-lib parse (~150-300ms).

**Lokasi:** `src/utils/pdfValidator.js:30-58`

```js
export const isPdfImageOnly = async (pdfBuffer) => {
  // Init pdfjs setiap call
  const loadingTask = pdfjs.getDocument({ data, ... });
  const pdf = await loadingTask.promise;

  for (let i = 1; i <= pagesToCheck; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    // ...
  }
};
```

**Masalah:**
- pdfjs init + parse 5 page text content = ~150-300ms per upload
- Tidak ada caching — kalau user upload dokumen yang sama lagi (after delete), parse ulang
- Backend juga sudah validasi `isPdfEncrypted` — 2× pdfjs/pdf-lib parse per upload (tidak share buffer)

**Fix:**

Hash buffer dulu, kalau sudah pernah di-upload dengan hash sama → skip validation:

```js
// Di FileUploadPipeline.upload():
const fileHash = this.hasher.sha256Hex(file.buffer);

// Cek apakah hash sudah pernah validated
const cacheKey = `pdf:validated:${fileHash}`;
const cached = await getClient()?.get(cacheKey);
if (cached === 'valid') {
  // Skip 2× pdfjs parse
} else {
  if (await this.pdfValidator.isPdfEncrypted(file.buffer)) throw ...;
  if (await this.pdfValidator.isPdfImageOnly(file.buffer)) throw ...;
  await getClient()?.setEx(cacheKey, 24 * 3600, 'valid'); // cache 24 jam
}
```

**Effort:** 30 menit
**Impact:** ~200ms saved per re-upload dokumen yang identik. Hashing sudah jadi bagian flow.

**Catatan:** Tidak break behavior karena hash file sama = isi sama = hasil validasi sama.

---

### 🟡 BE-7 · `notificationService.notifyAdminReadyToFinalize` — sequential per admin

✅ **Status: SELESAI** — Commit `a521851`. Pakai `Promise.allSettled` parallel.

**Lokasi:** `src/services/groupSignatureService.js:241-256`

```js
const admins = await this.groupMemberRepository.findAllAdminsByGroupId(document.groupId);
for (const admin of admins) {
  try {
    await this.notificationService.notifyAdminReadyToFinalize(...); // sequential
  } catch (err) {
    // ...
  }
}
```

**Masalah:**
- WhatsApp API call **sequential per admin** — admin grup besar (10+ admin) = 10× await
- WhatsApp API biasanya 500ms-2s response. 10 admin × 1s = 10 detik blocking signing flow!
- Tidak ada queue — kalau backend restart di tengah batch, sebagian admin tidak terkirim

**Fix:**

Parallelize dengan `Promise.allSettled`:
```js
const admins = await this.groupMemberRepository.findAllAdminsByGroupId(document.groupId);
await Promise.allSettled(
  admins.map(admin => this.notificationService.notifyAdminReadyToFinalize(...))
);
```

**Effort:** 5 menit
**Impact:** 10× sequential → 1× parallel. Saving 9-15 detik per group dengan banyak admin.

**Catatan untuk scaling:** Ideal-nya pakai queue (BullMQ + Redis) dan respond ke user lebih cepat — notif jalan async di worker. Tapi untuk MVP, parallelize saja sudah cukup.

---

### 🟡 BE-8 · Cron `cleanupExpiredLocks` — 5 menit interval, 3× updateMany tanpa skip

✅ **Status: SELESAI** — Commit `a521851`. Interval 30 menit + skip-if-empty.

**Lokasi:** `src/cron/cleanupExpiredLocks.js`

```js
// Jalan setiap 5 menit
setInterval(() => cleanupExpiredLocks(prisma), 5 * 60 * 1000);

// Inside:
const [personal, group, pkg] = await Promise.all([
  prisma.signaturePersonal.updateMany(baseFilter), // ← always run
  prisma.signatureGroup.updateMany(baseFilter),    // ← always run
  prisma.packageSignature.updateMany(baseFilter),  // ← always run
]);
```

**Masalah:**
- Cron jalan setiap 5 menit = 288× sehari × 3 updateMany = **864 query/hari**
- Query update bahkan kalau **tidak ada lock yang expired** (cek count dulu lebih hemat)
- 5 menit interval terlalu agresif untuk fungsi yang sebenarnya backup (verificationService sudah cek `lockedUntil` real-time)

**Fix:**

Tier A — `findFirst` dulu sebelum `updateMany`:
```js
const hasExpiredLocks = await prisma.signaturePersonal.findFirst({
  where: { lockedUntil: { not: null, lt: now } },
  select: { id: true }
});

if (!hasExpiredLocks) {
  // Skip update untuk personal — saving 1 query
}
```

Tier B — Naikkan interval ke 30 menit (cukup untuk reset UX):
```js
const THIRTY_MINUTES = 30 * 60 * 1000;
setInterval(() => cleanupExpiredLocks(prisma), THIRTY_MINUTES);
```

Lock TTL 30 menit, cron 30 menit → user tidak akan tertahan lebih dari 60 menit max walau cron miss 1 cycle.

**Effort:** 15 menit
**Impact:** 288 cycle/hari → 48 cycle/hari (6× lebih jarang). Skip-if-empty pattern hemat 60-80% query saat tidak ada lock active.

---

### 🟡 BE-9 · `userService.getUserProfilePictures` — N× public URL compute per call

✅ **Status: NON-ISSUE (klarifikasi arsitektur)** — Foto profil pakai Supabase `getPublicUrl()` yang adalah string concat (cheap, ~µs), bukan HMAC compute. Tidak ada hot-spot di sini. Yang perlu cache adalah `signedUrlCache` Backblaze yang sudah selesai via Redis P1-2 (commit `a61c3e2`).

**Lokasi:** `src/services/userService.js:128-145`

```js
async getUserProfilePictures(userId) {
  const picturesFromDb = await this.userRepository.findAllProfilePictures(userId);

  const picturesWithPublicUrls = picturesFromDb.map((picture) => {
    return {
      ...picture,
      url: this.fileStorage.getPublicUrl(picture.url),  // ← compute setiap call
    };
  });

  return picturesWithPublicUrls;
}
```

**Klarifikasi arsitektur:**
- Foto profil → **Supabase** bucket `avatar` (via `FileStorage` base class)
- `getPublicUrl()` di Supabase = **string concat** (cheap, ~µs), bukan HMAC compute
- **Tidak ada hot-spot di sini** — cost negligible

**Catatan:** Yang perlu cache adalah `signedUrlCache` di `signatureAssetService.js`
yang pakai Backblaze (HMAC compute setiap call). Itu sudah covered di
Redis Phase 1.

**Status: Tidak perlu action** — ini bukan hot-spot. Item ini bisa dihapus
dari doc atau di-mark sebagai resolved/N-A.

**Effort:** 0
**Impact:** N/A

---

### 🟡 BE-10 · `socketHandler.join_room` — `fetchSockets()` setiap user join

✅ **Status: SELESAI** — Commit `0948cbc`. Wrap `fetchSockets()` dengan cache `room:users:{documentId}` TTL 5 detik. Burst join (10+ user buka dokumen bersamaan) → 1× cross-cluster pubsub query, 9 cache hit. UI tetap real-time karena `user_joined`/`user_left` event broadcast normal.

**Lokasi:** `src/socket/socketHandler.js:178-200`

```js
socket.on("join_room", async (documentId) => {
  socket.join(documentId);

  // ...
  const sockets = await io.in(documentId).fetchSockets();  // ← async, expensive

  const existingUsers = sockets
    .map(s => { ... })
    .filter(...);

  // Deduplikasi User (O(N) per join)
  const uniqueUsers = [];
  const seenIds = new Set();
  for (const u of existingUsers) {
    if (!seenIds.has(u.userId)) { ... }
  }

  socket.emit("current_room_users", uniqueUsers);
});
```

**Masalah:**
- `fetchSockets()` adalah operasi **across-cluster** kalau pakai Redis adapter — broadcast Redis pubsub query ke semua instance, await semua reply
- Setiap user join document → 1 fetchSockets cross-instance
- 5 user join dokumen yang sama dalam 30 detik = 5× fetchSockets
- Deduplikasi N×N kalau room punya banyak duplicate sockets (1 user buka 2 tab = 2 socket)

**Estimasi cost:**
- Single instance: ~5-10ms per fetchSockets (in-memory traversal)
- Multi-instance dengan Redis adapter: ~30-50ms per call (round-trip pubsub)
- Untuk dokumen high-traffic dengan 50 simultaneous viewers, ini tertumpuk

**Fix:**
- Cache `currentRoomUsers` di Redis dengan TTL pendek (5 detik) — kalau hit, skip fetchSockets
- Atau maintain server-side state per room (Map<roomId, Set<userId>>) yang di-update di `join` + `disconnect` — tidak perlu cross-cluster fetch
- Simple Redis pattern:
```js
async function getRoomUsers(roomId) {
  const cached = await getClient()?.get(`room:users:${roomId}`);
  if (cached) return JSON.parse(cached);

  const sockets = await io.in(roomId).fetchSockets();
  const users = dedupe(sockets);
  await getClient()?.setEx(`room:users:${roomId}`, 5, JSON.stringify(users));
  return users;
}
```

**Effort:** 30 menit
**Impact:** Burst 50 join → 1 fetchSockets + 49 cache hits. Saving 90%+ Redis pubsub round-trip.

---

### 🟢 BE-11 · `historyService.getUserSigningHistory` — 3× query no cache, no pagination

✅ **Status: SELESAI** — Commit `8a3e048` (branch `fix/be-final-cleanup`). `cacheAside` `history:user:{userId}` TTL 60 detik untuk full sorted array. Page navigation slice di-memory dari cached array (1 entry per user, hemat Redis). Helper `invalidateUserHistoryCache` untuk immediate effect. Pair dengan BE-20 pagination.

**Lokasi:** `src/services/historyService.js:39-66`

```js
async getUserSigningHistory(userId) {
  const [personalSigs, groupSigs, packageSigs] = await Promise.all([
    this.historyRepository.findPersonalSignatures(userId),  // ← all signatures
    this.historyRepository.findGroupSignatures(userId),     // ← all signatures
    this.historyRepository.findPackageSignatures(userId),   // ← all signatures
  ]);

  // Format & merge → sort by date
  const allHistory = [...formattedPersonal, ...formattedGroup, ...formattedPackage];
  allHistory.sort((a, b) => new Date(b.signedAt) - new Date(a.signedAt));

  return allHistory;
}
```

**Masalah:**
- 3 query parallel return **semua signatures** user (no LIMIT, no pagination)
- User aktif dengan 1000+ signatures → 3000 row di-load + serialize + sort di Node.js heap
- Endpoint history sering diakses tapi data jarang berubah (read-heavy)

**Fix:**
- Pagination: tambah parameter `?page=X&limit=20` ke endpoint history
- Cache hasil per user dengan TTL 60s (write-through invalidation saat sign)
- Kalau perlu union sort di DB, pakai raw query `UNION ALL` + `ORDER BY signedAt LIMIT X` (Postgres bisa optimize)

**Effort:** 1 jam (pagination + cache)
**Impact:** -80% memory + -90% bandwidth untuk user aktif

---

### 🟢 BE-12 · `dashboardService` — semua DI parallel tapi tidak di-paginate

✅ **Status: SELESAI (covered by BE-2)** — Commit `ad78bfd`. Cache dashboard summary di key `dashboard:summary:{userId}` TTL 60 detik mencakup over-fetch concern di sini juga (LIMIT 5 already cap di repo, dan cache mengeliminasi ulang query). Pattern over-fetch (20→5) tetap ada tapi cost minim setelah cache.

**Lokasi:** `src/services/dashboardService.js` action items + recent activities

Sudah disebut di BE-2 sebagai full cache. Tambahan note:
- `_getActionItems` ambil 4 query × LIMIT 5 = 20 row max, lalu Map dedup → max 5 hasil
- `_getRecentActivities` ambil 4 query × LIMIT 5 = 20 row, lalu sort + slice 5

Pattern over-fetch: ambil lebih banyak dari yang dipakai (20→5). Tidak masalah karena LIMIT sudah ada, tapi worth catat untuk future optimization.

**Effort:** N/A (cover by BE-2)

---

### 🔴 BE-13 · `csrfMiddleware` — in-memory `validTokens` Map (multi-instance broken)

✅ **Status: SELESAI** — Commit `a61c3e2` (branch `feat/redis-cache-phase-1-multi-instance`). Migrasi `validTokens` Map → Redis dengan key pattern `csrf:{token}` + index `csrf:user:{userId}:{token}`. `generateCsrfToken` & `csrfValidation` jadi async (Express 5 native async). In-memory fallback dipertahankan untuk dev mode dan Redis downtime.

**Lokasi:** `src/middleware/csrfMiddleware.js:54-79`

```js
const validTokens = new Map();
const CSRF_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam

setInterval(
  () => {
    const now = Date.now();
    for (const [token, data] of validTokens.entries()) {
      if (data.expiresAt < now) {
        validTokens.delete(token);
      }
    }
  },
  10 * 60 * 1000,
); // ← jalan di tiap instance
```

**Masalah:**
- Token di-issue di instance A → tidak valid di instance B (multi-instance broken)
- Komentar di file mengakui ini sebagai trade-off, tapi belum ada migration plan
- **Setiap instance** jalan setInterval cleanup 10 menit → kalau scale 4 instance = 4× cleanup terlepas perlu/tidak
- TTL 24 jam = potential memory bloat per instance kalau user banyak

**Estimasi cost:**
- Memory growth: ~100 byte × 1 token per user per hari × 1000 user = 100KB/hari per instance (kecil tapi tetap ada)
- Cleanup loop O(N) — kalau 100K token, ~100ms blocking event loop tiap 10 menit

**Fix:**

Sudah documented di `redis-caching-strategy.md` Phase 1 P1-3 (CSRF migration). Quick recap:

```js
// src/middleware/csrfMiddleware.js
import { getClient } from '../lib/cache.js';

export const generateCsrfToken = async (userId) => {
  const token = crypto.randomBytes(32).toString("hex");
  const client = getClient();
  if (client) {
    await client.setEx(`csrf:${token}`, CSRF_TOKEN_TTL_MS / 1000, JSON.stringify({ userId, issuedAt: Date.now() }));
  } else {
    // Fallback: in-memory (single instance / dev mode)
    validTokens.set(token, { userId, issuedAt: Date.now(), expiresAt: Date.now() + CSRF_TOKEN_TTL_MS });
  }
  return token;
};

export const csrfValidation = async (req, res, next) => {
  // ... skip checks ...
  const client = getClient();
  let tokenData = null;
  if (client) {
    const cached = await client.get(`csrf:${csrfToken}`);
    tokenData = cached ? JSON.parse(cached) : null;
  } else {
    tokenData = validTokens.get(csrfToken);
  }
  // ... rest of validation
};
```

**Effort:** 1 jam (sudah included di Phase 1 redis migration)
**Impact:** Multi-instance support + Redis auto-expire (no setInterval cleanup loop)

---

### 🔴 BE-14 · `trafficLogger` — `prisma.apiRequestLog.create` per request

✅ **Status: SELESAI** — Commit `6d5325a`. Buffer + batching 1s/100, dedupe Prisma client, graceful shutdown.

**Lokasi:** `src/middleware/trafficLogger.js:20-37`

```js
res.on("finish", async () => {
  // ... setiap request authenticated ...
  await prisma.apiRequestLog.create({
    data: { method, endpoint, statusCode, duration, ipAddress, userAgent, userId }
  });
});
```

**Masalah:**
- **Setiap request** (kecuali static/OPTIONS/favicon) trigger `INSERT` ke DB
- Untuk endpoint hot seperti `/auth/me`, `/dashboard`, `/documents` → puluhan ribu insert per hari
- Tabel `apiRequestLog` cepat membengkak — 10K req/hari = 3.6 juta row/tahun
- Query ke `apiRequestLog` (untuk admin dashboard traffic stats) makin lambat
- **`new PrismaClient()`** di-instantiate sendiri di file ini (line 3) — duplikat dengan `prismaClient.js` shared instance → 2× connection pool

**Estimasi cost:**
- INSERT per request: ~5-15ms
- Karena pakai `res.on("finish")`, response ke user tidak ter-block, **tapi DB connection pool tertekan**
- Cron `getDashboardStats` jalan `SELECT * FROM api_request_log` untuk hitung traffic per jam → query lambat saat tabel besar

**Fix Tier A — Batching (recommended):**

Buffer log di memory (atau Redis list), flush ke DB tiap 1-5 detik atau saat ukuran batch >100:

```js
// src/middleware/trafficLogger.js
const buffer = [];
let flushTimeout = null;

function scheduleFlush() {
  if (flushTimeout) return;
  flushTimeout = setTimeout(async () => {
    flushTimeout = null;
    if (buffer.length === 0) return;
    const batch = buffer.splice(0, buffer.length);
    try {
      await prisma.apiRequestLog.createMany({ data: batch });
    } catch (err) {
      console.error("[TrafficLogger] Gagal flush batch:", err.message);
    }
  }, 1000); // flush tiap 1 detik
}

export const trafficLogger = (req, res, next) => {
  // ... skip checks ...
  const start = Date.now();
  res.on("finish", () => {
    buffer.push({
      method: req.method,
      endpoint: req.originalUrl || req.url,
      statusCode: res.statusCode,
      duration: Date.now() - start,
      ipAddress: req.headers["x-forwarded-for"] || req.socket.remoteAddress || "0.0.0.0",
      userAgent: req.headers["user-agent"] || "Unknown",
      userId: req.user?.id || null,
    });
    if (buffer.length >= 100) {
      // Force flush sekarang kalau batch sudah penuh
      const batch = buffer.splice(0, buffer.length);
      prisma.apiRequestLog.createMany({ data: batch }).catch(...);
    } else {
      scheduleFlush();
    }
  });
  next();
};
```

**Fix Tier B — Sampling:**

Log hanya 10% request (random sample) untuk endpoint hot, atau exclude endpoint specific (`/dashboard`, `/users/me`).

**Fix Tier C — Async Queue (BullMQ + Redis):**

Push ke queue, worker terpisah handle flush. Decouple sepenuhnya request flow dari log persistence.

**Bonus fix — Hapus duplicate PrismaClient:**

```js
// SEBELUM
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

// SESUDAH
import prisma from "../config/prismaClient.js";  // Pakai shared instance
```

**Effort:** 1 jam (Tier A batching + bonus fix)
**Impact:**
- DB INSERT: 1000/menit → ~10/menit batched (-99%)
- Connection pool: 2 instance → 1 (-50% connection count)
- Tabel growth tetap, tapi monitoring saja (tidak block user)

---

### 🟡 BE-15 · `authMiddleware` — `prisma.user.findUnique` setiap request authenticated

✅ **Status: SELESAI** — Commit `ad78bfd`. `cacheAside` dengan key `auth:user:{userId}` TTL 5 menit. Helper `invalidateAuthUserCache(userId)` exported, dipanggil saat user data berubah:
- `userService.updateUserProfile` / `WithNewPicture` / `WithOldPicture`
- `adminService.updateUser` / `deleteUser` (status change langsung effective)
- `authService.logoutUser` (best-effort, paralel dengan invalidate CSRF user tokens)

**Lokasi:** `src/middleware/authMiddleware.js:31-42`

```js
const authMiddleware = asyncHandler(async (req, res, next) => {
  const decoded = jwt.verify(token, ACCESS_TOKEN_SECRET);

  // Setiap request → 1 DB query untuk verify user masih ada
  const user = await prisma.user.findUnique({
    where: { id: decoded.userId },
    select: { id, email, name, isSuperAdmin, userStatus }
  });
  // ...
});
```

**Masalah:**
- **Setiap request authenticated** = 1 DB query untuk fetch user yang sama berulang
- User active aktif buka dashboard → 9 query (BE-2) + 1 query authMiddleware × N request × 100 user = ribuan query identik
- Data user (name, email, isSuperAdmin, userStatus) **jarang berubah** — ideal untuk cache

**Estimasi cost:**
- Per request: ~5-15ms
- 100 req/menit × 5ms = 500ms/menit DB time
- Connection pool tertekan — semakin banyak req concurrent, semakin antri

**Fix:**

```js
// src/middleware/authMiddleware.js
import { cacheAside } from '../lib/cache.js';

const authMiddleware = asyncHandler(async (req, res, next) => {
  const decoded = jwt.verify(token, ACCESS_TOKEN_SECRET);

  const user = await cacheAside(
    `auth:user:${decoded.userId}`,
    () => prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id, email, name, isSuperAdmin, userStatus }
    }),
    300 // 5 menit TTL
  );

  if (!user) throw AuthError.UserNotFound(...);
  // ... rest
});

// Invalidate saat user update profile / status change:
// userService.updateProfile → invalidate(`auth:user:${userId}`)
// adminService.updateUser → invalidate(`auth:user:${userId}`)
// authService.logout → invalidate(`auth:user:${userId}`)
```

**Trade-off:** User di-suspend admin tidak immediately effective (max 5 menit). Acceptable trade-off untuk most cases. Untuk action critical (force-logout), bisa langsung invalidate.

**Effort:** 30 menit (cache + invalidation di 3 call site)
**Impact:** -90% query untuk auth check di endpoint hot

---

### 🟡 BE-16 · `PrismaPackageRepository.findPackageById` — 2-step access check + full include

✅ **Status: PARSIAL SELESAI** — Commit `b593ff3`. Hapus base64 signatureImage di nested signatures (pakai select eksplisit). Cache via Redis ditunda ke Sprint Redis Phase 1.

**Lokasi:** `src/repository/prisma/PrismaPackageRepository.js:findPackageById`

```js
async findPackageById(packageId, userId) {
  // Step 1: Cek akses
  const hasAccess = await this.prisma.signingPackage.findFirst({
    where: {
      id: packageId,
      OR: [
        { userId: userId },
        {
          documents: {
            some: {
              signatures: { some: { signerId: userId } }
            }
          }
        }
      ]
    },
    select: { id: true },
  });

  if (!hasAccess) throw CommonError.NotFound(...);

  // Step 2: Fetch data lengkap
  return await this.prisma.signingPackage.findUnique({
    where: { id: packageId },
    include: { documents: { ... include nested signatures, docVersion, document } },
  });
}
```

**Masalah:**
- 2 round-trip per call (sudah dioptimasi dari Q-3 OR clause monolith jadi 2-step lebih ringan)
- **Tapi tetap 2× query** dan `include: { signatures: true }` di step 2 fetch full row signature termasuk `signatureImageUrl` (base64!) — sama issue dengan BE-5
- Frontend sering panggil `getPackageDetails` di 3 hook (FE-1) → 3× × 2 round-trip = **6 round-trip** untuk 1 user flow

**Skenario nyata:**
- Paket 5 dokumen × 3 signer × 100KB base64 = 1.5MB response
- Re-fetch 3× (sesuai FE-1) = **4.5MB total transfer** untuk 1 user flow

**Fix:**
- Tambah cache di service layer (`packageService.getPackageDetails` → `cacheAside('package:${id}', ..., 60s)`)
- Atau combine 2-step jadi 1 step + manual access check di service:
```js
// service layer
async getPackageDetails(packageId, userId) {
  const pkg = await this.packageRepository.findPackageById(packageId);
  // Manual access check
  if (pkg.userId !== userId && !pkg.documents.some(d => d.signatures.some(s => s.signerId === userId))) {
    throw CommonError.NotFound(...);
  }
  return pkg;
}
```
- Hapus `include: { signatures: true }` — pakai light variant untuk list view

**Effort:** 1 jam
**Impact:** -50% round-trip (2 → 1) + cache hit save semua subsequent calls

---

### 🟢 BE-17 · `PrismaSignatureRepository.findById` — full include relasi padahal banyak field tidak dipakai

✅ **Status: SELESAI** — Commit `8a3e048`. Audit caller selesai:
- `PrismaSignatureRepository.findById` (heavy): tidak ada caller — sudah di-bypass via `findByIdForVerification` (light) di verificationService. Heavy variant tetap di-keep untuk emergency/debug use.
- `PrismaGroupSignatureRepository.findById` (heavy): 2 caller di `groupSignatureService.updateDraftPosition` & `deleteDraft` di-replace ke `findOwnershipById` (light, hanya select `{id, signerId, documentVersionId, status}`).

**Lokasi:** `src/repository/prisma/PrismaSignatureRepository.js:findById`

```js
async findById(id) {
  return await this.prisma.signaturePersonal.findUnique({
    where: { id },
    include: {
      signer: true,                                  // ← FULL row user
      documentVersion: { include: { document: true } },  // ← FULL row version + document
    },
  });
}
```

**Masalah:**
- `signer: true` = full user row (password, refreshToken, settings, dll)
- `documentVersion: { include: { document: true } }` = full version + document row
- Hanya dipakai di 2 caller di codebase, kebanyakan butuh field ringan saja

**Fix:**
- Sudah ada `findByIdForVerification` (light) — caller harus pakai itu
- `findById` heavy variant tetap perlu untuk admin/debug, tapi audit caller mana yang pakai unnecessarily

**Effort:** 30 menit (audit caller + replace ke variant ringan)
**Impact:** Marginal — tapi bagus untuk hygiene

---

### 🟡 BE-18 · `groupController.getGroupById` — N×N avatar URL formatting per response

✅ **Status: SELESAI** — Commit `a521851`. Helper `normalizeGroupAvatars` single-pass + apply juga di getGroupDocuments.

**Lokasi:** `src/controllers/groupController.js:getGroupById:53-86`

```js
// Normalisasi profilePictureUrl untuk seluruh anggota
if (group.members) {
  group.members = group.members.map(member => {
    if (member.user) {
      member.user.profilePictureUrl = formatAvatarUrl(member.user.profilePictureUrl);  // ← per member
    }
    return member;
  });
}

// Normalisasi untuk admin
if (group.admin) {
  group.admin.profilePictureUrl = formatAvatarUrl(group.admin.profilePictureUrl);
}

// Normalisasi untuk penanda tangan di masing-masing dokumen
if (group.documents) {
  group.documents = group.documents.map(doc => {
    if (doc.signerRequests) {
      doc.signerRequests = doc.signerRequests.map(req => {
        if (req.user) {
          req.user.profilePictureUrl = formatAvatarUrl(req.user.profilePictureUrl);  // ← per signer per doc
        }
        return req;
      });
    }
    return doc;
  });
}
```

**Masalah:**
- Triple loop normalisasi — `members.length × signerRequests.length × documents.length` calls ke `formatAvatarUrl`
- Untuk grup 50 anggota × 100 dokumen × 5 signer = **25.000 calls** per response
- `formatAvatarUrl` adalah string concat (cheap), **tapi loop traversal masih O(N×M)** dengan branching kondisi
- Setiap call alokasi string baru → memory churn untuk JSON serialize → tambah load di garbage collector

**Skenario pathological:**
- Endpoint ini sudah monolith (BE-4 — response 50-200KB)
- Plus N×M normalization per call → CPU work tambahan ~100-200ms

**Fix:**

Tier A — Pindah formatting ke service layer atau Prisma middleware (single pass):
```js
// services/groupService.getGroupById
async getGroupById(groupId, userId) {
  const group = await this.groupRepository.findById(groupId);
  // Single recursion through relations
  this._normalizeAvatars(group);
  return group;
}

_normalizeAvatars(group) {
  if (group.admin) group.admin.profilePictureUrl = formatAvatarUrl(group.admin.profilePictureUrl);
  group.members?.forEach(m => m.user && (m.user.profilePictureUrl = formatAvatarUrl(m.user.profilePictureUrl)));
  group.documents?.forEach(doc =>
    doc.signerRequests?.forEach(sr =>
      sr.user && (sr.user.profilePictureUrl = formatAvatarUrl(sr.user.profilePictureUrl))
    )
  );
}
```

Tier B — Simpan **full URL** di database (bukan path relatif), jadi tidak perlu format di runtime:
- Migration: 1× iterate semua user, format `profilePictureUrl` jadi full URL, simpan
- Tidak ada perubahan runtime untuk subsequent reads

Tier C — Cover by BE-4 (kalau endpoint dipisah jadi `/groups/:id/members` paginated, normalisasi tinggal per-page, scale linear instead of N×M)

**Effort:** 30 menit (Tier A) atau 1 jam (Tier B migration)
**Impact:** Ngga signifikan kalau grup kecil. Untuk grup 50+ member dengan 100+ doc, 100-200ms CPU saved per response.

---

### 🟡 BE-19 · `userController.updateMyProfile` — `getFullUserProfileData` 2× call dalam 1 request

✅ **Status: SELESAI** — Commit `b593ff3`. `updateUserProfile` langsung return hasil `userRepository.update()` tanpa re-fetch via `getMyProfile`.

**Lokasi:** `src/controllers/userController.js:updateMyProfile:42-58`

```js
// Skenario 2, 3, 4: Update dengan Foto Baru / Lama / Teks saja
else if (file) {
  updatedData = await userService.updateUserProfileWithNewPicture(userId, updateData, file);
} else if (profilePictureId) {
  updatedData = await userService.updateUserProfileWithOldPicture(userId, updateData, profilePictureId);
} else {
  const user = await userService.updateUserProfile(userId, updateData);
  const pictures = await userService.getUserProfilePictures(userId);
  updatedData = { user, profilePictures: pictures };
}
```

**Masalah:**
- `updateUserProfileWithNewPicture` dan `updateUserProfileWithOldPicture` **internally panggil `getFullUserProfileData`** yang panggil `getMyProfile` + `getUserProfilePictures`
- Total per request: **3-4 query DB** untuk 1 update profile (bahkan tanpa ganti foto)
- Skenario "update name 1 char": 1 update + 1 fetch user + N fetch pictures = 2 + N query

**Skenario nyata:**
- User edit name → save → 1 INSERT/UPDATE + 1 SELECT user + 1 SELECT picture history (N row)

**Fix:**

Service layer simpan hasil update dan return langsung (single query, no re-fetch):
```js
async updateUserProfile(userId, profileData) {
  // ... existing logic ...
  const updatedUser = await this.userRepository.updateAndReturn(userId, allowedUpdates);
  return updatedUser; // langsung, tanpa re-fetch
}
```

Atau setidaknya cache hasil di Redis dan return cached version (BE-15 covers ini juga).

**Effort:** 30 menit
**Impact:** -50% query per profile update

---

### 🟡 BE-20 · `historyController.getMyHistory` — endpoint tanpa pagination + tanpa cache

✅ **Status: PARSIAL SELESAI** — Commit `56b299f`. Pagination opt-in via `?page=X&limit=Y`. Cache wajib Redis (BE-11), ditunda.

**Lokasi:** `src/controllers/historyController.js:getMyHistory`

```js
getMyHistory: asyncHandler(async (req, res, next) => {
  const userId = req.user?.id;
  const historyData = await historyService.getUserSigningHistory(userId);  // ← all rows
  return res.status(200).json({
    status: "success",
    data: historyData,
  });
}),
```

**Masalah:**
- Cover by BE-11 (history service issue)
- **Plus**: controller tidak menerima `?page=&limit=` dari query string — kalau service ditambahkan pagination, controller harus update juga

**Fix:**
- Pas dengan BE-11 — tambah `parsePagination` + forward ke service
- Tambah cache header (Cache-Control: max-age=60 atau ETag) untuk client-side cache

**Effort:** 30 menit (controller changes ringkas)
**Impact:** Ber-pair dengan BE-11

---

### 🟢 BE-21 · `signatureController.addPersonalSignature` — body parsing logic kompleks

✅ **Status: SELESAI (back-compat preserve)** — Commit `cbf4e60`. JSDoc yang jelas membedakan preferred (array) vs legacy (single object). Strukturkan branch konsisten + deprecation hint. Legacy fallback tetap dipertahankan sampai audit frontend confirmed tidak ada caller lagi.

**Lokasi:** `src/controllers/signatureController.js:addPersonalSignature:24-50`

```js
let signaturesToProcess = [];
if (req.body.signatures && Array.isArray(req.body.signatures)) {
  signaturesToProcess = req.body.signatures;
} else {
  // Fallback: single signature dari root body
  const { documentVersionId, method, signatureImageUrl, ... } = req.body;
  if (documentVersionId) {
    signaturesToProcess.push({ documentVersionId, ... });
  }
}
```

**Masalah:**
- Dual API shape (array `signatures` atau single object) — bukan compute-mahal, tapi **inkonsisten** dengan controller lain
- Setiap request harus check kedua format → branch prediction miss + extra alokasi
- Frontend hanya pakai 1 format (sebaiknya), dual shape jadi dead code di salah satu cabang

**Fix:**
- Standarisasi ke array saja (`signatures: [...]`)
- Update frontend untuk selalu kirim array (sudah biasa via `useDocumentSigner` hook)
- Hapus fallback single-object path

**Effort:** 15 menit (audit frontend caller + remove dead branch)
**Impact:** Marginal performance, tapi mengurangi cognitive load

---

### 🟢 BE-22 · `verificationController.search*` di endpoint publik — no rate limit

✅ **Status: SELESAI** — Commit `0948cbc`. `verificationRateLimiter` (30 req/menit per IP) diterapkan ke 3 endpoint public verification. Pair dengan BE-3 cache untuk full mitigation brute force UUID.

**Lokasi:** `src/controllers/signatureController.js:getSignatureVerification, unlockSignatureVerification, verifyUploadedSignature`

```js
// Endpoint publik (tanpa auth)
getSignatureVerification: asyncHandler(async (req, res, next) => {
  const { signatureId } = req.params;
  const verificationDetails = await verificationService.searchVerificationDetails(signatureId);  // ← 3× DB worst case
  // ...
})
```

**Masalah:**
- Endpoint publik (tidak ada `authMiddleware`)
- Tiap call worst case 3× DB query (BE-3)
- **Tidak ada rate limit per IP** untuk endpoint ini di `rateLimitMiddleware.js`
- Attacker bisa spam UUID acak → 3× DB query setiap miss → DB load spike

**Fix:**
- Cover sebagian by BE-3 (cache UUID→type mapping)
- **Tambahan**: tambah rate limiter khusus public verification endpoint:

```js
// src/middleware/rateLimitMiddleware.js
export const verificationRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 menit
  max: 30, // 30 req/menit per IP
  keyGenerator: (req) => ipKeyGenerator(req.ip), // Per IP karena public
  message: "Terlalu banyak permintaan verifikasi. Tunggu sebentar.",
  standardHeaders: true,
  handler: rateLimitHandler,
});

// Apply di route
router.get("/api/signatures/verify/:signatureId", verificationRateLimiter, ...);
router.post("/api/signatures/verify/:signatureId/unlock", verificationRateLimiter, ...);
router.post("/api/signatures/verify/:signatureId/file", verificationRateLimiter, ...);
```

**Effort:** 15 menit
**Impact:** Cegah brute-force DB hit dari endpoint publik. Pair dengan BE-3 cache untuk full mitigation.

---

### 🔴 BE-23 · `PrismaAdminRepository.getSystemStats` — sequential count signaturePersonal + signatureGroup

✅ **Status: SELESAI** — Commit `6d5325a`. Semua 5 count paralel via single Promise.all.

**Lokasi:** `src/repository/prisma/PrismaAdminRepository.js:getSystemStats`

```js
async getSystemStats() {
  const [totalUsers, totalDocuments, totalGroups, totalSignatures] = await Promise.all([
    this.prisma.user.count(),
    this.prisma.document.count(),
    this.prisma.group.count(),
    // ↓ INNER nested promise yang sequential!
    this.prisma.signaturePersonal.count()
      .then((c1) => this.prisma.signatureGroup.count().then((c2) => c1 + c2)),
  ]);

  return { totalUsers, totalDocuments, totalGroups, totalSignatures };
}
```

**Masalah:**
- 3 count pertama jalan paralel via `Promise.all`
- Tapi `totalSignatures` pakai pattern **`.then().then()` yang sequential** — count signaturePersonal lalu count signatureGroup secara berurutan, TIDAK paralel
- Total: 3 paralel + 2 sequential di slot ke-4 → durasi 4 query (terbatas oleh slowest dari 3 + sum 2 sequential)

**Estimasi cost:**
- Untuk DB dengan 100K signature: count personal ~50ms + count group ~50ms = **100ms sequential**, padahal kalau dijalankan paralel cuma ~50ms
- Endpoint `getDashboardStats` (admin) ter-trigger dari endpoint admin dashboard — sering diakses

**Fix:**

```js
async getSystemStats() {
  const [totalUsers, totalDocuments, totalGroups, sigPersonal, sigGroup] = await Promise.all([
    this.prisma.user.count(),
    this.prisma.document.count(),
    this.prisma.group.count(),
    this.prisma.signaturePersonal.count(),  // paralel
    this.prisma.signatureGroup.count(),     // paralel
  ]);

  return { totalUsers, totalDocuments, totalGroups, totalSignatures: sigPersonal + sigGroup };
}
```

**Effort:** 5 menit
**Impact:** -50ms di endpoint admin stats (worst case ~50ms saved)

---

### 🟡 BE-24 · `PrismaUserRepository.deletePictureInTransaction` — vs `deleteProfilePicture` race risk

✅ **Status: SELESAI** — Commit `b593ff3`. `userService.deleteUserProfilePicture` sekarang pakai `deletePictureInTransaction` atomic.

**Lokasi:** `src/repository/prisma/PrismaUserRepository.js`

Ada **dua method** untuk delete profile picture:
- `deleteProfilePicture(userId, pictureId)` → simple `deleteMany`
- `deletePictureInTransaction(userId, pictureId, isActive)` → atomic delete + clear user.profilePictureUrl kalau aktif

**Masalah:**
- `deleteUserProfilePicture` di service pakai variant **non-transactional** (`deleteProfilePicture`)
- Kalau user delete picture yang isActive (yang seharusnya guard di service: `CannotDeleteActivePicture`), tapi guard dilewati (race condition window) → state DB inconsistent: picture row hilang, tapi `user.profilePictureUrl` masih reference ID yang sudah deleted
- Method `deletePictureInTransaction` ada tapi tidak dipakai

**Fix:**

```js
// userService.deleteUserProfilePicture
async deleteUserProfilePicture(userId, pictureId) {
  const picture = await this.userRepository.findProfilePictureById(userId, pictureId);
  if (!picture) throw UserError.PictureNotFound();
  if (picture.isActive) throw UserError.CannotDeleteActivePicture();

  // Hapus dari storage dulu
  await this.fileStorage.deleteFile(picture.url);

  // Lalu DB delete dalam transaksi (defense-in-depth)
  await this.userRepository.deletePictureInTransaction(userId, pictureId, picture.isActive);

  return this.getFullUserProfileData(userId);
}
```

**Effort:** 15 menit
**Impact:** Defense-in-depth — tutup race window. Plus hilangkan dead code `deleteProfilePicture` non-tx variant.

---

### 🟢 BE-25 · `whatsappSender` — no retry logic untuk transient network error

✅ **Status: SELESAI** — Commit `cbf4e60`. Pakai `withNetworkRetry` helper (sama dengan storage adapter). Linear backoff 1s/2s, max 3 attempts, hanya retry untuk transient (timeout, 5xx). Timeout 10 detik per request. Business error (Fonnte status:false) tidak retry.

**Lokasi:** `src/utils/whatsappSender.js:14-39`

```js
export const sendWhatsappNotification = async (target, message) => {
  if (!process.env.FONNTE_TOKEN) {
    console.warn("[WhatsApp] FONNTE_TOKEN belum di set di .env. Notifikasi tidak dikirim.");
    return null;
  }

  try {
    const response = await axios.post("https://api.fonnte.com/send", { ... });
    // ...
  } catch (error) {
    console.error("[WhatsApp] Error Network/API:", error.message);
    return null;  // ← silent fail, tidak retry
  }
};
```

**Masalah:**
- Single attempt — kalau Fonnte API down 1 detik (transient), notifikasi langsung gagal
- Tidak ada timeout configuration di axios call (default Node 0/infinite)
- Tidak retry backoff seperti `BackblazeFileStorage._withRetry` atau `SupabaseFileStorage._uploadWithRetry`
- Gagal di-swallow dengan `return null` → caller tidak tahu apakah notif terkirim atau tidak

**Fix:**

```js
// src/utils/whatsappSender.js
const MAX_RETRIES = 3;
const TIMEOUT_MS = 10000; // 10 detik

export const sendWhatsappNotification = async (target, message) => {
  if (!process.env.FONNTE_TOKEN) {
    console.warn("[WhatsApp] FONNTE_TOKEN belum diset. Notifikasi tidak dikirim.");
    return null;
  }

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.post(
        "https://api.fonnte.com/send",
        { target, message, countryCode: "62" },
        {
          headers: { Authorization: process.env.FONNTE_TOKEN },
          timeout: TIMEOUT_MS,
        }
      );

      if (response.data.status === false) {
        // Business error, jangan retry
        console.error(`[WhatsApp] Gagal kirim ke ${target}:`, response.data.reason);
        return response.data;
      }

      return response.data;
    } catch (error) {
      const isTransient = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' ||
                          (error.response?.status >= 500 && error.response?.status < 600);

      if (!isTransient || attempt === MAX_RETRIES) {
        console.error(`[WhatsApp] Final fail to ${target}:`, error.message);
        return null;
      }

      console.warn(`[WhatsApp] Retry ${attempt}/${MAX_RETRIES} for ${target}: ${error.message}`);
      await new Promise(r => setTimeout(r, attempt * 1000));
    }
  }
};
```

**Effort:** 15 menit
**Impact:** Notif lebih reliable saat Fonnte API hiccup. Tidak ada cost tambahan saat normal.

---

### 🟢 BE-26 · `errorHandler` — `console.log("--- ERROR LOG ---")` per error di production

✅ **Status: SELESAI** — Commit `cbf4e60`. Single line JSON dengan timestamp + method + path + userId + fingerprint + error.{name,message,code,stack}. Stack disembunyikan di production untuk hindari leak path internal. Mudah parse log aggregator (Datadog, Loggly, ELK).

**Lokasi:** `src/middleware/errorHandler.js:7-13`

```js
if (process.env.NODE_ENV !== "production") {
  console.log("--- ERROR LOG ---");
  console.error(err);
  console.log("-----------------");
} else {
  console.error(`ERROR: ${err.message}`);
}
```

**Masalah:**
- Setiap error → 3 separate `console.log/error` calls di non-production (dev, staging)
- Production cuma 1 line, tapi `err.message` saja kadang tidak cukup untuk debug (no stack trace, no request context)
- Tidak ada structured logging (JSON) untuk log aggregator (Datadog, Loggly, dll)

**Fix:**

```js
const errorHandler = (err, req, res, next) => {
  const isProduction = process.env.NODE_ENV === "production";

  // Structured log untuk aggregator
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: "error",
    method: req.method,
    path: req.originalUrl,
    userId: req.user?.id,
    error: {
      name: err.name,
      message: err.message,
      stack: isProduction ? undefined : err.stack,
      code: err.code,
    },
  }));

  // ... rest unchanged
};
```

**Effort:** 15 menit
**Impact:** Better observability, no perf change

---

### 🟡 BE-27 · `SupabaseFileStorage` & `BackblazeFileStorage` — duplicate retry logic

✅ **Status: SELESAI** — Commit `56b299f`. Extract ke `src/utils/networkRetry.js` dengan `withNetworkRetry()` + `isTransientNetworkError()`. Apply ke Backblaze + Supabase.

**Lokasi:** `src/repository/supabase/SupabaseFileStorage.js:13-72` + `src/repository/backblaze/BackblazeFileStorage.js:34-110`

Kedua file storage punya implementasi retry yang sangat mirip:
- Backblaze: `_withRetry(fn, label, maxRetries=3)` dengan backoff linear (1s, 2s, 3s)
- Supabase: `_uploadWithRetry` + `_downloadWithRetry` (2 method terpisah, code duplicate)

**Masalah:**
- Code duplication ~80 LOC
- Kalau perlu tweak retry behavior (mis. exponential backoff, jitter, max delay), harus update 2 tempat
- Bukan perf issue, tapi **maintenance burden**

**Fix:**

Extract ke `src/utils/networkRetry.js`:
```js
export async function withNetworkRetry(fn, options = {}) {
  const { label = "operation", maxRetries = 3, isRetryable = defaultIsRetryable } = options;
  let lastError;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isRetryable(err) || attempt === maxRetries) throw err;
      console.warn(`[${label}] Retry ${attempt}/${maxRetries}:`, err.message);
      await new Promise(r => setTimeout(r, attempt * 1000));
    }
  }
}

function defaultIsRetryable(err) {
  // network errors, 5xx, timeout
  return /* ... */;
}
```

Lalu kedua file storage panggil utility ini.

**Effort:** 30 menit
**Impact:** Code hygiene, tidak ada perf gain

---

### 🟢 BE-28 · `PrismaSignatureAssetRepository.setDefault` — 2 query padahal bisa 1

✅ **Status: SELESAI** — Commit `cbf4e60`. Wrap `updateMany` + `update` dalam `prisma.$transaction`. Rollback otomatis bila gagal di tengah, cegah state stuck (semua isDefault=false tanpa ada yang true).

**Lokasi:** `src/repository/prisma/PrismaSignatureAssetRepository.js:setDefault`

```js
async setDefault(id, userId, type) {
  // Un-set semua default untuk tipe ini
  await this.prisma.signatureAsset.updateMany({
    where: { userId, type, isDefault: true },
    data: { isDefault: false },
  });
  // Set yang baru sebagai default
  return await this.prisma.signatureAsset.update({
    where: { id },
    data: { isDefault: true },
  });
}
```

**Masalah:**
- 2 query sequential — bukan transaksi, jadi kalau update ke-2 gagal, state DB inconsistent (semua isDefault=false, tidak ada yang true)
- Perlu di-wrap transaksi minimal

**Fix:**

```js
async setDefault(id, userId, type) {
  return await this.prisma.$transaction(async (tx) => {
    await tx.signatureAsset.updateMany({
      where: { userId, type, isDefault: true },
      data: { isDefault: false },
    });
    return await tx.signatureAsset.update({
      where: { id },
      data: { isDefault: true },
    });
  });
}
```

**Effort:** 5 menit
**Impact:** Atomic guarantee — tidak ada perf gain (still 2 query), tapi fix konsistensi DB

---

## Ringkasan + Priority Matrix

### 🔴 Kritis (Eksekusi Sekarang — total ~9-10 jam)

| ID | Fix | Effort | Impact |
|---|---|---|---|
| BE-1 | Cache P12 buffer di pdfService | 10 menit | -50ms per package signing, eliminate sync I/O block |
| BE-2 | Cache dashboard summary 60s + invalidation | 1.5 jam | 9 query → 1 cache get. -90% DB load endpoint paling hit |
| BE-3 | Cache discovery type mapping di verifyService | 1 jam | 3× DB → 1× DB di repeat verify. Plus prep rate-limit |
| BE-4 | Pisah endpoint /groups/:id ke ringan + paginated | 3-4 jam | Response 200KB → 5KB |
| BE-5 | Hapus base64 signatureImage dari list endpoint | 30 menit | -50-90% response size |
| BE-13 | CSRF token Map → Redis (multi-instance fix) | 1 jam | Multi-instance support + auto-expire |
| BE-14 | Batching trafficLogger insert + dedupe PrismaClient | 1 jam | -99% INSERT/menit, -50% connection pool |
| BE-23 | Fix sequential count signature di getSystemStats | 5 menit | -50ms di endpoint admin stats |

### 🟡 Medium (Bisa Tunda — total ~5.5 jam)

| ID | Fix | Effort | Impact |
|---|---|---|---|
| BE-6 | Cache PDF validation result by file hash | 30 menit | -200ms per re-upload dokumen identik |
| BE-7 | Parallelize notifyAdmin di group signing | 5 menit | -9-15 detik di group dengan multi-admin |
| BE-8 | Cron lock-cleanup: skip-if-empty + interval 30 menit | 15 menit | -83% cron query/hari |
| BE-9 | URL compute caching (preventif untuk migrasi storage) | 0 (placeholder) | Penting saat swap ke signed URL |
| BE-10 | Cache `fetchSockets()` di socketHandler join_room | 30 menit | -90% Redis pubsub round-trip burst |
| BE-15 | Cache user di authMiddleware 5 menit | 30 menit | -90% query authMiddleware |
| BE-16 | Cache `findPackageById` + hapus base64 di nested signatures | 1 jam | -50% round-trip + smaller response |
| BE-18 | Single-pass avatar normalization di groupController | 30 menit | -100-200ms CPU per response besar |
| BE-19 | Hapus `getFullUserProfileData` 2× call di updateMyProfile | 30 menit | -50% query per profile update |
| BE-20 | Pagination + cache di historyController | 30 menit | Pair dengan BE-11 |
| BE-24 | Pakai `deletePictureInTransaction` di service | 15 menit | Defense-in-depth race condition |
| BE-27 | Extract retry logic ke `utils/networkRetry.js` (Backblaze + Supabase) | 30 menit | Code hygiene |

### 🟢 Optional (Total ~3 jam)

| ID | Fix | Effort | Impact |
|---|---|---|---|
| BE-11 | Pagination + cache di getUserSigningHistory | 1 jam | -80% memory + bandwidth user aktif |
| BE-12 | Note: dashboard over-fetch (cover by BE-2) | N/A | — |
| BE-17 | Audit caller `findById` heavy variant signature | 30 menit | Marginal cleanup |
| BE-21 | Standarisasi body shape di addPersonalSignature | 15 menit | Marginal — code hygiene |
| BE-22 | Rate limit endpoint publik verification | 15 menit | Cegah brute-force DB hit |
| BE-25 | Retry logic + timeout di whatsappSender | 15 menit | Notif lebih reliable |
| BE-26 | Structured JSON logging di errorHandler | 15 menit | Better observability |
| BE-28 | Wrap setDefault signatureAsset dalam transaksi | 5 menit | Atomic consistency |

### 🟢 Yang Sudah Documented di redis-caching-strategy.md

Phase 1 (4 item, ~3-4 jam) — **✅ SELESAI 4 dari 4**:
- ✅ `signedUrlCache` Map → Redis (commit `a61c3e2`)
- ✅ CSRF token Map → Redis (commit `a61c3e2`)
- ✅ User cache di authMiddleware (BE-15, commit `ad78bfd`)
- ✅ User profile + quota cache (P1-4, commit `57cb69d`)

Phase 2 (5 item, ~5-6 jam):
- Document/Package list pagination cache
- Document/Package status counts cache
- Document type whitelist cache

Phase 3 (5 item, ~4-6 jam):
- Group detail + members cache
- Refresh token revocation list
- Rate limiting per user/IP
- Audit trail signed URL cache
- User picture history cache

---

## Rekomendasi Eksekusi

### Sprint 1 (~1.5 jam) — Quick Wins Tanpa Redis
1. BE-1 cache P12 buffer (10 min)
2. BE-7 parallelize notifyAdmin (5 min)
3. BE-8 cron interval + skip-if-empty (15 min)
4. BE-5 hapus base64 signatureImage di list endpoint (30 min)
5. BE-14 batching trafficLogger + dedupe PrismaClient (1 jam) — bisa pure in-memory buffer dulu
6. BE-23 fix sequential count signature (5 min)
7. BE-28 wrap setDefault transaction (5 min)

### Sprint 2 (~5-6 jam) — Redis Phase 1 + Auth/Dashboard Cache
8. Setup `src/lib/cache.js` sesuai `redis-caching-strategy.md` (30 min)
9. Migrate `signedUrlCache` Map → Redis (1 jam)
10. BE-13 Migrate CSRF tokens → Redis (1 jam)
11. BE-15 Cache user di authMiddleware 5 menit (30 min)
12. BE-2 cache dashboard summary (1.5 jam)
13. BE-3 cache verification discovery type (1 jam)

### Sprint 3 (~6 jam) — Endpoint Refactor + Phase 2
14. BE-4 pisah `/groups/:id` jadi endpoint ringan + paginated (3-4 jam)
15. BE-16 cache `findPackageById` + hapus base64 nested signatures (1 jam)
16. BE-6 cache PDF validation by hash (30 min)
17. BE-10 cache fetchSockets di socketHandler (30 min)
18. BE-18 single-pass avatar normalization (30 min)
19. BE-24 pakai deletePictureInTransaction (15 min)

### Sprint 4 (~3 jam) — Quality Wins
20. BE-19 hapus `getFullUserProfileData` 2× call (30 min)
21. BE-20+BE-11 pagination + cache history (full) (1 jam)
22. BE-22 rate limit endpoint publik verification (15 min)
23. BE-21 standarisasi body shape signature (15 min)
24. BE-17 audit caller `findById` heavy variant (30 min)
25. BE-25 retry logic whatsappSender (15 min)
26. BE-26 structured JSON logging errorHandler (15 min)
27. BE-27 extract retry logic ke utils/networkRetry (30 min)

### Sprint 5 (~4-6 jam) — Redis Phase 3 (kalau scale terbukti perlu)
- Group detail cache, refresh token revocation, rate limiting, dll

---

## Pattern Umum yang Saya Lihat

1. **In-memory cache yang harus pindah ke Redis** untuk multi-instance:
   - `signedUrlCache` Map (signatureAssetService)
   - CSRF token Map (csrfMiddleware) — **BE-13**
   - User profile cache di authMiddleware (belum ada) — **BE-15**

2. **Operasi sync I/O di hot path** yang harus di-cache atau async:
   - P12 cert read di pdfService (BE-1)
   - PDF validation parsing (BE-6)

3. **Aggregation queries tanpa cache** yang sering di-call:
   - Dashboard summary (BE-2)
   - Auth user fetch tiap request (BE-15)
   - Status counts dokumen/paket (Phase 2)

4. **Discovery patterns** yang harusnya pakai mapping:
   - Verification type lookup (BE-3)

5. **Sequential await** padahal independent:
   - notifyAdmin per admin (BE-7)

6. **Cron over-frequent** + tanpa skip-if-empty:
   - cleanupExpiredLocks (BE-8)

7. **Endpoint monolith** yang return data untuk semua use case sekaligus:
   - GET /groups/:id (BE-4)
   - findPackageById step 2 (BE-16)
   - Backend `findById` dengan 4-level nested include (sebagian sudah ditangani QP)

8. **base64 image dalam JSON response** (anti-pattern):
   - `signatureImageUrl` di-include di list endpoint (BE-5)
   - Sama issue di nested signatures `findPackageById` (BE-16)

9. **Per-request DB write/read** tanpa batching/cache:
   - `apiRequestLog.create` per request di trafficLogger (BE-14)
   - `prisma.user.findUnique` per request di authMiddleware (BE-15)

10. **Cross-cluster fetch** yang seharusnya cache-able:
    - `fetchSockets()` di socket join_room (BE-10)

11. **Duplicate Prisma instance** di middleware terpisah:
    - `new PrismaClient()` di trafficLogger (BE-14) — connection pool double

12. **`include: true`** untuk relasi padahal cuma butuh ID/name:
    - signaturesPersonal/Group, currentVersion, signer, document (BE-4, BE-5, BE-16, BE-17)

---

## Yang Sudah Bagus (Tidak Perlu Action)

- ✅ `Promise.all` di document upload paralel (FileUploadPipeline)
- ✅ `Promise.all` di sign package per dokumen (PackageUseCases)
- ✅ Concurrency limit di outbox drain (Phase Foundation Medium M-7)
- ✅ Soft delete + cron cleanup retensi 30 hari (well-designed)
- ✅ Light query variants di repository (`findByIdSimple`, `findForPdfGeneration`, `findByIdForVerification`)
- ✅ Repository pattern dengan dependency injection — mudah ganti implementation kalau perlu

---

## Catatan Tambahan

**Profiling rekomendasi untuk validasi:**
- Tambah metric per-endpoint p50/p95/p99 latency (Express middleware)
- Track Redis hit ratio per key pattern setelah implement
- Track DB query count per request (Prisma middleware: `prisma.$on('query', ...)`)

**Tools:**
- `clinic.js doctor` untuk detect event loop blocking
- `autocannon` untuk load test endpoint sebelum/setelah cache

**Sebelum production deploy:**
- Set `maxmemory-policy allkeys-lru` di Redis (auto-evict LRU saat penuh)
- Monitor Redis memory growth — kalau >80%, tune TTL atau pindah ke tier lebih besar
- Test scenario "Redis down" — pastikan fallback ke DB tidak crash

---

[← Lihat juga: redis-caching-strategy.md](./redis-caching-strategy.md) · [query-performance-fixes.md](./query-performance-fixes.md) · [pdf-service-audit.md](./pdf-service-audit.md)

[→ Frontend pattern hit API berulang: ../../WeSign_Frontend-version2/docs/frontend-redundant-fetch.md](../../WeSign_Frontend-version2/docs/frontend-redundant-fetch.md)
