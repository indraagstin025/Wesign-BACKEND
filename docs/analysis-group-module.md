# Analisis Modul Group — Backend-Digisign

Dokumen ini merangkum hasil review terhadap modul **Group** di backend, mencakup:
- 5 file Repository Group di `src/repository/prisma/`
- 3 file Service Group di `src/services/`
- 3 file Controller Group di `src/controllers/`
- 2 file Repository Document (`PrismaDocumentRepository`, `PrismaVersionRepository`) — terkait erat dengan modul Group
- 2 file Service Document (`baseDocumentService`, `documentService`) — base class & flow personal yang berbagi logic dengan `groupDocumentService`
- 1 file Controller Document (`documentController`)

Tanggal review: 29 April 2026.
Tanggal update terakhir: 1 Mei 2026.

---

## ✅ Master Checklist Status Issue

Total **64 issue** (Group #1–#30, Document #31–#64) yang teridentifikasi pada review awal.

**Ringkasan**:
- ✅ **58 issue di-fix** (di 9 PR: stacked PR #7–#14 + PR #16 untuk #52 #53)
- ⚠️ **1 partial** (#64 — cosmetic, tidak ada path eksekusi yang menyentuh)
- ⏭️ **7 sengaja di-skip** (alasan didokumentasikan; bukan bug fungsional)
- ⏳ **0 pending**

---

### Group Module (#1–#30)

#### Bagian A — Repository Layer

- [x] **#5** `PrismaGroupMemberRepository.createFromInvitation` — race condition `usageLimit` (re-read in tx)
- [x] **#6** `prisma/schema.prisma` — `onDelete: SetNull` eksplisit + `@@unique([groupId, userId])`
- [x] **#13** `markAllAsSigned` — filter `status: 'PENDING'`
- [x] **#14** `updateSignatureId` — filter `status: 'PENDING'`
- [x] **#15** `PrismaGroupSignatureRepository.update` — logika `signedAt` eksplisit
- [x] **#18** `PrismaGroupSignatureRepository.delete` — `delete` + handle P2025
- [x] **#20** `start` variables & JSDoc duplikat — cleanup
- [ ] **#17** `PrismaGroupRepository.findById` — nested include berat ⏭️ *skipped (performance, bukan bug)*

#### Bagian B — Service Layer

- [x] **#1** `groupService.removeMember` — cleanup pending signers
- [x] **#2** `groupDocumentService.rollbackGroupDocument` — order rollback (reset V1 dulu, delete V2+)
- [x] **#3** `groupSignatureService.saveDraft` — validasi membership + ignore client `id`
- [x] **#4** `groupSignatureService.updateDraftPosition`/`deleteDraft` — guard `status === 'draft'`
- [x] **#8** `groupService.createInvitation` — whitelist role
- [x] **#10** `groupDocumentService.updateGroupDocumentSigners` — atomic via `replacePendingSigners`
- [x] **#11** `groupSignatureService.signDocument` — validasi state + ignore client `id`
- [ ] **#7** `groupService.acceptInvitation` race limit ⏭️ *skipped (limit dibypass dead code premium)*
- [ ] **#9** `groupDocumentService.createGroupDocument` quota ⏭️ *skipped (quota dibypass)*
- [ ] **#12** `groupDocumentService.finalizeGroupDocument` accessCode ambigu ⏭️ *skipped (perlu keputusan domain)*
- [ ] **#16** `groupService.deleteGroup` cleanup file ⏭️ *skipped (post-migrasi: dokumen di-preserve)*
- [ ] **#19** Dead code `isPremium` ⏭️ *skipped (cosmetic; akan dibersihkan saat premium nyata)*

#### Bagian C — Controller Layer

- [x] **#21** `groupDocumentController.uploadGroupDocument` — validasi `req.file` & `title`
- [x] **#22** `groupDocumentController` — `safeJsonParse` util untuk `signerUserIds`
- [x] **#24** `groupSignatureController.signDocument` — `validateFiniteNumber` koordinat
- [x] **#26** `groupController.acceptInvitation` — dead code `profilePictureUrl` dihapus
- [x] **#27** `parseGroupId` helper duplikat — pindah ke `utils/validationUtils.js`
- [x] **#28** `groupController.createGroup`/`createInvitation`/`removeMember` — validasi input
- [x] **#29** `groupSignatureController.updateDraftPosition` — branch dead `if (!result)` dihapus
- [ ] **#23** `getRealIpAddress` spoofing ⏭️ *skipped (infra config `app.set('trust proxy')`)*
- [ ] **#25** Endpoint duplikat `finalizeDocument` ⏭️ *skipped (backward compat)*
- [ ] **#30** Rate-limit endpoint sign ⏭️ *skipped (middleware/infra concern)*

**Group Module: 23/30 fixed, 7 skipped, 0 pending.**

---

### Document Module (#31–#64)

#### Bagian D — Repository Layer (#31–#40)

- [x] **#31** `PrismaDocumentRepository.findById` — auth pindah ke service (`_verifyAccess`)
- [x] **#32** `PrismaVersionRepository.create` — P2002 → throw 409 (tidak silent)
- [x] **#33** `PrismaVersionRepository.deleteById` — business logic ke service, hilangkan N+1
- [x] **#34** `PrismaDocumentRepository` — try/catch + `CommonError.DatabaseError` di semua method
- [x] **#35** `PrismaDocumentRepository.update` — log warning saat P2025
- [x] **#36** `PrismaVersionRepository.findById` — return null (nullable konvensi)
- [x] **#37** `deleteManyByIds` bulk delete — rollback 1 round-trip
- [x] **#38** `console.log AuthDebug` dihapus
- [x] **#39** `PrismaDocumentRepository.deleteById` — `delete` + P2025 idempotent
- [x] **#40** `findByIdSimple` & `findAllIdsByDocumentId` light variants

#### Bagian E — Service Layer (#41–#53)

- [x] **#41** `documentService.useOldVersion` — order rollback (reset V1 dulu)
- [x] **#42** `baseDocumentService._verifyAccess` — filter `signerId === userId` di kedua cabang
- [x] **#43** `documentService.createDocument` — race-safe via `createWithFirstVersion` tx
- [x] **#44** `DocumentService` — inject `groupMemberRepository` ke base class (admin-grup branch aktif)
- [x] **#45** Auth dual-source — pindah dari repo `findById` ke service `_verifyAccess`
- [x] **#46** `updateDocument` — whitelist `type` (`General`/`Group` saja)
- [x] **#47** `deleteVersion` rule "tidak hapus versi asli" — pindah ke service
- [x] **#48** Generic `Error` → `CommonError.BadRequest`/`NotFound`/`Forbidden`
- [x] **#49** `useOldVersion` — cleanup signaturePersonal + audit log `ROLLBACK_DOCUMENT_VERSION`
- [x] **#50** `getDocumentHistory` — `versionNumber` stabil (ascending `createdAt`)
- [x] **#51** Signed URL TTL → `SIGNED_URL_TTL_SECONDS` constant
- [x] **#52** `_validateFile.buffer` — JSDoc lengkap (asumsi multer memoryStorage + dampak migrasi)
- [x] **#53** `_getFileSizeLimit` — dead code dihapus, inline `DOCUMENT_LIMITS.MAX_FILE_SIZE` (PR #16)

#### Bagian F — Controller Layer (#54–#64)

- [x] **#54** `createDocument` — validasi `req.file` & `title`
- [x] **#55** `analyzeDocument` — encapsulation (delegate ke `documentService.analyzeDocument`)
- [x] **#56** `updateDocument` — whitelist body `[title, type]` (defense-in-depth)
- [x] **#57** `useOldVersion` — emit realtime di service (pola sama groupDocumentService)
- [x] **#58** `getAllDocuments` — `parsePagination` clamp page/limit
- [x] **#59** `getVersionFile` — honor `?purpose=download` (default view inline)
- [x] **#60** Factory — drop dead injection `signatureRepository`/`fileStorage`/`io`
- [x] **#61** `:id` vs `:documentId` — `pickDocumentId` helper
- [x] **#62** Magic string `"download"` → `DOCUMENT_FILE_MODE` constant
- [x] **#63** UUID format validation — `assertUuid` util
- [x] **#64** Pesan response statis ⚠️ *partial — rollback non-V1 mustahil paska #41; no-op `updateDocument` acceptable*

**Document Module: 33/34 fixed, 1 partial (#64), 0 skipped, 0 pending.** *(#52 & #53 di-fix di PR #16 setelah keputusan tidak implementasi premium.)*

---

### Mapping ke PR

| PR | Branch | Issue |
|---|---|---|
| [#7](https://github.com/indraagstin025/Wesign-BACKEND/pull/7) | `devin/1777644400-group-doc-signers-tx` | Group #10 |
| [#8](https://github.com/indraagstin025/Wesign-BACKEND/pull/8) | `devin/1777644857-doc-service-quick-wins` | #41, #46, #47, #48, #50, #51 |
| [#9](https://github.com/indraagstin025/Wesign-BACKEND/pull/9) | `devin/1777645239-doc-verify-access-security` | #42, #44 |
| [#10](https://github.com/indraagstin025/Wesign-BACKEND/pull/10) | `devin/1777645475-use-old-version-cleanup` | #49 |
| [#11](https://github.com/indraagstin025/Wesign-BACKEND/pull/11) | `devin/1777645741-create-doc-race-p2002` | #43, #32 |
| [#12](https://github.com/indraagstin025/Wesign-BACKEND/pull/12) | `devin/1777646174-doc-repo-auth-refactor` | #31, #34, #35, #38, #39, #45 |
| [#13](https://github.com/indraagstin025/Wesign-BACKEND/pull/13) | `devin/1777646554-version-repo-methods` | #33, #36, #37, #40 |
| [#14](https://github.com/indraagstin025/Wesign-BACKEND/pull/14) | `devin/1777646927-doc-controller-hardening` | #54–#64 |
| [#16](https://github.com/indraagstin025/Wesign-BACKEND/pull/16) | `devin/1777660500-fix-52-53` | #52, #53 |

> Group Module #1–#9, #11, #13–#15, #18, #20–#22, #24, #26–#29 di-fix di PR sebelumnya (branch `fix/issue`, sebelum sesi multi-PR).
> PR #15 berisi master checklist ini sendiri (docs-only).

---

## Bagian A. Repository Layer (`src/repository/prisma/`)

### A.1. `PrismaGroupRepository.js`

**Fungsi:** CRUD untuk model `Group` + bootstrap admin pertama.

**Yang baik:**
- `createWithAdmin` memakai `$transaction` — atomik antara `group.create` dan `groupMember.create`.
- `findById` lengkap dengan nested include (admin, members, documents → signerRequests → signatureGroup) untuk halaman detail grup.

**Catatan / potensi masalah:**
- Variabel `start = Date.now()` tidak terpakai (sisa instrumentasi profiling) di `createWithAdmin`, `findById`, `countByAdminId`. Bersihkan.
- `findById` overhead besar — nested 3 level berisiko payload besar / N+1. Pertimbangkan memisahkan menjadi metode lebih ringan (mis. `findBasicById`, `findWithDocuments`).
- `update` tidak validasi field — bila caller mengoper `data` dengan field arbitrer (mis. `adminId`), bisa menggeser ownership. Service harus whitelist field.
- `deleteById` belum membersihkan dependency (members, invitations, documents). Bila schema Prisma tidak punya `onDelete: Cascade`, akan error di FK.
- JSDoc duplikat untuk `findById` (dua block komentar berturut-turut).

---

### A.2. `PrismaGroupMemberRepository.js`

**Fungsi:** Membership + accept-invitation + admin lookup.

**Yang baik:**
- `createFromInvitation` membungkus validasi `expiresAt`, `usageLimit`, insert member, dan decrement limit dalam satu `$transaction`.
- Logika branching `usageLimit` (null = unlimited) sudah benar.

**Catatan / potensi masalah:**
- **Race condition pada `usageLimit`:** Pengecekan `invitation.usageLimit <= 0` di awal transaksi memakai snapshot dari objek `invitation` yang dibaca di luar transaksi. Dua user concurrent bisa lolos validasi lalu `decrement` dua kali → sisa kuota negatif.
  - Fix: baca ulang invitation di dalam `tx` (`tx.groupInvitation.findUnique`), atau setelah `decrement` cek `updatedInvite.usageLimit < 0` lalu throw agar Prisma rollback.
- Tidak ada cek "user sudah jadi member" di dalam transaksi — kalau invite diklik 2x, akan error unique constraint atau membuat duplikat.
- `findByGroupAndUser` memakai `findFirst`. Jika `(groupId, userId)` unique di schema, lebih efisien `findUnique` dengan `@@unique` compound.
- `deleteById` menerima `memberId` saja — pastikan service memvalidasi otorisasi admin grup (sudah dilakukan di `groupService.removeMember`).

---

### A.3. `PrismaGroupInvitationRepository.js`

**Fungsi:** CRUD undangan (create, findByToken, update).

**Catatan / potensi masalah:**
- Sangat tipis — tidak ada `findActiveByGroupId`, `expireOldInvitations`, atau cleanup. Mungkin OK tergantung kebutuhan.
- `update` generik tanpa whitelist — service harus disiplin memilih field (`status`, `usageLimit`, `expiresAt`).
- Tidak ada method khusus `markUsed` / `markExpired` — sekarang inline di `PrismaGroupMemberRepository.createFromInvitation`. OK, tapi tanggung jawab tersebar.

---

### A.4. `PrismaGroupDocumentSignerRepository.js`

**Fungsi:** Mengelola daftar penanda tangan per dokumen grup.

**Yang baik:**
- `createSigners` memakai `createMany` + `skipDuplicates` — efisien untuk bulk.
- `updateStatusToSigned` defensif (filter `status: "PENDING"`) dan log warning jika `count === 0`.
- `deletePendingSignersByGroupAndUser` (saat kick member) memakai relational filter `document: { groupId }` — sudah benar.

**Catatan / potensi masalah:**
- **Tidak `extends` interface** — tidak konsisten dengan `PrismaGroupRepository`. Periksa apakah ada `GroupDocumentSignerRepository` interface.
- `deleteSpecificSigner` hanya menghapus `PENDING` — bagus (safety), tapi caller perlu tahu user `SIGNED` tidak terhapus.
- **`markAllAsSigned` bahaya** — mengubah SEMUA signer menjadi SIGNED tanpa filter status. Audit trail tidak akurat dan tidak ada `signatureGroupId`. Dokumentasikan kapan boleh dipanggil; pertimbangkan status terpisah `FORCED_SIGNED`.
- **`updateSignatureId` tanpa filter status** — bisa menggeser `signatureGroupId` pada signer yang SUDAH SIGNED. Tambahkan `status: "PENDING"` di `where`.
- `countPendingSigners` tanpa try/catch — beda style dengan method lain yang membungkus `CommonError.DatabaseError`.

---

### A.5. `PrismaGroupSignatureRepository.js`

**Fungsi:** CRUD `signatureGroup` (record visual + audit tanda tangan).

**Yang baik:**
- `create` memakai relational `connect` (lebih eksplisit).
- Audit fields (`ipAddress`, `userAgent`, `accessCode`) sudah disimpan.
- `update` melakukan `parseFloat` defensif untuk koordinat.

**Catatan / potensi masalah:**
- Tidak `extends` interface (konsistensi).
- Tanpa try/catch wrapper kecuali `update`. Error mentah Prisma akan bubble ke service. Seragamkan dengan `CommonError.DatabaseError`.
- `delete` memakai `deleteMany` padahal `id` adalah PK unique. Cukup `delete`. Memakai `deleteMany` membuat tidak ada error saat ID tidak ditemukan — bisa menyembunyikan bug.
- **Logika `signedAt` di `update` rumit:**
  ```js
  signedAt: data.signedAt || ((data.status === 'final' || data.ipAddress) ? new Date() : undefined)
  ```
  Bermakna "kalau IP dikirim, anggap baru disign". Implicit dan rapuh — sebaiknya eksplisit.
- `create` tidak validasi koordinat negatif / NaN. `parseFloat("abc")` ⇒ `NaN` masuk DB. Tambahkan `Number.isFinite()` check.
- `deleteBySignerAndVersion` dual-purpose (delete satu user atau semua) bisa membingungkan. Pertimbangkan dua method terpisah.

---

## Bagian B. Service Layer (`src/services/`)

### B.1. `groupService.js` — Manajemen Grup, Member, Invitation

**Catatan / masalah:**

1. **Quota check tidak efektif** (`createGroup`, `createInvitation`, `acceptInvitation`)
   - `isPremium` / `isOwnerPremium` di-fetch tapi tidak pernah dipakai memilih limit (komentar `// Bypassed`). Dead code, boros 1 query DB tiap call. Hapus atau implementasikan branching premium vs free.

2. **`createInvitation` — tidak validasi role**
   - Parameter `role` langsung dipass ke DB. Tidak ada whitelist (mis. `member` / `admin_group`). Caller bisa membuat invitation dengan role arbitrer.

3. **`acceptInvitation` — duplikasi & race**
   - Validasi `expiresAt` juga dilakukan ulang di repository. Redundan tapi tidak bahaya.
   - **Race condition pada limit member:** `currentCount >= MAX_MEMBERS_PER_GROUP_FREE` dicek di luar transaksi → 2 user concurrent bisa lolos. Pindahkan ke `$transaction`.
   - Urutan logik: cek `currentCount` SEBELUM cek `invitation.status` & `expiresAt`. Lebih hemat: validasi token dulu (cheap), baru hitung member.

4. **`removeMember` tidak panggil cleanup signer pending** — **HIGH SEVERITY**
   - Hanya `deleteById(target.id)`. Tidak panggil `groupDocumentSignerRepository.deletePendingSignersByGroupAndUser(groupId, userIdToRemove)`.
   - Akibat: user yang dikick masih jadi pending signer di dokumen grup → dokumen tidak akan pernah completed karena `pendingCount` selalu ≥ 1.

5. **`deleteGroup` minim cleanup**
   - Hanya delete record group. Bila schema tidak punya cascade penuh, akan tinggalkan orphan. **File storage tidak dibersihkan** — semua PDF di `/uploads` jadi sampah.

6. **`_isPremium` wrapper tidak perlu** — hanya delegasi 1 baris.

---

### B.2. `groupDocumentService.js` — Dokumen Grup

**Catatan / masalah:**

1. **`createGroupDocument`**
   - File diupload duluan, lalu cek duplikat hash & title — bila gagal file dihapus (OK).
   - **Tidak ada cek kuota dokumen grup** (`MAX_DOCS_PER_GROUP_FREE`), padahal `assignDocumentToGroup` punya. Inkonsisten — user bisa bypass limit dengan upload langsung.
   - Tidak ada validasi membership grup di service layer (mengandalkan repo `createGroupDocument`).

2. **`assignDocumentToGroup` — `isAdminPremium` dead code** (sama pola seperti `groupService`).

3. **`updateGroupDocumentSigners` — multi-delete tanpa transaksi**
   - `Promise.all(toRemove.map(... deleteSpecificSigner))` lalu `createSigners(toAdd)`. Kalau sebagian gagal → state inkonsisten. Lebih baik single `deleteMany` `where: { documentId, userId: { in: toRemove } }` + `$transaction`.
   - Validasi `SIGNED` lalu delete `PENDING` dengan filter `status: "PENDING"` sudah baik.

4. **`finalizeGroupDocument`**
   - **`accessCode` di-attach hanya ke `allSignatures[0].id`**. Apakah memang demikian? Jika setiap signer perlu kode, ini bug. Jika satu kode per dokumen, simpan di `Document` / `DocumentVersion`, bukan signer pertama.
   - **`verificationUrl` pakai `allSignatures[0].id`** — verifier mencari signature dengan ID itu, padahal mungkin tujuannya verify document. Ada potensi bug semantik.
   - `console.log` di production — gunakan logger structured.

5. **`deleteGroupDocument` — cleanup storage di luar transaksi**
   - Bila delete file gagal sementara DB sudah dihapus → sampah storage. Pertimbangkan order: delete DB dulu, lalu file (best-effort), atau queue cleanup job.

6. **`rollbackGroupDocument` — order salah** — **HIGH SEVERITY**
   - `documentRepository.update(documentId, { currentVersionId: v1.id })` dilakukan SETELAH delete versi-versi lain. `currentVersionId` masih menunjuk ke versi terakhir saat `deleteById` dipanggil → **potensi FK constraint error**.
   - Fix: reset `currentVersionId = null` dulu, hapus versi V2+, lalu set ke `v1.id`.
   - Tidak hapus signature pada V2+ — `signatureGroup` records terkait jadi orphan / ikut cascade tergantung schema.

---

### B.3. `groupSignatureService.js` — Tanda Tangan

**Catatan / masalah:**

1. **`saveDraft` — `signatureData.id` dipakai langsung dari client** — **HIGH SEVERITY**
   - Jika `existingDraft` tidak ada, ID dari client dipakai create. Berbahaya: client bisa kirim ID arbitrer (mungkin milik draft user lain) → unique constraint error atau collision. Generate UUID server-side.
   - **Tidak validasi membership grup**: user di luar grup bisa save draft kalau tahu `documentId`. Tambahkan `groupMemberRepository.findByGroupAndUser`.
   - **Tidak validasi user terdaftar sebagai signer**: hanya `signDocument` yang cek `findPendingByUserAndDoc`. Member random bisa create draft signature.

2. **`signDocument`**
   - **Tidak transaksional**: create/update signature, lalu `updateStatusToSigned`. Jika step 2 gagal, signature tercipta tapi status signer PENDING.
   - **Idempotency lemah**: 2 request paralel bisa lolos `findPendingByUserAndDoc`. Pertimbangkan unique constraint DB + handle `P2002`.
   - `signatureData.id` dari client lagi dipakai untuk `create` — sama risiko `saveDraft`.

3. **`updateDraftPosition` & `deleteDraft` — tidak cek `status === 'draft'`** — **HIGH SEVERITY**
   - Verifikasi ownership via `signerId` sudah ada, tapi tidak guard status. **User bisa edit posisi atau menghapus signature `final` miliknya sendiri.**
   - Fix: tambahkan `if (existing.status !== "draft") throw CommonError.BadRequest("Tanda tangan final tidak dapat diubah/dihapus.");`.

4. **`deleteDraft` return value**
   - Mengandalkan `result.count > 0` dari `deleteMany` — konsisten dengan repo, tapi `deleteMany` di PK adalah anti-pattern.

---

## Bagian C. Controller Layer (`src/controllers/`)

### C.1. `groupController.js`

**Fungsi:** Endpoint manajemen grup (create, list, detail, update, delete, invitation, member kick).

**Yang baik:**
- Pakai `asyncHandler` konsisten — error otomatis ke error middleware.
- Helper `validateAndParseGroupId` memvalidasi `parseInt` — mencegah SQL/Prisma error karena param bukan angka.
- Normalisasi `profilePictureUrl` untuk admin/member/signer di `getGroupById` — UI consistent.

**Catatan / masalah:**
- **Duplikasi helper:** `validateAndParseGroupId` (di sini) vs `parseGroupId` (di `groupDocumentController`) — dua fungsi identik. Pindahkan ke util bersama (mis. `utils/idValidator.js`).
- **`createGroup` tanpa validasi `name`:** hanya service yang cek `name?.trim()`. Tidak ada batas panjang — user bisa kirim string 10MB.
- **`createInvitation` tidak whitelist `role`:** controller hanya cek `!role`. Sama dengan issue di service. Tambahkan `if (!["member","admin_group"].includes(role))`.
- **`removeMember` — `userIdToRemove` tidak divalidasi format** (UUID). Bisa lolos string apapun ke service.
- **`acceptInvitation` — `newMember.user` mungkin undefined.** `groupMemberRepository.createFromInvitation` tidak include relasi user. Jadi `newMember?.user` selalu undefined → `formatAvatarUrl(undefined)`. Kode tidak crash karena optional chaining, tapi normalisasi tidak pernah jalan. Sebaiknya service mengembalikan member dengan `include: { user: true }`.
- **`getGroupById` — looping nested 3 level di controller** untuk normalisasi avatar. Tidak salah, tapi lebih bersih bila dilakukan via mapper/serializer terpisah agar controller tetap tipis.

---

### C.2. `groupDocumentController.js`

**Fungsi:** Endpoint dokumen grup (upload, assign, unassign, update signers, delete, finalize).

**Catatan / masalah:**
- **`parseGroupId` duplikat** (lihat C.1) — DRY.
- **`uploadGroupDocument` tidak validasi `file`:** Jika multer middleware tidak meng-attach file (mis. user tidak upload, field name salah), `req.file === undefined` diteruskan ke service → crash di `_processDocumentUpload`. Tambahkan `if (!file) throw GroupError.BadRequest("File wajib diupload.")`.
- **`uploadGroupDocument` tidak validasi `title`:** title bisa empty string atau hanya whitespace. Tambahkan validasi.
- **`JSON.parse(signerUserIds)` raw** di `uploadGroupDocument` & `updateDocumentSigners` — kalau client kirim JSON malformed, error `SyntaxError` jadi 500 bukan 400. Bungkus try/catch:
  ```js
  try { parsedSigners = JSON.parse(signerUserIds); } catch { throw GroupError.BadRequest("Format signerUserIds tidak valid."); }
  ```
- **`assignDocumentToGroup` tidak validasi `documentId`** (UUID/format) dan tidak parse `signerUserIds` jika string — inkonsisten dengan `uploadGroupDocument`.
- **`updateDocumentSigners` tidak cek `parsedSigners.length === 0`** — lewat ke service, di sana newStatus akan jadi DRAFT. OK secara perilaku, tapi mungkin bukan intent endpoint "update signers". Konfirmasi.
- **`finalizeDocument` di controller ini DUPLIKAT** dengan `finalizeGroupDocument` di `groupSignatureController.js` (keduanya panggil `groupDocumentService.finalizeGroupDocument`). Dua endpoint dengan sumber input berbeda (params vs body) → membingungkan API. Konsolidasikan.
- **`deleteGroupDocument` tidak ambil `groupId`** dari params — mengandalkan service untuk membaca `document.groupId`. OK, tapi tidak ada validasi authoritative bahwa user memang di group itu (delegasi ke `_verifyAccess`).

---

### C.3. `groupSignatureController.js`

**Fungsi:** Endpoint draft & sign tanda tangan + finalisasi (duplikat).

**Yang baik:**
- `getRealIpAddress` membaca `x-forwarded-for` lalu fallback ke `req.ip` — siap di belakang reverse proxy.
- Audit data (IP + UA) dikumpulkan di controller — service tetap tipis.

**Catatan / masalah:**
- **`getRealIpAddress` rentan spoofing:** mengambil `x-forwarded-for[0]` tanpa cek `app.set("trust proxy", ...)`. Klien bisa kirim header palsu jika app tidak set trust proxy dengan benar. Pastikan Express dikonfigurasi `trust proxy` untuk lingkungan production di balik nginx/cloud LB.
- **`signDocument` & `saveDraft` mempercayai `id` dari body** — terhubung dengan issue service (#3, #11 di tabel). Controller seharusnya tidak meneruskan client-provided `id` mentah, atau service harus generate UUID sendiri saat tidak ada existing draft.
- **`signDocument` minim validasi numerik:** `positionX/Y/width/height/pageNumber` tidak dicek tipe/range. `parseFloat` di repository akan menerima `"abc"` → `NaN`. Tambahkan validator (mis. `Joi`/`zod`) atau cek manual.
- **`updateDraftPosition` width/height filter aneh:**
  ```js
  const safeWidth = width && width > 0 ? width : undefined;
  ```
  Jika user mengirim `width: 0` (intent: clear), akan diabaikan. Konfirmasi semantik.
- **`updateDraftPosition` response ambigu:**
  ```js
  if (!result) return sendSuccess(res, "Posisi diupdate (atau data tidak ditemukan).");
  ```
  Pesan "diupdate atau tidak ditemukan" membingungkan UX. Service `updateDraftPosition` sudah throw NotFound jika tidak ada — branch ini secara praktis dead. Hapus.
- **`finalizeGroupDocument` duplikat dengan `groupDocumentController.finalizeDocument`** — input dari `req.body` vs `req.params`. Pilih satu, hapus yang lain. Bila keduanya disimpan, pastikan dokumentasi Swagger jelas.
- **Tidak ada rate-limit / brute-force protection** di endpoint sign (terutama saat `accessCode` di-input). Ini wilayah middleware, bukan controller, tapi worth noting.

---

## Bagian D. Document Repositories (`src/repository/prisma/`)

### D.1. `PrismaDocumentRepository.js`

**Fungsi:** CRUD `Document` + bootstrap versi pertama, akses query lintas konteks (personal/group/package).

**Yang baik:**
- `createWithFirstVersion` & `createGroupDocument` menggunakan `$transaction` — atomik antara create document + create version + (untuk group) bulk insert signers.
- `findAllByUserId` memakai `$transaction` untuk paginasi (data + count konsisten).
- `update` menangani `currentVersionId` connect/disconnect secara eksplisit & catch `P2025` → robust untuk race condition delete.

**Catatan / masalah:**
- **Tidak `extends` interface** (mis. `DocumentRepository`) — inkonsisten dengan `PrismaGroupRepository`/`PrismaVersionRepository`.
- **Tidak ada try/catch wrapper** di hampir semua method (`createWithFirstVersion`, `findAllByUserId`, `findById`, `createGroupDocument`, `findFirst`, `findByIdSimple`, `deleteById`). Error mentah Prisma bocor ke service. Beda style dengan repo lain yang membungkus `CommonError.DatabaseError`.
- **`findById` melakukan authorization** — **ANTI-PATTERN ARSITEKTUR**:
  ```js
  const isAuthorized = isOwner || isMember || isGroupSigner || isPersonalSigner || isPackageSigner;
  if (isAuthorized) return doc;
  return null;
  ```
  Repository seharusnya **murni data access**. Authorization adalah tanggung jawab service. Akibatnya:
  - Caller tidak bisa membedakan "dokumen tidak ada" vs "tidak punya akses" (keduanya `null`).
  - Sulit di-test dan di-reuse.
  - Service `_verifyAccess` jadi redundan / bisa konflik aturan.
  - **Saran:** pisahkan jadi `findByIdRaw(documentId)` (data only) + service `verifyAccess(doc, userId)`.
- **`console.log` debug aktif** di `findById` (meski dibatasi `NODE_ENV !== "production"`). Ganti dengan logger structured / hapus.
- **Inkonsistensi include di `findById`:** `signaturesGroup.signer` di-include, tapi `signaturesPersonal.signer` tidak. Caller harus tahu detail ini.
- **`createGroupDocument.createMany` tidak pakai `skipDuplicates`** — berbeda dengan `PrismaGroupDocumentSignerRepository.createSigners` yang skip. Bila ada signer duplikat di payload → `P2002` error & rollback transaksi seluruhnya (mungkin justru intent yang diinginkan, tapi inkonsisten).
- **`update` return `null` saat `P2025`** — caller tidak tahu apakah benar-benar tidak ada, atau ada masalah lain. Logging hilang. Pertimbangkan throw atau return `{ success: false, reason: "not_found" }`.
- **`deleteById` pakai `deleteMany`** di PK unique — sama anti-pattern dengan repo lain. Silently absorb "not found", menyembunyikan bug caller.
- **`findFirst` & `findByIdSimple` redundan:** keduanya akses by id; `findByIdSimple` hardcode include `group`. Naming "Simple" tidak deskriptif. Lebih baik `findByIdWithGroup` atau biarkan caller pass `include`.
- **`findAllByUserId` whereClause kompleks** (`OR` 3 cabang: owner/member/signer). Pada tabel besar tanpa indeks komposit, query ini akan lambat. Pertimbangkan denormalisasi atau materialized view bila volume tinggi.

---

### D.2. `PrismaVersionRepository.js`

**Fungsi:** CRUD `DocumentVersion` + helper paginasi & cleanup.

**Yang baik:**
- `extends VersionRepository` ✓ (konsisten).
- Try/catch wrap di hampir semua method dengan `CommonError.DatabaseError` ✓.
- `findUrlsByDocumentId` minimal `select: { url: true }` — efisien untuk cleanup massal.
- `create` punya fallback saat `P2002` (versi duplikat) — return existing. Pragmatic.

**Catatan / masalah:**
- **Fallback `P2002` di `create` rawan bug halus:** mengembalikan record yang sudah ada **diam-diam**, tanpa indikasi "ini bukan versi yang baru saya buat". Caller (mis. service finalize) bisa mengira berhasil membuat versi baru, lalu update `currentVersionId` ke versi lama → state inkonsisten.
  - Saran: tambahkan flag `_existed: true` atau lempar error spesifik (`CommonError.Conflict`) agar service explicit handling.
- **`findById` melempar `NotFound`** — **inkonsisten dengan konvensi `findById`** yang biasanya nullable. Service tidak bisa membedakan "tidak ada" tanpa try/catch tambahan. Bandingkan dengan `PrismaDocumentRepository.findByIdSimple` yang return `null`.
  - Saran: rename jadi `findByIdOrFail`, atau buat `findByIdSafe` yang return null.
- **`deleteById` mengandung BUSINESS LOGIC** ("tidak boleh hapus versi terakhir") — **ANTI-PATTERN**:
  ```js
  if (totalVersions <= 1) {
    throw CommonError.BadRequest("Anda tidak dapat menghapus versi asli ...");
  }
  ```
  Aturan bisnis seperti ini seharusnya di service. Akibatnya:
  - Sulit untuk `rollbackGroupDocument` yang memang perlu hapus V2+ saja (kebetulan masih lolos karena V1 tetap ada).
  - Jika ada use case admin force-delete, repo akan menolak.
  - Ada **N+1 query**: `findUnique` + `count` + `delete` (3 round trip per versi). Saat `rollbackGroupDocument` loop versi → 3×N query.
- **Tidak ada `deleteManyByDocumentId`** — saat dokumen dihapus, service harus loop / mengandalkan cascade. `groupDocumentService.rollbackGroupDocument` jadi lambat karena loop sequential. Tambahkan method bulk delete.
- **`update` generic tanpa whitelist** — caller bisa update field arbitrer (mis. `documentId`, `userId`, `hash`). Service harus disiplin.
- **`findAllByDocumentId` & `findById` over-fetch:** include `signaturesPersonal`, `signaturesGroup`, `packages.signatures`, `packages.package` — payload bisa besar untuk dokumen dengan banyak versi/signer. Pertimbangkan variant ringan.
- **Tidak ada paginasi** di `findAllByDocumentId` — berisiko bila dokumen di-rollback berkali-kali.

---

## Bagian E. Document Services (`src/services/`)

### E.1. `baseDocumentService.js`

**Fungsi:** Base class untuk operasional dokumen personal & grup. Menampung pipeline upload, validasi PDF, dan verifikasi akses lintas konteks.

**Yang baik:**
- Pipeline `_processDocumentUpload` ringkas: validasi → cek ukuran → hash → upload. Reusable di `DocumentService` & `GroupDocumentService`.
- `_validateFile` cek mimetype, encrypted PDF, dan image-only PDF. Defense-in-depth.
- `_verifyAccess` mendukung 4 jalur: owner, group signer, personal signer, package signer + admin grup.

**Catatan / masalah:**
- **`_getFileSizeLimit` dead code Premium** — selalu return `isPremium: true`, label `"Bypass Mode"`. Sama pola seperti `groupService` (issue #19). Hapus atau implementasikan branching nyata.
- **Logic akses duplikat dengan `PrismaDocumentRepository.findById`** — dua sumber kebenaran. Bila aturan akses berubah, harus diupdate di 2 tempat. Berisiko inkonsisten. Rekomendasi: pindahkan semua authorization ke service ini, repo cukup return raw data (lihat issue #31).
- **`_verifyAccess` rentan false-positive `isPersonalSigner`:**
  ```js
  const isPersonalSigner = document.versions?.some(v => v.signaturesPersonal?.length > 0) ...
  ```
  Tidak filter `signerId === userId`. Bila caller memakai `findByIdSimple` (yang tidak pre-filter `where: { signerId: userId }`), maka **siapapun yang dokumennya pernah ditandatangani user lain akan dianggap personal signer juga**. Ini bug security latent.
  - Fix: tambahkan filter `String(sig.signerId) === sUserId` di `.some()`.
- **`_verifyAccess` admin grup di-skip diam-diam** ketika `groupMemberRepository` tidak di-inject. Di `DocumentService`, `super(fileStorage, userService)` TIDAK pass `groupMemberRepository` (lihat E.2 baris constructor). Akibat: admin grup tidak bisa akses dokumen group via flow personal — tetapi pesan error tidak menjelaskan ini.
  - Fix: inject `groupMemberRepository` ke `DocumentService` juga, atau dokumentasikan perilaku.
- **`_validateFile` mengandalkan `file.buffer`** — kalau multer dikonfigurasi dengan `diskStorage`, `file.buffer` akan undefined → langsung error "tidak valid". Asumsi tersembunyi tentang config multer.
- **`_processDocumentUpload` non-transaksional storage vs DB** — file diupload ke storage sebelum DB transaction. Kalau create record di DB gagal, file orphan di storage. Caller (`createDocument`/`createGroupDocument`) memang manual cleanup, tapi pola ini perlu dokumentasi yang jelas.

---

### E.2. `documentService.js`

**Fungsi:** Service untuk dokumen personal (CRUD, versi, rollback, signed URL).

**Catatan / masalah:**

1. **Constructor tidak inject `groupMemberRepository`:**
   ```js
   super(fileStorage, userService);
   ```
   Akibat `_verifyAccess` admin-grup branch dead. Lihat E.1.

2. **`createDocument` race condition hash duplicate**
   - Cek `findByUserAndHash` di luar transaksi → 2 upload paralel bisa lolos validasi.
   - Saat keduanya call `createWithFirstVersion`, `PrismaVersionRepository.create` punya fallback `P2002` yang **return existing version diam-diam** (lihat issue #32). Caller (service ini) mengira berhasil → user kedua mendapat dokumen baru tapi di-link ke versi user pertama → state korup.
   - Fix: gabungkan cek hash + create di transaksi, atau buat unique constraint + handle P2002 eksplisit.

3. **`getDocumentById` rancu antara NotFound vs Forbidden**
   - `documentRepository.findById` mengembalikan `null` baik untuk "tidak ada" maupun "tidak berakses" (lihat issue #31). Service di sini melempar `NotFound`. **User attacker bisa enumerate document IDs tanpa membedakan apakah ID valid tapi tidak berakses, atau ID tidak ada.** Sebenarnya membantu privacy, tapi membingungkan untuk debugging legitimate user.
   - Fix: pakai pattern repo-raw + service-verifyAccess agar service bisa beri pesan yang tepat.

4. **`updateDocument` tidak whitelist `type`**
   - User bisa kirim `type: "PackageItem"` → dokumen lolos dari `findAllByUserId` (yang `type: { not: "PackageItem" }`). User effectively "menyembunyikan" dokumen dari listingnya sendiri / membuat state aneh.
   - Fix: validasi `type` ∈ enum yang diizinkan.

5. **`deleteDocument` non-transaksional & cleanup order**
   - Sequence: `update currentVersionId=null` → loop delete file → `deleteById`. Bila DB `deleteById` gagal di langkah terakhir, file fisik sudah hilang tapi record DB masih ada (orphan reverse). UX akan menampilkan "dokumen tidak bisa dibuka".
   - Best-effort cleanup file via try/catch sudah ada — bagus, tapi tidak ada retry queue.

6. **`deleteVersion` konflik dengan repo**
   - Service cek `currentVersionId !== versionId` (boleh hapus). Lalu repo `deleteById` cek `totalVersions <= 1` (tolak hapus jika versi terakhir). **Dua aturan berbeda di dua layer** — service mengizinkan, repo bisa menolak. Saat dokumen punya 2 versi dan currentVersion adalah V2, user request hapus V1 → service lolos, repo OK. Tapi semantik aturan tersebar.
   - Fix: pindahkan rule ke service saja, repo cukup `delete`.

7. **`useOldVersion` — SAMA BUG dengan `rollbackGroupDocument` (issue #2):** **HIGH SEVERITY**
   - Loop `deleteById` SEBELUM `update currentVersionId`. `currentVersionId` masih menunjuk ke versi terakhir saat versi tersebut dihapus → potensi FK constraint error.
   - Loop sequential → 3×N query (issue #33).
   - Set `signedFileUrl: null` — verifikasi field ini ada di schema `Document`. Bila tidak ada, Prisma error.
   - Tidak hapus `Signature`/`SignatureGroup` yang terkait V2+ → orphan signatures.
   - Tidak emit audit log.

8. **`getDocumentHistory` `versionNumber` rapuh**
   ```js
   versionNumber: history.length - index
   ```
   Mengandalkan `findAllByDocumentId` order desc. Bila order repo berubah, numbering ikut salah tanpa peringatan. Lebih baik nomor disimpan di DB atau dihitung dari `createdAt` eksplisit.

9. **Inkonsistensi error type:**
   - `getAllDocuments` → `throw new Error("ID user tidak ditemukan.")`
   - `getDocumentFileUrl` → `throw new Error("Dokumen tidak memiliki versi aktif.")`
   - `getDocumentFilePath` → `throw new Error("Tidak ada versi aktif.")`
   
   Seharusnya `CommonError.BadRequest` / `DocumentError.NotFound` agar HTTP status code benar. Sekarang akan jadi 500 generic.

10. **`getDocumentFileUrl` & `getVersionFileUrl` signed URL TTL hardcoded 60 detik** — magic number. Pindahkan ke konstanta.

11. **`updateDocument` tidak emit audit/log** — perubahan title/type tidak ter-track. Pertimbangkan `auditService.log`.

---

## Bagian F. Document Controller (`src/controllers/documentController.js`)

**Fungsi:** Endpoint dokumen personal — upload, list, detail, update, delete, history, rollback, signed URL, AI analyze.

**Yang baik:**
- Semua handler memakai `asyncHandler` — error otomatis ke error middleware.
- Pagination meta diteruskan terpisah ke `sendSuccess(res, msg, data, status, meta)` — clean.
- `useOldVersion` memvalidasi `documentId` & `versionId` ada.

**Catatan / masalah:**

1. **`createDocument` tidak validasi `req.file` & `title`** — sama dengan issue #21 di `groupDocumentController`. Tanpa multer atau dengan field salah, `file` undefined → service crash dengan stack trace 500. Tambahkan guard.

2. **`updateDocument` meneruskan `req.body` mentah ke service** — **POTENSI MASS-ASSIGNMENT**:
   ```js
   const updates = req.body;
   const updatedDocument = await documentService.updateDocument(documentId, userId, updates);
   ```
   Service hanya membaca `updates.title` & `updates.type`, tapi `documentRepository.update` (lihat issue #35) tidak whitelist field di repo level. Bila kelak service di-refactor untuk meneruskan `updates` mentah ke repo (umum saat refactor cepat), user bisa mengirim `userId`, `groupId`, `currentVersionId`, dsb. Saat ini AMAN karena service eksplisit memilih field — tapi perlu **whitelist eksplisit di controller juga** sebagai defense-in-depth.

3. **`analyzeDocument` mengakses `documentService.aiService` langsung dari controller** — **PEMBUKAAN ENCAPSULATION**:
   ```js
   const analysisResult = await documentService.aiService.analyzeDocumentContent(...)
   ```
   Controller menjangkau private property service. Seharusnya `documentService.analyzeDocument(documentId, userId)` jadi method publik di service yang membungkus logic ini. Refactor.

4. **`analyzeDocument` redundan 2 round-trip:** `getDocumentFileUrl` + `getDocumentById` dipanggil terpisah, padahal `getDocumentFileUrl` internal sudah call `getDocumentById`. → 2× repo call ke `findById` (yang sudah berat dengan nested include — issue #40).

5. **`useOldVersion` emit socket di controller, sementara `groupDocumentService.rollbackGroupDocument` emit di service** — **inkonsisten arsitektur**. Pilih satu pola (rekomendasi: di service).

6. **Dependency tidak terpakai:** factory menerima `signatureRepository` dan `fileStorage` tapi tidak dipakai di handler manapun. Dead injection — bersihkan signature factory.

7. **Inkonsistensi nama param URL:**
   - `getDocumentById` → `req.params.id`
   - `getDocumentHistory` / `useOldVersion` / `getDocumentFile` → `req.params.documentId`
   
   Bingungkan saat membaca route. Standardisasi (rekomendasi: `documentId` semua).

8. **`getVersionFile` hardcode `isDownload = true`** — kenapa tidak ikut query `purpose` seperti `getDocumentFile`? Tidak konsisten. Bila user hanya ingin preview versi lama, harus tetap dapat URL download.

9. **Magic string `purpose === "download"`** di `getDocumentFile` — pindahkan ke konstanta (mis. `DOCUMENT_PURPOSES.DOWNLOAD`).

10. **`getAllDocuments` tidak validasi `page`/`limit`** — `parseInt("-5")` = `-5`, lolos ke service → `skip = -60` bisa membuat Prisma error atau perilaku tak terduga. Tambahkan `Math.max(1, page)` & batas `limit` (mis. ≤ 100).

11. **Tidak validasi format `documentId`/`versionId` (UUID)** — string apapun lolos ke service/Prisma. Bila Prisma melakukan cast, akan error 500. Bukan critical, tapi defensif baik.

12. **`updateDocument` response message kurang akurat** — service bisa return `document` tanpa modifikasi (bila `updates` kosong setelah filter), tapi pesan tetap "Dokumen berhasil diperbarui." Salah informasi.

13. **`useOldVersion` socket event hardcode "ke versi V1"** — bila ke depan mendukung rollback ke versi sembarang, pesan akan misleading. Buat dinamis.

---

## Ringkasan Issue Prioritas

> **Legenda Status**: ✅ Fixed · ⏭️ Skipped (alasan di catatan) · ⏳ Pending
>
> **Update terakhir**: 29 April 2026 — Group module (issue #1–30) selesai dikerjakan.

### Group Module (Bagian A–C)

| # | Lokasi | Issue | Severity | Status |
|---|--------|-------|----------|--------|
| 1 | `groupService.removeMember` | Tidak panggil `deletePendingSignersByGroupAndUser` → dokumen mandek di pending | **High** | ✅ Fixed (inject signerRepo + cleanup) |
| 2 | `groupDocumentService.rollbackGroupDocument` | Order salah: delete versi sebelum reset `currentVersionId` → potensi FK error | **High** | ✅ Fixed (reset ke V1 dulu, lalu delete V2+) |
| 3 | `groupSignatureService.saveDraft` | Tidak validasi membership & signer eligibility; trust client `id` | **High** | ✅ Fixed (validasi via `findPendingByUserAndDoc` + ignore client id) |
| 4 | `groupSignatureService.updateDraftPosition`/`deleteDraft` | Tidak cek `status === 'draft'` → bisa modifikasi signature final | **High** | ✅ Fixed (BadRequest jika `status !== 'draft'`) |
| 5 | `PrismaGroupMemberRepository.createFromInvitation` | Race condition `usageLimit` decrement | **High** | ✅ Fixed (re-read invitation di dalam `$transaction`) |
| 6 | `PrismaGroupRepository.deleteById` | Verifikasi cascade di `schema.prisma`; bila tidak ada, akan FK error | **High** (kondisional) | ✅ Fixed (`onDelete: SetNull` eksplisit + `@@unique`) |
| 7 | `groupService.acceptInvitation` | Cek limit member di luar transaksi → race condition | Medium | ⏭️ Skipped (limit dibypass oleh dead code premium) |
| 8 | `groupService.createInvitation` | Role tidak di-whitelist | Medium | ✅ Fixed (whitelist di `groupController`) |
| 9 | `groupDocumentService.createGroupDocument` | Tidak ada quota check & membership check | Medium | ⏭️ Skipped (quota dibypass; membership di-handle repo) |
| 10 | `groupDocumentService.updateGroupDocumentSigners` | Multi-delete tanpa transaksi | Medium | ✅ Fixed (single `$transaction` + `deleteMany`/`createMany` via `replacePendingSigners`) |
| 11 | `groupSignatureService.signDocument` | Tidak transaksional; trust client `signatureData.id` | Medium | ✅ Fixed (validasi state + ignore client id + reset accessCode) |
| 12 | `groupDocumentService.finalizeGroupDocument` | `accessCode` & `verificationUrl` hanya ke `allSignatures[0]` — semantik ambigu | Medium | ⏭️ Skipped (perlu keputusan domain; hanya hapus `console.log`) |
| 13 | `PrismaGroupDocumentSignerRepository.markAllAsSigned` | Force SIGNED tanpa filter status — audit trail tidak akurat | Medium | ✅ Fixed (filter `status: 'PENDING'`) |
| 14 | `PrismaGroupDocumentSignerRepository.updateSignatureId` | Tanpa filter `PENDING` → bisa menggeser signature SIGNED | Medium | ✅ Fixed (filter `status: 'PENDING'`) |
| 15 | `PrismaGroupSignatureRepository.update` | Logika `signedAt` implicit via `ipAddress` | Medium | ✅ Fixed (logika `signedAt` eksplisit) |
| 16 | `groupService.deleteGroup` | Tidak cleanup file storage | Low–Medium | ⏭️ Skipped (post-migrasi: dokumen di-preserve, bukan cascade) |
| 17 | `PrismaGroupRepository.findById` | Nested include berat — perhatikan performa | Low–Medium | ⏭️ Skipped (performance, bukan bug) |
| 18 | `PrismaGroupSignatureRepository.delete` | Pakai `deleteMany` di PK unique | Low | ✅ Fixed (`delete` + handle `P2025`, return count) |
| 19 | Semua service | Dead code `isPremium` / `isOwnerPremium` (bypassed) | Low | ⏭️ Skipped (cosmetic; akan dibersihkan saat implementasi premium nyata) |
| 20 | Semua repo | Variabel `start` tidak terpakai, JSDoc duplikat | Low | ✅ Fixed (cleanup `start`, JSDoc) |
| 21 | `groupDocumentController.uploadGroupDocument` | Tidak validasi `req.file` & `title` → potensi crash 500 | **High** | ✅ Fixed (validasi file + title trim/length) |
| 22 | `groupDocumentController` (upload/updateSigners) | `JSON.parse(signerUserIds)` raw → 500 saat malformed | Medium | ✅ Fixed (`safeJsonParse` util) |
| 23 | `groupSignatureController.getRealIpAddress` | Rentan spoofing bila `trust proxy` tidak dikonfigurasi | Medium | ⏭️ Skipped (infra config di `app.js`) |
| 24 | `groupSignatureController.signDocument` | Tidak validasi tipe numerik koordinat | Medium | ✅ Fixed (`validateFiniteNumber` util) |
| 25 | `groupDocumentController.finalizeDocument` ↔ `groupSignatureController.finalizeGroupDocument` | Endpoint duplikat dengan input source berbeda | Medium | ⏭️ Skipped (backward compat; keduanya masih dipakai route file berbeda) |
| 26 | `groupController.acceptInvitation` | Normalisasi `newMember.user.profilePictureUrl` dead code | Low | ✅ Fixed (kode dead dihapus + komentar) |
| 27 | `groupController` & `groupDocumentController` | Helper `parseGroupId` duplikat | Low | ✅ Fixed (pindah ke `utils/validationUtils.js`) |
| 28 | `groupController.createGroup` / `createInvitation` / `removeMember` | Validasi input minim | Low–Medium | ✅ Fixed (length name, whitelist role, validasi `userIdToRemove`) |
| 29 | `groupSignatureController.updateDraftPosition` | Branch `if (!result)` dead code & pesan response ambigu | Low | ✅ Fixed (branch dihapus) |
| 30 | Endpoint sign | Tidak ada rate-limit / brute-force protection | Medium (infra) | ⏭️ Skipped (middleware concern) |

#### Bonus Fix di Modul Group (di luar tabel)

| Lokasi | Perubahan |
|---|---|
| `prisma/schema.prisma` | Tambah `@@unique([groupId, userId])` di `GroupMember` agar mencegah double-membership |
| `prisma/schema.prisma` | Eksplisit `onDelete: SetNull` di `Document.currentVersion` & `Document.group` |
| `PrismaGroupMemberRepository.createFromInvitation` | Cek member duplikat di dalam transaksi (defensive, melengkapi unique constraint) |
| `PrismaGroupDocumentSignerRepository.countPendingSigners` | Tambah try/catch konsisten dengan method lain |
| Frontend `groupService.js` | `createInvitation` default role `'signer'` → `'member'` (sinkron dengan backend whitelist) |
| Frontend `utils/groupValidation.js` | Single source of truth untuk konstrain (name 100, title 200, file 20MB, role whitelist) |
| Backend `groupDocumentController.uploadGroupDocument` | Izinkan `signerUserIds = []` → dokumen DRAFT (sinkron dengan janji UI) |

### Document Module (Bagian D–F) — 🚧 In Progress

| # | Lokasi | Issue | Severity | Status |
|---|--------|-------|----------|--------|
| 31 | `PrismaDocumentRepository.findById` | Authorization di repository (anti-pattern); `null` = not found OR unauthorized | **High** | ✅ Fixed (auth dipindah ke service `getDocumentById` → `_verifyAccess`; repo hanya fetch data; null = not found, 403 = forbidden) |
| 32 | `PrismaVersionRepository.create` | Fallback `P2002` return existing diam-diam → state inkonsisten di caller | **High** | ✅ Fixed (P2002 → throw `DocumentError.DuplicateVersion` 409 dengan meta `{documentId, hash}`; tidak ada lagi silent fallback) |
| 33 | `PrismaVersionRepository.deleteById` | Business logic ("tidak boleh hapus versi asli") di repo + N+1 query (findUnique + count + delete) | Medium | ✅ Fixed (business logic dipindah ke service via #47; repo `deleteById` skrg cukup `delete` + handle P2025; tidak ada lagi N+1) |
| 34 | `PrismaDocumentRepository` | Tanpa try/catch wrapper di semua method → error mentah Prisma bocor | Medium | ✅ Fixed (try/catch + `CommonError.DatabaseError` di `findById`, `findFirst`, `findByIdSimple`, `findAllByUserId`, `update`, `deleteById`) |
| 35 | `PrismaDocumentRepository.update` | Return `null` saat `P2025` tanpa logging — caller ambigu | Medium | ✅ Fixed (tetap return null untuk back-compat namun emit `console.warn` dengan documentId + code P2025) |
| 36 | `PrismaVersionRepository.findById` | Throw `NotFound` (inkonsisten dengan konvensi nullable findById) | Low–Medium | ✅ Fixed (return null bila tidak ada; semua caller existing sudah handle null) |
| 37 | `PrismaVersionRepository` | Tidak ada `deleteManyByDocumentId` → `rollbackGroupDocument` loop sequential lambat | Medium | ✅ Fixed (tambah `deleteManyByIds(ids)`; `useOldVersion` & `rollbackGroupDocument` skrg satu round-trip DB delete, bukan N) |
| 38 | `PrismaDocumentRepository.findById` | `console.log` debug aktif (non-prod) | Low | ✅ Fixed (`AuthDebug` log dihapus karena auth sudah pindah ke service) |
| 39 | `PrismaDocumentRepository.deleteById` | Pakai `deleteMany` di PK unique | Low | ✅ Fixed (`prisma.document.delete` + handle P2025 idempotent; return `{count}` untuk back-compat) |
| 40 | `PrismaDocumentRepository.findById` & `PrismaVersionRepository.findAllByDocumentId` | Over-fetch nested include + tidak ada paginasi versi | Low–Medium | ✅ Fixed (tambah light variant `findByIdSimple` & `findAllIdsByDocumentId`; rollback flow + `deleteVersion`/`getVersionFileUrl`/`getDocumentFilePath` pakai variant ringan) |
| 41 | `documentService.useOldVersion` | Sama dengan #2 — order delete sebelum reset `currentVersionId` → potensi FK error | **High** | ✅ Fixed (reset `currentVersionId` sebelum loop delete + try/catch best-effort delete file) |
| 42 | `baseDocumentService._verifyAccess` | `isPersonalSigner` tidak filter `signerId === userId` → false-positive akses bila pakai `findByIdSimple` | **High** | ✅ Fixed (kedua cabang `.some()` filter `sig.signerId === userId`) |
| 43 | `documentService.createDocument` | Race condition hash duplicate + interaksi dengan fallback P2002 → state korup | **High** | ✅ Fixed (cek dedup hash + judul dipindah ke dalam `$transaction` di `createWithFirstVersion`; service membungkus call dengan try/catch + best-effort cleanup storage) |
| 44 | `documentService.constructor` | Tidak inject `groupMemberRepository` → admin grup branch dead di `_verifyAccess` | Medium | ✅ Fixed (constructor & wiring di `app.js` di-update untuk meneruskan `groupMemberRepository` ke `super()`) |
| 45 | `baseDocumentService` & `PrismaDocumentRepository` | Logic akses duplikat (dua sumber kebenaran) | Medium | ✅ Fixed (logic akses dihapus dari repo `findById`; satu-satunya sumber kebenaran sekarang `_verifyAccess` di service) |
| 46 | `documentService.updateDocument` | `type` tidak di-whitelist (bisa diubah ke `PackageItem`) | Medium | ✅ Fixed (whitelist `USER_ALLOWED_DOCUMENT_TYPES` = General/Group) |
| 47 | `documentService.deleteVersion` | Aturan "tidak boleh hapus versi terakhir" tersebar di service & repo | Low–Medium | ✅ Fixed (rule disatukan di service via `countByDocumentId`; repo `delete` + handle P2025) |
| 48 | `documentService` (`getAllDocuments`/`getDocumentFileUrl`/`getDocumentFilePath`) | `throw new Error(...)` generik → 500 alih-alih HTTP code spesifik | Medium | ✅ Fixed (semua → `CommonError.BadRequest` / `DocumentError.InvalidVersion`) |
| 49 | `documentService.useOldVersion` | Tidak hapus signatures terkait V2+ → orphan; tidak audit log | Medium | ✅ Fixed (cleanup eksplisit `signatureRepository.deleteBySignerAndVersion(null, vid)` + `auditService.log('ROLLBACK_DOCUMENT_VERSION', ...)`) |
| 50 | `documentService.getDocumentHistory` | `versionNumber` dihitung dari order array (rapuh) | Low | ✅ Fixed (numbering eksplisit berbasis `createdAt` ascending via `Map`) |
| 51 | `documentService` signed URL | TTL hardcoded `60` (magic number) | Low | ✅ Fixed (`SIGNED_URL_TTL_SECONDS` di `config/constants.js`) |
| 52 | `baseDocumentService._validateFile` | Asumsi `file.buffer` ada (multer memoryStorage) tanpa dokumentasi | Low | ✅ Fixed (JSDoc lengkap menjelaskan asumsi multer memoryStorage; dampak kalau migrasi ke disk storage) |
| 53 | `baseDocumentService._getFileSizeLimit` | Dead code Premium (selalu return Bypass Mode) | Low | ✅ Fixed (method dihapus; size check inline di `_processDocumentUpload` dengan `DOCUMENT_LIMITS.MAX_FILE_SIZE`; konstanta lama `_FREE`/`_PREMIUM` dipertahankan sebagai alias untuk back-compat `userService.getUserLimits`) |
| 54 | `documentController.createDocument` | Tidak validasi `req.file` & `title` → 500 | **High** | ✅ Fixed (controller cek `req.file` & `title.trim()`; throw `CommonError.BadRequest` dengan pesan jelas; service tidak lagi crash 500 saat multer tidak attach) |
| 55 | `documentController.analyzeDocument` | Akses `documentService.aiService` langsung (encapsulation broken) + 2× repo call redundan | Medium | ✅ Fixed (tambah `documentService.analyzeDocument(documentId, userId)`; controller delegate sekali; auth check sekali; tidak ada akses `aiService` dari controller) |
| 56 | `documentController.updateDocument` | Pass `req.body` mentah → potensi mass-assignment (defense-in-depth) | Medium | ✅ Fixed (controller whitelist `ALLOWED_UPDATE_FIELDS = [title, type]` sebelum dispatch; defense-in-depth karena service juga sudah whitelist via #46) |
| 57 | `documentController.useOldVersion` | Emit socket di controller (inkonsisten dengan group flow yang emit di service) | Medium | ✅ Fixed (`io` di-inject ke `DocumentService`; `_emitToGroup` helper mengikuti pola `groupDocumentService`; controller hanya orchestrate) |
| 58 | `documentController.getAllDocuments` | Tidak validasi `page`/`limit` (negative/over-large) | Medium | ✅ Fixed (utility `parsePagination` di `validationUtils`; clamp page>=1, limit 1..100, default 10) |
| 59 | `documentController.getVersionFile` | `isDownload` hardcoded `true` (tidak pakai query `purpose`) | Low | ✅ Fixed (honor `?purpose=download`; default view inline; konsisten dengan `getDocumentFile`) |
| 60 | `documentController` factory | Dead injection (`signatureRepository`, `fileStorage` tidak dipakai) | Low | ✅ Fixed (`createDocumentController(documentService)` saja; `app.js` updated; `io` juga drop karena pindah ke service di #57) |
| 61 | `documentController` | Inkonsistensi nama param URL (`id` vs `documentId`) | Low | ✅ Fixed (helper `pickDocumentId(params)` menormalkan keduanya tanpa breaking route + breaking client; semua handler pakai helper) |
| 62 | `documentController.getDocumentFile` | Magic string `"download"` (pindah ke konstanta) | Low | ✅ Fixed (`DOCUMENT_FILE_MODE = { DOWNLOAD, VIEW }` di `config/constants.js`) |
| 63 | `documentController` | Tidak validasi format UUID untuk `documentId`/`versionId` | Low | ✅ Fixed (utility `assertUuid` di `validationUtils`; semua handler menolak format non-UUID dengan 400 sebelum sentuh service/DB) |
| 64 | `documentController.updateDocument` & `useOldVersion` | Pesan response statis (tidak akurat saat no-op atau rollback non-V1) | Low | ⚠️ Partial (rollback non-V1 mustahil setelah #41 sudah validate "V1 only"; no-op `updateDocument` tetap return 200 dengan pesan statis — dianggap acceptable, biaya refactor > value) |

---

## Rekomendasi Tindakan Berurutan

### Group Module — ✅ Selesai

1. ✅ **Fix issue #1** (`removeMember`) — cleanup pending signers.
2. ✅ **Fix issue #4** (status guard di `updateDraftPosition` / `deleteDraft`).
3. ✅ **Fix issue #2** (order rollback).
4. ✅ **Fix issue #3 & #11** (validasi server-side `signatureData.id` + membership/signer eligibility).
5. ✅ **Fix issue #5** (race condition `usageLimit` — re-read in tx).
6. ✅ **Verifikasi `schema.prisma`** — `@@unique([groupId, userId])` + `onDelete: SetNull` eksplisit.
7. ✅ **Cleanup quality** — `start` variables, JSDoc duplikat, helper duplikat (`parseGroupId`).
8. ✅ **Fix issue #10** (`updateGroupDocumentSigners`) — single `$transaction` + `deleteMany`/`createMany` via `replacePendingSigners`.

**Statistik Group Module**: 23 dari 30 issue diperbaiki, 7 di-skip (alasan tercatat), 0 pending.

### Document Module — ✅ Selesai (Bertahap)

#### PR-by-PR progress

1. ✅ **PR Quick Wins DocumentService** — #41 (order rollback), #46 (whitelist `type`), #47 (rule terkonsolidasi `deleteVersion`), #48 (error type semantik), #50 (versionNumber stabil), #51 (TTL via konstanta).
2. ✅ **PR Security `_verifyAccess`** — #42 (filter `signerId === userId` pada kedua cabang `.some()`), #44 (`DocumentService` inject `groupMemberRepository` ke base class agar admin-grup branch aktif).
3. ✅ **PR `useOldVersion` cleanup + audit** — #49 (cleanup eksplisit signaturePersonal per versi yang dihapus + audit log `ROLLBACK_DOCUMENT_VERSION` via `auditService`).
4. ✅ **PR `createDocument` race + `VersionRepository.create` P2002** — #43 (cek dedup hash + judul di dalam `$transaction` + best-effort storage cleanup), #32 (P2002 sekarang throw `DocumentError.DuplicateVersion` 409 alih-alih return existing diam-diam).
5. ✅ **PR Repository hardening + auth refactor** — #31, #45 (auth pindah dari repo `findById` ke service `_verifyAccess`), #34 (try/catch di semua method repo), #35 (log warning saat P2025), #38 (hapus `AuthDebug` log), #39 (`delete` + handle P2025 idempotent, ganti `deleteMany` di PK unique).
6. ✅ **PR `VersionRepository` methods** — #33 (business logic dipindah ke service, tidak ada N+1 di repo), #36 (`findById` nullable konsisten), #37 (`deleteManyByIds` bulk delete; rollback flow 1 round-trip), #40 (`findByIdSimple` & `findAllIdsByDocumentId` light variants untuk mengurangi over-fetch).
7. ✅ **PR `documentController` hardening** — #54 (validasi `file`/`title`), #55 (encapsulation `aiService` + auth single-call via `documentService.analyzeDocument`), #56 (whitelist body), #57 (emit realtime di service via `io` injection), #58 (paginasi clamp), #59 (`?purpose=download` honor), #60 (drop dead injection), #61 (`pickDocumentId` normalisasi `:id`/`:documentId`), #62 (`DOCUMENT_FILE_MODE` constant), #63 (`assertUuid` UUID validation). #64 partial — rollback non-V1 mustahil paska #41.

#### Sisa pekerjaan

_(none di scope analisis ini)_

**Statistik Document Module**: 33 dari 34 issue diperbaiki (1 partial: #64), 0 hard-pending. Issue #52 & #53 tetap di-skip (Low: dokumentasi & dead code premium).

> **Catatan**: Tabel D-F di atas masih mencantumkan #52 (`_validateFile.buffer` doc) dan #53 (`_getFileSizeLimit` Bypass Mode) sebagai "Pending". Keduanya sengaja di-skip karena bukan bug fungsional — #52 hanya butuh JSDoc note, #53 dead code yang akan dibersihkan saat implementasi premium nyata (sama dengan rasional skip #19 di Group Module).

