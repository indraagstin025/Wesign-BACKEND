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
import { PrismaGroupRepository } from "./repository/prisma/PrismaGroupRepository.js";
import { PrismaGroupMemberRepository } from "./repository/prisma/PrismaGroupMemberRepository.js";
import { PrismaGroupInvitationRepository } from "./repository/prisma/PrismaGroupInvitationRepository.js";
import { PrismaGroupDocumentSignerRepository } from "./repository/prisma/PrismaGroupDocumentSignerRepository.js";
import { PrismaGroupDocumentWorkflowRepository } from "./repository/prisma/PrismaGroupDocumentWorkflowRepository.js";
import { PrismaPackageRepository } from "./repository/prisma/PrismaPackageRepository.js";
import { PrismaHistoryRepository } from "./repository/prisma/PrismaHistoryRepository.js";
import { PrismaAuditLogRepository } from "./repository/prisma/PrismaAuditLogRepository.js";
import { PrismaGroupSignatureRepository } from "./repository/prisma/PrismaGroupSignatureRepository.js";
import { PrismaSigningJobRepository } from "./repository/prisma/PrismaSigningJobRepository.js";

// Storage
import BackblazeFileStorage from "./repository/backblaze/BackblazeFileStorage.js";
import SupabaseAvatarStorage from "./repository/supabase/SupabaseAvatarStorage.js";

// Infrastructure
import { EmailService } from "./infrastructure/email/EmailService.js";
import AuditService from "./infrastructure/audit/AuditService.js";
import WhatsAppNotificationService from "./infrastructure/notifications/WhatsAppNotificationService.js";
import { PDFService } from "./infrastructure/pdf/PdfService.js";
import { AuditTrailUploader } from "./infrastructure/pdf/AuditTrailUploader.js";
import { GoogleOAuthService } from "./infrastructure/auth/GoogleOAuthService.js";

// Use Cases (Application Layer)
import { AuthUseCases } from "./application/auth/AuthUseCases.js";
import { UserUseCases } from "./application/users/UserUseCases.js";
import { AdminUseCases } from "./application/admin/AdminUseCases.js";
import { DocumentUseCases } from "./application/documents/DocumentUseCases.js";
import { DocumentSignatureUseCases } from "./application/documents/DocumentSignatureUseCases.js";
import { GroupDocumentUseCases } from "./application/group-documents/GroupDocumentUseCases.js";
import { GroupDocumentSignatureUseCases } from "./application/group-documents/GroupDocumentSignatureUseCases.js";
import { GroupUseCases } from "./application/group-management/GroupUseCases.js";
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
import { createGroupController } from "./controllers/groupController.js";
import { createPackageController } from "./controllers/packageController.js";
import { createDashboardController } from "./controllers/dashboardController.js";
import { createHistoryController } from "./controllers/historyController.js";
import { createGroupDocumentController } from "./controllers/groupDocumentController.js";
import { createGroupSignatureController } from "./controllers/groupSignatureController.js";
import { createSigningJobController } from "./controllers/signingJobController.js";

/**
 * Membuat container dependency injection.
 * 
 * @param {import('@prisma/client').PrismaClient} prisma - Prisma Client instance
 * @param {import('socket.io').Server} [io] - Socket.io Server instance
 * @returns {object} Container yang berisi controllers, useCases, dan services
 */
export const createContainer = (prisma, io = null) => {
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
  const groupRepository = new PrismaGroupRepository(prisma);
  const groupMemberRepository = new PrismaGroupMemberRepository(prisma);
  const groupInvitationRepository = new PrismaGroupInvitationRepository(prisma);
  const groupDocumentSignerRepository = new PrismaGroupDocumentSignerRepository(prisma);
  const groupDocumentWorkflowRepository = new PrismaGroupDocumentWorkflowRepository(prisma);
  const packageRepository = new PrismaPackageRepository(prisma);
  const dashboardRepository = new PrismaDashboardRepository(prisma);
  const historyRepository = new PrismaHistoryRepository(prisma);
  const groupSignatureRepository = new PrismaGroupSignatureRepository(prisma);
  const signingJobRepository = new PrismaSigningJobRepository(prisma);

  // 3. Technical Infrastructure Services
  const notificationService = new WhatsAppNotificationService(userRepository);
  const pdfService = new PDFService(versionRepository, signatureRepository, fileStorage);

  // 4. Use Cases (Application Layer)
  const signingJobUseCases = new SigningJobUseCases({
    signingJobRepository,
    groupMemberRepository,
  });

  const authUseCases = new AuthUseCases(authRepository, googleOAuthService);
  const userUseCases = new UserUseCases(userRepository, avatarStorage, auditService);
  const adminUseCases = new AdminUseCases(adminRepository, auditService, fileStorage, avatarStorage);
  const dashboardUseCases = new DashboardUseCases(dashboardRepository, groupDocumentSignerRepository);
  const historyUseCases = new HistoryUseCases(historyRepository);
  const signatureAssetUseCases = new SignatureAssetUseCases(signatureAssetRepository, fileStorage);

  const verificationUseCases = new VerificationUseCases({
    PERSONAL: signatureRepository,
    GROUP: groupSignatureRepository,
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

  const groupSignatureUseCases = new GroupDocumentSignatureUseCases({
    groupSignatureRepository,
    groupDocumentSignerRepository,
    documentRepository,
    versionRepository,
    groupMemberRepository,
    auditService,
    io,
    notificationService,
  });

  const documentUseCases = new DocumentUseCases({
    documentRepository,
    versionRepository,
    signatureRepository,
    fileStorage,
    userService: userUseCases,
    groupMemberRepository,
    auditService,
    io,
  });

  const groupDocumentUseCases = new GroupDocumentUseCases({
    documentRepository,
    versionRepository,
    groupMemberRepository,
    groupDocumentSignerRepository,
    groupSignatureRepository,
    fileStorage,
    userService: userUseCases,
    pdfService,
    notificationService,
    io,
    signingJobService: signingJobUseCases,
    groupDocumentWorkflowRepository,
  });

  const groupUseCases = new GroupUseCases(
    groupRepository,
    groupMemberRepository,
    groupInvitationRepository,
    io,
    userUseCases,
    groupDocumentSignerRepository,
  );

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
  const groupDocumentController = createGroupDocumentController(groupDocumentUseCases, io);
  const groupSignatureController = createGroupSignatureController(groupSignatureUseCases, groupDocumentUseCases, io);
  const signatureController = createSignatureController(signatureUseCases, verificationUseCases);
  const signatureAssetController = createSignatureAssetController(signatureAssetUseCases);
  const groupController = createGroupController(groupUseCases);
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
      groupDocumentController,
      groupSignatureController,
      signatureController,
      signatureAssetController,
      groupController,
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
      groupDocumentUseCases,
      groupSignatureUseCases,
      groupUseCases,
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
      notificationService,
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
      groupRepository,
      groupMemberRepository,
      groupInvitationRepository,
      groupDocumentSignerRepository,
      groupDocumentWorkflowRepository,
      packageRepository,
      dashboardRepository,
      historyRepository,
      auditRepository,
      groupSignatureRepository,
      signingJobRepository,
    },
  };
};

export default createContainer;
