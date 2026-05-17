# Roadmap: Group Permission System (DocuSign-style)

## Status: PLANNED (Belum Diimplementasi)

Dokumen ini menjelaskan rencana redesign sistem hak akses group di WeSign agar mendekati model DocuSign — dengan Permission Profile per user dan pemisahan antara User Group (organisasi) dan Signing Group (per dokumen).

---

## Kondisi Saat Ini

### Role yang Ada
```
enum GroupMemberRole {
  admin_group   → kontrol penuh (settings, finalisasi, tolak, kelola member)
  signer        → hanya TTD
  viewer        → hanya lihat (belum diimplementasi penuh)
}
```

### Keterbatasan
- Hanya 1 admin per group
- Tidak ada konsep "sender" (yang kirim dokumen untuk ditandatangani)
- Tidak ada sharing template per group
- Semua member melihat semua dokumen dalam group
- Tidak ada permission granular (misal: boleh TTD tapi tidak boleh lihat dokumen lain)

---

## Desain Baru: 2 Tipe Group + Permission Profile

### 1. Permission Profile (per User dalam Akun)

Setiap user memiliki **satu** permission level utama yang menentukan apa yang boleh dilakukan secara global:

| Profile | Deskripsi | Hak Akses |
|---------|-----------|-----------|
| **Admin** | Pengelola akun/group | Semua akses + kelola user + settings + finalisasi |
| **Signer** | Penandatangan + Document Owner | TTD + upload dokumen + kelola dokumen sendiri (assign signer, hapus, finalisasi) |
| **Viewer** | Pengamat | Hanya lihat dokumen (read-only) |

**Catatan Penting:**
- Role "Sender" **tidak ada** di WeSign. Konsep "sender" adalah **aksi**, bukan role.
- Setiap Signer yang upload dokumen otomatis menjadi "Document Owner" untuk dokumen tersebut.
- Document Owner bisa: assign signer, kelola settings, finalisasi, dan hapus dokumen miliknya sendiri.
- Ini berbeda dengan DocuSign enterprise yang memisahkan Sender sebagai role karena skala organisasi besar (ratusan user).

### 2. User Group (Organisasi)

Group untuk **mengelompokkan user** berdasarkan departemen/tim. Digunakan untuk:
- Sharing template secara massal
- Sharing dokumen ke seluruh anggota group
- Akses laporan bersama

```
Contoh:
- "Tim Sales" → 5 anggota → akses Template Kontrak Penjualan
- "Tim Legal" → 3 anggota → akses Template NDA, Perjanjian Kerja
- "Tim Finance" → 4 anggota → akses Template Invoice, Kwitansi
```

### 3. Signing Group (per Dokumen)

Group untuk **proses penandatanganan** satu dokumen spesifik. Ini yang sudah ada di WeSign saat ini.

```
Contoh:
- Dokumen "Kontrak Kerja Budi" → Signing Group: [HR Manager, Budi, Direktur]
- Setiap orang punya role spesifik dalam signing flow
```

---

## Database Schema (Rencana)

### Tabel Baru

```prisma
// Permission Profile — level akses global per user
model PermissionProfile {
  id          String   @id @default(uuid()) @db.Uuid
  name        String   // "Admin", "Signer", "Viewer"
  level       Int      // 1=admin, 2=signer, 3=viewer
  permissions Json     // granular permissions
  createdAt   DateTime @default(now())
  users       User[]

  @@map("permission_profiles")
}

// User Group — organisasi/departemen
model UserGroup {
  id          String          @id @default(uuid()) @db.Uuid
  name        String
  description String?
  createdAt   DateTime        @default(now())
  updatedAt   DateTime        @updatedAt
  ownerId     String          @db.Uuid
  owner       User            @relation(fields: [ownerId], references: [id])
  members     UserGroupMember[]
  sharedTemplates UserGroupTemplate[]
  sharedDocuments UserGroupDocument[]
  
  // Settings
  canViewMemberDocuments Boolean @default(false) // Anggota bisa lihat dokumen sesama
  canShareTemplates      Boolean @default(true)

  @@map("user_groups")
}

model UserGroupMember {
  id        String    @id @default(uuid()) @db.Uuid
  groupId   String    @db.Uuid
  userId    String    @db.Uuid
  role      String    @default("member") // "admin" | "member"
  joinedAt  DateTime  @default(now())
  group     UserGroup @relation(fields: [groupId], references: [id], onDelete: Cascade)
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([groupId, userId])
  @@map("user_group_members")
}

// Sharing template ke group
model UserGroupTemplate {
  id         String    @id @default(uuid()) @db.Uuid
  groupId    String    @db.Uuid
  templateId String    @db.Uuid
  sharedBy   String    @db.Uuid
  sharedAt   DateTime  @default(now())
  group      UserGroup @relation(fields: [groupId], references: [id], onDelete: Cascade)

  @@unique([groupId, templateId])
  @@map("user_group_templates")
}
```

### Perubahan pada User Model

```prisma
model User {
  // ... existing fields
  permissionProfileId String? @db.Uuid
  permissionProfile   PermissionProfile? @relation(fields: [permissionProfileId], references: [id])
  userGroupMemberships UserGroupMember[]
}
```

---

## Cara Kerja Kombinasi

### Skenario 1: Signer Upload & Assign Dokumen ke Tim

1. **Siska** (Permission: Signer) upload dokumen "Kontrak Kerja" → otomatis jadi Document Owner
2. Siska assign signer dari **User Group "Tim Sales"**:
   - Budi → role: Signer (wajib TTD)
   - Manager Andi → role: Approver (TTD + Stamp APPROVED)
3. Budi dan Andi menerima notifikasi
4. Budi TTD → Andi TTD + Stamp → Dokumen selesai
5. Semua anggota "Tim Sales" bisa **melihat** dokumen (jika setting `canViewMemberDocuments` aktif)

### Skenario 2: Template Sharing

1. Admin membuat Template "NDA Standard"
2. Admin share template ke **User Group "Tim Legal"**
3. Semua anggota Tim Legal bisa menggunakan template ini untuk kirim dokumen
4. Anggota di luar Tim Legal tidak bisa melihat template ini

### Skenario 3: Signing Flow dengan Permission

```
Dokumen: "Perjanjian Kerjasama PT ABC"

Signing Group:
├── Direktur (Permission: Admin) → TTD + Stamp + Finalisasi
├── Legal Manager (Permission: Signer, Document Owner) → TTD + Paraf per halaman
├── Pihak Eksternal (Permission: Signer) → TTD saja
└── Sekretaris (Permission: Viewer) → Hanya lihat progress
```

---

## Hak Akses per Permission Profile

### Admin
- ✅ Kelola semua user & group
- ✅ Upload dokumen
- ✅ Assign signer ke dokumen manapun
- ✅ TTD + semua tools (Paraf, Stamp, Text, Date)
- ✅ Finalisasi dokumen manapun
- ✅ Lihat semua dokumen
- ✅ Kelola template
- ✅ Lihat laporan/audit trail
- ✅ Settings (Audit Trail, Enkripsi, Lock)
- ✅ Hapus dokumen manapun

### Signer (+ Document Owner untuk dokumen sendiri)
- ✅ Upload dokumen → otomatis jadi Document Owner
- ✅ TTD + Paraf dokumen yang di-assign
- ✅ Gunakan template yang di-share ke group-nya
- **Sebagai Document Owner (dokumen yang dia upload):**
  - ✅ Assign signer
  - ✅ Finalisasi dokumen
  - ✅ Hapus dokumen
  - ✅ Settings dokumen (Audit Trail, Enkripsi, Lock)
  - ✅ Lihat progress & status
- **Untuk dokumen orang lain:**
  - ✅ TTD jika di-assign sebagai signer
  - ✅ Lihat dokumen jika di-assign atau group setting aktif
  - ❌ Assign signer
  - ❌ Hapus / finalisasi
- ❌ Kelola user
- ❌ Lihat dokumen orang lain (kecuali di-assign atau group setting aktif)

### Viewer
- ✅ Lihat dokumen yang di-share ke dia
- ✅ Download PDF final
- ❌ TTD
- ❌ Upload
- ❌ Edit apapun
- ❌ Assign signer
- ❌ Settings

---

## Migrasi dari Sistem Lama

### Mapping Role Lama → Baru

| Role Lama | Permission Profile Baru |
|-----------|------------------------|
| `admin_group` | Admin (dalam konteks group) |
| `signer` | Signer (+ Document Owner untuk dokumen sendiri) |
| `viewer` | Viewer |

### Langkah Migrasi
1. Buat tabel `PermissionProfile` dengan 3 default profile (Admin, Signer, Viewer)
2. Assign semua user existing ke profile "Signer" (default)
3. Assign user yang punya `admin_group` role ke "Admin"
4. Buat tabel `UserGroup` — migrasi group lama sebagai UserGroup
5. Signing Group tetap terpisah (tidak berubah)
6. Document Owner Access otomatis berlaku berdasarkan field `userId` (uploader) yang sudah ada

---

## Prioritas Implementasi

| Fase | Task | Effort | Prioritas |
|------|------|--------|-----------|
| 1 | Permission Profile (schema + CRUD) | 1-2 hari | High |
| 2 | User Group (schema + CRUD + UI) | 3-5 hari | High |
| 3 | Template Sharing per Group | 2-3 hari | Medium |
| 4 | Document Visibility per Group | 2-3 hari | Medium |
| 5 | Granular Permission per Signing Flow | 3-5 hari | Low |
| 6 | Laporan & Audit per Group | 2-3 hari | Low |

**Total estimasi: ~2-4 minggu**

---

## Catatan Penting

- Implementasi ini **tidak urgent** untuk MVP/skala akademik
- Sistem role saat ini (`admin_group`, `signer`, `viewer`) sudah cukup untuk kebutuhan dasar
- Fitur ini cocok diimplementasikan saat WeSign scale up ke enterprise/organisasi
- Pastikan fitur signing tools, saved assets, dan audit trail sudah stabil sebelum mulai refactor permission system


---

## Fitur Lanjutan: Group Signing Advanced (DocuSign-style)

### Overview

Fitur-fitur berikut menambahkan fleksibilitas pada proses penandatanganan grup, terinspirasi dari DocuSign Signing Groups.

### Analisis Fitur

| Fitur | Cocok untuk WeSign? | Effort | Catatan |
|-------|-------------------|--------|---------|
| **OR Logic** (1 dari N cukup) | ✅ Sangat cocok | Medium | Perlu field `signingMode: 'all' \| 'any'` di group |
| **Live Locking** | ✅ Sudah sebagian ada | Low | WebSocket sudah ada, tinggal tambah lock state |
| **Finish Later (Draft bersama)** | ✅ Cocok | Medium | Draft sudah ada, perlu buat shareable antar member |
| **Identitas di Audit Trail** | ✅ Sudah ada | - | Audit trail sudah catat nama + email individu |
| **Notifikasi Massal** | ✅ Cocok | Low-Medium | Email service sudah ada, tinggal trigger ke semua member |

---

### 1. OR Logic (Penandatanganan Tunggal)

**Konsep:** Dokumen dikirim ke grup, cukup 1 anggota yang TTD → dokumen sah.

**Database:**
```prisma
model Group {
  // ... existing
  signingMode  String @default("all") // "all" = semua harus TTD, "any" = cukup 1
}
```

**Backend Logic:**
```javascript
// Di groupSignatureService — saat finalisasi
if (group.signingMode === 'any') {
  // Cukup 1 signature final → langsung finalisasi
  const hasAnyFinal = signatures.some(s => s.status === 'final');
  if (hasAnyFinal) await finalizeDocument();
} else {
  // Mode "all" — semua signer harus final (behavior saat ini)
  const allSigned = pendingSigners === 0;
  if (allSigned) await finalizeDocument();
}
```

**Frontend:**
- Admin bisa pilih mode saat membuat group/assign dokumen
- UI menampilkan badge "Cukup 1 orang" atau "Semua harus TTD"
- Saat 1 orang selesai TTD di mode "any" → langsung finalisasi + notifikasi

**Alur:**
```
1. Admin assign dokumen ke "Tim Direksi" (mode: any)
2. Notifikasi ke semua anggota: Direktur A, Direktur B, Direktur C
3. Direktur B buka → TTD → simpan
4. Sistem otomatis finalisasi (karena mode "any")
5. Semua anggota dapat notifikasi: "Dokumen ditandatangani oleh Direktur B"
```

---

### 2. Live Locking (Penguncian Otomatis)

**Konsep:** Saat 1 anggota membuka dokumen, anggota lain tidak bisa edit bersamaan.

**Database:**
```prisma
model GroupDocumentSigner {
  // ... existing
  lockedBy    String?   @map("locked_by") @db.Uuid
  lockedAt    DateTime? @map("locked_at")
  lockExpiry  DateTime? @map("lock_expiry") // Auto-expire setelah 10 menit
}
```

**Backend Logic:**
```javascript
// Saat user buka halaman signing
async acquireLock(documentId, userId) {
  const existing = await findActiveLock(documentId);
  if (existing && existing.lockedBy !== userId && existing.lockExpiry > new Date()) {
    throw new Error(`Dokumen sedang dikunci oleh ${existing.lockerName}`);
  }
  await setLock(documentId, userId, new Date(Date.now() + 10 * 60 * 1000));
  // Broadcast via socket ke anggota lain
  io.to(`group:${groupId}`).emit('document:locked', { documentId, lockedBy: userId });
}

// Saat user tutup halaman / "Selesai Nanti"
async releaseLock(documentId, userId) {
  await clearLock(documentId, userId);
  io.to(`group:${groupId}`).emit('document:unlocked', { documentId });
}

// Cron: auto-release expired locks (setiap 1 menit)
async cleanupExpiredLocks() {
  await clearLocksOlderThan(10 * 60 * 1000);
}
```

**Frontend:**
- Saat dokumen terkunci oleh orang lain → tampilkan overlay:
  ```
  "Dokumen sedang diedit oleh [Nama]. Silakan tunggu atau coba lagi nanti."
  ```
- Heartbeat setiap 30 detik untuk perpanjang lock
- Saat user close tab → `beforeunload` event → release lock

**Catatan:** WebSocket sudah ada di WeSign (untuk real-time collaboration). Tinggal tambahkan event `document:locked` / `document:unlocked`.

---

### 3. Finish Later (Draft Bersama / Shared Draft)

**Konsep:** User A mulai isi → simpan draft → User B lanjutkan → selesaikan.

**Perbedaan dengan Draft Saat Ini:**
- Draft saat ini: per user (hanya user yang buat yang bisa lanjutkan)
- Draft bersama: siapa saja di grup bisa lanjutkan draft orang lain

**Database:**
```prisma
model GroupSignatureDraft {
  id                String   @id @default(uuid()) @db.Uuid
  documentId        String   @map("document_id") @db.Uuid
  groupId           String   @map("group_id")
  
  // Siapa yang terakhir edit
  lastEditedBy      String   @map("last_edited_by") @db.Uuid
  lastEditedAt      DateTime @map("last_edited_at") @default(now())
  
  // Data draft (posisi, gambar, dll)
  signatureImageUrl String   @map("signature_image_url")
  positionX         Float    @map("position_x")
  positionY         Float    @map("position_y")
  pageNumber        Int      @map("page_number")
  width             Float
  height            Float
  method            String   @default("canvas")
  
  // Metadata tambahan (form fields yang sudah diisi, dll)
  formData          Json?    @map("form_data")
  
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt

  @@index([documentId, groupId])
  @@map("group_signature_drafts")
}
```

**Backend Logic:**
```javascript
// Saat user klik "Selesai Nanti"
async saveSharedDraft(documentId, groupId, userId, draftData) {
  await releaseLock(documentId, userId); // Lepas lock
  await upsertDraft(documentId, groupId, { ...draftData, lastEditedBy: userId });
  // Notifikasi ke anggota lain: "Draft tersedia untuk dilanjutkan"
  io.to(`group:${groupId}`).emit('draft:available', { documentId, savedBy: userId });
}

// Saat user lain buka dokumen yang ada draft-nya
async loadSharedDraft(documentId, groupId) {
  const draft = await findDraft(documentId, groupId);
  if (draft) {
    return { hasDraft: true, draft, lastEditedBy: draft.lastEditedBy };
  }
  return { hasDraft: false };
}

// Saat user finalisasi → hapus draft
async finalize(documentId, groupId, userId) {
  await deleteDraft(documentId, groupId);
  await createFinalSignature(documentId, userId, ...);
}
```

**Frontend Alur:**
```
1. User A buka dokumen → tidak ada draft → mulai dari awal
2. User A isi form + tempel TTD → klik "Selesai Nanti"
3. Draft tersimpan → lock dilepas → notifikasi ke grup

4. User B buka dokumen → ada draft dari User A
5. Tampilkan dialog: "Lanjutkan draft dari [User A]? [Ya] [Mulai Baru]"
6. User B pilih "Ya" → load draft → lanjutkan
7. User B selesaikan → finalisasi → draft dihapus
```

**UI Components:**
- Banner di atas PDF: "Draft dari [Nama] — terakhir diedit [waktu]"
- Dialog konfirmasi saat buka dokumen yang ada draft
- Tombol "Selesai Nanti" di sidebar (selain "Simpan Tanda Tangan")

---

### 4. Identitas Unik di Audit Trail

**Status: ✅ Sudah Diimplementasikan**

Audit trail WeSign sudah mencatat:
- Nama individu yang TTD
- Email
- IP Address
- Timestamp
- Method (Canvas/Typed/Upload/Paraf/Stamp/Text/Date)

Tidak perlu perubahan tambahan.

---

### 5. Notifikasi Penyelesaian Massal

**Konsep:** Saat dokumen selesai ditandatangani → semua anggota grup dapat email + salinan PDF.

**Backend Logic:**
```javascript
// Di groupSignatureService — setelah finalisasi berhasil
async notifyGroupCompletion(groupId, documentId, signedByUser) {
  const members = await getGroupMembers(groupId);
  const document = await getDocument(documentId);
  const pdfUrl = document.signedFileUrl;

  for (const member of members) {
    await emailService.send({
      to: member.email,
      subject: `Dokumen "${document.title}" telah ditandatangani`,
      template: 'group-signing-complete',
      data: {
        memberName: member.name,
        documentTitle: document.title,
        signedBy: signedByUser.name,
        signedAt: new Date(),
        downloadUrl: pdfUrl,
      }
    });
  }

  // Juga kirim via socket untuk real-time notification
  io.to(`group:${groupId}`).emit('document:completed', {
    documentId,
    signedBy: signedByUser.name,
    title: document.title,
  });
}
```

**Email Template:**
```
Subject: Dokumen "Kontrak Kerja" telah ditandatangani

Halo [Nama],

Dokumen "Kontrak Kerja" telah berhasil ditandatangani oleh [Nama Penandatangan] 
pada [Tanggal, Waktu WIB].

Anda dapat mengunduh salinan dokumen yang sudah sah melalui tautan berikut:
[Unduh Dokumen]

Terima kasih,
Tim WeSign
```

---

### Prioritas Implementasi (Fitur Advanced)

| Fase | Fitur | Effort | Dependensi |
|------|-------|--------|------------|
| **A1** | OR Logic (signing mode) | 2-3 hari | Tidak ada |
| **A2** | Live Locking | 1-2 hari | WebSocket (sudah ada) |
| **A3** | Notifikasi Massal | 1-2 hari | Email service (sudah ada) |
| **A4** | Finish Later (Shared Draft) | 3-5 hari | Live Locking (A2) |

**Total estimasi: ~1-2 minggu tambahan**

---

### Catatan Implementasi

- **OR Logic** paling berdampak pada UX — membedakan WeSign dari kompetitor sederhana
- **Live Locking** sudah punya fondasi (WebSocket + socket events) — tinggal enforce di backend
- **Shared Draft** paling kompleks — perlu state management baru + UI dialog
- Semua fitur ini **backward compatible** — group lama tetap berjalan dengan mode "all" (default)


---

## Fitur: Document Owner Access (Signer sebagai Mini-Admin)

### Konsep

Setiap signer yang upload dokumen ke group otomatis menjadi "owner" dokumen tersebut. Owner punya kontrol penuh atas dokumennya sendiri (assign signer, hapus, settings) tanpa perlu jadi admin group.

### Hak Akses Matrix

| Aksi | Signer (pemilik dokumen) | Signer (bukan pemilik) | Admin |
|------|--------------------------|------------------------|-------|
| Upload dokumen ke group | ✅ | ✅ | ✅ |
| Assign signer untuk dokumen sendiri | ✅ | ❌ | ✅ |
| Lihat dokumen sendiri | ✅ | ❌ (kecuali di-assign) | ✅ |
| Lihat dokumen orang lain | ❌ | ❌ | ✅ |
| TTD dokumen yang di-assign | ✅ | ✅ | ✅ |
| Hapus dokumen sendiri | ✅ | ❌ | ✅ |
| Hapus dokumen orang lain | ❌ | ❌ | ✅ |
| Finalisasi dokumen sendiri | ✅ | ❌ | ✅ |
| Settings dokumen sendiri | ✅ | ❌ | ✅ |

### Implementasi Backend

**Logic utama:** cek `document.uploadedBy === currentUser.id || isAdmin`

```javascript
// Middleware / Guard
function canManageDocument(document, userId, isAdmin) {
  if (isAdmin) return true;
  return String(document.userId) === String(userId); // userId = uploader
}

// Contoh di controller
async assignSigner(req, res) {
  const document = await getDocument(req.params.documentId);
  if (!canManageDocument(document, req.user.id, req.user.isGroupAdmin)) {
    throw Forbidden("Anda tidak memiliki akses untuk mengatur dokumen ini.");
  }
  // ... lanjut assign
}
```

### Perubahan yang Diperlukan

1. **Backend guards** — tambahkan pengecekan ownership di:
   - `assignSigner` endpoint
   - `deleteDocument` endpoint (dalam konteks group)
   - `updateDocumentSettings` endpoint
   - `finalizeDocument` endpoint

2. **Frontend visibility** — sembunyikan tombol/menu yang tidak boleh diakses:
   - Tombol "Assign Signer" hanya muncul untuk owner + admin
   - Tombol "Hapus" hanya muncul untuk owner + admin
   - List dokumen di group: signer hanya lihat dokumen sendiri + yang di-assign ke dia

3. **Database** — tidak perlu perubahan schema. Field `userId` di Document sudah menunjukkan siapa uploader-nya.

### Effort Estimasi

| Task | Effort |
|------|--------|
| Backend guards (4-5 endpoint) | 1 hari |
| Frontend conditional rendering | 1 hari |
| Testing | 0.5 hari |
| **Total** | **~2.5 hari** |

### Catatan

- Tidak perlu role baru — cukup cek ownership
- Backward compatible — admin tetap bisa akses semua
- Natural UX — "yang upload, yang kontrol"


---

## Ringkasan Fase Implementasi

### Phase 1: Quick Wins (1-2 minggu)
Fitur yang bisa langsung diterapkan tanpa refactor besar.

| # | Fitur | Effort | Status |
|---|-------|--------|--------|
| 1.1 | Document Owner Access (Signer sebagai Mini-Admin) | 2.5 hari | PLANNED |
| 1.2 | OR Logic (Signing Mode: all/any) | 2-3 hari | PLANNED |
| 1.3 | Live Locking (Penguncian Otomatis) | 1-2 hari | PLANNED |
| 1.4 | Notifikasi Penyelesaian Massal | 1-2 hari | PLANNED |

**Dependensi:** Tidak ada — bisa dikerjakan paralel.
**Dampak:** UX langsung terasa berbeda, fitur group jadi lebih fleksibel.

---

### Phase 2: Advanced Collaboration (2-3 minggu)
Fitur yang butuh refactor state management dan schema baru.

| # | Fitur | Effort | Status |
|---|-------|--------|--------|
| 2.1 | Finish Later (Shared Draft) | 3-5 hari | PLANNED |
| 2.2 | Permission Profile (3 level: Admin/Signer/Viewer) | 2-3 hari | PLANNED |
| 2.3 | User Group (Organisasi) — terpisah dari Signing Group | 3-5 hari | PLANNED |

**Dependensi:** Phase 1.3 (Live Locking) harus selesai sebelum Shared Draft.
**Dampak:** Sistem jadi enterprise-ready, mendekati DocuSign.

---

### Phase 3: Enterprise Features (3-4 minggu)
Fitur skala besar untuk organisasi/perusahaan.

| # | Fitur | Effort | Status |
|---|-------|--------|--------|
| 3.1 | Template Sharing per User Group | 2-3 hari | PLANNED |
| 3.2 | Document Visibility per Group | 2-3 hari | PLANNED |
| 3.3 | Granular Permission per Signing Flow | 3-5 hari | PLANNED |
| 3.4 | Laporan & Audit per Group (Navigator-style) | 2-3 hari | PLANNED |
| 3.5 | Signing Order (Sequential/Parallel) | 3-5 hari | PLANNED |

**Dependensi:** Phase 2 (Permission Profile + User Group) harus selesai.
**Dampak:** Full enterprise feature set, siap untuk B2B.

---

### Timeline Keseluruhan

```
Phase 1 ████████░░░░░░░░░░░░  (Minggu 1-2)
Phase 2 ░░░░░░░░████████████░  (Minggu 3-5)
Phase 3 ░░░░░░░░░░░░░░░░████  (Minggu 6-9)
```

**Total: ~2 bulan** untuk full implementation (jika dikerjakan full-time).
**Rekomendasi:** Mulai dari Phase 1 — dampak besar, effort kecil.


---

## Fitur Tambahan: Automation & Efficiency

Fitur-fitur berikut bertujuan mengurangi beban admin dan menghemat waktu operasional. Bersifat opsional tapi kemungkinan besar sering digunakan.

### 1. Auto-Finalisasi

**Konsep:** Saat semua signer yang di-assign sudah TTD, dokumen otomatis finalisasi tanpa perlu admin klik tombol.

**Implementasi:**
```javascript
// Di groupSignatureService — setelah signer simpan TTD final
async checkAutoFinalize(documentId, groupId) {
  const group = await getGroup(groupId);
  if (!group.autoFinalize) return; // Setting per group

  const pendingSigners = await countPendingSigners(documentId);
  if (pendingSigners === 0) {
    await finalizeDocument(documentId, { triggeredBy: 'auto' });
    await notifyGroupCompletion(groupId, documentId);
  }
}
```

**Database:**
```prisma
model Group {
  // ... existing
  autoFinalize Boolean @default(false) @map("auto_finalize")
}
```

**UI:** Toggle di settings group: "Finalisasi otomatis saat semua signer selesai"

---

### 2. Multiple Admin (Co-Admin)

**Konsep:** Lebih dari 1 admin per group. Co-admin punya hak yang sama kecuali hapus group.

**Implementasi:** Sudah didukung oleh enum `admin_group` — tinggal izinkan multiple member dengan role ini.

**Perubahan:** Hapus validasi "hanya 1 admin per group" jika ada.

---

### 3. Self-Assign

**Konsep:** Signer bisa assign dirinya sendiri ke dokumen yang belum ada signer-nya.

**Implementasi:**
```javascript
// Endpoint baru: POST /api/groups/:groupId/documents/:docId/self-assign
async selfAssign(documentId, userId) {
  const doc = await getDocument(documentId);
  if (doc.signers.length > 0) throw Error("Dokumen sudah ada signer.");
  await assignSigner(documentId, userId);
}
```

**UI:** Tombol "Ambil Dokumen Ini" di list dokumen group yang belum ada signer.

---

### 4. Template Workflow (Auto-Assign Rules)

**Konsep:** Admin set aturan sekali — semua dokumen baru otomatis di-assign ke member tertentu.

**Database:**
```prisma
model GroupWorkflowRule {
  id        String @id @default(uuid()) @db.Uuid
  groupId   String @db.Uuid
  name      String // "Auto-assign semua member"
  trigger   String // "on_upload"
  action    String // "assign_all_members" | "assign_specific"
  targetIds Json?  // [userId1, userId2] jika assign_specific
  isActive  Boolean @default(true)
  
  @@map("group_workflow_rules")
}
```

**Alur:**
```
1. Admin buat rule: "Setiap dokumen baru → assign ke semua member"
2. Signer upload dokumen
3. Sistem otomatis assign semua member sebagai signer
4. Semua member TTD → auto-finalisasi (jika aktif)
5. Admin tidak perlu terlibat sama sekali
```

---

### Prioritas Fitur Automation

| # | Fitur | Effort | Dampak |
|---|-------|--------|--------|
| 1 | Auto-Finalisasi | 0.5 hari | Tinggi — paling sering dipakai |
| 2 | Multiple Admin | 0.5 hari | Sedang — mengurangi single point of failure |
| 3 | Self-Assign | 1 hari | Sedang — berguna untuk group besar |
| 4 | Template Workflow | 2-3 hari | Tinggi — eliminasi admin dari flow harian |

**Rekomendasi:** Implementasi Auto-Finalisasi + Multiple Admin dulu (1 hari total). Template Workflow nanti saat scale up.
