/**
 * @file container.js
 * @description Composition Root untuk Backend-DigiSign.
 * Merangkai seluruh dependensi (Repositories -> Infrastructure -> UseCases -> Controllers)
 * di satu tempat terpusat sesuai prinsip Clean Architecture.
 */

// Repositories
import PrismaAuthRepository from "./repository/prisma/PrismaAuthRepository.js";
import { PrismaAdminRepository } from "./repository/prisma/PrismaAdminRepository.js";
import PrismaUserRepository from "./repository/prisma/PrismaUserRepository.js";
import { PrismaDocumentRepository } from "./repository/prisma/PrismaDocumentRepository.js";
import { PrismaVersionRepository } from "./repository/prisma/PrismaVersionRepository.js";
import { PrismaSignatureRepository } from "./repository/prisma/PrismaSignatureRepository.js";
import { PrismaSignatureAssetRepository } from "./repository/prisma/PrismaSignatureAssetRepository.js";
import { PrismaDashboardRepository } from "./repository/prisma/PrismaDashboardRepository.js";
import { PrismaPackageRepository } from "./repository/prisma/PrismaPackageRepository.js";
import { PrismaHistoryRepository } from "./repository/prisma/PrismaHistoryRepository.js";
import { PrismaAuditLogRepository } from "./repository/prisma/PrismaAuditLogRepository.js";
import { PrismaSigningJobRepository } from "./repository/prisma/PrismaSigningJobRepository.js";

// Storage
import BackblazeFileStorage from "./repository/backblaze/BackblazeFileStorage.js";
import SupabaseAvatarStorage from "./repository/supabase/SupabaseAvatarStorage.js";

// Infrastructure
import { EmailService } from "./infrastructure/email/EmailService.js";
import AuditService from "./infrastructure/audit/AuditService.js";
import { PDFService } from "./infrastructure/pdf/PdfService.js";
import { AuditTrailUploader } from "./infrastructure/pdf/AuditTrailUploader.js";
import { GoogleOAuthService } from "./infrastructure/auth/GoogleOAuthService.js";

// Use Cases (Application Layer)
import { AuthUseCases } from "./application/auth/AuthUseCases.js";
import { UserUseCases } from "./application/users/UserUseCases.js";
import { AdminUseCases } from "./application/admin/AdminUseCases.js";
import { DocumentUseCases } from "./application/documents/DocumentUseCases.js";
import { DocumentSignatureUseCases } from "./application/documents/DocumentSignatureUseCases.js";
import { PackageUseCases } from "./application/packages/PackageUseCases.js";
import { SignatureAssetUseCases } from "./application/signature-assets/SignatureAssetUseCases.js";
import { DashboardUseCases } from "./application/dashboard/DashboardUseCases.js";
import { HistoryUseCases } from "./application/history/HistoryUseCases.js";
import { SigningJobUseCases } from "./application/signing-jobs/SigningJobUseCases.js";
import { VerificationUseCases } from "./application/verification/VerificationUseCases.js";

// Controllers
import { createAuthController } from "./controllers/authController.js";
import { createUserController } from "./controllers/userController.js";
import { createAdminController } from "./controllers/adminController.js";
import { createDocumentController } from "./controllers/documentController.js";
import { createSignatureController } from "./controllers/signatureController.js";
import { createSignatureAssetController } from "./controllers/signatureAssetController.js";
import { createPackageController } from "./controllers/packageController.js";
import { createDashboardController } from "./controllers/dashboardController.js";
import { createHistoryController } from "./controllers/historyController.js";
import { createSigningJobController } from "./controllers/signingJobController.js";

/**
 * Membuat container dependency injection.
 * 
 * @param {import('@prisma/client').PrismaClient} prisma - Prisma Client instance
 * @returns {object} Container yang berisi controllers, useCases, dan services
 */
export const createContainer = (prisma) => {
  // 1. External & Infrastructure Services
  const emailService = new EmailService();
  const fileStorage = new BackblazeFileStorage();
  const avatarStorage = new SupabaseAvatarStorage();
  const googleOAuthService = new GoogleOAuthService();

  // 2. Repositories
  const auditRepository = new PrismaAuditLogRepository(prisma);
  const auditService = new AuditService(auditRepository);
  const authRepository = new PrismaAuthRepository(prisma, { emailService, auditService });
  const adminRepository = new PrismaAdminRepository(prisma);
  const userRepository = new PrismaUserRepository(prisma);
  const documentRepository = new PrismaDocumentRepository(prisma);
  const versionRepository = new PrismaVersionRepository(prisma);
  const signatureRepository = new PrismaSignatureRepository(prisma);
  const signatureAssetRepository = new PrismaSignatureAssetRepository(prisma);
  const packageRepository = new PrismaPackageRepository(prisma);
  const dashboardRepository = new PrismaDashboardRepository(prisma);
  const historyRepository = new PrismaHistoryRepository(prisma);
  const signingJobRepository = new PrismaSigningJobRepository(prisma);

  // 3. Technical Infrastructure Services
  const pdfService = new PDFService(versionRepository, signatureRepository, fileStorage);

  // 4. Use Cases (Application Layer)
  const signingJobUseCases = new SigningJobUseCases({
    signingJobRepository,
  });

  const authUseCases = new AuthUseCases(authRepository, googleOAuthService);
  const userUseCases = new UserUseCases(userRepository, avatarStorage, auditService);
  const adminUseCases = new AdminUseCases(adminRepository, auditService, fileStorage, avatarStorage);
  const dashboardUseCases = new DashboardUseCases(dashboardRepository);
  const historyUseCases = new HistoryUseCases(historyRepository);
  const signatureAssetUseCases = new SignatureAssetUseCases(signatureAssetRepository, fileStorage);

  const verificationUseCases = new VerificationUseCases({
    PERSONAL: signatureRepository,
    PACKAGE: packageRepository,
  });

  const auditTrailUploader = new AuditTrailUploader(fileStorage);

  const signatureUseCases = new DocumentSignatureUseCases({
    signatureRepository,
    documentRepository,
    versionRepository,
    pdfService,
    auditService,
    userService: userUseCases,
    fileStorage,
    signingJobService: signingJobUseCases,
    auditTrailUploader,
  });

  const documentUseCases = new DocumentUseCases({
    documentRepository,
    versionRepository,
    signatureRepository,
    fileStorage,
    userService: userUseCases,
    auditService,
  });

  const packageUseCases = new PackageUseCases({
    packageRepository,
    documentRepository,
    versionRepository,
    pdfService,
    auditService,
    userService: userUseCases,
    fileStorage,
    signingJobService: signingJobUseCases,
  });

  // 5. Controllers
  const authController = createAuthController(authUseCases, auditService);
  const userController = createUserController(userUseCases);
  const adminController = createAdminController(adminUseCases);
  const documentController = createDocumentController(documentUseCases);
  const signatureController = createSignatureController(signatureUseCases, verificationUseCases);
  const signatureAssetController = createSignatureAssetController(signatureAssetUseCases);
  const packageController = createPackageController(packageUseCases);
  const dashboardController = createDashboardController(dashboardUseCases);
  const historyController = createHistoryController(historyUseCases);
  const signingJobController = createSigningJobController(signingJobUseCases);

  return {
    controllers: {
      authController,
      userController,
      adminController,
      documentController,
      signatureController,
      signatureAssetController,
      packageController,
      dashboardController,
      historyController,
      signingJobController,
    },
    useCases: {
      authUseCases,
      userUseCases,
      adminUseCases,
      documentUseCases,
      signatureUseCases,
      packageUseCases,
      signatureAssetUseCases,
      dashboardUseCases,
      historyUseCases,
      signingJobUseCases,
      verificationUseCases,
    },
    services: {
      fileStorage,
      avatarStorage,
      emailService,
      googleOAuthService,
      auditService,
      pdfService,
    },
    repositories: {
      authRepository,
      adminRepository,
      userRepository,
      documentRepository,
      versionRepository,
      signatureRepository,
      signatureAssetRepository,
      packageRepository,
      dashboardRepository,
      historyRepository,
      auditRepository,
      signingJobRepository,
    },
  };
};

export default createContainer;
