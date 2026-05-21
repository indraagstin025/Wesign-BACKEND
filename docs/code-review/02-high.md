# 🟠 High Issues (11)

Operasi multi-step tanpa transaksi, query N+1, security defense-in-depth yang lemah. Direkomendasikan diperbaiki di sprint berikutnya setelah Critical.

[← Kembali ke index](./README.md)

---

## Progress Tracker

**Branch:** `fix/sprint2-high`
**Target merge:** `fix/sprint1-critical` → `main`

### Bagian 2.1 — Atomicity

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| [H-1](#h-1) | Race condition `signDocument` (pendingCount stale) | ✅ Selesai | `services/groupSignatureService.js` | 1-2 jam | `80f7a37` |
| [H-2](#h-2) | `signDocument` partial state saat error | ✅ Selesai | `services/groupSignatureService.js` | 1 jam | `80f7a37` |
| [H-3](#h-3) | `useOldVersion` non-atomic + file delete order | ✅ Selesai | `application/documents/DocumentUseCases.js` | 2 jam | `bf5d580` |
| [H-4](#h-4) | `signPackage` non-atomic per dokumen | ✅ Selesai | `application/packages/PackageUseCases.js` | 3 jam | `ecf21c5` |

### Bagian 2.2 — Performance

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| [H-5](#h-5) | N+1 query `validateSignerMembership` | ✅ Selesai | `application/group-documents/GroupDocumentUseCases.js` | 30 min | `bfcd5dc` |
| [H-6](#h-6) | Over-fetch `documentRepository.findById` | ✅ Selesai | `repository/prisma/PrismaDocumentRepository.js` | 2 jam | `75adb9e` |
| [H-11](#h-11) | `findAllDocuments` admin no pagination | ✅ Selesai | `repository/prisma/PrismaAdminRepository.js` | 30 min | `fdd4a97` |

### Bagian 2.3 — Bug & Security

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| [H-7](#h-7) | Regenerasi signed URL tiap request | ✅ Selesai | `services/signatureAssetService.js` | 1 jam | `3d1dec7` |
| [H-8](#h-8) | Race `setDefault(null)` di signature asset | ✅ Selesai | `services/signatureAssetService.js` | 30 min | `4306c41` |
| [H-9](#h-9) | Mass-assignment `documentRepository.update` | ✅ Selesai | `repository/prisma/PrismaDocumentRepository.js` | 1 jam | `0b98073` |
| [H-10](#h-10) | Refresh token reuse detection terlalu agresif | ✅ Selesai | `repository/prisma/PrismaAuthRepository.js` | 1-2 jam | `388f42e` |

**Legend:** ⬜ Belum · 🟡 Progress · ✅ Selesai · ⛔ Blocked

### Validation Checklist

- [ ] Concurrent sign 2+ user → admin dapat 1 notif (bukan ganda)
- [ ] Sign personal/group/package → audit log + status signer atomic (rollback bila salah satu gagal)
- [ ] Rollback `useOldVersion` → DB & file fisik konsisten setelah error simulasi
- [ ] `validateSignerMembership` 10 signer → 1 query (bukan 10) — verify via Prisma query log
- [ ] `GET /api/admin/documents?page=1&limit=10` return paginated response
- [ ] `signatureAsset` upload baru → hanya 1 row dengan `isDefault: true` per type
- [ ] Multi-tab refresh token tidak revoke semua sesi
- [ ] `documentRepository.update` tolak field non-whitelist (test dengan `{ userId: "..." }`)

### Catatan Pengerjaan

Update kolom **Status** dan **Commit** di tabel atas saat masing-masing fix selesai. Strategi pengerjaan: dari risiko terendah ke tertinggi (H-8 → H-11 → H-5 → H-9 → H-1 → H-2 → H-6 → H-3 → H-7 → H-4 → H-10).

### Yang Perlu Dilakukan Operator (saat deploy)

#### 1. Database Migration

Sprint 2 menambahkan 1 migration baru:

```bash
npx prisma migrate deploy
```

Migration: `20260518100000_add_refresh_token_revoked_metadata` — tambahkan kolom `revoked_at` dan `replaced_by_id` ke `refresh_tokens`. Idempotent (`ADD COLUMN IF NOT EXISTS`).

#### 2. Breaking API Changes

| Endpoint | Sebelum | Sesudah |
|----------|---------|---------|
| `GET /api/admin/documents` | Response `{count, documents}` (semua, no pagination) | Response `{data, meta}` dengan pagination. Default `page=1, limit=10`. Support `?search=&status=` |

Frontend admin perlu di-update untuk pakai pagination component.

#### 3. Behavior Changes (non-breaking)

- **Group signing concurrent**: 2 user TTD bersamaan tidak akan trigger notif admin ganda (SELECT FOR UPDATE serialization).
- **Multi-tab refresh token**: 2 tab refresh hampir bersamaan (dalam 10 detik) tidak akan revoke semua sesi user. Token replacement akan re-issue ke tab yang kalah race.
- **Signature asset list**: lebih cepat (cache 24h), URL stale TIDAK akan terjadi karena cache invalidate saat asset di-delete.

#### 4. Smoke Test setelah Deploy

| # | Aksi | Expected |
|---|------|----------|
| 1 | Concurrent: 2 user TTD dokumen group bersamaan | Admin dapat 1 notif (bukan ganda) |
| 2 | Sign personal/group/package, simulate DB error di tengah | Audit log + signature consistent (rollback bila salah satu gagal) |
| 3 | Rollback `useOldVersion` dengan storage error simulation | DB konsisten, file orphan akan dibersihkan cron |
| 4 | Assign 10 signer ke dokumen group | 1 query batch (bukan 10) — verify via Prisma query log |
| 5 | `GET /api/admin/documents?page=1&limit=10` | Response shape `{data, meta}` dengan pagination |
| 6 | Upload signature asset baru | Hanya 1 row dengan `isDefault: true` per type (verify di DB) |
| 7 | Multi-tab refresh dalam 10 detik | Tidak revoke semua sesi, kedua tab tetap login |
| 8 | Update document dengan `req.body = {userId: "evil"}` | Field non-whitelist di-reject (silent ignore + warn log) |

#### 5. Rollback Plan

- **H-1, H-2, H-3, H-4** — revert commit, redeploy. Tidak ada perubahan DB struktur.
- **H-5, H-6, H-7, H-8, H-9, H-11** — revert commit cukup, tidak ada side effect di DB.
- **H-10** — revert commit aman. Field `revoked_at` & `replaced_by_id` boleh tetap ada di DB (tidak akan di-write tanpa kode baru).

---

<a id="h-1"></a>
## H-1 · Race condition di `signDocument` — pendingCount stale

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/services/groupSignatureService.js:184-198`

**Deskripsi:**
Sequence:
1. User A finalize signature → `updateStatusToSigned`
2. User B finalize signature di waktu hampir sama → `updateStatusToSigned`
3. Keduanya `countPendingSigners` → bisa keduanya dapat `0` → keduanya emit `isReadyToFinalize: true` dan keduanya panggil `notifyAdminReadyToFinalize`.

**Dampak:** Admin menerima notifikasi WhatsApp ganda. Tidak fatal tapi mengganggu.

**Saran:**
Gunakan transaksi untuk update + count atomic, atau gunakan flag idempotent di document (mis. `notifiedReadyAt: DateTime?`):
```js
await prisma.$transaction(async (tx) => {
  await tx.groupDocumentSigner.updateMany({...});
  const pending = await tx.groupDocumentSigner.count({...});
  if (pending === 0 && !document.notifiedReadyAt) {
    await tx.document.update({ where: {id: documentId}, data: { notifiedReadyAt: new Date() } });
    shouldNotify = true;
  }
});
if (shouldNotify) await notify();
```

---

<a id="h-2"></a>
## H-2 · `signDocument` tidak atomic — partial state saat error

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/services/groupSignatureService.js:165-175`

**Deskripsi:**
Tiga step yang seharusnya atomic dijalankan terpisah:
1. `groupSignatureRepository.create/update` (signature)
2. `groupDocumentSignerRepository.updateStatusToSigned` (status signer)
3. `auditService.log`

Jika step 2 gagal (mis. DB temporarily unavailable), signature sudah tercatat tapi `groupDocumentSigner` masih PENDING — flow signing bisa double-sign atau stuck.

**Dampak:** State inkonsisten. User bisa di-prompt untuk TTD lagi padahal sudah punya signature `final`.

**Saran:** Bungkus step 1+2 di `prisma.$transaction`. Audit log boleh di luar (best-effort).

---

<a id="h-3"></a>
## H-3 · `useOldVersion` tidak pakai transaksi — file fisik bisa hilang sebelum DB sync

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/application/documents/DocumentUseCases.js:267-303`

**Deskripsi:**
Sequence:
1. Update document `currentVersionId = v1.id` (sukses)
2. Loop `signatureRepository.deleteBySignerAndVersion(null, v.id)` (best-effort)
3. `versionRepository.deleteManyByIds(removedVersionIds)` (sukses)
4. Loop `_safeDeleteUploadedFile(v.url)` — jika gagal di tengah, file sebagian terhapus sebagian tidak.

Jika step 1 atau 3 gagal setelah step 4 sebagian jalan → file hilang tapi versi masih di DB → broken records.

**Dampak:** Dokumen broken (versi exist di DB tapi file tidak ada di Backblaze).

**Saran:** Pisahkan tahap "sukses jalankan DB update" dulu (semua di transaksi), baru hapus file fisik di akhir. Jika hapus file fisik gagal, log untuk dibersihkan cron.

---

<a id="h-4"></a>
## H-4 · `signPackage` tidak atomic per dokumen — partial_failure rentan orphan signature

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/application/packages/PackageUseCases.js:298-340` (`_signSinglePackageItem`)

**Deskripsi:**
Per dokumen di paket, sequence:
1. `createPackageSignatures` (insert)
2. `pdfService.generateSignedPdf` (mungkin gagal)
3. `versionRepository.create` (versi baru)
4. `updatePackageDocumentVersion` + `documentRepository.update`

Catch block sudah ada untuk rollback signatures (step 1) bila step 2 gagal. Tapi **jika step 3 atau 4 gagal**, version baru bisa exist tapi `documentRepository.update` tidak. Ini menjadikan satu dokumen di paket "completed" tapi `currentVersionId` belum di-update.

**Dampak:** Dokumen bisa stuck di state tidak konsisten. Retry partial_failure di-handle tapi cleanup tidak komprehensif.

**Saran:** Bungkus step 3+4+`updatePackageDocumentVersion` di `$transaction`. Bila step 3+ gagal, juga rollback signatures dari step 1.

---

<a id="h-5"></a>
## H-5 · `validateSignerMembership` punya N+1 query

- **Kategori:** Performance
- **Lokasi:** `Backend-DigiSign/src/application/group-documents/GroupDocumentUseCases.js:73-90`

**Deskripsi:**
```js
for (const signerId of signerUserIds) {
  const member = await this.groupMemberRepository.findByGroupAndUser(groupId, signerId);
  ...
}
```
Untuk N signer = N round-trip ke DB.

**Dampak:** Saat assign 10 signer = 10 query. Latency naik linier.

**Saran:** Batch query:
```js
const members = await this.groupMemberRepository.findManyByGroupAndUserIds(groupId, signerUserIds);
const validIds = new Set(members.map(m => m.userId));
const invalidSigners = signerUserIds.filter(id => !validIds.has(id));
```
Tambahkan method baru di `PrismaGroupMemberRepository`:
```js
async findManyByGroupAndUserIds(groupId, userIds) {
  return this.prisma.groupMember.findMany({
    where: { groupId, userId: { in: userIds } },
    select: { userId: true }
  });
}
```

---

<a id="h-6"></a>
## H-6 · `documentRepository.findById` over-fetch (heavy include payload)

- **Kategori:** Performance
- **Lokasi:** `Backend-DigiSign/src/repository/prisma/PrismaDocumentRepository.js:177-220`

**Deskripsi:** `findById` selalu include `versions` (semua versi), `currentVersion.signaturesPersonal` (take 100), `currentVersion.signaturesGroup` (take 100), `currentVersion.packages.signatures`, `signerRequests.user`, `group.members`. Untuk dokumen dengan 5 versi × 10 signer, payload ratusan rows hanya untuk render detail dokumen.

**Dampak:** Latency tinggi pada endpoint `GET /api/documents/:id`. Memory pressure pada server.

**Saran:** Buat dua variant: `findById` (full) untuk auth check + `findByIdLean` (select minimal) untuk render. Atau tambahkan parameter `include` opsional. `findByIdSimple` sudah ada — pakai itu di tempat yang tidak butuh signatures detail.

---

<a id="h-7"></a>
## H-7 · `signatureAssetService.getAssets` regenerasi signed URL tiap request

- **Kategori:** Performance
- **Lokasi:** `Backend-DigiSign/src/services/signatureAssetService.js:79-89`

**Deskripsi:**
Setiap kali user buka halaman signing, semua asset di-loop dan tiap asset di-`getSignedUrl` ulang (7 hari TTL):
```js
const refreshed = await Promise.all(assets.map(async (asset) => {
  const freshUrl = await this.fileStorage.getSignedUrl(asset.storageKey, 7 * 24 * 60 * 60);
  return { ...asset, imageUrl: freshUrl };
}));
```

**Dampak:** Kalau user punya 30 asset (signature + initial + stamp + text + date, max 10 per type), tiap GET asset = 30 calls ke Backblaze SDK untuk `getSignedUrl` (operasi sign lokal — tidak ada network call ke B2 untuk presign, tapi tetap CPU cost). Yang lebih buruk: signed URL yang disimpan di DB **stale** karena tiap fetch generate baru, jadi field `imageUrl` di DB praktis tidak pernah dipakai.

**Saran:**
- Karena `getSignedUrl` di AWS SDK presigner adalah pure function (HMAC-SHA256), CPU cost-nya kecil, tapi:
- Pertimbangkan generate signed URL on-demand saat user benar-benar butuh (lazy), bukan saat list. Atau, simpan `expiresAt` di DB dan regenerate hanya bila expired.
- Atau, ubah skema bucket Backblaze ke public-read untuk path `signatures/<userId>/...` (kalau acceptable secara security) → tidak perlu signed URL sama sekali.

---

<a id="h-8"></a>
## H-8 · `signatureAssetService.uploadAsset` ada race pada `setDefault`

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/services/signatureAssetService.js:67-71`

**Deskripsi:**
```js
if (shouldBeDefault) {
  await this.repo.setDefault(null, userId, type).catch(() => {}); // ignore jika belum ada
}
```
Method `setDefault` repo butuh `id` non-null, tapi dipanggil dengan `null`. Akan throw `Argument id: Got invalid value null` — di-swallow `.catch(() => {})`. Maksud awalnya mungkin "un-set semua default", tapi method `setDefault` malah expect ID baru. Aksi un-set semua default lama TIDAK terjadi → bisa ada 2 default sekaligus.

**Dampak:** Multiple `isDefault: true` per type → frontend bingung pilih mana, atau pakai random (urutan query).

**Saran:** Buat method khusus untuk un-set:
```js
// di repo
async unsetDefaults(userId, type) {
  return this.prisma.signatureAsset.updateMany({
    where: { userId, type, isDefault: true },
    data: { isDefault: false },
  });
}
// di service
if (shouldBeDefault) await this.repo.unsetDefaults(userId, type);
```

---

<a id="h-9"></a>
## H-9 · Mass-assignment di `documentRepository.update`

- **Kategori:** Security
- **Lokasi:** `Backend-DigiSign/src/repository/prisma/PrismaDocumentRepository.js:328-330` (whitelist `ALLOWED_FIELDS`)

**Deskripsi:** `ALLOWED_FIELDS` di repo include `groupId`. Service layer (`documentUseCases.updateDocument`) hanya whitelist `title` & `type` di controller. Tapi route lain (`groupDocumentService.assignDocumentToGroup`) memanggil `documentRepository.update(id, { groupId })` dengan groupId yang valid. Tidak ada cek bahwa user benar-benar admin grup target. Aman saat ini karena hanya service trusted yang panggil, **tapi** tidak ada defense-in-depth jika ada endpoint baru yang lupa filter.

**Dampak:** Potensial — jika ada endpoint update yang spread `req.body` ke service tanpa whitelist (mis. nanti ada admin endpoint), user bisa pindahkan dokumen ke grup orang lain.

**Saran:** Pisahkan field "user-mutable" (`title`, `type`) dari "system-mutable" (`groupId`, `currentVersionId`, `signedFileUrl`, `status`). Method repo terpisah: `updateUserFields(id, {title, type})` vs `updateSystemFields(id, {groupId, currentVersionId, ...})`.

---

<a id="h-10"></a>
## H-10 · Refresh token rotation tidak revoke token lama saat user reuse di tab terpisah

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/repository/prisma/PrismaAuthRepository.js:120-185`

**Deskripsi:** Logic reuse detection sudah ada (jika `isRevoked: true`, revoke semua). Tapi normalmu user buka 2 tab → kedua tab dapat refresh token sama. Tab A refresh → token A1 di-revoke, A2 baru. Tab B masih punya A1 yang sudah revoked → reuse detection di-trigger → semua sesi user di-revoke. User harus login ulang.

**Dampak:** UX buruk untuk multi-tab user. Detection terlalu agresif untuk kasus normal.

**Saran:** Gunakan refresh token dengan grace period (misal accept token revoked 5 detik terakhir untuk handle race), atau pakai pattern "refresh token family" (track parent/child) untuk membedakan benign reuse vs malicious. Alternatif sederhana: kasih flag `gracePeriodSeconds` saat revoke, jangan langsung lock.

---

<a id="h-11"></a>
## H-11 · `findAllDocuments` admin tidak punya pagination

- **Kategori:** Performance
- **Lokasi:** `Backend-DigiSign/src/repository/prisma/PrismaAdminRepository.js:117-126`

**Deskripsi:**
```js
async findAllDocuments() {
  return await this.prisma.document.findMany({
    orderBy: { createdAt: "desc" },
    include: { owner: ..., group: ... }
  });
}
```
Tidak ada `take`/`skip`. Untuk akun produksi dengan ribuan dokumen, ini akan load semuanya dalam satu query.

**Dampak:** Admin dashboard hang / out-of-memory pada deployment dengan banyak dokumen.

**Saran:** Tambahkan pagination params seperti `findDeletedDocuments` yang sudah ada. Pakai pattern `$transaction` dengan count + findMany.

---

[← Critical](./01-critical.md) · [Index](./README.md) · [Lanjut ke Medium →](./03-medium.md)
