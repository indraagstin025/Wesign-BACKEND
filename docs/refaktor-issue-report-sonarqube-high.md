# Report Temuan Issue & Refactor Status

Berdasarkan hasil verifikasi langsung pada kode aktual (bukan sekadar klaim dokumen), berikut adalah ringkasan dan detail status dari **18 grup issue Medium** yang terdeteksi.

---

## 1. Ringkasan Status Utama

* **Sudah Selesai / Stale (2 Grup):** Issue otomatis hilang atau sudah diselesaikan pada batch refactor sebelumnya.
* **Bug Nyata (2 Grup):** Masalah kritikal yang memerlukan keputusan/konfirmasi *intent* terlebih dahulu sebelum diubah.
* **Perlu Review Manual (3 Grup):** Jangan dieksekusi secara mekanis/otomatis karena berpotensi memengaruhi *behavior* aplikasi (*startup timing*, *exit behavior*, mutasi).
* **Aman Eksitasi Mekanis (~11 Grup):** Murni *cleanup* kosmetik dan struktural yang aman dijalankan massal (Estimasi: **80–120+ titik**).

---

## 2. Tabel Detail Status Per Grup

| Grup | Isi Issue | Status Nyata & Lokasi |
| :---: | :--- | :--- |
| **14** | `imageMime` redundant (pdf) | ✅ **Sudah Selesai**<br>Hilang otomatis saat refactor *cognitive complexity*. |
| **7** | *Useless assignment* | ⚠️ **Sebagian Sudah Selesai**<br>Variabel `decoded` di `refreshToken` sudah hilang. Tersisa kecil: `yPos` / `QR` di `AuditTrailGenerator`. |
| **13** | *Conditional returns same value* | 🔴 **Bug Nyata**<br>`SupabaseFileStorage.js:63` memiliki cabang identik (`'application/pdf' : 'application/pdf'`). |
| **15** | *Constructor error* | 🔴 **Bug Nyata**<br>`PrismaUserRepository.js:17` menggunakan `throw new CommonError.InternalServerError(...)` padahal itu merupakan sebuah *factory*. |
| **8** | `redisClient` *top-level await* | 🛑 **Jangan Mekanis**<br>Risiko memengaruhi *timing startup* aplikasi. |
| **18** | `signingJobRunner` *top-level await* | 🛑 **Jangan Mekanis**<br>Risiko memengaruhi *exit behavior* pada runner. |
| **16** | `sort` mutasi (`dashboardService`) | ⚠️ **Review Manual**<br>Terdeteksi di 2 lokasi, perlu dipastikan tidak merusak urutan data asli. |
| **1, 9** | `node:*` *imports* | ⬜ **Belum Selesai**<br>Jumlahnya banyak dan terkonfirmasi masih ada, kecuali entri `PackageUseCases` yang sudah menggunakan `node:crypto`. |
| **3, 11** | `Number.parseInt` / `parseFloat` | ⬜ **Belum Selesai**<br>Terkonfirmasi banyak di: `socketHandler`, `validationUtils`, `fileUtils`, `historyService`, `uploadMiddleware`, *controllers*, dan *Prisma repos*. |
| **2** | *Array* $
ightarrow$ *Set* | ⬜ **Belum Selesai**<br>Murni *cleanup* aman. |
| **4, 10** | *Optional chaining* | ⬜ **Belum Selesai**<br>Murni *cleanup* aman. |
| **5, 12** | *Nested ternary* | ⬜ **Belum Selesai**<br>Murni *cleanup* aman. |
| **6** | `else { if }` $
ightarrow$ `else if` | ⬜ **Belum Selesai**<br>Murni *cleanup* aman. |
| **17** | Hapus *commented code* | ⬜ **Belum Selesai**<br>Murni *cleanup* aman. |

---

## 3. Analisis Volume & Dampak

* **Mayoritas Volume:** Didominasi oleh perbaikan mekanis seperti `parseFloat` di dua repository Prisma dan penyesuaian `node:*` *imports*. Volume terbesar berada pada area ini (**80-120+ titik**).
* **Keterbatasan Lint Lokal:** Angka per-occurrence yang persis belum bisa ditampilkan tanpa menjalankan ulang SonarQube, karena *linter* lokal tidak mengaktifkan aturan-aturan spesifik ini.

---

## 4. Rekomendasi Langkah Selanjutnya

Silakan pilih salah satu opsi tindakan berikut:
1. **Opsi 1 (Langsung Eksekusi):** Kerjakan semua grup yang aman terlebih dahulu (*imports, parsing, chaining, ternary, else-if, dead comments*), lalu buat perubahan terpisah khusus untuk 2 bug nyata (Grup 13 & 15) agar Anda bisa konfirmasi *intent*-nya.
2. **Opsi 2 (Sonar Scan Dahulu):** Jalankan SonarQube terlebih dahulu untuk mendapatkan data angka pasti per-titik sebelum mulai mengubah kode.