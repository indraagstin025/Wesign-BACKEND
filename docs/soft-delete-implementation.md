# Implementasi Soft Delete — DigiSign Backend

> **Branch**: `fix/schema-cleanup`  
> **Status**: Proposal  
> **Prioritas**: Medium  
> **Effort**: ~3-4 jam  

---

## 1. Latar Belakang

Saat ini semua operasi delete di DigiSign adalah **hard delete** (`onDelete: Cascade`). Untuk aplikasi tanda tangan digital, ini bermasalah karena:

- Dokumen yang sudah ditandatangani secara hukum seharusnya **tidak bisa dihapus permanen**
- Audit trail menjadi tidak lengkap jika dokumen/signature dihapus
- Tidak ada mekanisme "undo" jika user tidak sengaja hapus
- Compliance requirement: bukti tanda tangan harus bisa diakses kapan saja

---

## 2. Model yang Perlu Soft Delete

| Model | Alasan | Prioritas |
|-------|--------|-----------|
| `Document` | Dokumen yang sudah signed = bukti hukum | **High** |
| `SignatureGroup` | Bukti tanda tangan grup | **High** |
| `SignaturePersonal` | Bukti tanda tangan personal | **High** |
| `SigningPackage` | Package berisi dokumen signed | Medium |
| `DocumentVersion` | Versi dokumen (file history) | Medium |
| `Group` | Grup bisa di-restore jika salah hapus | Low |

---

## 3. Progress Tracker

| ID | Status | Item | Lokasi | Effort |
|----|--------|------|--------|--------|
| SD-1 | `[x]` | Tambah kolom `deletedAt` di schema (Document, SignatureGroup, SignaturePersonal) | `prisma/schema.prisma` | 10m |
| SD-2 | `[x]` | Buat migration | `prisma/migrations/` | 5m |
| SD-3 | `[x]` | Buat Prisma middleware untuk auto-filter `deletedAt: null` | `src/infrastructure/prisma/softDeleteMiddleware.js` | 30m |
| SD-4 | `[x]` | Update `PrismaDocumentRepository` — tambah restore/hardDelete/findDeleted | `src/repository/prisma/PrismaDocumentRepository.js` | 30m |
| SD-5 | `[ ]` | Update `PrismaSignatureRepository` — ganti `delete` → set `deletedAt` | `src/repository/prisma/PrismaSignatureRepository.js` | 20m |
| SD-6 | `[ ]` | Update `PrismaGroupSignatureRepository` — ganti `delete` → set `deletedAt` | `src/repository/prisma/PrismaGroupSignatureRepository.js` | 20m |
| SD-7 | `[x]` | Tambah method `restore(id)` di repository | Repository files | 15m |
| SD-8 | `[x]` | Tambah method `hardDelete(id)` untuk admin/cron cleanup | Repository files | 15m |
| SD-9 | `[x]` | Update admin controller — tambah endpoint restore & permanent delete | `src/controllers/adminController.js` | 30m |
| SD-10 | `[x]` | Tambah cron job: hard delete records > 30 hari di trash | `src/cron/cleanupDeletedRecords.js` | 20m |
| SD-11 | `[x]` | Guard: block delete dokumen yang sudah `COMPLETED` (signed) | `DocumentUseCases.js`, `GroupDocumentUseCases.js` | 15m |
| SD-12 | `[ ]` | Update tests | `__test__/` | 30m |

---

## 4. Perubahan Schema

```prisma
model Document {
  // ... existing fields ...
  deletedAt DateTime? @map("deleted_at")
  
  @@index([deletedAt])  // untuk filter query
}

model SignatureGroup {
  // ... existing fields ...
  deletedAt DateTime? @map("deleted_at")
}

model SignaturePersonal {
  // ... existing fields ...
  deletedAt DateTime? @map("deleted_at")
}
```

---

## 5. Prisma Middleware (Auto-filter)

```javascript
// src/infrastructure/prisma/softDeleteMiddleware.js

const SOFT_DELETE_MODELS = ['Document', 'SignatureGroup', 'SignaturePersonal'];

export function applySoftDeleteMiddleware(prisma) {
  // Auto-filter: semua findMany/findFirst/findUnique otomatis exclude deleted
  prisma.$use(async (params, next) => {
    if (!SOFT_DELETE_MODELS.includes(params.model)) return next(params);

    // Override delete → soft delete
    if (params.action === 'delete') {
      params.action = 'update';
      params.args.data = { deletedAt: new Date() };
      return next(params);
    }

    if (params.action === 'deleteMany') {
      params.action = 'updateMany';
      if (params.args.data) {
        params.args.data.deletedAt = new Date();
      } else {
        params.args.data = { deletedAt: new Date() };
      }
      return next(params);
    }

    // Auto-filter pada read operations
    if (['findFirst', 'findMany', 'findUnique', 'count'].includes(params.action)) {
      if (!params.args) params.args = {};
      if (!params.args.where) params.args.where = {};

      // Skip filter jika explicitly include deleted (untuk admin)
      if (params.args.where.deletedAt !== undefined) return next(params);

      params.args.where.deletedAt = null;
    }

    return next(params);
  });
}
```

---

## 6. Repository Pattern

```javascript
// Di PrismaDocumentRepository.js

/**
 * Soft delete — set deletedAt timestamp.
 * Dokumen masih ada di DB tapi tidak muncul di query normal.
 */
async softDelete(documentId) {
  return this.prisma.document.update({
    where: { id: documentId },
    data: { deletedAt: new Date() },
  });
}

/**
 * Restore dokumen yang di-soft-delete.
 * Hanya bisa dilakukan oleh admin.
 */
async restore(documentId) {
  return this.prisma.document.update({
    where: { id: documentId },
    data: { deletedAt: null },
  });
}

/**
 * Hard delete — hapus permanen dari DB.
 * Hanya untuk cron cleanup atau super admin.
 */
async hardDelete(documentId) {
  return this.prisma.document.delete({
    where: { id: documentId },
  });
}

/**
 * Cari dokumen yang sudah di-delete (untuk admin trash view).
 */
async findDeleted(userId, { page = 1, limit = 10 } = {}) {
  const skip = (page - 1) * limit;
  const [data, total] = await this.prisma.$transaction([
    this.prisma.document.findMany({
      where: { userId, deletedAt: { not: null } },
      orderBy: { deletedAt: 'desc' },
      skip,
      take: limit,
    }),
    this.prisma.document.count({
      where: { userId, deletedAt: { not: null } },
    }),
  ]);
  return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
}
```

---

## 7. Business Rules

### 7.1 Kapan soft delete dipakai

| Aksi | Behavior |
|------|----------|
| User hapus dokumen `draft` | Soft delete — bisa di-restore 30 hari |
| User hapus dokumen `pending` | Soft delete — signer yang belum TTD di-notify |
| User hapus dokumen `completed` | **BLOCKED** — dokumen signed tidak boleh dihapus |
| Admin force delete | Soft delete — masuk trash admin |
| Cron cleanup (>30 hari di trash) | Hard delete + hapus file dari storage |

### 7.2 Guard untuk dokumen signed

```javascript
// Di documentService.deleteDocument atau groupDocumentService
if (document.status === 'completed') {
  throw DocumentError.Forbidden(
    'Dokumen yang sudah ditandatangani tidak dapat dihapus.'
  );
}
```

---

## 8. API Endpoints (Admin)

| Method | Endpoint | Deskripsi |
|--------|----------|-----------|
| GET | `/api/admin/trash` | List dokumen di trash (paginated) |
| POST | `/api/admin/trash/:id/restore` | Restore dokumen dari trash |
| DELETE | `/api/admin/trash/:id/permanent` | Hard delete (super admin only) |

---

## 9. Cron Job: Cleanup

```javascript
// src/cron/cleanupDeletedRecords.js
// Jalan setiap hari jam 02:00

const RETENTION_DAYS = 30;

async function cleanupDeletedRecords(prisma, fileStorage) {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);

  // 1. Cari dokumen yang sudah > 30 hari di trash
  const expiredDocs = await prisma.document.findMany({
    where: { deletedAt: { lt: cutoff, not: null } },
    include: { versions: true },
  });

  // 2. Hapus file dari storage
  for (const doc of expiredDocs) {
    for (const version of doc.versions) {
      await fileStorage.deleteFile(version.url).catch(() => {});
    }
  }

  // 3. Hard delete dari DB (cascade akan hapus versions, signatures, dll)
  const result = await prisma.document.deleteMany({
    where: { deletedAt: { lt: cutoff, not: null } },
  });

  console.log(`[Cleanup] Hard deleted ${result.count} expired documents.`);
}
```

---

## 10. Dampak ke Frontend

| Perubahan | Detail |
|-----------|--------|
| Tidak ada perubahan breaking | Semua endpoint existing tetap sama behavior-nya |
| Opsional: Trash page di admin | Bisa ditambahkan nanti untuk melihat dokumen yang dihapus |
| Opsional: "Undo" toast | Setelah delete, tampilkan toast dengan tombol "Undo" (panggil restore) |

---

## 11. Risiko & Mitigasi

| Risiko | Mitigasi |
|--------|----------|
| Query jadi lebih lambat (filter `deletedAt: null`) | Index pada `deletedAt` + Prisma middleware otomatis |
| Middleware miss edge case | Test coverage untuk semua CRUD operation |
| Storage membengkak (file tidak langsung dihapus) | Cron cleanup 30 hari + monitoring disk usage |
| Cascade delete tidak lagi bekerja otomatis | Manual cascade di soft delete (hapus child records juga) |

---

## 12. Urutan Eksekusi

```
SD-1 + SD-2 (schema + migration)     →  10 menit
SD-3 (middleware)                     →  30 menit
SD-4 + SD-5 + SD-6 (repository)      →  1 jam
SD-7 + SD-8 (restore + hardDelete)   →  30 menit
SD-9 (admin endpoints)               →  30 menit
SD-10 (cron)                          →  20 menit
SD-11 (guard completed docs)          →  15 menit
SD-12 (tests)                         →  30 menit
                                      ─────────────
                                      Total: ~3.5 jam
```

Bisa dikerjakan dalam 1 PR. Tidak ada breaking change ke frontend.
