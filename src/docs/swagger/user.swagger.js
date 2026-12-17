/**
 * @swagger
 * tags:
 *   - name: User
 *     description: Endpoint untuk manajemen profil, foto, kuota, tour, dan laporan user
 *
 * /api/users/me:
 *   get:
 *     tags:
 *       - User
 *     summary: Ambil profil user saat ini
 *     description: Mendapatkan data profil user yang sedang login beserta avatar yang sudah diformat.
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200:
 *         description: Profil user berhasil diambil
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 data:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: string
 *                       format: uuid
 *                     email:
 *                       type: string
 *                       format: email
 *                     name:
 *                       type: string
 *                       example: "John Doe"
 *                     phoneNumber:
 *                       type: string
 *                       nullable: true
 *                     title:
 *                       type: string
 *                       nullable: true
 *                     company:
 *                       type: string
 *                       nullable: true
 *                     address:
 *                       type: string
 *                       nullable: true
 *                     profilePictureUrl:
 *                       type: string
 *                       nullable: true
 *                       description: URL avatar yang sudah diformat
 *                     userStatus:
 *                       type: string
 *                       example: "ACTIVE"
 *                     tourProgress:
 *                       type: object
 *                       additionalProperties:
 *                         type: boolean
 *                     createdAt:
 *                       type: string
 *                       format: date-time
 *                     updatedAt:
 *                       type: string
 *                       format: date-time
 *       401:
 *         description: User tidak authenticated
 *       500:
 *         description: Server error
 *
 *   put:
 *     tags:
 *       - User
 *     summary: Perbarui profil user
 *     description: |
 *       Update field teks profil (name, phoneNumber, title, company, address)
 *       dan/atau foto profil. Tiga skenario didukung: upload foto baru,
 *       memakai foto lama dari history, atau update teks saja.
 *
 *       Field di luar allowlist ditolak. Field sensitif seperti email,
 *       password, userStatus, isSuperAdmin, dan isVerified tidak dapat
 *       diubah melalui endpoint ini.
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *                 maxLength: 100
 *                 description: Nama lengkap (optional)
 *               phoneNumber:
 *                 type: string
 *                 example: "+6281234567890"
 *                 description: Nomor telepon Indonesia (optional)
 *               title:
 *                 type: string
 *                 maxLength: 100
 *                 description: Jabatan (optional)
 *               company:
 *                 type: string
 *                 maxLength: 150
 *                 description: Perusahaan (optional)
 *               address:
 *                 type: string
 *                 maxLength: 500
 *                 description: Alamat (optional)
 *               profilePicture:
 *                 type: string
 *                 format: binary
 *                 description: |
 *                   File gambar profil baru. Format JPG, PNG, atau WEBP,
 *                   maksimal 2 MB. File selalu di-re-encode ke WEBP 512 piksel
 *                   dan metadata EXIF/GPS dibuang.
 *               profilePictureId:
 *                 type: string
 *                 format: uuid
 *                 description: ID foto lama dari history (mutually exclusive dengan profilePicture)
 *     responses:
 *       200:
 *         description: Profil user berhasil diperbarui
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "Profil berhasil diperbarui"
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                       description: Data user terbaru
 *                     profilePictures:
 *                       type: array
 *                       description: Halaman pertama history foto profil
 *                       items:
 *                         type: object
 *                         properties:
 *                           id:
 *                             type: string
 *                             format: uuid
 *                           url:
 *                             type: string
 *                           isActive:
 *                             type: boolean
 *                           createdAt:
 *                             type: string
 *                             format: date-time
 *       400:
 *         description: Validasi gagal, file terlalu besar, atau field tidak diizinkan
 *       401:
 *         description: User tidak authenticated
 *       409:
 *         description: Foto duplikat atau kuota history foto penuh
 *       429:
 *         description: Batas upload avatar tercapai (5 upload/jam)
 *       500:
 *         description: Server error
 *
 * /api/users/me/pictures:
 *   get:
 *     tags:
 *       - User
 *     summary: Ambil history foto profil
 *     description: |
 *       Mendapatkan history foto profil dengan pagination. Response tetap
 *       berupa array agar kompatibel dengan frontend; jumlah item per halaman
 *       dibatasi maksimal 50.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - name: page
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: limit
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *     responses:
 *       200:
 *         description: History foto berhasil diambil
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "Daftar foto profil berhasil diambil"
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         format: uuid
 *                       url:
 *                         type: string
 *                       isActive:
 *                         type: boolean
 *                       createdAt:
 *                         type: string
 *                         format: date-time
 *       401:
 *         description: User tidak authenticated
 *       500:
 *         description: Server error
 *
 * /api/users/me/pictures/{pictureId}:
 *   delete:
 *     tags:
 *       - User
 *     summary: Hapus foto profil dari history
 *     description: Menghapus foto non-aktif dari history. Foto yang sedang aktif tidak dapat dihapus.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - name: pictureId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: ID foto profil di history
 *     responses:
 *       200:
 *         description: Foto berhasil dihapus dari history
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "Foto profil berhasil dihapus dari history"
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                     profilePictures:
 *                       type: array
 *       400:
 *         description: ID foto tidak valid atau foto sedang aktif
 *       401:
 *         description: User tidak authenticated
 *       404:
 *         description: Foto tidak ditemukan
 *       500:
 *         description: Server error
 *
 * /api/users/me/quota:
 *   get:
 *     tags:
 *       - User
 *     summary: Ambil informasi quota/limit user
 *     description: |
 *       Mendapatkan batas dan pemakaian fitur user. Dokumen package tidak
 *       dihitung sebagai dokumen personal. Cache kuota diinvalidasi segera
 *       setelah upload, hapus, restore, atau perubahan grup.
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200:
 *         description: Informasi quota berhasil diambil
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 data:
 *                   type: object
 *                   properties:
 *                     userStatus:
 *                       type: string
 *                       example: "ACTIVE"
 *                     limits:
 *                       type: object
 *                       properties:
 *                         maxFileSize:
 *                           type: integer
 *                         maxFileSizeLabel:
 *                           type: string
 *                         maxPersonalFileSize:
 *                           type: integer
 *                         maxPersonalFileSizeLabel:
 *                           type: string
 *                         maxGroupFileSize:
 *                           type: integer
 *                         maxGroupFileSizeLabel:
 *                           type: string
 *                         maxPackageFileSize:
 *                           type: integer
 *                         maxPackageFileSizeLabel:
 *                           type: string
 *                         maxVersionsPerDocument:
 *                           type: integer
 *                         maxOwnedGroups:
 *                           type: integer
 *                         maxMembersPerGroup:
 *                           type: integer
 *                         maxDocsPerGroup:
 *                           type: integer
 *                         maxDocsPerPackage:
 *                           type: integer
 *                         maxPersonalDocs:
 *                           type: integer
 *                     usage:
 *                       type: object
 *                       properties:
 *                         ownedGroups:
 *                           type: integer
 *                         totalPersonalDocuments:
 *                           type: integer
 *                           description: Dokumen personal aktif; PackageItem dikecualikan
 *                     quotaPercentages:
 *                       type: object
 *                       properties:
 *                         ownedGroups:
 *                           type: integer
 *                         personalDocuments:
 *                           type: integer
 *       401:
 *         description: User tidak authenticated
 *       500:
 *         description: Server error
 *
 * /api/users/me/tour-progress:
 *   patch:
 *     tags:
 *       - User
 *     summary: Perbarui status panduan/tour user
 *     description: |
 *       Menyimpan satu key tour selesai. Key digabung secara atomik dengan
 *       progress yang sudah ada. Maksimal 30 key per user; key yang sudah
 *       ada dapat diperbarui tanpa menambah kuota.
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - tourKey
 *             properties:
 *               tourKey:
 *                 type: string
 *                 pattern: "^[a-z0-9_]{1,64}$"
 *                 example: "document_creation_tour"
 *                 description: Identifier unik tour (huruf kecil, angka, garis bawah; maksimal 64 karakter)
 *     responses:
 *       200:
 *         description: Status panduan berhasil diperbarui
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "Tour 'document_creation_tour' berhasil disimpan."
 *                 data:
 *                   type: object
 *                   additionalProperties:
 *                     type: boolean
 *       400:
 *         description: Validasi gagal (tourKey tidak valid atau field tidak diizinkan)
 *       401:
 *         description: User tidak authenticated
 *       409:
 *         description: Batas 30 key tour progress tercapai
 *       429:
 *         description: Terlalu banyak pembaruan tour (30/menit)
 *       500:
 *         description: Server error
 *
 * /api/users/reports:
 *   post:
 *     tags:
 *       - User
 *     summary: Kirim laporan user
 *     description: Membuat laporan/feedback baru. Dibatasi 5 laporan per jam dan 20 per hari.
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - title
 *               - description
 *             properties:
 *               title:
 *                 type: string
 *                 minLength: 1
 *                 maxLength: 200
 *               description:
 *                 type: string
 *                 minLength: 1
 *                 maxLength: 5000
 *     responses:
 *       201:
 *         description: Laporan berhasil dibuat
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 data:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: string
 *                       format: uuid
 *                     title:
 *                       type: string
 *                     description:
 *                       type: string
 *                     status:
 *                       type: string
 *                       example: "PENDING"
 *       400:
 *         description: Validasi gagal atau field tidak diizinkan
 *       401:
 *         description: User tidak authenticated
 *       429:
 *         description: Batas pengiriman laporan tercapai
 *       500:
 *         description: Server error
 */

export default {};
