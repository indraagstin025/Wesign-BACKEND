# Group Module — Security, Performance & Code Quality Analysis

> Hasil analisis modul Group (GroupService, GroupDocumentUseCases, GroupSignatureService,
> dan repository terkait). Dokumen ini bisa dipakai sebagai checklist perbaikan.

---

## Legenda Status

- `[ ]` — Belum dikerjakan
- `[~]` — Sedang dikerjakan
- `[x]` — Selesai
- `[-]` — Skip / tidak relevan

## Legenda Priority

- 🔴 High — harus segera di-fix (security risk / bug aktif)
- 🟡 Medium — worth doing, berdampak ke UX/performance
- 🟢 Low — nice to have, preventif

---

## 1. Security Issues

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| GS-1 | `[-]` | 🟡 | Invitation token bersifat bearer — tidak validasi email target | `groupService.acceptInvitation` | Siapa saja yang punya token bisa join grup. Jika invitation punya field `email` (opsional), seharusnya dicek apakah user yang accept cocok dengan email target. Saat ini `email` di schema nullable dan tidak dicek. | **SKIP** — by-design. Alur invitation adalah link terbuka (seperti WhatsApp group invite). Siapa saja yang punya link + sudah login bisa join. Field `email` tidak dipakai. |
| GS-2 | `[x]` | 🟡 | `signatureImageUrl` diterima langsung dari client tanpa validasi | `groupSignatureService.saveDraft` & `signDocument` | Client bisa inject URL arbitrary (external tracking pixel, XSS via SVG di viewer). Tidak ada validasi format/domain/size. | Ditambah `_validateSignatureImageUrl`: hanya terima `data:image/...` URI, max ~500KB. Reject external URL. |
| GS-3 | `[x]` | 🟢 | `PrismaGroupRepository.findById` expose `premiumUntil` ke response | `PrismaGroupRepository.js:findById` → admin select | Field `premiumUntil` tidak relevan lagi (Premium dihapus di Phase 0) tapi masih di-select dan bocor ke frontend response. | Dihapus dari select admin. |
| GS-4 | `[x]` | 🔴 | `assignDocumentToGroup` tidak validasi apakah `signerUserIds` adalah member grup | `GroupDocumentUseCases.assignDocumentToGroup` | User bisa assign signer yang bukan anggota grup. Signer akan dapat notifikasi tapi tidak bisa akses dokumen (403 saat buka). Inkonsisten — `createGroupDocument` juga tidak validasi ini. | Ditambah `_validateSignerMembership(groupId, signerUserIds)` sebelum assign. |
| GS-5 | `[x]` | 🔴 | `createGroupDocument` juga tidak validasi `signerUserIds` membership | `GroupDocumentUseCases.createGroupDocument` | Sama dengan GS-4. Signer yang bukan member grup bisa ditambahkan. | Ditambah `_validateSignerMembership` sebelum upload (fail-fast). |
| GS-6 | `[x]` | 🟡 | `updateGroupDocumentSigners` tidak validasi `newUserIds` membership | `GroupDocumentUseCases.updateGroupDocumentSigners` | Admin bisa menambah signer yang bukan member grup via update flow. | Ditambah `_validateSignerMembership(groupId, toAdd)` sebelum replace signers. |

---

## 2. Performance Issues

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| GP-1 | `[x]` | 🔴 | `PrismaGroupRepository.findById` — over-fetch SEMUA dokumen + relasi | `PrismaGroupRepository.js:findById` | Include `documents` (tanpa limit) + `currentVersion` + `signerRequests` + `signatureGroup` per signer. Grup 50 dokumen × 5 signers = 250+ rows JOIN dalam 1 query. Frontend hanya tampilkan 10-20 dokumen per page. | Ditambah `take: 20` di documents include. Frontend yang butuh lebih bisa fetch via endpoint pagination terpisah. |
| GP-2 | `[x]` | 🟡 | `findPendingByUser` — full include untuk dashboard task list | `PrismaGroupDocumentSignerRepository.findPendingByUser` | Fetch `document.currentVersion` + `document.group` untuk setiap pending task. 30 tasks = 30 full version objects yang tidak perlu untuk list view. | Diganti `include` → `select`: hanya `{ document: { select: { id, title, status, createdAt, group: { select: { id, name } } } } }`. Tidak perlu `currentVersion` untuk list. |
| GP-3 | `[-]` | 🟡 | `groupSignatureService.signDocument` — 7 sequential DB calls | `groupSignatureService.signDocument` | Flow: `findPendingByUserAndDoc` → `findByIdSimple` → `findBySignerAndVersion` → `create/update` → `updateStatusToSigned` → `countPendingSigners` → `findAdminByGroupId`. Semua sequential, total ~7 round-trips. | Skip — setiap call <1ms (indexed queries). Gabung jadi transaction justru menambah lock contention. Revisit jika profiling menunjukkan bottleneck. |
| GP-4 | `[-]` | 🟢 | `findByGroupAndUser` dipanggil berulang tanpa per-request cache | Berbagai service | `createGroupDocument`, `assignDocumentToGroup`, `createInvitation`, `acceptInvitation`, `removeMember`, `deleteGroupDocument` — semua panggil `findByGroupAndUser`. Dalam 1 request chain bisa 2-3x call identik. | Skip — query pakai unique index (<1ms). Over-engineering untuk skala saat ini. |
| GP-5 | `[x]` | 🟢 | `PrismaGroupSignatureRepository.findAllByVersionId` — tidak ada limit | `PrismaGroupSignatureRepository.findAllByVersionId` | Dipakai oleh `finalizeGroupDocument`. Jika ada edge case banyak signature per versi (mis. bug/replay), query bisa return ratusan rows. | Ditambah `take: 100` sebagai safety net. |

---

## 3. Bug / Correctness

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| GB-1 | `[x]` | 🔴 | `deleteGroupDocument` pakai `Promise.all` untuk file cleanup | `GroupDocumentUseCases.deleteGroupDocument` | `await Promise.all(allVersions.map(v => this._safeDeleteUploadedFile(v.url)))`. Jika `_safeDeleteUploadedFile` throw (seharusnya tidak, tapi defensive), `Promise.all` reject pada error pertama → file lain tidak dibersihkan → orphan. | Diganti `Promise.allSettled` — defensive, konsisten dengan pattern lama. |
| GB-2 | `[x]` | 🟡 | `groupService.createInvitation` — fetch `group` tapi tidak dipakai | `groupService.js:createInvitation` | `const group = await this.groupRepository.findById(groupId)` — heavy query (include members, documents, dll) tapi hasilnya tidak dipakai (hanya `isOwnerPremium` yang sudah dihapus). Round-trip DB sia-sia. | Dihapus. Hemat 1 heavy query per create invitation. |
| GB-3 | `[x]` | 🟡 | `groupService.acceptInvitation` — fetch `group` tapi hanya untuk limit check | `groupService.js:acceptInvitation` | `const group = await this.groupRepository.findById(invitation.groupId)` — heavy query hanya untuk mendapatkan `adminId` (yang sudah tidak dipakai). Bisa diganti `countByGroupId` saja. | Dihapus. `countByGroupId` sudah dipanggil langsung — tidak perlu data grup lengkap. |

---

## 4. Code Quality / Maintainability

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| GQ-1 | `[x]` | 🟡 | `groupSignatureService` masih pakai positional constructor (8 params) | `groupSignatureService.js:constructor` | Belum di-migrate ke object DI seperti `PackageUseCases`/`DocumentUseCases`. Rentan bug DI (tukar posisi param → silent runtime error). | Diconvert ke `constructor({ groupSignatureRepository, ... })`. DI assembly di `app.js` diupdate. |
| GQ-2 | `[x]` | 🟢 | `groupService` — `userService` di-inject tapi tidak dipakai | `groupService.js:constructor` | Dead injection sejak Phase 0 (hapus `_isPremium`). `this.userService` di-assign tapi tidak pernah dipanggil. | `this.userService` dihapus dari assignment. Parameter tetap di signature untuk back-compat DI assembly. |
| GQ-3 | `[x]` | 🟢 | `PrismaGroupRepository.findById` masih select `premiumUntil` | `PrismaGroupRepository.js:findById` | Dead field artifact dari Phase 0. Tidak berbahaya tapi membingungkan developer baru. | Dihapus dari select (= GS-3). |
| GQ-4 | `[-]` | 🟢 | `groupSignatureService._emitToGroup` duplikat dengan `RealtimeEmitter` | `groupSignatureService.js:_emitToGroup` | Pattern yang sama sudah di-extract ke `RealtimeEmitter` di Phase 4, tapi `groupSignatureService` belum pakai. | Skip — `_emitToGroup` hanya 3 baris, inject `RealtimeEmitter` menambah 1 dependency tanpa manfaat nyata. Bisa dilakukan nanti jika service di-refactor lebih lanjut. |

---

## 5. Ringkasan Effort & Impact

| Priority | Items | Total Effort | Expected Impact |
|---|---|---|---|
| 🔴 High | GS-4, GS-5, GB-1, GP-1 | ~1 jam | Prevent invalid signer assignment, fix orphan file risk, reduce heavy query |
| 🟡 Medium | GS-1, GS-2, GS-6, GP-2, GP-3, GB-2, GB-3, GQ-1 | ~2-3 jam | Better security posture, faster dashboard, cleaner DI |
| 🟢 Low | GS-3/GQ-3, GP-4, GP-5, GQ-2, GQ-4 | ~45 menit | Cleanup dead code, defensive limits |

---

## 6. Urutan Eksekusi Rekomendasi

```
Batch 1 — Security + Bug fix [🔴, ~1 jam]
├── GS-4 + GS-5: Validasi signerUserIds membership di createGroupDocument & assignDocumentToGroup
├── GB-1: Promise.all → Promise.allSettled di deleteGroupDocument
└── GP-1: Hapus/limit documents include di PrismaGroupRepository.findById

Batch 2 — Performance + Dead code [🟡, ~1.5 jam]
├── GB-2 + GB-3: Hapus unused group fetch di createInvitation & acceptInvitation
├── GP-2: Optimize findPendingByUser select
├── GS-6: Validasi newUserIds membership di updateGroupDocumentSigners
└── GQ-1: Convert groupSignatureService ke object DI

Batch 3 — Polish [🟢, ~45 menit]
├── GS-3/GQ-3: Hapus premiumUntil dari findById select
├── GQ-2: Hapus dead userService injection di groupService
├── GQ-4: Migrate groupSignatureService ke RealtimeEmitter
└── GP-5: Tambah take:100 di findAllByVersionId
```

---

## Catatan

- **GS-4 dan GS-5 adalah security issue yang paling penting** — user bisa assign signer yang bukan member grup. Ini bukan exploit aktif (signer tetap dapat 403 saat akses), tapi UX-nya buruk (notifikasi dikirim ke orang yang tidak bisa buka dokumen) dan bisa membingungkan admin grup.
- **GP-1 adalah performance issue terbesar** — `findById` grup dengan 50+ dokumen bisa jadi 500ms+ query. Frontend seharusnya fetch dokumen terpisah dengan pagination.
- **GB-2 dan GB-3 adalah quick wins** — hapus 2 baris, hemat 2 heavy query per request.
