/**
 * @file app.js
 * @description Entry point server Express. Menginisialisasi konfigurasi, dependency injection,
 * middleware, controller, routing, dan menjalankan server utama.
 */

import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import "dotenv/config";
import cors from "cors";
import morgan from "morgan";
// cookieParser removed — Auth sekarang sepenuhnya via Bearer token (localStorage)
import { getPrisma, setPrisma } from "./config/prismaClient.js";
import swaggerUi from "swagger-ui-express";
import swaggerJsdoc from "swagger-jsdoc";
import { initSocket } from "./socket/socketHandler.js";
import { trafficLogger, flushTrafficLoggerOnShutdown } from "./middleware/trafficLogger.js";
import { initCache, closeCache } from "./lib/cache.js";
import logger from "./utils/logger.js";
import requestIdMiddleware from "./middleware/requestIdMiddleware.js";

// [Redis Phase 3] Pre-init cache SEBELUM rate-limiter modules di-import
//   (rate-limit-redis butuh client siap saat instantiation). Top-level await
//   tersedia di ES module Node 18+. Bila REDIS_URL tidak set / koneksi gagal,
//   `initCache()` return null, rate limiter fallback ke in-memory store.
//   Tidak block startup bila Redis sempat down — `initCache` punya try/catch.
await initCache();
import SupabaseAvatarStorage from "./repository/supabase/SupabaseAvatarStorage.js";
import { applySoftDeleteExtension } from "./infrastructure/prisma/softDeleteMiddleware.js";
import errorHandler from "./middleware/errorHandler.js";
import AuthError from "./errors/AuthError.js";
import CommonError from "./errors/CommonError.js";
import swaggerConfig from "./config/swaggerConfig.js";

import { PrismaAdminRepository } from "./repository/prisma/PrismaAdminRepository.js";
import PrismaUserRepository from "./repository/prisma/PrismaUserRepository.js";
import { PrismaDocumentRepository } from "./repository/prisma/PrismaDocumentRepository.js";
import { PrismaVersionRepository } from "./repository/prisma/PrismaVersionRepository.js";
import { PrismaSignatureRepository } from "./repository/prisma/PrismaSignatureRepository.js";
import { PrismaSignatureAssetRepository } from "./repository/prisma/PrismaSignatureAssetRepository.js";
import { PrismaDashboardRepository } from "./repository/prisma/PrismaDashboardRepository.js";
import PrismaAuthRepository from "./repository/prisma/PrismaAuthRepository.js";
// [MIGRASI] Storage untuk DOKUMEN sekarang pakai Backblaze B2 (S3-compatible).
// Avatar/foto profil TETAP pakai Supabase via FileStorage di atas.
import BackblazeFileStorage from "./repository/backblaze/BackblazeFileStorage.js";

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

import { AuthService } from "./services/authService.js";
import { UserService } from "./services/userService.js";
import { DocumentUseCases } from "./application/documents/DocumentUseCases.js";
import { SignatureService } from "./services/signatureService.js";
import { SignatureAssetService } from "./services/signatureAssetService.js";
import { PDFService } from "./services/pdfService.js";
import { AdminService } from "./services/adminService.js";
import { GroupService } from "./services/groupService.js";
import { PackageUseCases } from "./application/packages/PackageUseCases.js";
import { DashboardService } from "./services/dashboardService.js";
import { HistoryService } from "./services/historyService.js";
import { AuditService } from "./services/auditService.js";
import { GroupSignatureService } from "./services/groupSignatureService.js";
import { GroupDocumentUseCases } from "./application/group-documents/GroupDocumentUseCases.js";
import { NotificationService } from "./services/notificationService.js";
import { SigningJobService } from "./services/signingJobService.js";

import { VerificationService } from "./services/verificationService.js";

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


import createAuthRoutes from "./routes/authRoutes.js";
import createUserRoutes from "./routes/userRoutes.js";
import createDocumentRoutes from "./routes/documentRoutes.js";
import createSignatureRoutes from "./routes/signatureRoutes.js";
import { signatureAssetRoutes } from "./routes/signatureAssetRoutes.js";
import { createGroupSignatureRoutes } from "./routes/groupSignatureRoutes.js";
import createAdminRoutes from "./routes/adminRoutes.js";
import createGroupRoutes from "./routes/groupRoutes.js";
import { createPackageRoutes } from "./routes/packageRoutes.js";
import createDashboardRoutes from "./routes/dashboardRoutes.js";
import { createHistoryRoutes } from "./routes/historyRoutes.js";
import { createSigningJobRoutes } from "./routes/signingJobRoutes.js";


// Cron Jobs
import { initAllCronJobs } from "./cron/index.js";

import { securityMiddleware, requestFingerprint } from "./middleware/securityMiddleware.js";
import { csrfValidation } from "./middleware/csrfMiddleware.js";

/**
 * Inisialisasi aplikasi dan Prisma Client
 */
const app = express();

// [PENTING] Trust Proxy ditaruh paling atas agar mendeteksi HTTPS dari Railway/Cloudflare
app.set("trust proxy", 1);

app.use(requestIdMiddleware);
app.use(securityMiddleware);
app.use(requestFingerprint);

const httpServer = createServer(app);
const prisma = applySoftDeleteExtension(getPrisma());
setPrisma(prisma);

/**
 * Konfigurasi CORS
 */
const allowedOrigins = ["https://www.moodvis.my.id", "https://moodvis.my.id", "http://localhost:5173", "http://localhost:5174", "http://localhost:4173", "http://localhost:3000", "http://127.0.0.1:3000", "https://we-sign-frontend-version2.vercel.app"];

// ============================================================
// Chrome Private Network Access Support
// ============================================================
// Chrome blocks public websites from accessing private IPs (192.168.x.x, 10.x.x.x, 127.0.0.1)
// This middleware handles the preflight request for Private Network Access
// This middleware handles the preflight request for Private Network Access
app.use((req, res, next) => {
  // Handle Chrome's Private Network Access preflight
  if (req.method === "OPTIONS") {
    const requestPrivateNetwork = req.headers["access-control-request-private-network"];
    if (requestPrivateNetwork === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
      // ✅ [FIX] Explicitly set Origin for PNA requests to avoid CORS blunders
      const origin = req.headers.origin;
      if (origin && allowedOrigins.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, X-CSRF-Token, Idempotency-Key, X-Idempotency-Key, Set-Cookie");
        // Stop here for PNA OPTIONS to prevent double-handling
        return res.status(204).end();
      }
    }
  }
  next();
});

const corsOptions = {
  origin: (origin, callback) => {
    // Izinkan request tanpa origin (seperti dari curl/mobile apps tertentu)
    if (!origin) return callback(null, true);

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      console.warn(`[CORS Blocked] Origin: ${origin} not in allowed list.`);
      callback(null, false); // Return false instead of Error to avoid crashing
    }
  },
  credentials: true, // ✅ PENTING: Allow credentials (cookies, auth headers)
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "X-CSRF-Token", // ✅ PENTING: Allow CSRF token header dari frontend
    "Idempotency-Key",
    "X-Idempotency-Key",
    "Accept",
    "Cache-Control",
  ],
  exposedHeaders: [
    "X-Total-Count", // Pagination metadata
    "X-Page-Count",
  ],
  optionsSuccessStatus: 200, // ✅ Changed dari 204 ke 200 untuk better compatibility
  maxAge: 86400, // Cache preflight 24 jam
};

const io = new Server(httpServer, {
  path: "/socket.io/",
  cors: {
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        console.warn("[Socket CORS] Blocked origin:", origin);
        callback(null, false);
      }
    },
    methods: ["GET", "POST"],
    allowedHeaders: ["content-type", "authorization", "x-requested-with"],
    credentials: true,
  },
  transports: ["websocket", "polling"],
  // ✅ Heartbeat configuration to reduce false disconnects
  pingTimeout: 30000, // 30 seconds (default: 20s) - Time to wait for pong response
  pingInterval: 35000, // 35 seconds (default: 25s) - Interval between ping packets
  // Longer timeout prevents false disconnects during:
  // - Temporary network latency, browser tab backgrounded, mobile network transitions
});

initSocket(io);

app.use(cors(corsOptions));

/**
 * Logging HTTP Logger
 */
const morganStream = {
  write: (message) => logger.http(message.trim()),
};
app.use(morgan(":method :url :status :res[content-length] - :response-time ms", { stream: morganStream }));

/**
 * Body Parser
 */
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

/**
 * ======================================================
 * 🛠 JSON Parse Error Handler
 * ======================================================
 */
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({
      status: "fail",
      message: "JSON tidak valid",
    });
  }
  next(err);
});

// cookieParser removed — Auth sepenuhnya via Bearer token + CSRF via X-CSRF-Token header

app.use(trafficLogger);

/**
 * [PENTING] CSRF Validation Middleware
 * Diletakkan SETELAH body parser agar FormData sudah ter-parse
 */
app.use(csrfValidation);

/**
 * Dependency Injection (Repositories + Services + Controllers)
 */
import { EmailService } from "./infrastructure/email/EmailService.js";
const emailService = new EmailService();

const authRepository = new PrismaAuthRepository(prisma, { emailService });
const adminRepository = new PrismaAdminRepository(prisma);
const userRepository = new PrismaUserRepository(prisma);
const documentRepository = new PrismaDocumentRepository(prisma);
const versionRepository = new PrismaVersionRepository(prisma);
const signatureRepository = new PrismaSignatureRepository(prisma);
const signatureAssetRepository = new PrismaSignatureAssetRepository(prisma);
// [MIGRASI] fileStorage (DOKUMEN) -> Backblaze B2 (S3-compatible).
// avatarStorage (FOTO PROFIL) TETAP pakai Supabase Storage via SupabaseAvatarStorage.
const fileStorage = new BackblazeFileStorage();
const avatarStorage = new SupabaseAvatarStorage();
const groupRepository = new PrismaGroupRepository(prisma);
const groupMemberRepository = new PrismaGroupMemberRepository(prisma);
const groupInvitationRepository = new PrismaGroupInvitationRepository(prisma);
const groupDocumentSignerRepository = new PrismaGroupDocumentSignerRepository(prisma);
const groupDocumentWorkflowRepository = new PrismaGroupDocumentWorkflowRepository(prisma);
const packageRepository = new PrismaPackageRepository(prisma);
const dashboardRepository = new PrismaDashboardRepository(prisma);
const historyRepository = new PrismaHistoryRepository(prisma);
const auditRepository = new PrismaAuditLogRepository(prisma);
const prismaGroupSignatureRepository = new PrismaGroupSignatureRepository(prisma);
const signingJobRepository = new PrismaSigningJobRepository(prisma);

const dashboardService = new DashboardService(dashboardRepository, groupDocumentSignerRepository);
const authService = new AuthService(authRepository);
const auditService = new AuditService(auditRepository);
const adminService = new AdminService(adminRepository, auditService, fileStorage);
const historyService = new HistoryService(historyRepository);
const userService = new UserService(userRepository, avatarStorage);
const notificationService = new NotificationService(userRepository);

const pdfService = new PDFService(versionRepository, signatureRepository, fileStorage);

// SigningJobService di-construct di awal supaya dapat di-inject ke service
// bisnis (signatureService dll) untuk dual-path Phase 4. groupMemberRepository
// dipakai untuk authorization (admin_group baca status job group_finalize).
const signingJobService = new SigningJobService({
  signingJobRepository,
  groupMemberRepository,
});

const signatureService = new SignatureService({
  signatureRepository,
  documentRepository,
  versionRepository,
  pdfService,
  auditService,
  userService,
  fileStorage,
  signingJobService,
});

const signatureAssetService = new SignatureAssetService(signatureAssetRepository, fileStorage);

const groupSignatureService = new GroupSignatureService({
  groupSignatureRepository: prismaGroupSignatureRepository,
  groupDocumentSignerRepository,
  documentRepository,
  versionRepository,
  groupMemberRepository,
  auditService,
  io,
  notificationService,
});

// [FIX #44] Inject `groupMemberRepository` agar `_verifyAccess` admin-grup branch aktif.
// [FIX #49] Inject `auditService` agar `useOldVersion` dapat mencatat rollback.
// [FIX #57] Inject `io` agar `useOldVersion` dapat emit realtime ke room grup
//   tanpa controller perlu tahu (pola sama dengan groupDocumentService).
const documentUseCases = new DocumentUseCases({
  documentRepository,
  versionRepository,
  signatureRepository,
  fileStorage,
  userService,
  groupMemberRepository,
  auditService,
  io,
});
const groupDocumentUseCases = new GroupDocumentUseCases({
  documentRepository,
  versionRepository,
  groupMemberRepository,
  groupDocumentSignerRepository,
  groupSignatureRepository: prismaGroupSignatureRepository,
  fileStorage,
  userService,
  pdfService,
  notificationService,
  io,
  signingJobService,
  groupDocumentWorkflowRepository,
});

const groupService = new GroupService(groupRepository, groupMemberRepository, groupInvitationRepository, io, userService, groupDocumentSignerRepository);

const packageUseCases = new PackageUseCases({
  packageRepository,
  documentRepository,
  versionRepository,
  pdfService,
  auditService,
  userService,
  fileStorage,
  signingJobService,
});

const verificationService = new VerificationService({
  PERSONAL: signatureRepository,
  GROUP: prismaGroupSignatureRepository,
  PACKAGE: packageRepository,
});



/**
 * Controllers
 */
const authController = createAuthController(authService);
const userController = createUserController(userService);
const adminController = createAdminController(adminService);
// [FIX #60] Tidak meneruskan `signatureRepository`/`fileStorage`/`io` ke factory
//   karena tidak digunakan controller (signatureRepository & fileStorage adalah
//   dead injection lama; io sudah pindah ke service di FIX #57).
const documentController = createDocumentController(documentUseCases);
const groupDocumentController = createGroupDocumentController(groupDocumentUseCases, io);
const groupSignatureController = createGroupSignatureController(groupSignatureService, groupDocumentUseCases, io);
const signatureController = createSignatureController(signatureService, verificationService);
const signatureAssetController = createSignatureAssetController(signatureAssetService);
const groupController = createGroupController(groupService);
const packageController = createPackageController(packageUseCases);
const dashboardController = createDashboardController(dashboardService);
const historyController = createHistoryController(historyService);
const signingJobController = createSigningJobController(signingJobService);


/**
 * ======================================================
 * 📚 Swagger API Documentation Setup
 * ======================================================
 */
const specs = swaggerJsdoc(swaggerConfig);
app.use(
  "/api-docs",
  swaggerUi.serve,
  swaggerUi.setup(specs, {
    swaggerOptions: {
      persistAuthorization: true,
      displayOperationId: true,
    },
    customCss: `.swagger-ui .topbar { display: none }
              .swagger-ui .model-box { box-shadow: 0 0 20px rgba(0, 0, 0, 0.3); }`,
    customSiteTitle: "DigiSign API Documentation",
  }),
);

/**
 * Routes
 */
app.use("/api/auth", createAuthRoutes(authController));
app.use("/api/users", createUserRoutes(userController, adminController));
app.use("/api/admin", createAdminRoutes(adminController));
app.use("/api/documents", createDocumentRoutes(documentController));
app.use("/api/signatures/assets", signatureAssetRoutes(signatureAssetController));
app.use("/api/signatures", createSignatureRoutes(signatureController));
app.use("/api/groups", createGroupRoutes(groupController, groupDocumentController));
app.use("/api/packages", createPackageRoutes(packageController));
app.use("/api/dashboard", createDashboardRoutes(dashboardController));
app.use("/api/history", createHistoryRoutes(historyController));
app.use("/api/group-signatures", createGroupSignatureRoutes(groupSignatureController));
app.use("/api/signing-jobs", createSigningJobRoutes(signingJobController));

app.use("/api/health", (req, res) => {
  res.status(200).json({ status: "ok", timestamp: new Date() });
});

/**
 * Root Route App
 */
app.get("/", (req, res) => {
  res.json({
    message: "API is running",
    status: "success",
    timestamp: new Date().toISOString(),
  });
});

/**
 * Global Error Handler
 */
app.use(errorHandler);

/**
 * Start Server
 */
const port = process.env.PORT || 3000;
const server = httpServer.listen(port, () => {
  logger.info(`Server berjalan pada http://localhost:${port} (WebSocket Ready)`);
  // [Redis Phase 1] Cache sudah di-init di top-level (sebelum rate-limiter
  //   instantiation). Lihat `await initCache()` di header file ini.
  // Initialize all cron jobs after server starts
  initAllCronJobs({ prisma, fileStorage });
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 300000;

/**
 * [BE-14] Graceful shutdown — flush trafficLogger buffer ke DB sebelum
 * process exit. Tanpa ini, log batch yang belum flush akan hilang saat
 * deploy/restart.
 *
 * [Redis Phase 1] Plus close cache client supaya tidak ada hanging connection.
 */
const handleShutdown = async (signal) => {
  logger.info(`[Shutdown] Received ${signal}, flushing buffers...`);
  try {
    await flushTrafficLoggerOnShutdown();
    logger.info("[Shutdown] Traffic logger flushed.");
  } catch (err) {
    logger.error("[Shutdown] Error saat flush traffic logger:", err.message);
  }

  try {
    await closeCache();
    logger.info("[Shutdown] Cache client closed.");
  } catch (err) {
    logger.error("[Shutdown] Error saat close cache:", err.message);
  }

  server.close(() => {
    logger.info("[Shutdown] HTTP server closed.");
    process.exit(0);
  });

  // Force exit setelah 10 detik kalau server.close hang
  setTimeout(() => {
    logger.error("[Shutdown] Forced exit setelah 10 detik timeout.");
    process.exit(1);
  }, 10000);
};

process.on("SIGTERM", () => handleShutdown("SIGTERM"));
process.on("SIGINT", () => handleShutdown("SIGINT"));
