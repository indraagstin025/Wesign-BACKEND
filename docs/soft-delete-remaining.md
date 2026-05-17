# Soft Delete — Sisa Implementasi

> **Tanggal**: 15 Mei 2026  
> **Status**: ✅ COMPLETED  
> **Prasyarat**: Branch `fix/schema-cleanup` (soft delete dasar sudah jalan)

---

## Yang Sudah Selesai ✅

- [x] Schema: `deletedAt` di Document, SignatureGroup, SignaturePersonal
- [x] Prisma Extension: auto-filter + intercept delete
- [x] Backend: `deleteDocument` & `deleteGroupDocument` → soft delete
- [x] Backend: User trash API (`GET /documents/trash`, `POST /trash/:id/restore`)
- [x] Backend: Admin trash API (`GET /admin/trash`, restore, permanent delete)
- [x] Backend: Cron cleanup 30 hari
- [x] Frontend Documents: Tab "Terhapus" + restore + trash count badge

---

## Yang Belum Diimplementasikan

### 1. Package Soft Delete (Backend)

| ID | Status | Item | Detail |
|----|--------|------|--------|
| PKG-1 | `[x]` | Tambah `deletedAt` di `SigningPackage` schema | Agar package bisa di-restore |
| PKG-2 | `[x]` | Migration | `ALTER TABLE signing_packages ADD COLUMN deleted_at TIMESTAMP(3)` (`20260515100000_add_soft_delete_to_signing_package`) |
| PKG-3 | `[x]` | Tambah `signingPackage` ke Prisma Extension | Auto-filter + intercept delete |
| PKG-4 | `[x]` | Update `PackageUseCases.deletePackage` | Soft delete paket + dokumen turunan, file TIDAK dihapus |
| PKG-5 | `[x]` | Tambah endpoint `GET /api/packages/trash` | List package terhapus milik user |
| PKG-6 | `[x]` | Tambah endpoint `POST /api/packages/trash/:id/restore` | Restore package + semua dokumennya |

**Catatan implementasi**:
- `SigningPackage.delete` di-intercept oleh `softDeleteMiddleware` → set `deletedAt`. `PackageDocument` & relasinya tidak ikut ter-cascade karena yang ter-update hanya kolom `deleted_at` (bukan DELETE row).
- Saat restore: 1 transaction → set `deleted_at = NULL` di paket DAN di semua `Document` turunan (di-resolve via `package_documents → document_versions → documents`).
- File storage TIDAK pernah disentuh di flow soft-delete. Cron `cleanupDeletedRecords` (jadwal harian 02:00) sudah diperluas untuk hard-delete paket expired > 30 hari.
- `FIX-3` (deletePackage masih hapus file) ikut selesai bersama PKG-4.

---

### 2. Frontend Package — Tab Terhapus + Restore

| ID | Status | Item | Detail |
|----|--------|------|--------|
| FE-PKG-1 | `[x]` | Tambah API calls di `packageService.js` | `getMyTrashPackages`, `restoreMyPackage` |
| FE-PKG-2 | `[x]` | Tambah tab "Terhapus" di `PackagesPage.jsx` | Sama pattern dengan Documents |
| FE-PKG-3 | `[x]` | Tombol "Restore" di dropdown aksi (trash mode) | `PackageTable` menerima prop `isTrashMode`; dropdown menu menampilkan "Pulihkan Paket" + "Info Detail" saat trash |
| FE-PKG-4 | `[x]` | Trash count badge | Hook `usePackages` expose `trashCount` lewat fetch terpisah ke `/packages/trash?limit=1` |

---

### 3. Frontend Group — Info Restore

| ID | Status | Item | Detail |
|----|--------|------|--------|
| FE-GRP-1 | `[x]` | Toast setelah delete dokumen grup | `useGroupDetailPage.handleDelete` menampilkan toast clickable yang navigasi ke `/dashboard/documents?status=trash`. `useDocuments` di-update untuk baca `status` dari URL search params + sync URL ⇄ state. |
| FE-GRP-2 | `[x]` | Tab "Terhapus" di GroupDetailPage | Collapsible section muncul otomatis bila `trashCount > 0`. List dokumen + tombol "Pulihkan". Backend: `GET /groups/:id/documents/trash` + `POST /groups/:id/documents/trash/:docId/restore`. |

**Catatan**: Dokumen grup yang dihapus sudah otomatis soft delete. Sebelumnya dokumen grup ikut muncul di Brankas Dokumen → Terhapus, namun ini menimbulkan ambiguitas (tab Brankas reguler sudah filter `groupId: null`, tab Terhapus seharusnya konsisten). Sekarang `documentRepository.findDeleted` menerima opsi `scope` (default `'all'` untuk admin trash, `'personal'` untuk user trash via `getMyDeletedDocuments`). Dokumen grup & PackageItem yang ke-soft-delete tidak lagi muncul di Brankas → Terhapus, sehingga **FE-GRP-2 menjadi prerequisite** kalau user ingin bisa restore dokumen grup. Sementara, restore dokumen grup hanya bisa dilakukan oleh super-admin via admin trash, atau perlu UI baru di GroupDetailPage. `restoreMyDocument` juga ditambah guard yang menolak restore dokumen group/PackageItem (defense-in-depth).

---

### 4. Backend — Perbaikan Kecil

| ID | Status | Item | Detail |
|----|--------|------|--------|
| FIX-1 | `[x]` | `findDeleted` di repository perlu bypass extension | Verified: extension cek `if (where.deletedAt === undefined)` sebelum inject filter. `findDeleted` pakai `deletedAt: { not: null }` → `!== undefined` → extension skip. Bypass benar. |
| FIX-2 | `[x]` | Test: pastikan `findUnique` untuk dokumen deleted masih bisa diakses | Verified: extension TIDAK intercept `findUnique` (hanya findFirst/findMany/count). `findDeletedById` pakai `findFirst` + explicit `deletedAt: { not: null }` → bypass benar. |
| FIX-3 | `[x]` | `deletePackage` saat ini masih hapus file dari storage | Sudah di-fix bersama PKG-4: file TIDAK dihapus saat soft delete; cron cleanup yang akan hapus setelah 30 hari. |

---

## Urutan Eksekusi Rekomendasi

```
1. PKG-1 → PKG-4 (Backend package soft delete)     ~1 jam
2. PKG-5 → PKG-6 (Backend package trash API)       ~30 menit
3. FE-PKG-1 → FE-PKG-4 (Frontend package trash)    ~1 jam
4. FE-GRP-1 (Toast info di group)                   ~10 menit
5. FIX-1 → FIX-3 (Perbaikan kecil)                 ~30 menit
                                                    ──────────
                                                    Total: ~3 jam
```

---

## Arsitektur Restore Package

Ketika package di-restore:
1. Set `SigningPackage.deletedAt = null`
2. Set `Document.deletedAt = null` untuk semua dokumen yang terkait (via `PackageDocument` join)
3. Relasi `PackageDocument` harus tetap utuh (tidak boleh di-cascade-delete)

**Perubahan yang diperlukan**:
- `SigningPackage` → `onDelete` pada relasi `PackageDocument` harus **TIDAK** cascade jika package di-soft-delete
- Atau: soft delete package = soft delete semua `Document` yang terkait (tanpa hapus `PackageDocument` record)

Pendekatan paling aman: **jangan cascade delete `PackageDocument`** saat soft delete. Hanya set `deletedAt` di `SigningPackage`. Dokumen tetap ada (sudah soft delete sendiri). Saat restore, cukup null-kan `deletedAt` di package — dokumen yang terkait bisa di-restore terpisah atau otomatis.
