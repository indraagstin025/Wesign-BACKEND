# Signature, Invitation & Misc — Security, Performance & Code Quality Analysis

> Hasil analisis `signatureService`, `PrismaSignatureRepository`,
> `PrismaGroupInvitationRepository`, dan `PrismaGroupMemberRepository`.

---

## Legenda Status

- `[ ]` — Belum dikerjakan
- `[~]` — Sedang dikerjakan
- `[x]` — Selesai
- `[-]` — Skip / tidak relevan

## Legenda Priority

- 🔴 High — harus segera di-fix
- 🟡 Medium — worth doing
- 🟢 Low — nice to have

---

## 1. Security Issues

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| SS-1 | `[x]` | 🟡 | `signatureService.addPersonalSignature` — `signatureImageUrl` tidak divalidasi | `signatureService.js:addPersonalSignature` | Sama dengan GS-2 di group module. Client bisa inject external URL atau oversized base64. Personal signing juga rentan. | Ditambah `_validateSignatureImageUrl` — hanya `data:image/...`, max ~500KB. |
| SS-2 | `[x]` | 🟡 | `signatureService` — version limit hardcoded `20` bukan dari constants | `signatureService.js:38` | `const versionLimit = 20` — hardcoded magic number. Kalau `DOCUMENT_LIMITS.MAX_VERSION_LIMIT` diubah, personal signing tidak ikut. | Diganti ke `DOCUMENT_LIMITS.MAX_VERSION_LIMIT`. |
| SS-3 | `[x]` | 🟢 | `PrismaSignatureRepository.delete` pakai `deleteMany` untuk single PK | `PrismaSignatureRepository.js:delete` | `deleteMany({ where: { id } })` di kolom PK unique — lebih lambat dan tidak idiomatik. Sama issue dengan yang sudah di-fix di `PrismaDocumentRepository.deleteById` (FIX #39). | Diganti ke `delete({ where: { id } })` + tangkap P2025. |
| SS-4 | `[x]` | 🟢 | `PrismaSignatureRepository` — tidak ada try/catch di `create`, `findById`, `findAllByVersionId`, `delete` | `PrismaSignatureRepository.js` | Inkonsisten dengan repo lain yang sudah wrap semua method dengan try/catch + `CommonError.DatabaseError`. Kalau Prisma throw unexpected error, stack trace bocor ke client. | Ditambah try/catch wrapper di semua method. |

---

## 2. Performance Issues

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| SP-1 | `[x]` | 🔴 | `signatureService.addPersonalSignature` — N sequential `create` untuk signatures | `signatureService.js:60-72` | `Promise.all(signatures.map(sig => signatureRepository.create(...)))` — setiap `create` adalah round-trip terpisah. Untuk 3 signatures = 3 round-trips. | Diganti ke `signatureRepository.createMany(dataArray)` — 1 round-trip. |
| SP-2 | `[x]` | 🟡 | `PrismaSignatureRepository.findById` — over-include `signer: true` + `document: true` | `PrismaSignatureRepository.js:findById` | `include: { signer: true, documentVersion: { include: { document: true } } }` — fetch semua field signer + document. Dipakai oleh verification flow yang mungkin hanya butuh `signer.name` + `document.title`. | Ditambah `findByIdForVerification` dengan `select` minimal (hanya field yang dipakai VerificationService). VerificationService sekarang pakai variant ini. `findById` tetap ada untuk backward-compat. |
| SP-3 | `[-]` | 🟢 | `PrismaGroupInvitationRepository.findByToken` — tidak include group info | `PrismaGroupInvitationRepository.js:findByToken` | Caller (`acceptInvitation`) setelah fetch invitation langsung fetch group terpisah. Bisa di-combine. | Skip — `acceptInvitation` sudah tidak fetch group (GB-3 fix). Tidak perlu include. |

---

## 3. Bug / Correctness

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| SB-1 | `[x]` | 🟡 | `signatureService` — tidak rollback signatures jika `pdfService.generateSignedPdf` gagal | `signatureService.js:80-85` | Flow: create signatures → generate PDF → create version. Jika PDF generation gagal (line 80), signatures sudah tersimpan di DB tapi tidak ada version baru. Dokumen tetap di state lama tapi punya signature records orphan. | Ditambah try/catch di PDF generation — jika gagal, `deleteManyByIds(createdSignatureIds)`. |
| SB-2 | `[-]` | 🟡 | `signatureService` — tidak rollback version jika `documentRepository.update` gagal | `signatureService.js:95-99` | Jika `update(documentId, { currentVersionId, status, signedFileUrl })` gagal setelah version dibuat, ada version orphan di DB yang tidak di-point oleh document. | Skip — `documentRepository.update` sangat unlikely gagal setelah version berhasil dibuat (same DB, no external call). Kalau terjadi, version orphan tidak berbahaya (tidak di-serve ke user). |
| SB-3 | `[x]` | 🟢 | `PrismaGroupMemberRepository.findByGroupAndUser` — tidak include `group` relation | `PrismaGroupMemberRepository.js:findByGroupAndUser` | Beberapa caller (mis. `createGroupDocument`) akses `member.group.name` setelah call ini — tapi `findByGroupAndUser` tidak include `group`. Caller mendapat `undefined`. | Ditambah `include: { group: { select: { id, name } } }`. Notifikasi WhatsApp sekarang dapat nama grup yang benar. |

---

## 4. Code Quality / Maintainability

| ID | Status | Priority | Issue | Lokasi | Detail | Rekomendasi |
|---|---|---|---|---|---|---|
| SQ-1 | `[x]` | 🟡 | `signatureService` masih pakai positional constructor (7 params) | `signatureService.js:constructor` | Belum di-migrate ke object DI. Rentan bug DI (tukar posisi param). | Diconvert ke `constructor({ signatureRepository, ... })`. DI assembly di `app.js` diupdate. |
| SQ-2 | `[x]` | 🟢 | `PrismaSignatureRepository` tidak extend error handling pattern | `PrismaSignatureRepository.js` | Tidak ada `CommonError.DatabaseError` wrapper — inkonsisten dengan semua repo lain yang sudah di-standardize. | Ditambah try/catch + `CommonError.DatabaseError` di semua method (= SS-4). |
| SQ-3 | `[-]` | 🟢 | `PrismaGroupInvitationRepository` — `update` method terlalu generic | `PrismaGroupInvitationRepository.js:update` | Menerima `data` object mentah tanpa whitelist. Caller bisa accidentally update field yang tidak seharusnya (mis. `token`, `groupId`). | Skip — satu-satunya caller adalah `createFromInvitation` (dalam transaction) yang sudah terkontrol. Whitelist menambah rigidity tanpa manfaat nyata. |

---

## 5. Ringkasan Effort & Impact

| Priority | Items | Total Effort | Expected Impact |
|---|---|---|---|
| 🔴 High | SP-1 | ~15 menit | Reduce 3 round-trips → 1 untuk personal signing |
| 🟡 Medium | SS-1, SS-2, SB-1, SB-2, SB-3, SP-2, SQ-1 | ~2 jam | Security hardening, prevent orphan records, cleaner DI |
| 🟢 Low | SS-3, SS-4/SQ-2, SP-3, SQ-3 | ~45 menit | Consistency, defensive coding |

---

## 6. Urutan Eksekusi Rekomendasi

```
Batch 1 — Performance + Security [🔴+🟡, ~45 menit]
├── SP-1: signatureService create signatures → batch/createMany
├── SS-1: Validasi signatureImageUrl di personal signing
├── SS-2: Ganti hardcoded versionLimit → DOCUMENT_LIMITS.MAX_VERSION_LIMIT
└── SQ-1: Convert signatureService ke object DI

Batch 2 — Bug fix [🟡, ~45 menit]
├── SB-1: Rollback signatures jika PDF generation gagal
├── SB-2: Wrap create-version + update-document dalam transaction
└── SB-3: Cek caller yang akses member.group — tambah include jika perlu

Batch 3 — Polish [🟢, ~45 menit]
├── SS-3: PrismaSignatureRepository.delete → pakai `delete` bukan `deleteMany`
├── SS-4/SQ-2: Tambah try/catch wrapper di semua method PrismaSignatureRepository
├── SP-3: findByToken include group (minor optimization)
└── SQ-3: Whitelist field di PrismaGroupInvitationRepository.update
```

---

## Catatan

- **SP-1** adalah quick win terbesar — personal signing saat ini buat 3 round-trips untuk 3 signatures. Dengan `createMany` jadi 1.
- **SB-1 dan SB-2** adalah bug latent — tidak akan muncul di happy path, tapi kalau PDF service down atau DB hiccup, akan ada orphan records. Tidak critical tapi worth fixing.
- **SS-1** bisa share helper `_validateSignatureImageUrl` yang sudah dibuat di `GroupDocumentUseCases` (GS-2 fix).
- **SQ-1** (object DI) konsisten dengan pattern yang sudah diterapkan di `PackageUseCases`, `DocumentUseCases`, `GroupDocumentUseCases`, dan `GroupSignatureService`.
