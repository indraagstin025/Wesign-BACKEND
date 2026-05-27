# Document Versioning untuk Personal dan Group

## Tujuan

Menerapkan fitur document versioning yang user-facing hanya untuk:

- Personal signing.
- Group / MultiSign finalization.

Package signing tidak perlu punya fitur version history/rollback di UI. Namun secara teknis `PackageDocument` saat ini masih bergantung ke `DocumentVersion`, jadi package tetap boleh membuat `DocumentVersion` sebagai detail internal storage, tetapi harus dikecualikan dari fitur riwayat versi dokumen.

## Kondisi Saat Ini

Model `DocumentVersion` sudah menjadi pusat versi file PDF:

| Flow | Kondisi saat ini |
| --- | --- |
| Upload personal | Membuat `Document` + `DocumentVersion` awal |
| Personal signing | Membuat `DocumentVersion` final baru dan update `Document.currentVersionId` |
| Upload group document | Membuat `Document` + `DocumentVersion` awal dengan `groupId` |
| Group finalize | Membuat `DocumentVersion` final baru dan update `Document.currentVersionId` |
| Package signing | Membuat `DocumentVersion` baru per item package dan update `PackageDocument.docVersionId` |

Artinya fondasi versioning sudah ada. Yang perlu dirapikan adalah batas fitur, metadata versi, akses endpoint, UI, dan rollback behavior.

## Keputusan Arsitektur

### 1. Package tetap memakai `DocumentVersion` internal

Jangan refactor package agar tidak memakai `DocumentVersion`, karena:

- `PackageDocument.docVersionId` wajib mengarah ke `DocumentVersion`.
- PDF signing worker/outcome sudah memakai pola create version untuk hasil final.
- Menghapus `DocumentVersion` dari package akan menjadi refactor besar dan berisiko.

Yang dilakukan:

- Package item tetap `Document.type = PackageItem`.
- Package item tidak muncul di daftar dokumen personal.
- Package item tidak muncul di halaman version history.
- Endpoint rollback/delete version menolak dokumen `PackageItem`.

### 2. Personal dan Group punya version history yang eksplisit

Personal dan Group boleh menampilkan:

- V1 original/uploaded.
- V2 signed/final.
- Versi berikutnya jika kelak ada re-signing/re-finalization yang valid.

Untuk tahap awal, versioning tidak perlu mengizinkan banyak revisi manual. Cukup tampilkan riwayat dan rollback sesuai rule yang aman.

## Perubahan Model Database

### Opsi MVP

Tidak wajib migration baru. Bisa memakai field existing:

| Field | Pemakaian |
| --- | --- |
| `Document.currentVersionId` | Versi aktif |
| `DocumentVersion.createdAt` | Urutan versi |
| `DocumentVersion.hash` | Hash file versi itu |
| `DocumentVersion.signedFileHash` | Hash PDF final signed |
| `DocumentVersion.auditTrailUrl` | Audit trail terpisah bila ada |
| `DocumentVersion.scopeKind` | `personal`, `group`, `packageItem` |
| `Document.type` | Exclude `PackageItem` dari fitur user-facing |

### Opsi Rekomendasi

Tambahkan metadata kecil agar UI dan policy tidak menebak-nebak dari hash/status:

```prisma
enum DocumentVersionKind {
  original
  personal_signed
  group_final
  package_internal
}

model DocumentVersion {
  // field existing...
  versionKind DocumentVersionKind @default(original) @map("version_kind")
  versionLabel String? @map("version_label")
  createdById String? @map("created_by_id") @db.Uuid
  createdBy User? @relation("DocumentVersionCreatedBy", fields: [createdById], references: [id], onDelete: SetNull)

  @@index([documentId, versionKind])
}

model User {
  // field existing...
  createdDocumentVersions DocumentVersion[] @relation("DocumentVersionCreatedBy")
}
```

Catatan:

- `createdById` tidak menggantikan `userId`; `userId` tetap bisa berarti uploader/owner lama.
- `versionKind` membuat Package bisa tetap punya versi internal tetapi tidak ikut UI versioning.
- Kalau ingin perubahan minimal, `versionKind` saja sudah cukup. `versionLabel` dan `createdById` bisa menyusul.

## Mapping `versionKind`

| Flow | `versionKind` |
| --- | --- |
| Upload personal | `original` |
| Personal signing final | `personal_signed` |
| Upload group document | `original` |
| Group finalization | `group_final` |
| Package upload / package signing | `package_internal` |

## Backend Implementation

### Phase 1 - Policy Helper

Buat helper domain agar rule tidak tersebar.

File baru:

`src/domain/DocumentVersionPolicy.js`

Isi:

```js
import { DOCUMENT_TYPES } from "../config/constants.js";

export const USER_FACING_VERSION_SCOPES = Object.freeze({
  PERSONAL: "personal",
  GROUP: "group",
});

export function isPackageDocument(document) {
  return document?.type === DOCUMENT_TYPES.PACKAGE_ITEM;
}

export function canUseVersionHistory(document) {
  if (!document) return false;
  if (isPackageDocument(document)) return false;
  return document.groupId ? true : true;
}

export function resolveVersionKind({ document, flow }) {
  if (isPackageDocument(document) || flow === "package") return "package_internal";
  if (flow === "personal_sign") return "personal_signed";
  if (flow === "group_finalize") return "group_final";
  return "original";
}
```

Jika tidak menambah `versionKind`, helper tetap dipakai untuk guard Package.

### Phase 2 - Repository

Update `PrismaVersionRepository.create(data)` agar menerima metadata opsional:

```js
versionKind: data.versionKind || resolveVersionKind(...),
versionLabel: data.versionLabel || null,
createdById: data.createdById || data.userId || null,
```

Update method history:

```js
findHistoryByDocumentId(documentId, { includeInternal = false } = {})
```

Filter:

- Default `includeInternal = false`.
- Jika ada `versionKind`, exclude `package_internal`.
- Jika tanpa `versionKind`, exclude lewat `document.type != PackageItem`.

Return shape history sebaiknya stabil:

```js
{
  id,
  versionNumber,
  versionKind,
  versionLabel,
  createdAt,
  hash,
  signedFileHash,
  auditTrailUrl,
  isCurrent,
  canRollback,
  canDelete
}
```

### Phase 3 - Personal Signing Outcome

File terkait:

- `src/services/signatureService.js`
- `src/workers/signingOutcomeHandlers.js`
- `src/repository/prisma/PrismaVersionRepository.js`

Saat create final version personal, set:

```js
await versionRepository.create({
  documentId,
  userId,
  createdById: userId,
  versionKind: "personal_signed",
  versionLabel: "Signed version",
  url: publicUrl,
  hash: signedFileHash,
  signedFileHash,
  auditTrailUrl,
});
```

Jika sync legacy path masih aktif, samakan juga metadata-nya agar hasil sync/job tidak berbeda.

### Phase 4 - Group Finalization Outcome

File terkait:

- `src/application/group-documents/GroupDocumentUseCases.js`
- `src/workers/signingOutcomeHandlers.js`
- `src/repository/prisma/PrismaVersionRepository.js`

Saat create final version group, set:

```js
await versionRepository.create({
  documentId,
  userId,
  createdById: userId,
  versionKind: "group_final",
  versionLabel: "Group finalized version",
  url: publicUrl,
  hash: signedFileHash,
  signedFileHash,
  auditTrailUrl,
});
```

Tambahkan cache invalidation untuk group document detail/history bila ada cache terkait.

### Phase 5 - Package Guard

File terkait:

- `src/application/packages/PackageUseCases.js`
- `src/repository/prisma/PrismaPackageRepository.js`
- `src/workers/signingOutcomeHandlers.js`

Saat package membuat version, set:

```js
versionKind: "package_internal",
versionLabel: "Package internal signed file",
```

Tambahkan guard di endpoint document version:

- `GET /api/documents/:documentId/versions`
- `DELETE /api/documents/:documentId/versions/:versionId`
- `PUT /api/documents/:documentId/versions/:versionId/use`
- `GET /api/documents/:documentId/versions/:versionId/file`

Jika `document.type === PackageItem`, return `400 BadRequest`:

```text
Riwayat versi tidak tersedia untuk dokumen paket.
```

### Phase 6 - Group Version Routes

Saat ini route version berada di `documentRoutes`. Karena `DocumentUseCases._verifyAccess` sudah bisa membaca akses group, route existing bisa dipakai untuk group document juga.

Tetapi untuk frontend lebih jelas bila dibuat wrapper service di group:

Backend tetap:

```http
GET /api/documents/:documentId/versions
GET /api/documents/:documentId/versions/:versionId/file
PUT /api/documents/:documentId/versions/:versionId/use
DELETE /api/documents/:documentId/versions/:versionId
```

Frontend group cukup memanggil endpoint yang sama dari halaman group detail.

Optional endpoint alias:

```http
GET /api/groups/:groupId/documents/:documentId/versions
PUT /api/groups/:groupId/documents/:documentId/versions/:versionId/use
```

Alias ini lebih eksplisit, tapi tidak wajib. Jika dibuat, controller harus validasi `groupId` agar dokumen benar-benar milik group tersebut.

## Rollback Policy

### Personal

MVP saat ini:

- Hanya boleh rollback ke V1/original.
- Semua versi turunan dihapus.
- File cleanup dilakukan setelah DB commit.

Rekomendasi jangka panjang:

- Izinkan rollback ke versi mana pun yang bukan package internal.
- Jangan langsung hapus versi setelah rollback; cukup pindahkan `currentVersionId`.
- Kalau user ingin bersih-bersih, pakai `DELETE version` terpisah.

Lebih aman:

```text
Rollback = switch currentVersionId
Delete version = hapus versi non-current
```

Dengan cara ini rollback tidak berat dan tidak rentan timeout.

### Group

Rule yang disarankan:

- Hanya admin group atau uploader document yang boleh rollback.
- Rollback group completed ke original akan mengubah status dokumen menjadi `pending`.
- Semua tanda tangan final lama sebaiknya dianggap tidak aktif untuk version baru.
- Emit socket `group_document_update`.
- Buat audit log `ROLLBACK_GROUP_DOCUMENT_VERSION`.

Untuk MVP, samakan dulu dengan Personal:

- rollback ke V1/original saja;
- hapus versi turunan;
- clear `signedFileUrl`;
- status kembali `pending`.

Namun untuk jangka panjang, lebih baik rollback hanya switch `currentVersionId`, bukan delete.

## Frontend Implementation

### Personal

Folder:

`WeSign_Frontend-version2/src/features/documents` atau lokasi service dokumen existing.

Yang diperlukan:

- Service:
  - `getDocumentVersions(documentId)`
  - `getDocumentVersionFile(documentId, versionId, purpose)`
  - `useDocumentVersion(documentId, versionId)`
  - `deleteDocumentVersion(documentId, versionId)`
- UI:
  - tab/panel "Riwayat Versi"
  - badge current version
  - tombol preview/download versi
  - tombol rollback untuk versi yang boleh
  - tombol delete untuk versi non-current

### Group

Folder:

`WeSign_Frontend-version2/src/features/groups`

Yang diperlukan:

- Di `GroupDetailPage` atau detail dokumen group, tampilkan panel "Riwayat Versi".
- Pakai service dokumen yang sama.
- Aksi rollback/delete hanya tampil untuk admin group/uploader.
- Setelah rollback:
  - refetch group detail;
  - refetch document versions;
  - listen socket `group_document_update` agar user lain ikut update.

### Package

Tidak perlu UI version history.

Guard frontend:

- Jangan tampilkan menu "Riwayat Versi" untuk `type === "PackageItem"`.
- Jangan panggil endpoint versions dari halaman package.

## Task Checklist

| Status | Priority | Task | Area |
| --- | --- | --- | --- |
| Todo | Critical | Putuskan apakah memakai `versionKind` migration atau MVP tanpa migration | Backend |
| Todo | Critical | Tambah guard `PackageItem` pada endpoint version history/rollback/delete/file | Backend |
| Todo | Critical | Pastikan personal signing job dan sync path create version dengan metadata yang sama | Backend |
| Todo | Critical | Pastikan group finalize job dan sync path create version dengan metadata yang sama | Backend |
| Todo | High | Tambah `findHistoryByDocumentId` response shape dengan `isCurrent`, `canRollback`, `canDelete` | Backend |
| Todo | High | Tambah rollback group document policy dan akses admin/uploader | Backend |
| Todo | High | Emit socket setelah group rollback berhasil | Backend |
| Todo | Medium | Tambah UI version history personal | Frontend |
| Todo | Medium | Tambah UI version history group | Frontend |
| Todo | Medium | Sembunyikan version history untuk package item | Frontend |
| Todo | Medium | Tambah audit log untuk rollback personal/group | Backend |
| Todo | Low | Tambah alias route group versions bila ingin URL lebih eksplisit | Backend |
| Todo | Low | Tambah cleanup cron untuk orphan file versi lama jika delete file gagal | Backend |

## Test Plan

### Personal

1. Upload dokumen personal.
2. Cek history berisi V1 original.
3. Sign personal.
4. Cek history berisi V1 original + V2 signed.
5. Preview/download V1 dan V2.
6. Rollback ke V1.
7. Pastikan `Document.currentVersionId` balik ke V1.
8. Pastikan file aktif adalah file original.

### Group

1. Upload dokumen group.
2. Cek history berisi V1 original.
3. Tambahkan signer dan finalisasi group.
4. Cek history berisi V1 original + V2 group final.
5. Preview/download V1 dan V2.
6. Rollback sebagai admin group.
7. Pastikan status kembali `pending`.
8. Pastikan member group menerima update realtime setelah rollback.

### Package

1. Upload package.
2. Sign package.
3. Pastikan package tetap sukses.
4. Pastikan dokumen package item tidak menampilkan UI history versi.
5. Jika endpoint version dipanggil manual untuk package item, harus return `400`.

## Rekomendasi Urutan Eksekusi

1. Implement guard PackageItem dulu.
2. Tambahkan metadata `versionKind` jika siap migration.
3. Rapikan response history.
4. Pasang UI personal.
5. Pasang UI group.
6. Baru perluas rollback group.

Urutan ini aman karena tidak mengganggu worker signing dan tidak mengubah behavior package signing yang sudah jalan.
