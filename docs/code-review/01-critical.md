# 🔴 Critical Issues (5)

Wajib diperbaiki **sebelum merge** ke `main`. Setiap isu di sini menyebabkan endpoint rusak total, security hole, atau data integrity loss.

[← Kembali ke index](./README.md)

---

<a id="cr-1"></a>
## CR-1 · Endpoint `createPackage` rusak total — argumen tidak sinkron

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/application/packages/PackageUseCases.js:122` & `Backend-DigiSign/src/repository/prisma/PrismaPackageRepository.js:22`

**Deskripsi:**
Service memanggil:
```js
this.packageRepository.createPackageWithDocuments(userId, title || "Paket Baru", docVersionIds)
```
hanya 3 argumen, sedangkan repo dideklarasikan:
```js
async createPackageWithDocuments(userId, title, label, docVersionIds) { ... }
```
Akibatnya `docVersionIds` array masuk ke posisi `label`, dan parameter `docVersionIds` di repo menjadi `undefined`. Saat `docVersionIds.map(...)` dieksekusi → `TypeError: Cannot read properties of undefined`.

**Dampak:**
Endpoint `POST /api/packages` (legacy create-from-existing-docs) selalu gagal 500. Hanya `createPackageMultiUpload` (yang lewat `/api/packages/upload`) yang berjalan karena memanggil dengan 4 argumen.

**Saran:**
```js
// PackageUseCases.createPackage — tambahkan label
return await this.packageRepository.createPackageWithDocuments(
  userId,
  title || "Paket Baru",
  "General",          // default label
  docVersionIds
);
```

---

<a id="cr-2"></a>
## CR-2 · `adminService.forceDeleteDocument` tidak benar-benar hard-delete

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/src/repository/prisma/PrismaAdminRepository.js:91-103`

**Deskripsi:**
Method memanggil `prisma.document.delete()`, tetapi `softDeleteMiddleware` (di `infrastructure/prisma/softDeleteMiddleware.js`) mengintercept operasi `delete` pada model `document` dan mengubahnya menjadi `update { deletedAt: new Date() }`. Padahal ada method `hardDeleteDocument` di repo yang sama yang sudah pakai raw query untuk bypass extension — tapi controller `forceDeleteDocument` tidak memanggilnya.

**Dampak:**
Saat admin klik "Force Delete" pada dokumen yang dilaporkan/melanggar, dokumen hanya ter-soft-delete. Pengguna pelanggar tetap bisa melihat dokumennya di trash dan restore. Audit log tetap mencatat "FORCE_DELETE_DOCUMENT" — yang misleading.

**Saran:**
Ubah `forceDeleteDocument` di repo agar pakai raw delete (sama seperti `hardDeleteDocument`):
```js
async forceDeleteDocument(documentId) {
  try {
    await this.prisma.$executeRaw`DELETE FROM "public"."documents" WHERE "id" = ${documentId}::uuid`;
    return { success: true };
  } catch (error) {
    throw CommonError.DatabaseError(`Gagal force delete: ${error.message}`);
  }
}
```
Pertimbangkan juga hapus file fisik dari Backblaze sebelum hard-delete (cron `cleanupDeletedRecords` baru menyentuh file dokumen yang lewat retensi 30 hari).

---

<a id="cr-3"></a>
## CR-3 · Fallback JWT secret hardcoded di Socket.IO auth

- **Kategori:** Security
- **Lokasi:** `Backend-DigiSign/src/socket/socketHandler.js:99`

**Deskripsi:**
```js
const secret = process.env.ACCESS_TOKEN_SECRET || "super-secret-key-123";
```
Jika `ACCESS_TOKEN_SECRET` tidak terbaca (miss-config, deploy environment baru lupa diisi), server akan menerima JWT yang ditandatangani dengan literal `"super-secret-key-123"` — yang sekarang sudah bocor di repo. Attacker bisa membuat token sembarang user dan join socket room manapun.

**Dampak:**
Bypass total autentikasi WebSocket — bisa join `group_*` room, intercept event signing real-time, broadcast event palsu (`signature_saved`, `document_finalized`).

**Saran:**
```js
const secret = process.env.ACCESS_TOKEN_SECRET;
if (!secret) throw new Error("ACCESS_TOKEN_SECRET not configured");
const decoded = jwt.verify(accessToken, secret);
```
`PrismaAuthRepository.js:11` sudah benar dengan `throw new Error` saat env tidak ada — pola yang sama harus diterapkan di socket handler. Boot server harus gagal cepat alih-alih jalan dengan secret default.

---

<a id="cr-4"></a>
## CR-4 · `AuditAction` enum tidak punya `DELETE_VERSION`

- **Kategori:** Bug
- **Lokasi:** `Backend-DigiSign/prisma/schema.prisma` (enum `AuditAction`) & `Backend-DigiSign/src/application/documents/DocumentUseCases.js:230`

**Deskripsi:**
`DocumentUseCases.deleteVersion` memanggil:
```js
await this.auditService.log("DELETE_VERSION", userId, documentId, ..., req);
```
Tapi enum di Prisma hanya punya: `CREATE_USER`, `UPDATE_USER`, `DELETE_USER`, `FORCE_DELETE_DOCUMENT`, `DELETE_PACKAGE`, `LOGIN`, `LOGOUT`, `UPDATE_GROUP`, `SIGN_DOCUMENT_PERSONAL`, `SIGN_DOCUMENT_GROUP`, `SIGN_PACKAGE`, `RESOLVE_USER_REPORT`, `ROLLBACK_DOCUMENT_VERSION`. Insert dengan value `"DELETE_VERSION"` akan ditolak Postgres → `auditService.log` melempar error yang ditangkap try/catch (`console.warn(...)` saja).

**Dampak:**
Setiap kali user hapus versi, ada error log noisy + audit trail tidak tercatat. Compliance hilang untuk operasi destructive yang seharusnya terjejak.

**Saran:**
Tambahkan ke enum:
```prisma
enum AuditAction {
  ...
  DELETE_VERSION
  DELETE_DOCUMENT  // untuk deleteDocument user self-service (bukan FORCE_DELETE_DOCUMENT)
  ...
}
```
Sekaligus update `DocumentUseCases.deleteDocument` (saat ini pakai `"FORCE_DELETE_DOCUMENT"` — secara semantik salah karena ini bukan aksi admin moderation).

---

<a id="cr-5"></a>
## CR-5 · SSRF di `pdfService.generateSignedPdf` — fetch arbitrary HTTP URL

- **Kategori:** Security
- **Lokasi:** `Backend-DigiSign/src/services/pdfService.js:91-97`

**Deskripsi:**
```js
} else if (url.startsWith('http')) {
  const response = await fetch(url);
  if (!response.ok) { ... }
  imageBytes = Buffer.from(await response.arrayBuffer());
}
```
`signatureImageUrl` divalidasi di service layer (`_validateSignatureImageUrl`) hanya untuk membatasi `data:image/` / `https://`. Tapi tidak ada whitelist host. Attacker yang sudah authenticated bisa kirim payload signing dengan `signatureImageUrl: "https://169.254.169.254/latest/meta-data/"` (AWS metadata) atau `https://internal-service.local/admin` — server akan fetch dan embed sebagai gambar. Kalau respons besar, bisa juga DoS.

**Dampak:**
Information disclosure (metadata cloud, service internal), port scanning, DoS.

**Saran:**
1. Whitelist host yang valid (Backblaze bucket domain, Supabase storage):
   ```js
   const ALLOWED_HOSTS = [
     'f000.backblazeb2.com',
     'f001.backblazeb2.com',
     process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).host : null,
   ].filter(Boolean);

   const parsedUrl = new URL(url);
   if (!ALLOWED_HOSTS.includes(parsedUrl.host)) {
     console.warn(`[PDFService] URL host not whitelisted: ${parsedUrl.host}`);
     return null;
   }
   ```
2. Set timeout pada fetch (`AbortController` 5 detik).
3. Cap response size SEBELUM `arrayBuffer()` (`Content-Length` header check).
4. Tolak resolve ke private IP range setelah DNS resolution (gunakan library seperti `is-ip-private`).

---

[← Kembali ke index](./README.md) · [Lanjut ke High →](./02-high.md)
