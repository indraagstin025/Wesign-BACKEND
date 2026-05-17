# 🟢 Low Issues (5)

Refactor, cleanup, dan technical debt. Bisa dikerjakan sambil lalu saat menyentuh area terkait.

[← Kembali ke index](./README.md)

---

## Progress Tracker

**Branch:** `fix/sprint4-low`
**Target merge:** `fix/sprint3-medium` → `main`

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| [L-1](#l-1) | Extract `validateSignatureImageUrl` helper | ⬜ Belum | `domain/SignatureValidator.js` (baru) | 30 min | — |
| [L-2](#l-2) | Extract `AuditTrailUploader` | ⬜ Belum | `infrastructure/pdf/AuditTrailUploader.js` (baru) | 45 min | — |
| [L-3](#l-3) | Extract `buildVerificationUrl` helper | ⬜ Belum | `utils/urlHelper.js` | 15 min | — |
| [L-4](#l-4) | Replace `dummyTrends` dengan kalkulasi real | ⬜ Belum | `services/adminService.js` | 2 jam | — |
| [L-5](#l-5) | Implement `cleanupExpiredLocks` cron | ⬜ Belum | `cron/cleanupExpiredLocks.js` (baru) | 1 jam | — |

**Legend:** ⬜ Belum · 🟡 Progress · ✅ Selesai · ⛔ Blocked

### Validation Checklist

- [ ] `validateSignatureImageUrl` dipanggil dari 3 service via 1 helper, semua test pass
- [ ] Audit trail upload via 1 helper, hasil sama persis
- [ ] Build verification URL via 1 helper, semua test pass
- [ ] `getDashboardStats` return trends real (bukan hardcoded 12.5/5.4/2.0/8.5)
- [ ] `cleanupExpiredLocks` cron registered (skip kalau Live Lock feature belum aktif)

### Catatan Pengerjaan

Update kolom **Status** dan **Commit** saat selesai. Strategi: L-3 → L-1 → L-2 → L-4 → L-5 (helper extraction dulu, baru fitur baru).

---

<a id="l-1"></a>
## L-1 · Duplikasi `_validateSignatureImageUrl` di 3 service

- **Kategori:** Quality
- **Lokasi:**
  - `Backend-DigiSign/src/services/signatureService.js:38-49`
  - `Backend-DigiSign/src/services/groupSignatureService.js:209-219`
  - `Backend-DigiSign/src/application/group-documents/GroupDocumentUseCases.js:99-110`

**Saran:** Extract ke helper di `src/domain/SignatureValidator.js` atau `utils/`:
```js
// utils/signatureValidator.js
export const validateSignatureImageUrl = (url) => {
  if (!url) return;
  if (!url.startsWith("data:image/") && !url.startsWith("https://")) {
    throw CommonError.BadRequest("Format tanda tangan tidak valid.");
  }
  if (url.startsWith("data:image/") && url.length > 700_000) {
    throw CommonError.BadRequest("Ukuran gambar tanda tangan terlalu besar.");
  }
};
```

---

<a id="l-2"></a>
## L-2 · Duplikasi upload audit trail PDF di 3 lokasi

- **Kategori:** Quality
- **Lokasi:**
  - `Backend-DigiSign/src/services/signatureService.js:122-130`
  - `Backend-DigiSign/src/application/group-documents/GroupDocumentUseCases.js:268-278`
  - `Backend-DigiSign/src/application/packages/PackageUseCases.js:355-362`

**Saran:** Extract ke `infrastructure/pdf/AuditTrailUploader.js`:
```js
async uploadAuditTrail(buffer, userId) {
  const path = `audit-trails/${userId}/${crypto.randomBytes(16).toString("hex")}.pdf`;
  return this.fileStorage.uploadFile(path, buffer, "application/pdf");
}
```

---

<a id="l-3"></a>
## L-3 · Duplikasi build verification URL

- **Kategori:** Quality
- **Lokasi:**
  - `Backend-DigiSign/src/services/signatureService.js:101-102`
  - `Backend-DigiSign/src/application/packages/PackageUseCases.js:312-313`
  - `Backend-DigiSign/src/application/group-documents/GroupDocumentUseCases.js:240-241`

**Saran:** Helper `buildVerificationUrl(signatureId)` di `utils/urlHelper.js`:
```js
export const buildVerificationUrl = (signatureId) => {
  const base = (process.env.VERIFICATION_URL || "http://localhost:5173").replace(/\/$/, "");
  return `${base}/verify/${signatureId}`;
};
```

---

<a id="l-4"></a>
## L-4 · `dummyTrends` di `getDashboardStats` masih hardcoded

- **Kategori:** Quality
- **Lokasi:** `Backend-DigiSign/src/services/adminService.js:88-93`

**Deskripsi:** `dummyTrends: { users: 12.5, documents: 5.4, ... }` — ditampilkan ke admin dashboard sebagai trends asli.

**Saran:** Hitung trends real dengan compare period (mis. 7 hari terakhir vs 7 hari sebelumnya):
```js
const last7d = await prisma.user.count({ where: { createdAt: { gte: sevenDaysAgo } } });
const prev7d = await prisma.user.count({ where: { createdAt: { gte: fourteenDaysAgo, lt: sevenDaysAgo } } });
const usersTrend = prev7d > 0 ? ((last7d - prev7d) / prev7d) * 100 : 0;
```

---

<a id="l-5"></a>
## L-5 · `cleanupExpiredLocks` belum diimplementasikan (referenced di roadmap)

- **Kategori:** Quality
- **Lokasi:** Cron tidak ada

**Deskripsi:** Roadmap fitur Live Locking mention cron untuk auto-release expired locks tiap 1 menit. Belum diimplementasi.

**Saran:** Kalau fitur live lock akan diaktifkan, tambahkan cron baru di `src/cron/cleanupExpiredLocks.js` dan register di `src/cron/index.js`.

---

[← Medium](./03-medium.md) · [Index](./README.md) · [Lanjut ke Action Plan →](./05-action-plan.md)
