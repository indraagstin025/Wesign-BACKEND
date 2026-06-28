# 🏗️ Panduan Arsitektur SOLID - Backend DigiSign

Dokumen ini berisi panduan transisi arsitektur proyek `Backend-DigiSign` dari pola MVC tradisional (*Fat Services*) menuju *Clean Architecture* dengan penerapan prinsip **SOLID** secara penuh.

---

## 🌟 Mengapa Transisi Ini Diperlukan?
1. **Single Responsibility Principle (SRP):** *Service* yang ada saat ini (seperti `groupService.js` atau `userService.js`) terlalu besar dan menangani terlalu banyak hal. Kita akan memecahnya menjadi *Use Case* / *Command* / *Query* tunggal.
2. **Dependency Inversion Principle (DIP):** Logika inti bisnis (*Use Cases*) tidak boleh bergantung langsung pada ORM (seperti Prisma) atau *third-party service* (seperti Supabase). Semuanya harus disuntikkan melalui *Dependency Injection* (DI) via *Repository Interfaces*.
3. **Open/Closed Principle (OCP):** Memudahkan penambahan fitur baru tanpa menyentuh dan berisiko merusak logika bisnis yang sudah stabil.

---

## 📂 Gambaran Struktur Folder Lengkap (Sesuai SOLID)

Berikut adalah struktur folder ideal `src/` setelah penerapan SOLID penuh. Kita menggunakan pendekatan segregasi perintah dan kueri (CQRS ringan) di dalam folder `application`.

```text
src/
├── domain/                         # Entitas Inti & Aturan Bisnis Murni (Tidak ada framework/database disini)
│   ├── entities/
│   │   ├── Document.js
│   │   ├── User.js
│   │   └── Signature.js
│   ├── policies/
│   │   ├── DocumentAccessGuard.js
│   │   └── GroupDocumentPolicy.js
│   └── validators/
│       └── SignatureValidator.js
│
├── application/                    # Alur Kasus Penggunaan (Use Cases)
│   ├── documents/
│   │   ├── commands/               # Operasi WRITE (Create, Update, Delete)
│   │   │   ├── UploadDocument.js
│   │   │   ├── SignDocument.js
│   │   │   └── TrashDocument.js
│   │   └── queries/                # Operasi READ (Get, List)
│   │       ├── GetDocumentDetails.js
│   │       └── ListUserDocuments.js
│   ├── packages/
│   │   ├── commands/
│   │   │   ├── CreatePackage.js
│   │   │   ├── EmptyTrashPackage.js
│   │   │   └── RestorePackage.js
│   │   └── queries/
│   │       └── GetPackageSummary.js
│   ├── groups/
│   │   ├── commands/
│   │   │   ├── CreateGroup.js
│   │   │   ├── AddGroupMember.js
│   │   │   └── RemoveGroupMember.js
│   │   └── queries/
│   │       ├── ListGroupMembers.js
│   │       └── GetGroupDocuments.js
│   └── users/
│       ├── commands/
│       │   ├── RegisterUser.js
│       │   ├── ChangePassword.js
│       │   └── UpdateProfile.js
│       └── queries/
│           └── GetUserProfile.js
│
├── repository/                     # Implementasi Akses Data (Database / BaaS)
│   ├── interfaces/                 # Kontrak yang dipatuhi oleh Repository (Mendukung Liskov & Dependency Inversion)
│   │   ├── IDocumentRepository.js
│   │   ├── IPackageRepository.js
│   │   └── IUserRepository.js
│   ├── prisma/                     # Implementasi spesifik menggunakan Prisma (PostgreSQL)
│   │   ├── PrismaDocumentRepository.js
│   │   ├── PrismaPackageRepository.js
│   │   └── PrismaUserRepository.js
│   └── supabase/                   # Implementasi spesifik menggunakan Supabase (Storage/Auth)
│       └── SupabaseStorageRepository.js
│
├── infrastructure/                 # Layanan Eksternal (Email, Cron, Worker, Third-party)
│   ├── email/
│   │   └── SmtpEmailService.js
│   ├── pdf/
│   │   └── PdfSignerService.js
│   └── message-queue/
│       └── RabbitMQPublisher.js
│
├── controllers/                    # Entry Point HTTP. Sangat Tipis! Hanya parsing request & panggil Use Case
│   ├── DocumentController.js
│   ├── PackageController.js
│   ├── GroupController.js
│   └── AuthController.js
│
├── routes/                         # Definisi Endpoint API & Middleware
│   ├── documentRoutes.js
│   ├── packageRoutes.js
│   ├── groupRoutes.js
│   └── authRoutes.js
│
├── middleware/                     # Express Middleware (Auth, Error Handler, Validator)
│   ├── authMiddleware.js
│   ├── errorHandler.js
│   └── rateLimiter.js
│
└── app.js                          # Konfigurasi Express & Dependency Injection Setup
```

---

## 🛠️ Bagaimana Pola Aliran Datanya? (Data Flow)

Perhatikan bagaimana setiap lapisan berinteraksi. **Aturan Utama:** Panah ketergantungan hanya boleh mengarah ke dalam (ke arah *Domain* & *Application*).

1. **Client** memanggil endpoint API (misal: `POST /api/packages`).
2. **`packageRoutes.js`** menerima request dan meneruskannya ke **`PackageController.js`**.
3. **`PackageController.js`** mengekstrak isi `req.body`, lalu memanggil *Use Case* yang relevan (misal: `CreatePackage.js`).
4. **`CreatePackage.js`** (di dalam folder `application`) menerima data, mengeksekusi logika bisnis (memanggil `PackagePolicy.js` di `domain` jika perlu), lalu menyimpan data dengan memanggil metode dari **`IPackageRepository`**.
5. Karena kita sudah mengatur *Dependency Injection*, yang merespons panggilan repository tersebut di *runtime* adalah **`PrismaPackageRepository.js`**.
6. Data berhasil disimpan, respons dikembalikan secara berjenjang ke Controller lalu ke Client.

---

## 💡 Contoh Implementasi Kode (SRP & DIP)

### 1. File Use Case: `application/packages/commands/CreatePackage.js`
Perhatikan bagaimana file ini hanya melakukan SATU hal, dan tidak melakukan *import* Prisma secara langsung (Dependency Inversion).

```javascript
class CreatePackage {
  /**
   * @param {Object} dependencies
   * @param {IPackageRepository} dependencies.packageRepository
   */
  constructor({ packageRepository }) {
    this.packageRepository = packageRepository;
  }

  async execute(packageData, userId) {
    // 1. Validasi bisnis tambahan
    if (!packageData.title) {
      throw new Error("Judul paket tidak boleh kosong.");
    }

    // 2. Simpan via interface repository (Use case tidak tahu ini Prisma atau MySQL)
    const newPackage = await this.packageRepository.create({
      ...packageData,
      ownerId: userId,
      status: 'DRAFT'
    });

    return newPackage;
  }
}

module.exports = CreatePackage;
```

### 2. File Controller: `controllers/PackageController.js`
Controller menjadi sangat tipis. Tidak ada logika bisnis di sini.

```javascript
const CreatePackage = require('../application/packages/commands/CreatePackage');
// Anggap kita punya Dependency Injection container, atau instansiasi manual di rute/app.js
const prismaPackageRepo = require('../repository/prisma/PrismaPackageRepository'); 

class PackageController {
  static async createPackage(req, res, next) {
    try {
      // Setup Dependency Injection secara manual (Atau bisa pakai library seperti Awilix)
      const createPackageUseCase = new CreatePackage({ 
        packageRepository: prismaPackageRepo 
      });

      // Panggil Use Case
      const result = await createPackageUseCase.execute(req.body, req.user.id);
      
      return res.status(201).json({
        success: true,
        data: result
      });
    } catch (error) {
      next(error); // Teruskan ke errorHandler middleware
    }
  }
}

module.exports = PackageController;
```
