# 🚀 Rencana Refactoring: Migrasi "Fat Services" ke Clean Architecture

Dokumen ini adalah cetak biru (*blueprint*) khusus untuk menyelesaikan masalah pelanggaran SRP (*Single Responsibility Principle*) pada 12 file di folder `src/services/` yang tersisa.

Fokus utama kita adalah memecah class/file besar tersebut menjadi **Use Cases** individual di folder `src/application/` atau memindahkannya ke `src/infrastructure/`.

---

## 🗺️ Peta Migrasi (Berdasarkan Prioritas)

### 🔴 Tahap 1: Prioritas Tinggi (Ukuran > 10 KB)
Layanan ini sangat kompleks dan sering dimodifikasi. Pecah menjadi *Use Cases* spesifik (*CQRS Pattern*).

**1. `userService.js` (14 KB)**
* **Tujuan:** `src/application/users/`
* **Pecahan Use Case:**
  * `commands/UpdateUserProfile.js`
  * `commands/DeleteUserAccount.js`
  * `queries/GetUserProfile.js`
  * `queries/CheckUserQuota.js`

**2. `groupService.js` (14 KB)**
* **Tujuan:** `src/application/groups/`
* **Pecahan Use Case:**
  * `commands/CreateGroup.js`
  * `commands/AddMemberToGroup.js`
  * `commands/RemoveMember.js`
  * `queries/GetGroupDetails.js`
  * `queries/ListGroupMembers.js`

**3. `signatureAssetService.js` (10 KB)**
* **Tujuan:** `src/application/signature-assets/`
* **Pecahan Use Case:**
  * `commands/UploadSignatureAsset.js`
  * `commands/DeleteSignatureAsset.js`
  * `commands/SetDefaultSignature.js`
  * `queries/ListUserSignatureAssets.js`

**4. `signingJobService.js` (10 KB)**
* **Tujuan:** `src/application/signing-jobs/`
* **Pecahan Use Case:**
  * `commands/CreateSigningJob.js`
  * `commands/ProcessSigningJob.js`
  * `queries/GetJobStatus.js`

**5. `verificationService.js` (15 KB)**
* **Tujuan:** `src/application/verification/`
* **Pecahan Use Case:**
  * `queries/VerifyDocumentIntegrity.js`
  * `queries/VerifyDigitalSignature.js`

**6. Logika Inti PDF (`pdfService.js` & `pdfSigningCore.js`)**
* **Perhatian Khusus:** Ini bukan *Use Case* bisnis biasa, melainkan interaksi tingkat rendah dengan *library* PDF.
* **Tujuan:** `src/infrastructure/pdf/`
* **Tindakan:** Jadikan sebagai layanan infrastruktur (misal: `PdfManipulationService.js` dan `PdfCryptographicSigner.js`) yang nantinya disuntikkan (*Dependency Injection*) ke dalam *Use Case* (seperti `DocumentSignatureUseCases`).

---

### 🟡 Tahap 2: Prioritas Menengah (4 KB - 9 KB)

**7. `dashboardService.js` (9 KB)**
* **Tujuan:** `src/application/dashboard/`
* **Pecahan Use Case:**
  * `queries/GetDashboardSummary.js`
  * `queries/GetRecentActivities.js`

**8. `adminService.js` (7.3 KB)**
* **Tujuan:** `src/application/admin/`
* **Pecahan Use Case:**
  * `commands/SuspendUser.js`
  * `queries/GetSystemAnalytics.js`
  * `queries/ListAllUsers.js`

**9. `historyService.js` (6 KB)**
* **Tujuan:** `src/application/history/`
* **Pecahan Use Case:**
  * `commands/LogHistoryEvent.js`
  * `queries/GetDocumentHistory.js`

**10. `authService.js` (4 KB)**
* **Tujuan:** `src/application/auth/`
* **Pecahan Use Case:**
  * `commands/RegisterUser.js`
  * `commands/LoginUser.js`
  * `commands/ResetPassword.js`

**11. `notificationService.js` (4 KB)**
* **Tujuan:** `src/infrastructure/notifications/` (Jika isinya hanya kirim Email/Push) atau `src/application/notifications/` (Jika ada logika simpan ke DB).

---

### 🟢 Tahap 3: Jangan Dipecah (Sudah Benar)

1. `documentService.js`, `packageService.js`, dll. (Sudah menjadi Proxy *export*).
2. `auditService.js` (1 KB) -> Pindahkan ke `src/infrastructure/audit/`.
3. `groupCacheService.js` (1 KB) -> Pindahkan ke `src/infrastructure/cache/`.

---

## 🛠️ Panduan Eksekusi (Step-by-Step)
Jangan merombak semuanya sekaligus. Ikuti siklus ini untuk setiap Service:

1. **Buat Folder Baru:** Buat folder untuk modul terkait di `src/application/` (contoh: `src/application/users/commands/`).
2. **Copy-Paste Method:** Ambil satu fungsi (misal `updateProfile`) dari `userService.js`, lalu pindahkan ke file baru `UpdateUserProfile.js`.
3. **Setup Constructor:** Pastikan file baru menerima `Repository` via *constructor* (DIP).
4. **Buat Proxy Export (Sangat Penting!):** Agar aplikasi tidak *crash*, biarkan nama fungsi di `userService.js` tetap ada, tapi isi fungsinya diganti menjadi memanggil *Use Case* yang baru.
   
   *Contoh transisi di dalam `userService.js`:*
   ```javascript
   import UpdateUserProfile from '../application/users/commands/UpdateUserProfile.js';
   
   class UserService {
     constructor(userRepo) {
       this.userRepo = userRepo;
       this.updateProfileUseCase = new UpdateUserProfile(this.userRepo);
     }
   
     // Method lama yang dipanggil Controller, sekarang bertindak sebagai Proxy
     async updateProfile(userId, data) {
       return await this.updateProfileUseCase.execute(userId, data);
     }
   }
   ```
5. **Testing:** Jalankan aplikasi dan pastikan fitur `updateProfile` berjalan normal.
6. **Ulangi:** Lakukan untuk *method* selanjutnya sampai `userService.js` kosong.
7. **Cleanup (Final):** Setelah semua *method* habis, hapus `userService.js` dan arahkan `UserController` untuk memanggil Use Case secara langsung.
