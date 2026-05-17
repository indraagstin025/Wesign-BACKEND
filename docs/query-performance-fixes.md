# Query Performance Fixes — Repository Layer

> Dokumen ini mencatat masalah performance di layer repository (Prisma query)
> yang ditemukan saat analisis post-refactor. Semua item bersifat **non-breaking**
> — behavior tidak berubah, hanya efisiensi query.

---

## Legenda Status

- `[ ]` — Belum dikerjakan
- `[~]` — Sedang dikerjakan
- `[x]` — Selesai
- `[-]` — Skip / tidak relevan

## Legenda Priority

- 🔴 High — dampak langsung ke latency user, mudah di-fix
- 🟡 Medium — over-fetch / suboptimal, tapi belum jadi bottleneck di scale saat ini
- 🟢 Low — preventif untuk scale besar, bisa ditunda

---

## 1. PrismaPackageRepository

| ID | Status | Priority | Issue | Lokasi | Detail | Solusi |
|---|---|---|---|---|---|---|
| QP-1 | `[x]` | 🔴 | `createPackageSignatures` — N sequential `create` (N round-trips) | `PrismaPackageRepository.js:createPackageSignatures` | Untuk 5 dokumen × 3 TTD = 15 individual INSERT. Masing-masing round-trip terpisah ke DB. | Ganti `Promise.all(map(create))` → `createManyAndReturn` (Prisma ≥5.14) dengan fallback `createMany` + `findMany`. 15 RT → 1-2 RT. |
| QP-2 | `[x]` | 🔴 | `updatePackageDocumentVersion` — findFirst + update (2 round-trips per dokumen) | `PrismaPackageRepository.js:updatePackageDocumentVersion` | Dalam `signPackage` yang proses N dokumen paralel, ini jadi 2N round-trips total. | Ganti `findFirst` + `update` → `updateMany` (1 round-trip, tanpa perlu fetch ID dulu). |
| QP-3 | `[x]` | 🟡 | `findPackageById` — OR clause + nested `some` subquery | `PrismaPackageRepository.js:findPackageById` | `OR: [{ userId }, { documents.some.signatures.some.signerId }]` memaksa Postgres subquery EXISTS 2 level deep. Tidak bisa pakai index efisien. | Pisah jadi 2 step: (1) cek akses ringan (`findFirst` + `select: { id: true }`), (2) fetch data lengkap (`findUnique` tanpa OR). |

---

## 2. PrismaDocumentRepository

| ID | Status | Priority | Issue | Lokasi | Detail | Solusi |
|---|---|---|---|---|---|---|
| QP-4 | `[x]` | 🟡 | `findById` — over-fetch `versions` + semua signatures untuk auth check | `PrismaDocumentRepository.js:findById` | Fetch SEMUA versi dokumen + signaturesPersonal per versi hanya untuk `_verifyAccess`. Dokumen 20 versi × 10 signatures = 200 rows di-load. | Tambah `take: 100` safety net di `currentVersion.signaturesPersonal` dan `signaturesGroup`. Versions sudah hanya fetch `id` + filtered signatures. |
| QP-5 | `[x]` | 🟡 | `findById` — `currentVersion.signaturesPersonal: true` tanpa limit | `PrismaDocumentRepository.js:findById` (include currentVersion) | Fetch semua personal signatures di versi aktif tanpa batas. Edge case: 50+ signatures = payload besar. | Tambah `take: 100` di `signaturesPersonal` dan `signaturesGroup`. |

---

## 3. PrismaVersionRepository

| ID | Status | Priority | Issue | Lokasi | Detail | Solusi |
|---|---|---|---|---|---|---|
| QP-6 | `[x]` | 🟡 | `findAllByDocumentId` — full include untuk history view | `PrismaVersionRepository.js:findAllByDocumentId` | Dipakai oleh `getDocumentHistory`. User hanya butuh list versi (tanggal, nomor). Tapi query fetch semua signatures + packages per versi. 10 versi × 5 signatures = 50+ rows JOIN tidak perlu. | Buat `findHistoryByDocumentId` yang hanya `select: { id, createdAt, url, hash, userId }`. `getDocumentHistory` sekarang pakai method ini. |
| QP-7 | `[x]` | 🟢 | `findByUserAndHash` — no standalone index on `hash` | `PrismaVersionRepository.js:findByUserAndHash` | Schema punya `@@unique([documentId, hash])` tapi tidak ada index standalone di `hash`. Query filter by `hash` + nested document relation → potential seq scan di tabel besar. | Tambah `@@index([hash])` di `DocumentVersion` model di `schema.prisma`. |

---

## 4. Schema / Index

| ID | Status | Priority | Issue | Lokasi | Detail | Solusi |
|---|---|---|---|---|---|---|
| QP-8 | `[x]` | 🟢 | Missing index `DocumentVersion.hash` | `prisma/schema.prisma` (model DocumentVersion) | Composite unique `[documentId, hash]` ada, tapi standalone `hash` index tidak. Query dedup yang filter by `hash` + JOIN ke `document` tidak bisa pakai composite index efisien (leading column = `documentId`, bukan `hash`). | Tambah `@@index([hash])` di model `DocumentVersion`. Migration ringan, zero downtime. |
| QP-9 | `[x]` | 🟢 | Missing index `PackageDocument(packageId, docVersionId)` | `prisma/schema.prisma` (model PackageDocument) | `updatePackageDocumentVersion` query by `packageId + docVersionId` tapi tidak ada composite index. Saat ini hanya ada `@@index([packageId])` dan `@@index([docVersionId])` terpisah. | Tambah `@@index([packageId, docVersionId])`. |

---

## Ringkasan Effort & Impact

| Priority | Items | Total Effort | Expected Impact |
|---|---|---|---|
| 🔴 High | QP-1, QP-2 | ~15 menit | Reduce round-trips 15→1 (signing), 2N→N (version update) |
| 🟡 Medium | QP-3, QP-4, QP-5, QP-6 | ~1.5 jam | Reduce payload size 50-80%, faster detail page load |
| 🟢 Low | QP-7, QP-8, QP-9 | ~15 menit (+ migration) | Preventif untuk scale >10k dokumen |

---

## Urutan Eksekusi Rekomendasi

```
QP-1 + QP-2  [🔴, 15 menit]  ──► Langsung, tanpa migration
     │
QP-3 + QP-6  [🟡, 45 menit]  ──► Refactor query, tanpa migration
     │
QP-4 + QP-5  [🟡, 45 menit]  ──► Refactor findById, perlu update caller
     │
QP-7 + QP-8 + QP-9  [🟢, 15 menit + migration]  ──► Batch dalam 1 migration
```

---

## Catatan

- Semua fix di atas **tidak mengubah behavior** — hanya efisiensi.
- QP-4 dan QP-5 mungkin memerlukan penyesuaian di frontend jika response shape berubah (lazy-load signatures).
- QP-7/QP-8/QP-9 memerlukan Prisma migration (`npx prisma migrate dev`), tapi zero-downtime karena hanya `CREATE INDEX`.
- Benchmark sebelum/sesudah disarankan untuk QP-1 dan QP-3 (pakai `prisma.$queryRaw` + `EXPLAIN ANALYZE` di dev).
