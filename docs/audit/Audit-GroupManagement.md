# Audit Keamanan Modul Manajemen Grup (Group Management) - Backend-DigiSign

| Field | Nilai |
|---|---|
| Proyek | Backend-DigiSign |
| Tahap | 8 - Manajemen Grup (Group Management) |
| Tanggal audit | 25 Oktober 2026 |
| Status | Selesai (review statis + unit test terarah + audit dependensi) |
| Metode | Pembacaan kode, penelusuran route -> controller -> facade -> use case -> repository -> schema, analisis soft delete/cache/transaksi, `npm audit --omit=dev`, dan Jest |
| Cakupan | `groupRoutes`, `groupController`, `GroupUseCases`, `GroupAdminUseCases`, `GroupMemberUseCases`, `GroupQueryUseCases`, `GroupCacheHelper`, `PrismaGroupRepository`, `PrismaGroupMemberRepository`, `PrismaGroupInvitationRepository`, `GroupDocumentPolicy` (dampak role grup), `softDeleteMiddleware` (model User/Document), `container`, schema `Group`/`GroupMember`/`GroupInvitation`/`AuditLog`, serta unit test Group Management |
| Di luar cakupan | Audit ulang Group Document, Group Signature, Authentication, Single Document, Package Document, dan Signature; frontend; konfigurasi PostgreSQL/Redis/B2 produksi; uji penetrasi dinamis; uji beban; audit hukum PP 71/2019 |

---

## 1. Ringkasan Eksekutif

Modul Group Management adalah gerbang kontrol akses untuk seluruh dokumen grup. Modul ini mengatur pembuatan grup, perubahan nama, penghapusan grup, keanggotaan, peran `admin_group`/`member`/`viewer`, pembuatan dan penerimaan undangan, serta query ringkasan, daftar anggota, daftar dokumen, dan cache yang dipakai Group Document. Kesalahan pada modul ini tidak hanya berdampak pada data grup, tetapi juga pada siapa yang boleh melihat, menandatangani, memfinalisasi, dan menghapus dokumen grup.

Audit ini menemukan **11 temuan**: **0 kritis, 2 tinggi, 5 sedang, dan 4 rendah**. Tidak ditemukan jalur yang memungkinkan pengguna anonim mengambil alih grup secara langsung. Risiko tertinggi berada pada lifecycle undangan dan audit trail:

1. **H-01** - tautan undangan tidak dapat dicabut, tidak terikat identitas, dan tetap aktif setelah anggota dikeluarkan. Anggota yang dikeluarkan dapat bergabung kembali, termasuk dengan role `admin_group`, selama tautan lama belum kedaluwarsa (24 jam).
2. **H-02** - pembuatan grup, perubahan nama, penghapusan grup, pembuatan undangan, penerimaan undangan, dan pengeluaran anggota tidak menghasilkan audit log. Perubahan kontrol akses yang paling penting untuk bukti hukum justru tidak tercatat.

Kontrol dasar sudah ada: seluruh route memakai autentikasi, pembuatan grup dan anggota admin pertama berjalan dalam satu transaksi, setiap query grup memeriksa keanggotaan, pembuatan undangan dan pengeluaran anggota dibatasi `admin_group`, penghapusan grup dibatasi pemilik `Group.adminId`, dan role undangan divalidasi terhadap whitelist. Namun kontrol tersebut belum membentuk lifecycle akses yang dapat dicabut dan diaudit. Cache dan query juga belum konsisten terhadap soft delete, dan kuota masih diperiksa di luar transaksi.

**Status kesiapan:** modul CRUD dasar layak dipakai untuk kolaborasi internal dengan pengawasan manual, tetapi belum siap produksi untuk tata kelola akses, bukti audit, atau kepatuhan hukum. Prioritas P0 adalah mencabut undangan saat anggota dikeluarkan, membuat undangan satu kali pakai atau terikat email, dan mencatat seluruh perubahan akses ke audit trail.

### Matriks Severitas

| Severitas | Jumlah | ID |
|---|---:|---|
| Kritis | 0 | - |
| Tinggi | 2 | H-01 s.d. H-02 |
| Sedang | 5 | M-01 s.d. M-05 |
| Rendah | 4 | L-01 s.d. L-04 |
| **Total temuan** | **11** | |

Catatan: 19 kerentanan dependensi produksi tidak dihitung ulang sebagai temuan baru. Temuan tersebut sudah dicatat sebagai **H-07 pada `Audit-Authentication.md`** dan diringkas pada Bagian 8.

### Temuan Prioritas

| Prioritas | ID | Ringkasan | Dampak utama |
|---|---|---|---|
| P0 | H-01 | Undangan dapat dipakai ulang dan tidak dicabut saat anggota dikeluarkan | Anggota lama dapat masuk kembali, termasuk sebagai admin |
| P0 | H-02 | Perubahan akses grup tidak masuk audit trail | Bukti forensik dan kepatuhan hilang |
| P1 | M-01 | Dokumen soft-deleted tetap muncul di detail dan hitungan grup | Kebocoran dokumen terhapus dan hitungan palsu |
| P1 | M-02 | Kuota grup dan kapasitas anggota tidak atomik | Batas 10 grup/25 anggota dapat dilewati |
| P1 | M-03 | Pemilik grup yang di-soft-delete meninggalkan grup tanpa pemilik aktif | Grup tidak dapat dihapus atau dikelola |
| P1 | M-05 | Pengeluaran anggota tidak atomik dan kegagalan cleanup diabaikan | Hak tanda tangan dapat tersisa |
| P2 | M-04 | `deleteGroup` memuat detail berat sebelum otorisasi | Oracle keberadaan grup dan beban query |
| P2 | L-01 s.d. L-04 | Token plaintext, detail grup berat, kontrol undangan mati, test stale | Hardening dan regresi |

---

## 2. Metodologi dan Cakupan

### 2.1 Pendekatan

- **Static application security testing (manual):** seluruh rantai Group Management dibaca, mulai dari route, controller, facade, sub-use-case, repository, schema, cache helper, soft delete extension, container, sampai middleware autentikasi dan socket.
- **Pemetaan otorisasi per-operasi:** setiap endpoint dipetakan ke guard yang dipakai. Fokus pada perbedaan hak pemilik `Group.adminId`, role `admin_group`, `member`, `viewer`, dan pengguna terautentikasi yang bukan anggota.
- **Analisis lifecycle undangan:** pembuatan token, penyimpanan, distribusi link, penerimaan, kedaluwarsa, penggunaan ulang, pencabutan, dan hubungannya dengan pengeluaran anggota ditelusuri dari kode dan schema.
- **Analisis soft delete:** perilaku `findUnique`, `findFirst`, `findMany`, `count`, `delete`, dan `deleteMany` dibandingkan dengan nested include pada `Group`, `GroupMember`, `Document`, dan `User`.
- **Analisis kuota dan race condition:** pemeriksaan `MAX_OWNED_GROUPS`, `MAX_MEMBERS_PER_GROUP`, dan `createFromInvitation` dibandingkan dengan batas transaksi, lock, dan constraint database.
- **Analisis audit trail:** pencarian seluruh pemanggilan `auditService`, `AUDIT_TARGET_TYPE`, `AuditAction`, dan log grup dilakukan untuk memastikan perubahan akses tercatat.
- **Analisis cache:** key, TTL, dan invalidasi Group Management diperiksa terhadap operasi create/update/delete/accept/remove.
- **Pengujian terarah:** unit test Group Management dijalankan tanpa coverage untuk mengukur kondisi test saat ini. Hasil lengkap ada di Bagian 7.
- **Audit dependensi:** `npm audit --omit=dev` dijalankan untuk memotret risiko rantai pasok produksi.

### 2.2 Perintah yang Dijalankan

```text
npm test -- --runInBand __test__/unit/application/group-management --coverage=false
npx jest __test__/unit/application/group-management --coverage=false --runInBand --json
npm audit --omit=dev
```

Pemeriksaan tambahan dilakukan dengan pencarian langsung untuk simbol berikut:

```text
GroupInvitation, InvitationStatus, usageLimit, usageCount, email,
createInvitation, acceptInvitation, removeMember, deleteGroup,
groupInvitationRepository.update, auditService, AUDIT_TARGET_TYPE,
UPDATE_GROUP, deletedAt, findById, adminId, applySoftDeleteExtension
```

### 2.3 Catatan

- Audit ini bersifat read-only. Tidak ada perubahan kode sumber, schema, test, atau konfigurasi yang dilakukan.
- Nomor baris mengacu pada working tree saat audit tanggal 25 Oktober 2026. Perubahan kode setelah tanggal tersebut dapat menggeser referensi.
- Dua unit test gagal karena **contract drift** antara ekspektasi test dan bentuk return repository saat ini, bukan karena bukti regresi runtime. Namun suite yang merah tetap tidak dapat dipakai sebagai gerbang regresi.
- Tidak ada pengujian dinamis terhadap PostgreSQL, Redis, Backblaze B2, socket production, atau worker. Race condition dan perilaku soft delete dinilai dari kode, schema, dan kontrak repository.
- Tidak ada audit frontend. Perilaku halaman `/join?token=...`, penyimpanan link di browser, dan kebijakan referrer di client tidak diverifikasi.

### 2.4 Risiko Bersama dengan Modul Lain

Temuan berikut memiliki akar masalah yang sama dengan modul lain. Temuan tersebut **tidak dihitung ulang** sebagai temuan baru, tetapi relevansinya terhadap Group Management dicatat.

| Modul | Temuan | Keterkaitan dengan Group Management |
|---|---|---|
| `Audit-GroupDocument.md` | K-01 | Uploader yang sudah dikeluarkan tetap dapat memfinalisasi, menghapus, dan mengubah dokumen grup. `removeMember` tidak mencabut hak uploader; memperbesar dampak M-05 |
| `Audit-GroupDocument.md` | H-02 | Soft delete dapat dilewati lewat `findUnique`. Group Management menambah varian nested include pada M-01 |
| `Audit-GroupDocument.md` | H-05 | Audit trail Group Document efektif tidak aktif. Group Management memiliki akar yang sama pada H-02 |
| `Audit-GroupDocument.md` | M-01 | Detail/list dokumen grup mengekspos PII signature dan metadata internal. Group detail juga memuat email anggota dan metadata dokumen; tidak diulang sebagai temuan baru |
| `Audit-GroupDocument.md` | M-03 | Penghapusan grup meninggalkan dokumen dan signer yatim. `deleteGroup` di Group Management adalah pemicunya; perbaikan M-04 harus mempertimbangkan cleanup ini |
| `Audit-GroupDocument.md` | M-06 | Rate limit dan kuota belum menutup query berat. Group Management tidak memiliki rate limiter pada CRUD/undangan; memengaruhi M-04 dan L-02 |
| `Audit-GroupDocument.md` | M-07 | Jalur signing tidak memeriksa ulang keanggotaan. Removed member masih dapat menandatangani baris PENDING; memengaruhi M-05 |
| `Audit-GroupDocument.md` | M-08 | Socket group room tidak dicabut saat anggota dikeluarkan. Memengaruhi M-05 |
| `Audit-GroupSignature.md` | M-05 | Audit trail PDF memakai metadata yang tidak akurat. Memperkuat pentingnya H-02 |
| `Audit-Authentication.md` | M-01 | CSRF binding tidak berjalan karena `csrfValidation` dipasang sebelum autentikasi. Seluruh mutasi grup yang bergantung pada cookie terkena dampaknya; tidak diulang |
| `Audit-Authentication.md` | M-04 | Cache auth 5 menit dan projection `deletedAt` tidak konsisten. Berkaitan dengan M-03 |
| `Audit-Authentication.md` | H-07 | 19 kerentanan dependensi produksi; snapshot yang sama dengan Bagian 8 |

---

## 3. Temuan Tinggi

### H-01 - Tautan undangan tidak dapat dicabut dan tidak terikat identitas; anggota yang dikeluarkan dapat bergabung kembali, termasuk sebagai `admin_group`

**Kategori:** Otorisasi lifecycle / kegagalan pencabutan akses  
**Severitas:** Tinggi  
**Komponen:** `src/application/group-management/GroupMemberUseCases.js`, `src/repository/prisma/PrismaGroupMemberRepository.js`, `src/repository/prisma/PrismaGroupInvitationRepository.js`, `src/controllers/groupController.js`, `src/routes/groupRoutes.js`, `src/config/documentConstants.js`, `prisma/schema.prisma`

**Bukti:**

- `createInvitation` hanya memeriksa role pembuat dan jumlah anggota, lalu membuat undangan dengan field `{groupId, inviterId, role, token, expiresAt, status}` (`src/application/group-management/GroupMemberUseCases.js:26-49`). Tidak ada `email`, `usageLimit`, atau `usageCount` yang diisi (`:41-48`).
- Token dibuat dari 20 byte acak dan berlaku 24 jam (`src/application/group-management/GroupMemberUseCases.js:10`, `:38-39`). Entropi token baik, tetapi token adalah bearer credential: siapa pun yang memegangnya dapat memakainya.
- Controller mengizinkan role `admin_group` dan membangun link mentah dengan token di query string (`src/controllers/groupController.js:9`, `:238-251`). Route juga menerima role tersebut (`src/routes/groupRoutes.js:98-106`).
- `acceptInvitation` hanya mencari undangan berdasarkan token, memeriksa keanggotaan saat ini, kapasitas, status, dan waktu kedaluwarsa (`src/application/group-management/GroupMemberUseCases.js:51-67`). Tidak ada pemeriksaan email, tidak ada pemeriksaan apakah pembuat undangan masih anggota/admin, dan tidak ada pemeriksaan apakah undangan sudah dicabut.
- Transaksi penerimaan memang membaca ulang undangan, memeriksa status/kedaluwarsa, dan mencegah duplikasi anggota (`src/repository/prisma/PrismaGroupMemberRepository.js:99-166`, khususnya `:104-130`). Namun karena `usageLimit` selalu `null`, blok pengurangan limit tidak pernah berjalan (`:143-163`). Undangan tetap berstatus `active` dan dapat dipakai berkali-kali sampai `expiresAt`.
- `removeMember` hanya menghapus baris `GroupMember` dan mencoba menghapus signer PENDING (`src/application/group-management/GroupMemberUseCases.js:86-126`, khususnya `:103-113`). Tidak ada pencabutan undangan yang dibuat oleh anggota tersebut, tidak ada perubahan status undangan, dan tidak ada pencabutan akses turunan lain.
- Tidak ada endpoint untuk melihat atau mencabut undangan. Route hanya menyediakan pembuatan dan penerimaan (`src/routes/groupRoutes.js:91-106`). Method `PrismaGroupInvitationRepository.update` mendukung `status`/`usageLimit` (`src/repository/prisma/PrismaGroupInvitationRepository.js:54-73`), tetapi tidak pernah dipanggil dari kode produksi.
- `InvitationStatus` hanya memiliki `active`, `used`, dan `expired` (`src/config/documentConstants.js:95-99`). Tidak ada status `revoked`, dan undangan kedaluwarsa tidak pernah ditandai `expired`.
- Relasi `GroupInvitation.inviter` memakai `onDelete: Cascade` (`prisma/schema.prisma:453-454`), tetapi penghapusan user saat ini adalah soft delete (`src/infrastructure/prisma/softDeleteMiddleware.js:167-201`), sehingga baris undangan tetap ada dan tidak ikut dibersihkan.

**Skenario serangan:**

1. Admin A (role `admin_group`, bukan pemilik) membuat undangan dengan role `admin_group` dan membagikan link-nya.
2. Pemilik grup mengeluarkan A karena alasan keamanan. `removeMember` menghapus baris `GroupMember` A dan signer PENDING-nya, lalu mengembalikan sukses.
3. Dalam 24 jam, A memanggil `POST /api/groups/invitations/accept` dengan token lama.
4. `acceptInvitation` tidak menemukan keanggotaan A (sudah dihapus), melihat undangan masih `active` dan belum kedaluwarsa, lalu `createFromInvitation` membuat baris `GroupMember` baru dengan role yang tersimpan di undangan, yaitu `admin_group`.
5. A kembali memiliki hak admin: mengubah nama grup, mengundang admin lain, mengeluarkan anggota, dan melalui `GroupDocumentPolicy` dapat mengubah signer, memfinalisasi, atau menghapus dokumen grup (`src/domain/GroupDocumentPolicy.js:63-100`, `:119-133`).
6. Tidak ada audit log yang mencatat kejadian ini (lihat H-02).

Skenario yang sama berlaku untuk anggota biasa yang masih menyimpan link `member` atau `viewer`. Link juga dapat berpindah tangan melalui riwayat chat, screenshot, atau browser history. Jika pembuat undangan sudah dikeluarkan atau diturunkan, undangan yang dibuatnya tetap valid karena penerimaan tidak memeriksa status inviter.

**Dampak:**

- Pencabutan akses tidak efektif. Anggota yang dikeluarkan dapat kembali dalam jendela 24 jam tanpa persetujuan pemilik.
- Role `admin_group` yang tersimpan di undangan dapat mengembalikan hak administratif penuh, bukan hanya akses baca.
- Mantan admin dapat mengubah daftar signer, memfinalisasi, atau menghapus dokumen yang sedang diproses. Dampaknya meluas ke integritas dokumen dan bukti tanda tangan.
- Tidak ada jejak audit untuk pembuatan, penerimaan, atau penggunaan ulang undangan.
- Link undangan adalah bearer token. Siapa pun yang menemukannya dapat bergabung, termasuk pihak di luar organisasi, selama belum kedaluwarsa.

**Perbaikan:**

- Jadikan undangan **satu kali pakai** secara default (`usageLimit = 1`) dan tambahkan opsi multi-use hanya untuk role `member`/`viewer`, bukan `admin_group`.
- Tambahkan `email` pada undangan dan validasi bahwa email user yang menerima sama dengan email undangan. Jika product memang menginginkan link bebas, minimal tambahkan persetujuan owner untuk role `admin_group`.
- Tambahkan status `revoked` dan field `revokedAt`, `revokedBy`, `usedAt`, dan `acceptedBy`. Sediakan endpoint `GET /:groupId/invitations` dan `DELETE /:groupId/invitations/:invitationId`.
- Saat `removeMember` dijalankan, cabut seluruh undangan aktif yang dibuat oleh anggota tersebut dan, jika ada, undangan yang ditujukan ke email anggota tersebut. Lakukan dalam transaksi yang sama dengan penghapusan keanggotaan.
- Validasi di dalam transaksi penerimaan bahwa inviter masih anggota dan masih `admin_group`, undangan belum dicabut, dan kapasitas grup masih tersedia.
- Naikkan `usageCount` secara atomik setiap penerimaan dan set status `used` saat limit habis. Jangan hanya mengandalkan `usageLimit` yang tidak pernah diisi.
- Simpan hash token, bukan token mentah (lihat L-01), dan jangan pernah menulis token ke log atau audit.
- Tambahkan notifikasi ke pemilik grup saat undangan `admin_group` dibuat atau diterima.

**Verifikasi perbaikan:**

```text
1. Admin membuat undangan, user B menerima, lalu admin mengeluarkan B.
2. B mencoba menerima token lama -> 400/410 dan tidak ada baris GroupMember baru.
3. Admin membuat undangan, lalu admin tersebut dikeluarkan; user lain mencoba token itu -> 400.
4. Endpoint revoke dipanggil; token tidak dapat dipakai lagi.
5. Undangan dengan email tertentu hanya berhasil untuk user dengan email tersebut.
6. Undangan admin_group tidak dapat dipakai ulang setelah satu penerimaan.
7. Audit log mencatat CREATE_INVITATION, ACCEPT_INVITATION, REVOKE_INVITATION, dan REMOVE_MEMBER.
```

---

### H-02 - Pembuatan, perubahan, dan penghapusan akses grup tidak dicatat di audit trail

**Kategori:** Auditabilitas / kepatuhan  
**Severitas:** Tinggi  
**Komponen:** `src/application/group-management/GroupUseCases.js`, `src/application/group-management/GroupAdminUseCases.js`, `src/application/group-management/GroupMemberUseCases.js`, `src/container.js`, `src/infrastructure/audit/AuditService.js`, `src/config/constants.js`, `prisma/schema.prisma`

**Bukti:**

- `GroupUseCases` hanya menerima `groupRepository`, `groupMemberRepository`, `groupInvitationRepository`, `io`, `userService`, dan `groupDocumentSignerRepository` (`src/application/group-management/GroupUseCases.js:8-23`). Tidak ada `auditService` yang di-inject.
- Container sudah membuat `auditService` (`src/container.js:106`) dan memberikannya ke `AdminUseCases` (`:118`), tetapi konstruksi `GroupUseCases` tidak menyertakannya (`src/container.js:180-187`).
- `createGroup`, `updateGroup`, dan `deleteGroup` hanya melakukan query, emit socket, dan invalidasi cache (`src/application/group-management/GroupAdminUseCases.js:16-31`, `:33-53`, `:55-70`). Tidak ada pemanggilan audit.
- `createInvitation`, `acceptInvitation`, dan `removeMember` juga tidak memanggil audit (`src/application/group-management/GroupMemberUseCases.js:26-49`, `:51-84`, `:86-126`).
- `AUDIT_TARGET_TYPE.GROUP` sudah didefinisikan (`src/config/constants.js:60-67`, khususnya `:66`) dan enum `AuditTargetType` memiliki `GROUP` (`prisma/schema.prisma:692-701`), tetapi konstanta tersebut tidak dipakai di kode produksi.
- Enum `AuditAction` hanya memiliki `UPDATE_GROUP` (`prisma/schema.prisma:680`), dan nilai itu juga tidak pernah dipakai. Tidak ada `CREATE_GROUP`, `DELETE_GROUP`, `CREATE_INVITATION`, `ACCEPT_INVITATION`, `REVOKE_INVITATION`, atau `REMOVE_MEMBER`.
- Sebagai pembanding, `DeleteUser` mencatat audit setelah penghapusan (`src/application/admin/commands/DeleteUser.js:21-23`), dan `AuditService.log` mendukung `targetType`, `previousData`, dan `newData` (`src/infrastructure/audit/AuditService.js:8-22`). Schema `AuditLog` juga menyediakan `targetType`, `previousData`, dan `newData` (`prisma/schema.prisma:488-506`).

**Skenario serangan:**

1. Seorang admin mengundang akun luar sebagai `admin_group`, lalu akun itu mengundang akun lain, mengeluarkan anggota, dan mengubah nama grup.
2. Pemilik grup menemukan dokumen yang berubah atau anggota yang hilang, tetapi tidak ada cara mengetahui siapa yang melakukan, kapan, dari IP mana, dan perubahan apa yang terjadi.
3. Pada insiden H-01, anggota yang dikeluarkan masuk kembali melalui undangan lama. Tanpa audit, kejadian itu tidak terlihat sebagai penerimaan undangan baru dan tidak dapat dikorelasikan dengan pengeluaran sebelumnya.
4. Saat sengketa atau audit kepatuhan, organisasi tidak dapat membuktikan siapa yang memiliki akses admin pada suatu periode.

**Dampak:**

- Kehilangan bukti forensik untuk perubahan kontrol akses yang paling sensitif: undangan, penerimaan, pengeluaran, perubahan nama, dan penghapusan grup.
- Tidak ada akuntabilitas atas tindakan admin. Penyalahgunaan wewenang atau kesalahan konfigurasi tidak dapat ditelusuri.
- Bertentangan dengan ekspektasi platform tanda tangan elektronik yang menyimpan bukti hukum dan membutuhkan jejak perubahan akses.
- Menghambat incident response: tidak mungkin membedakan anggota lama, anggota baru, dan anggota yang kembali setelah dikeluarkan.
- Audit trail Group Document juga tidak dapat dikorelasikan dengan perubahan keanggotaan yang memengaruhinya.

**Perbaikan:**

- Inject `auditService` ke `GroupUseCases` dan teruskan ke `GroupAdminUseCases`/`GroupMemberUseCases`, atau buat `GroupAuditService` terpisah.
- Tambahkan action baru pada enum `AuditAction` melalui migrasi: `CREATE_GROUP`, `UPDATE_GROUP`, `DELETE_GROUP`, `CREATE_GROUP_INVITATION`, `ACCEPT_GROUP_INVITATION`, `REVOKE_GROUP_INVITATION`, `REMOVE_GROUP_MEMBER`, dan `TRANSFER_GROUP_OWNERSHIP`.
- Catat `targetType: GROUP`, `targetId: groupId`, actor, IP, user agent, dan `previousData`/`newData` yang berisi nama grup, role, userId target, status undangan, dan batas waktu. Jangan pernah mencatat token mentah.
- Catat juga kegagalan cleanup signer PENDING pada `removeMember` sebagai audit peringatan, bukan hanya `logger.warn`.
- Gunakan pola after-commit atau outbox agar audit tidak hilang jika transaksi database gagal, dan agar audit tidak menyebabkan transaksi utama rollback.
- Tambahkan filter audit berdasarkan `targetType=GROUP` dan `targetId` pada admin panel, serta retensi yang sesuai kebijakan.

**Verifikasi perbaikan:**

```text
1. Buat grup -> audit CREATE_GROUP dengan actor dan groupId.
2. Ubah nama -> audit UPDATE_GROUP dengan previousData/newData.
3. Undang anggota -> audit CREATE_GROUP_INVITATION dengan role dan expiry, tanpa token.
4. Terima undangan -> audit ACCEPT_GROUP_INVITATION dengan userId dan invitationId.
5. Keluarkan anggota -> audit REMOVE_GROUP_MEMBER dan hasil cleanup signer.
6. Hapus grup -> audit DELETE_GROUP sebelum/sesudah data dihapus.
7. Filter audit berdasarkan targetType=GROUP menampilkan seluruh rantai kejadian.
```

---

## 4. Temuan Sedang

### M-01 - Dokumen yang sudah di-soft-delete tetap muncul di detail grup dan dihitung di ringkasan

**Kategori:** Kebocoran data / inkonsistensi soft delete  
**Severitas:** Sedang  
**Komponen:** `src/repository/prisma/PrismaGroupRepository.js`, `src/application/group-management/GroupQueryUseCases.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`, `prisma/schema.prisma`

**Bukti:**

- `findById` memuat relasi `documents` dengan `take: 100` dan include `currentVersion`, `owner`, `signerRequests`, serta `signatureGroup` (`src/repository/prisma/PrismaGroupRepository.js:106-121`). Tidak ada filter `deletedAt: null` pada `where` relasi tersebut.
- Query tersebut adalah `group.findUnique` dengan nested include (`src/repository/prisma/PrismaGroupRepository.js:82-123`). Extension soft delete hanya mengintersepsi operasi tingkat atas pada model `document` (`src/infrastructure/prisma/softDeleteMiddleware.js:26-60`); nested relation tidak melewati handler `document.findMany`/`document.count`.
- Dokumentasi extension sendiri menyatakan `findUnique` tidak difilter (`src/infrastructure/prisma/softDeleteMiddleware.js:8-14`), dan filter `deletedAt: null` hanya ditambahkan pada `findFirst`, `findMany`, dan `count` tingkat atas (`:40-59`).
- `findSummaryById` menghitung `_count.documents` tanpa filter soft delete (`src/repository/prisma/PrismaGroupRepository.js:189-191`). Hal yang sama terjadi pada `getAllUserGroups`, yang memakai `_count.documents` (`src/application/group-management/GroupQueryUseCases.js:68-88`, khususnya `:72`, `:84-85`).
- Sebaliknya, `findDocumentsByGroupId` memakai `this.prisma.document.findMany` (`src/repository/prisma/PrismaGroupRepository.js:318-336`), sehingga extension menambahkan `deletedAt: null` pada query itu (`src/infrastructure/prisma/softDeleteMiddleware.js:47-53`). Akibatnya daftar dokumen dan detail grup memberi hasil yang berbeda.
- `Document.deletedAt` memang ada di schema (`prisma/schema.prisma:179`).

**Skenario:**

1. Uploader menghapus dokumen sensitif dari grup. Dokumen masuk trash dan tidak lagi muncul di `GET /api/groups/:groupId/documents`.
2. Anggota baru diundang setelah dokumen dihapus.
3. Anggota baru membuka `GET /api/groups/:groupId`. Response `findById` masih memuat dokumen tersebut, termasuk `deletedAt`, `currentVersion` (URL/storage key/hash), dan metadata signer.
4. Ringkasan grup juga masih menghitung dokumen itu di `docs_count`.

**Dampak:**

- Dokumen yang seharusnya sudah dihapus tetap terlihat oleh seluruh anggota, termasuk `viewer` dan anggota yang baru bergabung.
- Metadata file (`currentVersion`) dan data signer dapat dipakai untuk mengakses atau merekonstruksi dokumen yang sudah dihapus, terutama jika jalur file lain juga melewati soft delete.
- Hitungan `docs_count` tidak konsisten dengan daftar dokumen dan dapat menyesatkan UI, kuota, atau laporan.
- Menurunkan kepercayaan pada janji penghapusan data dan retensi.

**Perbaikan:**

- Tambahkan `where: { deletedAt: null }` pada nested include `documents` di `findById`.
- Ganti `_count.documents` dengan count eksplisit yang memfilter `deletedAt: null`, atau gunakan filtered relation count jika versi Prisma mendukung.
- Terapkan filter yang sama pada `getAllUserGroups` dan `findSummaryById`.
- Buat DTO khusus untuk detail grup yang tidak mengembalikan seluruh scalar `Document`/`DocumentVersion`; tampilkan hanya field yang dibutuhkan.
- Tambahkan test yang membuat dokumen, menghapusnya, lalu memastikan detail grup dan ringkasan tidak memuatnya.

**Verifikasi perbaikan:**

```text
1. Upload dokumen ke grup, lalu hapus (soft delete).
2. GET /api/groups/:groupId -> dokumen tidak ada.
3. GET /api/groups/:groupId/summary -> docs_count berkurang.
4. GET /api/groups -> docs_count konsisten.
5. GET /api/groups/:groupId/documents/trash -> dokumen tetap terlihat di trash.
6. Anggota baru tidak dapat melihat metadata dokumen yang dihapus sebelum ia bergabung.
```

---

### M-02 - Kuota grup dan kapasitas anggota diperiksa di luar transaksi; batas dapat dilewati request paralel

**Kategori:** Race condition / kuota sumber daya  
**Severitas:** Sedang  
**Komponen:** `src/application/group-management/GroupAdminUseCases.js`, `src/application/group-management/GroupMemberUseCases.js`, `src/repository/prisma/PrismaGroupRepository.js`, `src/repository/prisma/PrismaGroupMemberRepository.js`, `src/config/constants.js`, `src/routes/groupRoutes.js`

**Bukti:**

- `createGroup` membaca `countByAdminId` lalu memanggil `createWithAdmin` secara terpisah (`src/application/group-management/GroupAdminUseCases.js:19-26`). Tidak ada transaksi yang mencakup count dan create.
- `countByAdminId` adalah query terpisah (`src/repository/prisma/PrismaGroupRepository.js:199-208`), sedangkan `createWithAdmin` hanya membuat grup dan anggota admin pertama di dalam transaksi (`:23-46`); transaksi itu tidak memeriksa ulang jumlah grup yang sudah dimiliki.
- `createInvitation` memeriksa `countByGroupId` sebelum membuat undangan (`src/application/group-management/GroupMemberUseCases.js:32-36`). Pemeriksaan ini tidak memesan slot dan tidak mengurangi kuota.
- `acceptInvitation` memeriksa kapasitas di luar transaksi (`src/application/group-management/GroupMemberUseCases.js:58-61`), lalu memanggil `createFromInvitation`. Transaksi di repository memeriksa ulang status, kedaluwarsa, dan keanggotaan (`src/repository/prisma/PrismaGroupMemberRepository.js:104-130`), tetapi **tidak memeriksa ulang jumlah anggota** (`:132-166`).
- Batas yang berlaku adalah `MAX_OWNED_GROUPS = 10` dan `MAX_MEMBERS_PER_GROUP = 25` (`src/config/constants.js:35-43`).
- Route `POST /api/groups` tidak memakai idempotency key atau rate limiter (`src/routes/groupRoutes.js:25-33`), sehingga double submit atau retry juga dapat membuat grup ganda.

**Skenario:**

1. Grup memiliki 24 anggota dan satu undangan aktif.
2. Dua user menerima undangan yang sama secara bersamaan.
3. Kedua request membaca `currentCount = 24`, keduanya lolos pemeriksaan `>= 25`, dan keduanya membuat baris `GroupMember`. Grup berakhir dengan 26 anggota.
4. Pada kuota kepemilikan, pemilik dengan 9 grup mengirim beberapa `POST /api/groups` paralel. Semua membaca 9, semuanya lolos, dan jumlah grup melewati 10.
5. Retry karena timeout pada `POST /api/groups` dapat membuat dua grup identik dan menghabiskan kuota.

**Dampak:**

- Batas lisensi dan sumber daya dapat dilewati.
- Grup dapat tumbuh melebihi batas yang diasumsikan UI, laporan, dan query.
- Kuota kepemilikan grup tidak lagi menjadi kontrol yang dapat diandalkan.
- Data duplikat akibat retry memperburuk kualitas data dan membingungkan pengguna.

**Perbaikan:**

- Bungkus pemeriksaan dan pembuatan dalam satu transaksi dengan lock baris yang sesuai: `SELECT ... FOR UPDATE` pada baris `Group` untuk kapasitas anggota, dan pada baris `User`/counter untuk kuota kepemilikan.
- Pindahkan pemeriksaan `countByGroupId` ke dalam transaksi `createFromInvitation` dan lakukan sebelum `groupMember.create`.
- Gunakan isolation level `Serializable` atau retry terkontrol untuk `P2034`/deadlock.
- Tambahkan counter `memberCount` pada `Group` dengan conditional update (`memberCount < 25`) atau trigger database sebagai pertahanan terakhir.
- Tambahkan idempotency key pada `POST /api/groups` dan `POST /api/groups/:groupId/invitations`, serta rate limiter per user.
- Set `usageLimit` pada undangan agar kapasitas dapat dipesan sejak pembuatan, bukan hanya saat penerimaan.

**Verifikasi perbaikan:**

```text
1. Grup 24 anggota, kirim 10 acceptance paralel -> tepat 25 anggota.
2. Pemilik 9 grup, kirim 10 create paralel -> tepat 1 yang berhasil.
3. Dua create dengan idempotency key sama -> satu grup.
4. Undangan yang dibuat saat kapasitas penuh ditolak atau tidak dapat diterima.
5. Tidak ada error 500 akibat unique constraint; konflik mengembalikan 409.
```

---

### M-03 - Penghapusan akun pemilik meninggalkan grup tanpa pemilik aktif dan tanpa jalur transfer kepemilikan

**Kategori:** Lifecycle / ketersediaan data  
**Severitas:** Sedang  
**Komponen:** `src/application/admin/commands/DeleteUser.js`, `src/repository/prisma/PrismaAdminRepository.js`, `src/infrastructure/prisma/softDeleteMiddleware.js`, `src/application/group-management/GroupAdminUseCases.js`, `src/repository/prisma/PrismaGroupRepository.js`, `src/routes/groupRoutes.js`, `prisma/schema.prisma`

**Bukti:**

- Admin menghapus user melalui `deleteUserById` (`src/application/admin/commands/DeleteUser.js:15`; `src/repository/prisma/PrismaAdminRepository.js:53-66`).
- Prisma client di aplikasi memakai soft delete extension (`src/app.js:104-105`), dan extension mengubah `user.delete` menjadi `user.update { deletedAt: new Date() }` (`src/infrastructure/prisma/softDeleteMiddleware.js:167-201`). Karena itu relasi database tidak ikut cascade.
- `Group.adminId` wajib dan merupakan relasi ke `User` (`prisma/schema.prisma:405-419`, khususnya `:408`, `:412`). `GroupMember` baru ter-cascade jika grup atau user dihapus permanen (`prisma/schema.prisma:422-437`, khususnya `:430-431`).
- `deleteGroup` hanya mengizinkan user yang `isSameId(group.adminId, userId)` (`src/application/group-management/GroupAdminUseCases.js:55-62`). Tidak ada endpoint atau use case untuk memindahkan `adminId` ke anggota lain. `updateGroup` hanya meneruskan `{name}` (`:33-53`), meskipun repository menerima whitelist `adminId` (`src/repository/prisma/PrismaGroupRepository.js:135-157`).
- Setelah owner di-soft-delete, `authMiddleware` menolak login karena `deletedAt` terisi (`src/middleware/authMiddleware.js:103-108`). Owner tidak dapat login untuk menghapus atau mentransfer grup.
- Query grup dan anggota tetap memuat user yang sudah di-soft-delete melalui nested include tanpa filter `deletedAt` (`src/repository/prisma/PrismaGroupRepository.js:85-105`; `src/repository/prisma/PrismaGroupMemberRepository.js:222-232`). Owner yang sudah dihapus tetap muncul sebagai anggota/admin dan tetap dihitung dalam kapasitas.

**Skenario:**

1. Superadmin menghapus akun pemilik grup U.
2. Baris `User` U di-soft-delete, tetapi `Group.adminId` dan baris `GroupMember` U tetap ada.
3. U tidak dapat login. Admin grup lain, jika ada, dapat mengubah nama dan mengeluarkan anggota, tetapi tidak dapat menghapus grup karena bukan `adminId`.
4. Jika U adalah satu-satunya `admin_group`, grup tidak dapat diubah, tidak dapat mengundang, dan tidak dapat dihapus. Dokumen grup tetap dapat diakses anggota.
5. Grup menjadi objek yatim yang tidak dapat diselesaikan melalui API, dan data user yang sudah dihapus tetap tampil di daftar anggota.

**Dampak:**

- Grup menjadi tidak dapat dihapus atau dikelola, sehingga permintaan penghapusan data dan retensi tidak dapat dipenuhi.
- Data pribadi user yang sudah dihapus tetap terlihat oleh anggota grup.
- Kapasitas anggota berkurang oleh ghost member yang tidak dapat dihapus melalui alur normal.
- Menimbulkan konflik operasional antara kebijakan penghapusan akun dan kepemilikan grup.

**Perbaikan:**

- Tambahkan endpoint dan use case `transferGroupOwnership(groupId, currentOwnerId, newOwnerId)` yang memverifikasi calon pemilik adalah anggota `admin_group`, lalu memperbarui `Group.adminId` dan role terkait dalam satu transaksi dengan audit.
- Blokir penghapusan user yang masih menjadi `Group.adminId` sampai grup ditransfer atau dihapus. Kembalikan `409 Conflict` dengan daftar grup yang harus diselesaikan.
- Alternatif: saat user dihapus, otomatis transfer ke `admin_group` tertua, atau soft-delete grup beserta dokumen sesuai kebijakan retensi. Jangan biarkan grup tanpa pemilik aktif.
- Filter `deletedAt: null` pada semua include user di grup dan anggota, atau bersihkan baris `GroupMember` milik user yang dihapus dalam transaksi yang sama.
- Tambahkan audit untuk transfer kepemilikan dan penghapusan user yang memiliki grup.

**Verifikasi perbaikan:**

```text
1. User memiliki grup dan menjadi satu-satunya admin; admin mencoba menghapus user -> 409 dengan daftar grup.
2. Transfer kepemilikan ke admin_group lain -> Group.adminId berubah dan audit tercatat.
3. Setelah transfer, pemilik baru dapat menghapus grup.
4. Owner yang dihapus tidak muncul di daftar anggota dan tidak dihitung di members_count.
5. Grup tidak pernah memiliki adminId yang menunjuk user deletedAt != null.
```

---

### M-04 - `deleteGroup` memuat detail berat sebelum otorisasi; oracle keberadaan grup dan amplifikasi beban

**Kategori:** Information disclosure / resource exhaustion  
**Severitas:** Sedang  
**Komponen:** `src/application/group-management/GroupAdminUseCases.js`, `src/repository/prisma/PrismaGroupRepository.js`, `src/errors/GroupError.js`, `src/routes/groupRoutes.js`

**Bukti:**

- `deleteGroup` memanggil `groupRepository.findById(groupId)` sebelum memeriksa apakah user adalah pemilik (`src/application/group-management/GroupAdminUseCases.js:55-62`).
- `findById` memuat admin, seluruh anggota, hingga 100 dokumen, `currentVersion`, `owner`, `signerRequests`, dan `signatureGroup` (`src/repository/prisma/PrismaGroupRepository.js:82-123`, khususnya `:106-121`).
- Untuk grup yang ada tetapi bukan milik user, use case melempar `UnauthorizedAccess` dengan status 403 (`src/errors/GroupError.js:40-42`). Untuk grup yang tidak ada, use case melempar `NotFound` dengan status 404 (`src/errors/GroupError.js:31-33`; `src/application/group-management/GroupAdminUseCases.js:56-57`). Perbedaan ini memberi oracle keberadaan grup kepada setiap user terautentikasi.
- Route `DELETE /api/groups/:groupId` tidak memakai rate limiter (`src/routes/groupRoutes.js:67-71`). Satu-satunya rate limiter di route grup adalah untuk upload (`src/routes/groupRoutes.js:143`).
- `removeMember` juga memakai `findById` berat hanya untuk memeriksa `adminId` (`src/application/group-management/GroupMemberUseCases.js:95-101`), sehingga biaya yang sama muncul pada operasi admin yang sah.

**Skenario:**

1. Penyerang terautentikasi mengirim `DELETE /api/groups/1`, `2`, `3`, dan seterusnya.
2. Grup yang tidak ada mengembalikan 404 dengan biaya rendah.
3. Grup yang ada tetapi bukan milik penyerang mengembalikan 403 setelah database memuat hingga 100 dokumen beserta signer dan signature metadata.
4. Penyerang memetakan grup aktif dan dapat mengulang request untuk membebani database serta aplikasi.

**Dampak:**

- Enumerasi ID grup aktif oleh user mana pun yang memiliki akun.
- Beban query berat yang dapat dipicu tanpa hak admin, berpotensi menjadi DoS aplikasi dan database.
- Biaya infrastruktur meningkat dan latency pengguna sah terganggu.
- Pola query berat yang sama dipakai pada operasi sah, memperbesar biaya normal.

**Perbaikan:**

- Tambahkan method ringan `findOwnershipById(groupId)` dengan `select: { id: true, adminId: true }` dan gunakan pada `deleteGroup` dan `removeMember`.
- Lakukan pemeriksaan otorisasi sebelum memuat relasi apa pun.
- Kembalikan status yang sama untuk grup tidak ada dan grup yang bukan milik user (umumnya 404) agar tidak menjadi oracle.
- Tambahkan rate limiter per user/IP pada endpoint mutasi grup.
- Pisahkan DTO detail grup dari query otorisasi; jangan memakai `findById` untuk pengecekan kepemilikan.

**Verifikasi perbaikan:**

```text
1. DELETE grup yang tidak ada -> 404.
2. DELETE grup yang ada tetapi bukan milik user -> 404 (bukan 403).
3. Query plan tidak memuat documents/members/signerRequests untuk pengecekan owner.
4. Rate limiter mengembalikan 429 setelah batas wajar.
5. removeMember tidak lagi memuat 100 dokumen untuk mengecek adminId.
```

---

### M-05 - Pengeluaran anggota tidak atomik; kegagalan pembersihan signer PENDING diabaikan dan hak tanda tangan dapat tersisa

**Kategori:** Pencabutan otorisasi / konsistensi data  
**Severitas:** Sedang  
**Komponen:** `src/application/group-management/GroupMemberUseCases.js`, `src/repository/prisma/PrismaGroupMemberRepository.js`, `src/repository/prisma/PrismaGroupDocumentSignerRepository.js`, `src/domain/GroupDocumentPolicy.js`, `src/socket/socketHandler.js`

**Bukti:**

- `removeMember` menghapus baris `GroupMember` terlebih dahulu (`src/application/group-management/GroupMemberUseCases.js:103`), lalu memanggil `deletePendingSignersByGroupAndUser` di dalam `try/catch`. Jika cleanup gagal, error hanya dicatat sebagai warning dan operasi tetap dianggap sukses (`:105-113`).
- Cleanup tersebut adalah operasi terpisah (`src/repository/prisma/PrismaGroupDocumentSignerRepository.js:306-324`), bukan bagian dari transaksi penghapusan keanggotaan.
- Cleanup menghapus baris signer PENDING dengan `deleteMany` (`:312-320`), bukan menandainya `REJECTED`/`CANCELLED`. Daftar signer dokumen berubah secara diam-diam dan tidak tercatat (H-02).
- Jalur signing tidak memeriksa ulang keanggotaan; ia hanya memeriksa status dokumen dan baris signer PENDING. Ini sudah dicatat sebagai **M-07 pada `Audit-GroupDocument.md`** dan tidak diulang sebagai temuan baru.
- Socket group room tidak dicabut saat anggota dikeluarkan; ini sudah dicatat sebagai **M-08 pada `Audit-GroupDocument.md`**.
- Hak uploader tetap melekat pada dokumen meskipun user sudah dikeluarkan; ini sudah dicatat sebagai **K-01 pada `Audit-GroupDocument.md`**.

**Skenario:**

1. Admin mengeluarkan anggota B. Baris `GroupMember` B berhasil dihapus.
2. Query cleanup signer mengalami timeout, deadlock, atau error database. `removeMember` menangkap error, mencatat warning, dan mengembalikan sukses ke admin.
3. Baris `GroupDocumentSigner` B yang masih PENDING tetap ada.
4. B masih dapat menandatangani dokumen karena jalur signing tidak memeriksa keanggotaan (M-07).
5. Jika cleanup berhasil, baris PENDING dihapus dan jumlah signer yang dibutuhkan berkurang tanpa notifikasi atau audit ke uploader.

**Dampak:**

- Status "berhasil dikeluarkan" tidak menjamin akses benar-benar dicabut.
- Mantan anggota dapat menandatangani dokumen setelah dikeluarkan.
- Daftar signer dan kuorum dokumen berubah tanpa jejak, memengaruhi validitas dan finalisasi.
- Admin tidak mengetahui bahwa pencabutan gagal, sehingga tidak ada tindakan korektif.

**Perbaikan:**

- Jadikan penghapusan `GroupMember` dan pembersihan signer PENDING sebagai satu transaksi database. Jika cleanup gagal, rollback dan kembalikan error 500/409.
- Jika cleanup harus asinkron, gunakan status `REVOKED`/`CANCELLED` pada signer, pekerjaan retry yang persisten, dan tampilkan status pencabutan kepada admin.
- Tambahkan pemeriksaan keanggotaan di jalur signing (perbaikan M-07 Group Document) sebagai pertahanan utama, bukan hanya cleanup.
- Cabut socket room anggota dan kirim event `member_revoked` setelah transaksi sukses (perbaikan M-08 Group Document).
- Catat hasil cleanup, jumlah signer yang dicabut, dan kegagalan ke audit trail.
- Beri tahu uploader/admin grup bahwa daftar signer berubah.

**Verifikasi perbaikan:**

```text
1. Simulasikan kegagalan cleanup -> removeMember rollback, anggota masih ada, response error.
2. Setelah removeMember sukses -> tidak ada baris PENDING milik user di grup.
3. User yang dikeluarkan mencoba sign -> 403, bukan sukses.
4. Socket user tidak lagi menerima event grup.
5. Audit mencatat jumlah signer yang dicabut dan hasil cleanup.
6. Uploader menerima notifikasi perubahan daftar signer.
```

---

## 5. Temuan Rendah

### L-01 - Token undangan disimpan plaintext dan dikirim sebagai query parameter

**Kategori:** Penyimpanan secret / kebocoran link  
**Severitas:** Rendah  
**Komponen:** `prisma/schema.prisma`, `src/application/group-management/GroupMemberUseCases.js`, `src/controllers/groupController.js`, `src/middleware/securityMiddleware.js`

**Bukti:**

- `GroupInvitation.token` disimpan sebagai string unik plaintext (`prisma/schema.prisma:444`).
- Token dibuat dari `crypto.randomBytes(20).toString("hex")` (`src/application/group-management/GroupMemberUseCases.js:38`) dan dikembalikan apa adanya ke client.
- Controller membentuk link `${frontendUrl}/join?token=${invitation.token}` (`src/controllers/groupController.js:245-251`), sehingga token berada di URL.
- Header `Referrer-Policy` global adalah `strict-origin-when-cross-origin` (`src/middleware/securityMiddleware.js:44`). Untuk request same-origin, referer dapat memuat URL lengkap termasuk query string.
- Token berlaku 24 jam (`src/application/group-management/GroupMemberUseCases.js:10`), sehingga jendela kebocoran cukup panjang.

**Dampak:**

- Backup database, log akses, atau snapshot yang bocor memberikan token yang dapat langsung dipakai untuk bergabung.
- Token dapat tersimpan di browser history, screenshot, riwayat chat, dan log proxy/CDN.
- Jika token memiliki role `admin_group`, kebocoran memberi hak administratif, bukan hanya akses baca.
- Tidak ada cara mencabut token yang bocor (H-01).

**Perbaikan:**

- Simpan hash token (misalnya SHA-256) di database dan hanya kembalikan token mentah sekali saat pembuatan. Lookup penerimaan dilakukan dengan hash.
- Set `Referrer-Policy: no-referrer` pada halaman join dan response yang memuat link.
- Tukar token melalui `POST` body, bukan query string, dan jangan menulis token ke log.
- Gabungkan dengan perbaikan H-01: satu kali pakai, email binding, dan endpoint revoke.

**Verifikasi perbaikan:**

```text
1. Database hanya menyimpan hash token.
2. Link join tidak mengirim token ke resource same-origin/cross-origin melalui Referer.
3. Token tidak muncul di log aplikasi/proxy.
4. Token lama tidak berlaku setelah diterima atau dicabut.
```

---

### L-02 - Detail grup memuat hingga 100 dokumen nested; endpoint paginasi yang tersedia tidak dipakai

**Kategori:** Performa / ukuran payload  
**Severitas:** Rendah  
**Komponen:** `src/repository/prisma/PrismaGroupRepository.js`, `src/application/group-management/GroupQueryUseCases.js`, `src/controllers/groupController.js`, `src/routes/groupRoutes.js`

**Bukti:**

- `findById` memuat hingga 100 dokumen dengan `currentVersion`, `owner`, `signerRequests`, dan `signatureGroup` (`src/repository/prisma/PrismaGroupRepository.js:106-121`, khususnya `:108`).
- `getGroupById` memakai `findById` (`src/application/group-management/GroupQueryUseCases.js:55-61`), dan controller mengembalikan seluruh objek tanpa DTO (`src/controllers/groupController.js:137-147`).
- Endpoint paginasi khusus dokumen sudah tersedia: `GET /api/groups/:groupId/documents` (`src/routes/groupRoutes.js:113-118`; `src/application/group-management/GroupQueryUseCases.js:94-120`).
- Endpoint ringkasan dan daftar anggota juga sudah tersedia (`src/routes/groupRoutes.js:38-51`), sehingga detail grup tidak perlu memuat semuanya sekaligus.
- Tidak ada rate limiter pada endpoint detail grup (lihat M-06 Group Document).

**Dampak:**

- Response dapat membengkak hingga ratusan KB atau lebih untuk grup dengan banyak dokumen/signer, terutama jika `includeSignatureImages=true`.
- Memori dan CPU server naik, latency client meningkat, dan request berulang dapat membebani database.
- Payload besar mempersulit caching dan meningkatkan risiko kebocoran metadata yang tidak perlu.

**Perbaikan:**

- Hapus relasi `documents` dari response detail grup, atau batasi menjadi preview kecil (misalnya 5 dokumen) tanpa `currentVersion`/`signerRequests`.
- Wajibkan client memakai endpoint paginasi untuk daftar dokumen dan endpoint anggota untuk daftar anggota.
- Buat DTO eksplisit yang hanya berisi field yang dibutuhkan UI.
- Tambahkan rate limiter dan test ukuran payload.

**Verifikasi perbaikan:**

```text
1. Grup dengan 100 dokumen -> response detail grup berada di bawah batas ukuran yang disepakati.
2. Dokumen hanya muncul melalui endpoint paginasi.
3. Payload detail tidak memuat storage key/hash yang tidak diperlukan.
4. Rate limiter membatasi request detail berulang.
```

---

### L-03 - Kontrol single-use, email binding, dan status undangan tidak berfungsi

**Kategori:** Dead security control / schema drift  
**Severitas:** Rendah  
**Komponen:** `prisma/schema.prisma`, `src/application/group-management/GroupMemberUseCases.js`, `src/repository/prisma/PrismaGroupMemberRepository.js`, `src/repository/prisma/PrismaGroupInvitationRepository.js`, `src/config/documentConstants.js`

**Bukti:**

- Schema menyediakan `email`, `usageLimit`, `usageCount`, dan `status` (`prisma/schema.prisma:439-459`, khususnya `:443-449`).
- `createInvitation` tidak mengisi `email`, `usageLimit`, maupun `usageCount` (`src/application/group-management/GroupMemberUseCases.js:41-48`).
- `createFromInvitation` hanya mengurangi `usageLimit` jika field itu berupa angka (`src/repository/prisma/PrismaGroupMemberRepository.js:143-163`). Karena `createInvitation` tidak pernah mengisinya, blok tersebut tidak pernah berjalan.
- `usageCount` tidak pernah dibaca atau ditulis di seluruh kode `src`. Pencarian `usageCount` hanya menemukan definisi schema/swagger, bukan pemakaian runtime.
- `PrismaGroupInvitationRepository.update` mendukung `status` dan `usageLimit` (`src/repository/prisma/PrismaGroupInvitationRepository.js:54-73`), tetapi tidak ada pemanggil di kode produksi.
- `InvitationStatus` hanya memiliki `active`, `used`, dan `expired` (`src/config/documentConstants.js:95-99`). Tidak ada `revoked`; status `expired` juga tidak pernah diset oleh cron atau use case.

**Dampak:**

- Schema dan dokumentasi memberi kesan bahwa undangan dapat dibatasi dan dilacak, padahal kontrol tersebut tidak berjalan.
- Tidak ada data berapa kali sebuah link dipakai atau siapa saja yang bergabung melaluinya.
- Single-use dan email binding tidak dapat diterapkan tanpa perubahan kode dan migrasi.
- Menyulitkan audit dan investigasi penggunaan link (H-01/H-02).

**Perbaikan:**

- Implementasikan `usageCount` dengan increment atomik di transaksi penerimaan, set `usedAt`/`acceptedBy`, dan set status `used` saat limit habis.
- Tambahkan status `revoked` dan `expired`, serta cron yang menandai undangan kedaluwarsa.
- Isi `email` jika produk mendukung undangan tertarget, dan validasi saat penerimaan.
- Panggil method `update` dari endpoint revoke, atau hapus method/field yang tidak dipakai agar tidak menyesatkan.
- Tambahkan test untuk limit, email binding, dan status.

**Verifikasi perbaikan:**

```text
1. Set usageLimit=1 -> penerimaan kedua ditolak.
2. usageCount bertambah tepat satu per penerimaan.
3. Undangan kedaluwarsa ditandai expired oleh cron.
4. Undangan yang dicabut berstatus revoked dan tidak dapat diterima.
5. Undangan dengan email hanya diterima oleh email yang cocok.
```

---

### L-04 - Unit test Group Management tidak menjadi gerbang regresi dan tidak mencakup lifecycle keamanan

**Kategori:** Kualitas test / regression risk  
**Severitas:** Rendah  
**Komponen:** `__test__/unit/application/group-management/**`

**Bukti:**

- Perintah `npm test -- --runInBand __test__/unit/application/group-management --coverage=false` menghasilkan 9 suite, 7 lulus, 2 gagal; 98 test, 96 lulus, 2 gagal.
- `__test__/unit/application/group-management/prisma/PrismaGroupMemberRepository.test.js:277` mengharapkan `{ id: 5 }`, tetapi repository mengembalikan `{ count: 1 }` (`src/repository/prisma/PrismaGroupMemberRepository.js:255-260`).
- `__test__/unit/application/group-management/prisma/PrismaGroupRepository.test.js:167` mengharapkan `{ id: 10 }`, tetapi repository mengembalikan `{ count: 1 }` (`src/repository/prisma/PrismaGroupRepository.js:210-215`).
- Test `acceptInvitation` hanya menguji happy path, token tidak ditemukan, already member, kapasitas penuh, dan kedaluwarsa (`__test__/unit/application/group-management/GroupMemberUseCases.test.js:110-209`). Tidak ada test untuk anggota yang dikeluarkan lalu menerima undangan lama, inviter yang sudah dikeluarkan, atau undangan yang dicabut.
- Test `removeMember` menguji happy path dan kegagalan cleanup yang ditelan (`__test__/unit/application/group-management/GroupMemberUseCases.test.js:212-320`), tetapi tidak memverifikasi bahwa removal gagal total ketika cleanup gagal, atau bahwa signer PENDING benar-benar tidak dapat dipakai.
- Test kuota hanya menguji kasus sekuensial (`__test__/unit/application/group-management/GroupAdminUseCases.test.js:33-70`), bukan request paralel.
- Tidak ada test untuk nested soft-deleted document pada `findById`/`findSummaryById`, audit log grup, owner soft-delete, atau cache invalidation setelah accept/remove.

**Dampak:**

- Suite merah menjadi normal, sehingga regresi baru sulit dibedakan dari contract drift lama.
- Perilaku keamanan yang paling penting (revocation, race, soft delete, audit) tidak memiliki jaring pengaman.
- Perubahan pada `deleteById` atau query grup dapat merusak kontrak tanpa terdeteksi.

**Perbaikan:**

- Perbarui ekspektasi test agar sesuai bentuk return `{ count: 1 }`, atau kembalikan bentuk yang konsisten dan dokumentasikan.
- Tambahkan test integrasi dengan database nyata untuk: rejoin setelah remove, revoke, inviter yang dikeluarkan, kapasitas paralel, soft-deleted document, owner soft-delete, dan audit log.
- Tambahkan mock/assertion `auditService` pada setiap use case.
- Tambahkan coverage threshold untuk use case dan repository Group Management di CI.
- Pisahkan test contract drift dari test keamanan agar kegagalan mudah diklasifikasikan.

**Verifikasi perbaikan:**

```text
1. Seluruh suite Group Management lulus.
2. Test rejoin setelah remove gagal jika perbaikan H-01 belum diterapkan, lalu lulus setelah perbaikan.
3. Test paralel membuktikan batas 25 anggota dan 10 grup.
4. Test soft delete membuktikan dokumen terhapus tidak ada di detail/ringkasan.
5. Test audit membuktikan setiap aksi menghasilkan log.
```

---

## 6. Kontrol Keamanan yang Sudah Baik

- **Autentikasi seluruh route:** `groupRoutes` memasang `authMiddleware` untuk semua endpoint (`src/routes/groupRoutes.js:19`). Tidak ada route Group Management yang dapat diakses anonim.
- **Pemeriksaan keanggotaan pada query:** `getGroupSummary`, `getGroupMembers`, `getGroupById`, dan `getGroupDocuments` memeriksa `findByGroupAndUser` sebelum membaca data (`src/application/group-management/GroupQueryUseCases.js:18-19`, `:45-46`, `:56-57`, `:99-100`).
- **Pembatasan admin dan owner:** pembuatan undangan dan pengeluaran anggota memerlukan role `admin_group` (`src/application/group-management/GroupMemberUseCases.js:27-30`, `:87-90`); perubahan nama memerlukan `admin_group` (`src/application/group-management/GroupAdminUseCases.js:34-37`); penghapusan grup hanya untuk `Group.adminId` (`:60-62`).
- **Whitelist role undangan:** controller dan route hanya menerima `member`, `admin_group`, dan `viewer` (`src/controllers/groupController.js:9`, `:238-242`; `src/routes/groupRoutes.js:98-106`).
- **Pembuatan grup transaksional:** grup dan anggota admin pertama dibuat dalam satu transaksi (`src/repository/prisma/PrismaGroupRepository.js:23-46`).
- **Pemeriksaan ulang dalam transaksi penerimaan:** status, kedaluwarsa, dan duplikasi anggota diperiksa ulang di dalam transaksi (`src/repository/prisma/PrismaGroupMemberRepository.js:104-130`).
- **Constraint keanggotaan unik:** schema memiliki `@@unique([groupId, userId])` (`prisma/schema.prisma:433`), sehingga duplikasi baris anggota dicegah di level database.
- **Token berentropi tinggi dan TTL:** token 160-bit dan berlaku 24 jam (`src/application/group-management/GroupMemberUseCases.js:10`, `:38-39`).
- **Perlindungan owner:** `removeMember` menolak penghapusan `Group.adminId` (`src/application/group-management/GroupMemberUseCases.js:99-101`).
- **Upaya cleanup signer:** `removeMember` mencoba menghapus signer PENDING anggota yang dikeluarkan (`src/application/group-management/GroupMemberUseCases.js:105-113`), meskipun belum atomik (M-05).
- **Invalidasi cache setelah mutasi:** create/update/delete/accept/remove menginvalidasi cache grup dan daftar grup user (`src/application/group-management/GroupMemberUseCases.js:78-81`, `:122-125`; `src/application/group-management/GroupAdminUseCases.js:28`, `:47-50`, `:66-69`).
- **Validasi input dasar:** nama grup dibatasi 100 karakter, groupId harus integer positif, userId harus UUID, dan status/sort dokumen divalidasi (`src/controllers/groupController.js:101-108`, `:204-210`; `src/routes/groupRoutes.js:53-106`).
- **Whitelist field update:** repository hanya mengizinkan `name` dan `adminId` (`src/repository/prisma/PrismaGroupRepository.js:135-145`), meskipun use case hanya meneruskan `name`.
- **Soft delete query list:** extension menambahkan `deletedAt: null` pada `findFirst`, `findMany`, dan `count` tingkat atas (`src/infrastructure/prisma/softDeleteMiddleware.js:40-59`).
- **Cascade untuk hard delete:** anggota dan undangan ter-cascade saat grup dihapus permanen (`prisma/schema.prisma:430`, `:453`).

Kontrol di atas mengurangi risiko penyalahgunaan langsung, tetapi belum menutup lifecycle undangan, audit trail, soft delete nested, kuota, dan orphan ownership yang dibahas pada Bagian 3-5.

---

## 7. Hasil Pengujian

### 7.1 Unit Test Terarah

Perintah:

```text
npm test -- --runInBand __test__/unit/application/group-management --coverage=false
```

Hasil agregat:

| Metrik | Nilai |
|---|---:|
| Test suite | 9 |
| Suite lulus | 7 |
| Suite gagal | 2 |
| Test total | 98 |
| Test lulus | 96 |
| Test gagal | 2 |

Rincian per suite:

| Suite | Test | Lulus | Gagal |
|---|---:|---:|---:|
| `GroupAdminUseCases.test.js` | 9 | 9 | 0 |
| `GroupMemberUseCases.test.js` | 13 | 13 | 0 |
| `GroupQueryUseCases.test.js` | 11 | 11 | 0 |
| `GroupUseCases.test.js` | 7 | 7 | 0 |
| `groupController.test.js` | 20 | 20 | 0 |
| `GroupCacheHelper.test.js` | 4 | 4 | 0 |
| `PrismaGroupInvitationRepository.test.js` | 8 | 8 | 0 |
| `PrismaGroupMemberRepository.test.js` | 15 | 14 | 1 |
| `PrismaGroupRepository.test.js` | 11 | 10 | 1 |

### 7.2 Rincian Kegagalan

- **`__test__/unit/application/group-management/prisma/PrismaGroupMemberRepository.test.js:277`:** test `deleteById` mengharapkan `{ id: 5 }`, sedangkan implementasi mengembalikan `{ count: 1 }` (`src/repository/prisma/PrismaGroupMemberRepository.js:255-260`).
- **`__test__/unit/application/group-management/prisma/PrismaGroupRepository.test.js:167`:** test `deleteById` mengharapkan `{ id: 10 }`, sedangkan implementasi mengembalikan `{ count: 1 }` (`src/repository/prisma/PrismaGroupRepository.js:210-215`).

Keduanya adalah **contract drift** antara test dan implementasi saat ini. Tidak ada bukti bahwa kegagalan tersebut menyebabkan bug runtime, tetapi suite menjadi merah dan tidak dapat dipakai sebagai gerbang regresi.

### 7.3 Interpretasi

1. Test yang ada lebih banyak menguji happy path dan validasi input dasar daripada perilaku keamanan lifecycle.
2. Tidak ada test yang menjalankan skenario anggota dikeluarkan lalu mencoba menerima undangan lama, sehingga H-01 tidak terdeteksi.
3. Tidak ada test paralel, sehingga M-02 tidak terdeteksi.
4. Tidak ada test database nyata untuk nested soft delete, sehingga M-01 tidak terdeteksi.
5. Tidak ada assertion audit, sehingga H-02 tidak terdeteksi.

### 7.4 Celah Test

Tidak ada test untuk:

- Penerimaan ulang undangan setelah anggota dikeluarkan.
- Undangan yang dibuat oleh inviter yang sudah dikeluarkan atau diturunkan.
- Pencabutan undangan dan status `revoked`.
- Kapasitas anggota dan kuota grup pada request paralel.
- Dokumen soft-deleted pada `findById` dan `findSummaryById`.
- Penghapusan akun owner dan transfer kepemilikan.
- Audit log untuk create/update/delete/invite/accept/remove.
- Kegagalan cleanup signer yang harus menggagalkan removal.
- Cache invalidation setelah accept/remove.
- Perbedaan respons 403/404 pada `deleteGroup`.

---

## 8. Audit Dependensi

Perintah:

```text
npm audit --omit=dev
```

Snapshot:

| Metrik | Nilai |
|---|---:|
| Dependensi produksi | 487 |
| Total kerentanan | 19 |
| Kritis | 6 |
| Tinggi | 12 |
| Sedang | 1 |
| Rendah | 0 |

Kerentanan utama:

| Paket | Severitas | Direct | Catatan |
|---|---|---|---|
| `@signpdf/placeholder-plain` | Kritis | Ya | Placeholder PDF |
| `@signpdf/placeholder-pdfkit010` | Kritis | Tidak | Transitif dari `@signpdf` |
| `crypto-js` | Kritis | Tidak | Transitif |
| `pdfkit` | Kritis | Tidak | Transitif |
| `proxy-addr` | Kritis | Tidak | IP spoofing; relevan untuk audit IP |
| `tar` | Kritis | Tidak | Transitif |
| `@signpdf/signer-p12` | Tinggi | Ya | Signing certificate |
| `node-forge` | Tinggi | Ya | Kriptografi |
| `pdfjs-dist` | Tinggi | Ya | Parsing PDF |
| `multer` | Tinggi | Ya | Upload dokumen grup |
| `sharp` | Tinggi | Ya | Pemrosesan gambar |
| `prisma` / `@prisma/config` | Tinggi | Ya/Tidak | Tooling dan client |
| `canvas` | Tinggi | Tidak | Transitif |
| `body-parser` | Tinggi | Tidak | Transitif |
| `follow-redirects` | Tinggi | Tidak | Transitif |
| `ip-address` | Sedang | Tidak | Transitif |

Catatan:

- Snapshot ini identik dengan **H-07 pada `Audit-Authentication.md`**. Temuan tidak dihitung ulang sebagai temuan baru Group Management.
- `multer`, `sharp`, `pdfjs-dist`, `node-forge`, dan `@signpdf/*` berada di jalur upload/pemrosesan dokumen yang dipakai route grup, sehingga relevan secara tidak langsung.
- `proxy-addr` yang rentan dapat memengaruhi kualitas `ipAddress` pada audit log dan rate limit, sehingga perbaikannya juga penting untuk H-02.
- Perbaikan memerlukan upgrade mayor dan regression test PDF/upload, bukan sekadar `npm audit fix`.
- Tambahkan `npm audit --omit=dev --audit-level=high` ke CI dan review lockfile.

---

## 9. Rencana Remediasi

| Prioritas | ID | Tindakan | Estimasi |
|---|---|---|---|
| P0 | H-01 | Undangan satu kali pakai/terikat email, endpoint revoke, cabut undangan saat remove, validasi inviter, capacity check dalam transaksi | 1-2 hari |
| P0 | H-02 | Inject `auditService`, tambah action/enum, catat create/update/delete/invite/accept/remove, filter GROUP | 1 hari |
| P1 | M-01 | Filter `deletedAt: null` pada nested documents dan counts; DTO detail grup | 0,5 hari |
| P1 | M-02 | Lock/transaksi untuk kuota grup dan kapasitas anggota; idempotency; counter/constraint | 1 hari |
| P1 | M-03 | Transfer kepemilikan, blokir delete owner, bersihkan/filter ghost member | 1-2 hari |
| P1 | M-04 | Query owner ringan, otorisasi sebelum load, 404 konsisten, rate limiter | 0,25 hari |
| P1 | M-05 | Transaksi removal + cleanup, status signer REVOKED, cek membership di signing, socket | 0,5-1 hari |
| P2 | L-01 | Hash token, no-referrer, token lewat POST, rotasi | 0,5 hari |
| P2 | L-02 | Hapus/preview documents dari detail grup; DTO; rate limit | 0,5 hari |
| P2 | L-03 | Implementasikan usageCount/email/status atau hapus field mati | 0,5 hari |
| P2 | L-04 | Perbaiki test stale, tambah test keamanan dan konkurensi | 1 hari |
| P3 | H-07 | Upgrade dependensi kritis/tinggi dan regression test PDF/upload | 1-2 minggu |

Urutan yang disarankan:

1. **P0 pencabutan dan audit:** H-01, H-02. Tanpa ini, anggota yang dikeluarkan masih dapat kembali dan tidak ada bukti forensik.
2. **P1 konsistensi akses dan data:** M-01, M-02, M-03, M-04, M-05. Ini menutup kebocoran dokumen terhapus, kuota, orphan ownership, oracle, dan pencabutan yang tidak atomik.
3. **P2 hardening dan test:** L-01 s.d. L-04.
4. **P3 rantai pasok:** H-07.

---

## 10. Checklist Verifikasi Perbaikan

| ID | Verifikasi | Status |
|---|---|---|
| H-01 | Anggota yang dikeluarkan tidak dapat memakai undangan lama; undangan dapat dicabut; `admin_group` tidak reusable; inviter aktif divalidasi | [ ] |
| H-02 | Create/update/delete/invite/accept/remove menghasilkan audit `targetType=GROUP` dengan actor dan data perubahan | [ ] |
| M-01 | Dokumen soft-deleted tidak muncul di detail grup dan tidak dihitung di summary/list | [ ] |
| M-02 | Request paralel tidak melewati 10 grup dan 25 anggota; create/invite idempotent | [ ] |
| M-03 | Owner yang dihapus diblokir atau kepemilikannya ditransfer; tidak ada grup tanpa owner aktif | [ ] |
| M-04 | Delete grup existing/non-owner dan missing memberi respons yang sama; tidak ada load 100 dokumen sebelum otorisasi | [ ] |
| M-05 | Removal dan cleanup signer atomik; signer PENDING hilang/di-revoke; user tidak bisa sign setelah keluar | [ ] |
| L-01 | Token disimpan sebagai hash; tidak bocor lewat Referer/log; hanya berlaku sekali | [ ] |
| L-02 | Detail grup tidak memuat 100 dokumen; daftar dokumen hanya lewat endpoint paginasi | [ ] |
| L-03 | `usageCount`/`usageLimit`/`email`/status berfungsi atau field mati dihapus | [ ] |
| L-04 | Suite Group Management lulus; test rejoin, revoke, race, soft delete, audit, owner delete ada | [ ] |
| H-07 | `npm audit --omit=dev --audit-level=high` bersih atau risiko diterima secara tertulis | [ ] |

Perintah verifikasi minimum:

```text
npm test -- --runInBand __test__/unit/application/group-management --coverage=false
npm audit --omit=dev --audit-level=high
```

Skenario manual minimum:

```text
1. Owner A membuat grup dan mengundang admin B serta member C.
2. B membuat undangan admin_group dan menyimpan link.
3. A mengeluarkan B. B mencoba link lama -> gagal; B mengakses grup -> 403.
4. A mencabut undangan lain -> link tidak dapat dipakai.
5. A mengeluarkan C. C mencoba sign dan menerima socket event -> gagal/tidak ada.
6. Grup 24 anggota, 5 user menerima undangan bersamaan -> tepat 25 anggota.
7. Soft-delete dokumen -> tidak ada di detail grup dan docs_count turun.
8. Hapus akun owner -> ditolak dengan daftar grup atau kepemilikan ditransfer.
9. Non-owner DELETE grup existing dan missing -> respons sama (404).
10. Setiap aksi di atas muncul di audit log GROUP.
11. Detail grup dengan 100 dokumen -> payload berada di bawah batas yang disepakati.
```

---

## 11. Batasan Audit

- **Statis, bukan uji penetrasi:** temuan diverifikasi dari kode, schema, dan kontrak repository. Tidak ada eksploitasi dinamis terhadap API production.
- **Tidak ada akses database/Redis/B2 production:** efek soft delete, isi tabel, cache, dan objek storage tidak diperiksa langsung. Perilaku dinilai dari kode dan Prisma extension.
- **Tidak ada pengujian frontend:** halaman join, penyimpanan token, dan kebijakan referrer di client tidak diperiksa. Dampak L-01 di frontend bersifat inferensial.
- **Tidak ada uji beban:** race condition dan beban query dinilai dari kode dan transaksi, bukan dari stress test konkurensi nyata.
- **Test tidak stabil:** 2 test gagal karena contract drift. Kegagalan tersebut tidak boleh dianggap sebagai bukti tunggal adanya atau tidak adanya bug runtime.
- **Snapshot dependensi:** hasil `npm audit` berubah seiring waktu dan mirror registry.
- **Nomor baris:** dapat bergeser setelah perubahan kode.
- **Tidak ada audit hukum:** laporan ini tidak menilai kepatuhan penuh terhadap PP 71/2019, UU ITE, atau standar tanda tangan elektronik tertentu.
- **Tidak ada perubahan kode:** audit ini tidak memperbaiki temuan; seluruh perbaikan harus melalui perubahan terpisah dengan test.

---

## Lampiran A - Peta File yang Diaudit

| File | Peran |
|---|---|
| `src/routes/groupRoutes.js` | Route CRUD grup, anggota, undangan, dan dokumen grup |
| `src/controllers/groupController.js` | Validasi input dan response Group Management |
| `src/application/group-management/GroupUseCases.js` | Facade dan emit socket |
| `src/application/group-management/GroupAdminUseCases.js` | Create/update/delete grup dan kuota |
| `src/application/group-management/GroupMemberUseCases.js` | Undangan, penerimaan, dan pengeluaran anggota |
| `src/application/group-management/GroupQueryUseCases.js` | Summary, members, detail, list grup, dan dokumen |
| `src/application/group-management/GroupCacheHelper.js` | Key, TTL, dan invalidasi cache |
| `src/repository/prisma/PrismaGroupRepository.js` | Query grup, detail, summary, count, delete, dan dokumen |
| `src/repository/prisma/PrismaGroupMemberRepository.js` | Keanggotaan, penerimaan undangan, count, dan listing |
| `src/repository/prisma/PrismaGroupInvitationRepository.js` | Create/find/update undangan |
| `src/repository/interface/GroupRepository.js` | Kontrak repository grup |
| `src/repository/interface/GroupMemberRepository.js` | Kontrak repository anggota |
| `src/repository/interface/GroupInvitationRepository.js` | Kontrak repository undangan |
| `src/domain/GroupDocumentPolicy.js` | Dampak role admin terhadap dokumen grup |
| `src/infrastructure/prisma/softDeleteMiddleware.js` | Perilaku soft delete User/Document |
| `src/controllers/authController.js` | Referrer-Policy pada response auth (pembanding) |
| `src/middleware/securityMiddleware.js` | Header keamanan global |
| `src/middleware/authMiddleware.js` | Guard `deletedAt`/`userStatus` |
| `src/config/constants.js` | `USER_QUOTAS` dan `AUDIT_TARGET_TYPE` |
| `src/config/documentConstants.js` | `GroupRole`, `InvitationStatus`, `GroupCacheTTL` |
| `src/infrastructure/audit/AuditService.js` | Kontrak audit log |
| `src/application/admin/commands/DeleteUser.js` | Penghapusan user dan audit pembanding |
| `src/repository/prisma/PrismaAdminRepository.js` | `deleteUserById` |
| `src/container.js` | Wiring dependency Group Management |
| `prisma/schema.prisma` | Model Group, GroupMember, GroupInvitation, Document, User, AuditLog |
| `__test__/unit/application/group-management/**` | Unit test Group Management |

---

## Lampiran B - Peta Endpoint dan Otorisasi

| Method | Path | Auth | Guard utama | Idempotency | Rate limit | Catatan |
|---|---|---|---|---|---|---|
| POST | `/api/groups` | Ya | Kuota `MAX_OWNED_GROUPS` | Tidak | Tidak | Double submit dapat membuat grup ganda |
| GET | `/api/groups` | Ya | User sendiri | Tidak | Tidak | Cache 60 detik |
| GET | `/api/groups/:groupId/summary` | Ya | Anggota grup | Tidak | Tidak | Cache 180 detik |
| GET | `/api/groups/:groupId/members` | Ya | Anggota grup | Tidak | Tidak | Cache 60 detik, paginasi |
| GET | `/api/groups/:groupId` | Ya | Anggota grup | Tidak | Tidak | Memuat hingga 100 dokumen |
| PUT | `/api/groups/:groupId` | Ya | `admin_group` | Tidak | Tidak | Hanya nama, tanpa audit |
| DELETE | `/api/groups/:groupId` | Ya | `Group.adminId` | Tidak | Tidak | Load berat sebelum cek owner; 403/404 oracle |
| DELETE | `/api/groups/:groupId/members/:userIdToRemove` | Ya | `admin_group` | Tidak | Tidak | Cleanup signer best-effort |
| POST | `/api/groups/invitations/accept` | Ya | Token undangan | Tidak | Tidak | Token reusable sampai 24 jam; tanpa audit |
| POST | `/api/groups/:groupId/invitations` | Ya | `admin_group` | Tidak | Tidak | Role `admin_group` diizinkan; tanpa revoke |
| GET | `/api/groups/:groupId/documents` | Ya | Anggota grup | Tidak | Tidak | Endpoint paginasi dokumen |
| POST | `/api/groups/:groupId/documents/upload` | Ya | Anggota grup | Tidak | Upload limiter | Scope Group Document |
| POST | `/api/groups/:groupId/documents/:documentId/finalize` | Ya | Uploader/admin | Wajib | Tidak | Scope Group Signature |

Catatan: endpoint dokumen dan finalisasi adalah scope Group Document/Group Signature. Temuan detailnya sudah dicatat di `Audit-GroupDocument.md` dan `Audit-GroupSignature.md`; tabel ini hanya menunjukkan keterkaitan otorisasi grup.

---

## Lampiran C - Indeks Bukti per Temuan

| ID | Bukti kunci |
|---|---|
| H-01 | `src/application/group-management/GroupMemberUseCases.js:26-49`, `:51-67`, `:86-126`; `src/repository/prisma/PrismaGroupMemberRepository.js:99-166`; `src/repository/prisma/PrismaGroupInvitationRepository.js:54-73`; `src/routes/groupRoutes.js:91-106`; `prisma/schema.prisma:439-459`; `src/config/documentConstants.js:95-99` |
| H-02 | `src/application/group-management/GroupUseCases.js:8-23`; `src/container.js:106`, `:180-187`; `src/application/group-management/GroupAdminUseCases.js:16-70`; `src/application/group-management/GroupMemberUseCases.js:26-126`; `src/config/constants.js:60-67`; `prisma/schema.prisma:667-701`; `src/application/admin/commands/DeleteUser.js:21-23` |
| M-01 | `src/repository/prisma/PrismaGroupRepository.js:82-123`, `:106-121`, `:189-191`; `src/application/group-management/GroupQueryUseCases.js:68-88`; `src/infrastructure/prisma/softDeleteMiddleware.js:8-14`, `:26-60`; `prisma/schema.prisma:179` |
| M-02 | `src/application/group-management/GroupAdminUseCases.js:19-26`; `src/repository/prisma/PrismaGroupRepository.js:23-46`, `:199-208`; `src/application/group-management/GroupMemberUseCases.js:32-36`, `:58-61`; `src/repository/prisma/PrismaGroupMemberRepository.js:99-166`; `src/config/constants.js:35-43`; `src/routes/groupRoutes.js:25-33` |
| M-03 | `src/application/admin/commands/DeleteUser.js:15`; `src/repository/prisma/PrismaAdminRepository.js:53-66`; `src/infrastructure/prisma/softDeleteMiddleware.js:167-201`; `src/application/group-management/GroupAdminUseCases.js:33-62`; `src/repository/prisma/PrismaGroupRepository.js:135-157`; `prisma/schema.prisma:405-437`; `src/middleware/authMiddleware.js:103-108` |
| M-04 | `src/application/group-management/GroupAdminUseCases.js:55-62`; `src/repository/prisma/PrismaGroupRepository.js:82-123`; `src/errors/GroupError.js:31-42`; `src/routes/groupRoutes.js:67-71`, `:143`; `src/application/group-management/GroupMemberUseCases.js:95-101` |
| M-05 | `src/application/group-management/GroupMemberUseCases.js:103-113`; `src/repository/prisma/PrismaGroupMemberRepository.js:255-268`; `src/repository/prisma/PrismaGroupDocumentSignerRepository.js:306-324`; `src/domain/GroupDocumentPolicy.js:63-100`, `:119-133` |
| L-01 | `prisma/schema.prisma:444`; `src/application/group-management/GroupMemberUseCases.js:10`, `:38`; `src/controllers/groupController.js:245-251`; `src/middleware/securityMiddleware.js:44` |
| L-02 | `src/repository/prisma/PrismaGroupRepository.js:106-121`; `src/application/group-management/GroupQueryUseCases.js:55-61`, `:94-120`; `src/routes/groupRoutes.js:113-118`; `src/controllers/groupController.js:137-147` |
| L-03 | `prisma/schema.prisma:443-449`; `src/application/group-management/GroupMemberUseCases.js:41-48`; `src/repository/prisma/PrismaGroupMemberRepository.js:143-163`; `src/repository/prisma/PrismaGroupInvitationRepository.js:54-73`; `src/config/documentConstants.js:95-99` |
| L-04 | `__test__/unit/application/group-management/prisma/PrismaGroupMemberRepository.test.js:277`; `__test__/unit/application/group-management/prisma/PrismaGroupRepository.test.js:167`; `__test__/unit/application/group-management/GroupMemberUseCases.test.js:110-209`, `:212-320`; `__test__/unit/application/group-management/GroupAdminUseCases.test.js:33-70` |

---

Dokumen ini diakhiri. Tidak ada perubahan kode sumber yang dilakukan selama audit.
