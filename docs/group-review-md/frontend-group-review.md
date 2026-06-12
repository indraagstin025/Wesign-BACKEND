# Review Frontend Modul Group WeSign

Tanggal review: 2026-06-09

## Ringkasan

Review ini menganalisis kode frontend pada:

`WeSign_Frontend-version2/src/features/groups`

Scope folder yang dicek:

- `api`
- `components`
- `constants`
- `hooks`
- `pages`
- `utils`

Secara umum modul frontend group sudah cukup matang dan sudah banyak selaras dengan refactor backend group. Frontend sudah memakai endpoint ringan untuk halaman detail group, sudah memakai idempotency key untuk finalisasi, sudah mendukung async finalize job, sudah punya cache invalidation di service group, dan flow realtime signing sudah dipikirkan cukup serius lewat socket reconnect, outbox replay, throttle drag/resize, serta guard double submit.

Risiko utama frontend saat ini bukan pada struktur besar, tetapi pada beberapa ketidaksinkronan kontrak data dan akses file:

- Card daftar group masih membaca `members.length` dan `documents.length`, sedangkan backend list group mengirim count agregat seperti `members_count` dan `docs_count`.
- Menu download dokumen selesai pada card membuka `doc.currentVersion?.url` langsung, sementara preview page sudah memakai signed URL.
- Modal upload dokumen selalu membuat dokumen `DRAFT`, padahal hook upload sudah mendukung `selectedSigners` untuk langsung membuat dokumen `PENDING`.
- Kontrak upload sudah dibedakan per fitur: Package Document maksimal 50 MB, sedangkan Personal dan Group maksimal 10 MB.
- InteractJS saat ini tidak dipakai karena `DraggableSignatureGroup` sudah stabil. Kode InteractJS cukup dipertahankan sebagai cadangan, bukan dijadikan prioritas eksekusi.

## Status Kesiapan Frontend terhadap Backend Group

| Area | Status | Catatan |
| --- | --- | --- |
| Role invitation | Aman | `createInvitation` sudah default ke `member`, bukan `signer`. Ini selaras dengan backend controller. |
| Endpoint detail group | Aman | `GroupDetailPage` sudah memakai `summary`, `documents`, dan `members`, bukan hanya endpoint detail berat. |
| Finalisasi dokumen | Aman | Sudah memakai endpoint canonical `/groups/:groupId/documents/:documentId/finalize` plus `Idempotency-Key`. |
| Async finalize job | Aman | Sudah ada polling modal dan job persistence untuk refresh page. |
| CSRF dan auth | Aman | `apiFetch` otomatis menambahkan token auth, CSRF token, timeout, refresh token, dan idempotency key. |
| Realtime collaboration | Aman | Socket join room, reconnect, refetch silent, dan replay posisi signature sudah tersedia. |
| Upload dokumen | Perlu keputusan | UI saat ini sengaja selalu upload sebagai `DRAFT`; hook sudah bisa kirim signer, tapi modal belum menyediakan pilihan signer. |
| Download dokumen final | Perlu perbaikan | Card masih membuka URL mentah dari `currentVersion.url`, sebaiknya memakai signed URL seperti preview page. |
| Dashboard group counts | Perlu perbaikan | UI count kemungkinan tampil 0 jika response backend hanya berisi `members_count` dan `docs_count`. |

## Temuan Berdasarkan Prioritas

### Critical

| Status | Temuan | Dampak | Rekomendasi |
| --- | --- | --- | --- |
| Tidak ada | Tidak ditemukan issue frontend yang wajib menghentikan eksekusi backend hardening. | Backend dapat lanjut untuk rate limiter, pagination validation, cache invalidation, test, dan logging tanpa perubahan UI besar. | Tetap lakukan perbaikan high sebelum demo besar karena beberapa bug terlihat langsung oleh user. |

### High

| No | Temuan | File | Dampak | Rekomendasi |
| --- | --- | --- | --- | --- |
| H-1 | Count group card membaca `group.members?.length` dan `group.documents?.length`. | `pages/GroupsPage.jsx:122`, `pages/GroupsPage.jsx:123` | Jika backend list group hanya mengirim `members_count` dan `docs_count`, dashboard bisa menampilkan 0 member/dokumen walaupun data ada. | Ubah ke fallback count agregat: `group.members_count ?? group._count?.members ?? group.members?.length ?? 0` dan `group.docs_count ?? group._count?.documents ?? group.documents?.length ?? 0`. |
| H-2 | Download PDF pada card dokumen memakai `window.open(doc.currentVersion?.url, '_blank')`. | `components/GroupDocumentCard.jsx:339` | Bisa gagal bila storage privat, URL expired, atau backend ingin semua akses file lewat signed URL/audit endpoint. Ini juga tidak konsisten dengan preview page. | Tambahkan handler download yang memakai signed URL endpoint yang sama dengan preview page, atau arahkan download melalui preview page action. |
| H-3 | Upload modal selalu memaksa dokumen menjadi `DRAFT`, sementara hook mendukung signer langsung. | `components/UploadGroupDocModal.jsx:52`, `hooks/useUploadGroupDoc.js:135` | User harus upload dulu lalu klik Manage Signers. Ini menambah langkah dan membuat fitur `selectedSigners` di hook belum terpakai oleh UI. | Pilih salah satu: tambahkan signer picker di upload modal, atau sederhanakan hook dan dokumentasikan bahwa upload selalu draft. |

### Medium

| No | Temuan | File | Dampak | Rekomendasi |
| --- | --- | --- | --- | --- |
| M-1 | Kontrak limit upload sudah dibedakan antara Package dan Group/Personal. | `utils/groupValidation.js:12`, `utils/groupValidation.js:13` | Package Document tetap maksimal 50 MB, sedangkan Personal dan Group maksimal 10 MB. | Pertahankan 50 MB hanya untuk flow Package Document; validasi frontend Group dan backend route Group sudah mengikuti batas 10 MB. |
| M-2 | InteractJS adalah kode cadangan, bukan jalur aktif. | `components/InteractSignatureGroup.jsx`, `hooks/useInteractSignatureGroup.js:19` | `DraggableSignatureGroup` sekarang sudah stabil dan menjadi jalur utama. InteractJS cukup dipertahankan sebagai fallback historis. Ada catatan teknis: hook `useInteractSignatureGroup` mengimpor helper yang belum ada, tetapi ini tidak berdampak selama hook tidak dipakai. | Tidak perlu hapus InteractJS. Cukup pertahankan kodenya; perbaiki import helper hanya jika fallback ini akan diaktifkan lagi. |
| M-3 | Preview dokumen sudah memakai endpoint detail dokumen group ringan. | `hooks/useGroupDocumentPreviewPage.js`, `api/groupService.js` | Payload preview lebih kecil karena tidak lagi mengambil seluruh detail group untuk mencari satu dokumen. | Pertahankan pola `getGroupSummary` + `getGroupDocumentDetail`; gunakan `getGroupDetail` penuh hanya untuk flow yang benar-benar butuh semua dokumen/signature images. |
| M-4 | Signing page memakai `getGroupDetail(groupId, { includeSignatureImages: true })`. | `hooks/useGroupData.js:35` | Masuk akal untuk signing, tetapi tetap payload berat. Aman selama batas dokumen group 100 tetap ada. | Jika performa signing turun, siapkan endpoint khusus `group document signing detail`. |
| M-5 | Komentar reject menyebut signer menolak, tetapi UI/backend sekarang lebih condong admin reject. | `hooks/useGroupSignatureActions.js:654`, `pages/GroupSigningPage.jsx` | Tidak merusak runtime, tetapi membingungkan saat maintenance authorization. | Samakan komentar, label, dan kontrak role reject sesuai keputusan backend. |

### Low

| No | Temuan | File | Dampak | Rekomendasi |
| --- | --- | --- | --- | --- |
| L-1 | Dot online pada member list selalu hijau. | `components/GroupMemberList.jsx:56`, `components/GroupMemberList.jsx:57` | Member bisa terlihat online padahal tidak aktif. | Hubungkan dengan `activeUsers` atau hilangkan dot jika data realtime tidak tersedia. |
| L-2 | Mobile info card memakai title hardcoded `Group Signing`. | `components/GroupInfoMobileCard.jsx:57` | Kurang informatif untuk user yang berpindah antar group. | Gunakan `groupData.name` dengan fallback pendek. |
| L-3 | Label UI campur Bahasa Indonesia dan Inggris. | `components/GroupDocumentCard.jsx` | Polish UX kurang konsisten. | Samakan label seperti `Tanda Tangan`, `Finalisasi`, `Ditandatangani`. |
| L-4 | Ada dua jalur drag signature: `DraggableSignatureGroup` aktif dan `InteractSignatureGroup` disimpan sebagai cadangan. | `pages/GroupSigningPage.jsx`, `components/InteractSignatureGroup.jsx` | Ini memang disengaja. Karena Draggable Signature sudah tidak bermasalah, InteractJS tidak perlu diaktifkan sekarang. | Pertahankan kode InteractJS sebagai backup; cukup pastikan developer berikutnya paham bahwa jalur aktif saat ini adalah `DraggableSignatureGroup`. |

## Hal yang Sudah Baik

### API dan Security

- `groupService.js` memakai `apiFetch`, sehingga Authorization, CSRF, timeout, refresh token, dan `Idempotency-Key` berjalan terpusat.
- `createInvitation(groupId, role = 'member')` sudah selaras dengan backend yang menerima `member`, `admin_group`, dan `viewer`.
- Cache frontend group sudah punya `invalidateGroupCache` dan `invalidateAllGroupsCache`.
- Cache dibersihkan saat auth cleanup melalui event `wesign:auth-cleanup`.
- Mutation penting seperti create group, invitation, upload, assign signer, finalize, restore, dan delete sudah memicu invalidasi cache.

### API Design dan Kontrak Backend

- Halaman detail group sudah memakai endpoint ringan:
  - `getGroupSummary(groupId)`
  - `getGroupMembers(groupId, { page, limit, search })`
  - `getGroupDocuments(groupId, { page, limit, search, sortBy })`
- Finalisasi sudah menggunakan endpoint canonical `finalizeGroupDocument(groupId, documentId, auditTrailMode, { idempotencyKey })`.
- Sort dokumen frontend memakai nilai eksplisit seperti `newest`, `oldest`, `az`, `za`, `status`, dan `signers`.

### Arsitektur Frontend

- Page component mayoritas sudah menjadi presentation layer.
- Logic halaman dipindah ke hooks seperti `useGroupDetailPage`, `useGroupsPage`, `useGroupSigningPage`, `useGroupSigning`, dan `useGroupSignatureActions`.
- Status dokumen sudah dipusatkan di `constants/groupDocumentStatus.js`.
- Konstanta layout signature sudah dipusatkan di `constants/groupSignatureLayout.js`.
- Validasi group name, title dokumen, role invitation, dan file upload dipusatkan di `utils/groupValidation.js`.

### Performa dan Realtime

- Drag/resize signature memakai throttle socket 30 ms.
- `DraggableSignatureGroup` memakai `React.memo` dengan custom equality.
- `useGroupDraggableRef` memakai ref dan direct DOM update untuk menghindari render React per frame.
- Socket reconnect melakukan rejoin room dan refetch silent.
- Outbox drain tersedia untuk replay mutation ketika koneksi pulih.
- Finalisasi async sudah punya job polling, restore dari session storage, dan modal status.

### UX dan Error Handling

- `apiFetch` memetakan error backend menjadi pesan user-friendly.
- Join invitation sudah StrictMode-safe dengan guard `hasProcessed`.
- Join invitation menyimpan token di session storage jika user belum login.
- Signing page punya guard double-submit untuk sign dan finalize.
- Finalize setelah network/timeout melakukan verifikasi ulang ke server.

## Dampak terhadap Rencana Backend Sebelumnya

| Rencana Backend | Perlu Perubahan Frontend? | Catatan |
| --- | --- | --- |
| Tambah rate limiter upload group | Tidak wajib | `apiFetch` sudah menangani HTTP 429 dengan pesan ramah. |
| Samakan whitelist role invitation route/controller | Tidak wajib | Frontend sudah memakai `member` sebagai default. |
| Pakai `parsePagination` dan whitelist query | Tidak wajib | Frontend sudah mengirim page, limit, search, sortBy yang terkontrol. |
| Invalidasi cache backend untuk mutation dokumen | Tidak wajib | Frontend juga sudah invalidate cache lokal, tetapi tetap butuh backend cache invalidation agar multi-client benar. |
| Deprecate endpoint finalize lama | Tidak wajib | Frontend sudah memakai endpoint canonical baru. |
| Perketat upload file type/size | Sebagian sudah | Kontrak size sudah dipisah: Package Document 50 MB, Personal dan Group 10 MB. Evaluasi file type bisa dibahas terpisah jika ingin menyamakan PDF/DOC secara penuh. |
| Tambah endpoint detail dokumen ringan | Ya, jika dibuat | Preview page dan signing page bisa dipindahkan dari `getGroupDetail` ke endpoint baru untuk payload lebih kecil. |

## Rekomendasi Urutan Eksekusi

| Urutan | Prioritas | Pekerjaan | Alasan |
| --- | --- | --- | --- |
| 1 | High | Perbaiki count di `GroupsPage.jsx`. | Bug paling terlihat di dashboard dan kecil scope-nya. |
| 2 | High | Ganti download card dokumen agar memakai signed URL. | Menutup risiko akses file dan menyamakan dengan preview page. |
| 3 | High | Putuskan flow upload: draft-only atau bisa pilih signer saat upload. | Ini menentukan apakah UI modal perlu diperluas atau hook perlu disederhanakan. |
| 4 | Medium | Samakan kontrak upload file size/type: Group/Personal 10 MB, Package 50 MB. | Limit size sudah disamakan; file type bisa ditinjau terpisah bila diperlukan. |
| 5 | Low | Dokumentasikan status InteractJS sebagai cadangan, bukan jalur aktif. | Kode cukup dipertahankan karena `DraggableSignatureGroup` sudah stabil. |
| 6 | Medium | Pertimbangkan endpoint document detail ringan. | Sudah tersedia untuk preview dokumen group; signing page bisa dievaluasi terpisah karena masih butuh signature images dan state kolaborasi lebih lengkap. |
| 7 | Low | Polish label, online dot, dan mobile card title. | Meningkatkan konsistensi UX tanpa mengubah kontrak backend. |

## Checklist Manual Test yang Disarankan

| Area | Skenario |
| --- | --- |
| Daftar group | Buat group baru, masuk ke group, tambah dokumen, kembali ke daftar group, pastikan count member/dokumen benar. |
| Invitation | Generate link, buka saat belum login, login, pastikan auto join berjalan dan redirect ke dashboard groups. |
| Upload draft | Upload PDF tanpa signer, pastikan status `DRAFT`, lalu Manage Signers mengubah status ke `PENDING`. |
| Upload dengan signer | Jika signer picker ditambahkan, upload dengan signer dan pastikan dokumen langsung `PENDING`. |
| Signer management | Tambah signer, hapus signer yang belum sign, coba hapus signer yang sudah sign dan pastikan UI/backend menolak. |
| Signing realtime | Dua browser pada dokumen sama, drag/resize signature, pastikan peer melihat update dan reconnect tidak membuat duplicate. |
| Submit signature | Klik simpan tanda tangan cepat dua kali, pastikan hanya satu final signature tersimpan. |
| Finalize sync/async | Finalisasi dari detail page dan signing page, refresh saat job berjalan, pastikan modal restore dan status selesai benar. |
| Preview/download | Preview dokumen final dan download dari card/detail, pastikan keduanya memakai URL yang valid. |
| Error handling | Simulasikan offline saat drag/sign/finalize, pastikan pesan dan recovery tidak membuat state ganda. |

## Kesimpulan

Frontend group sudah siap mendukung sebagian besar hardening backend. Perubahan backend seperti rate limiter, pagination validation, cache invalidation, test, dan logging dapat dilanjutkan tanpa menunggu perubahan frontend besar.

Namun sebelum demo atau release yang lebih serius, sebaiknya perbaiki tiga hal high priority: count dashboard group, download signed URL, dan keputusan flow upload signer. Tiga area ini paling berpotensi terlihat langsung oleh user atau menimbulkan mismatch dengan keamanan akses file backend.
