/**
 * @file app.js
 * @description Definisi aplikasi Express, konfigurasi middleware, routing, dan error handling.
 * File ini murni mendefinisikan aplikasi (tanpa server.listen) agar dapat diuji dengan mudah
 * oleh Jest & Supertest tanpa menyebabkan server menggantung (hanging).
 */

import express from "express";
import "dotenv/config";
import cors from "cors";
import cookieParser from "cookie-parser";
import morgan from "morgan";

import { getPrisma, setPrisma } from "./config/prismaClient.js";
import { applySoftDeleteExtension } from "./infrastructure/prisma/softDeleteMiddleware.js";
import { isReady as isCacheReady } from "./lib/cache.js";
import { allowedOrigins, isAllowedOrigin } from "./config/corsOrigins.js";
import logger from "./utils/logger.js";
import requestIdMiddleware from "./middleware/requestIdMiddleware.js";
import { securityMiddleware, requestFingerprint } from "./middleware/securityMiddleware.js";
import { csrfValidation } from "./middleware/csrfMiddleware.js";
import { noStore } from "./middleware/noStoreMiddleware.js";
import { trafficLogger } from "./middleware/trafficLogger.js";
import errorHandler from "./middleware/errorHandler.js";
import CommonError from "./errors/CommonError.js";
import swaggerConfig from "./config/swaggerConfig.js";

// Composition Root (Dependency Injection Container)
import { createContainer } from "./container.js";

// Routes
import createAuthRoutes from "./routes/authRoutes.js";
import createUserRoutes from "./routes/userRoutes.js";
import createDocumentRoutes from "./routes/documentRoutes.js";
import createSignatureRoutes from "./routes/signatureRoutes.js";
import { signatureAssetRoutes } from "./routes/signatureAssetRoutes.js";
import createAdminRoutes from "./routes/adminRoutes.js";
import { createPackageRoutes } from "./routes/packageRoutes.js";
import createDashboardRoutes from "./routes/dashboardRoutes.js";
import { createHistoryRoutes } from "./routes/historyRoutes.js";
import { createSigningJobRoutes } from "./routes/signingJobRoutes.js";

export { allowedOrigins, isAllowedOrigin };

export const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (isAllowedOrigin(origin)) {
      callback(null, true);
    } else {
      logger.warn(`[CORS Blocked] Origin: ${origin} not in allowed list.`);
      callback(null, false);
    }
  },
  credentials: true,
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "X-CSRF-Token",
    "Idempotency-Key",
    "X-Idempotency-Key",
    "Accept",
    "Cache-Control",
  ],
  exposedHeaders: ["X-Total-Count", "X-Page-Count", "Content-Disposition"],
  optionsSuccessStatus: 200,
  maxAge: 86400,
};

/**
 * Factory untuk membuat aplikasi Express yang terkonfigurasi lengkap.
 * 
 * @param {object} [options]
 * @param {import('@prisma/client').PrismaClient} [options.prisma]
 * @returns {{ app: import('express').Application, container: object, prisma: object }}
 */
export const createApp = ({ prisma = null } = {}) => {
  const app = express();
  app.disable("x-powered-by");

  // 1. Prisma setup
  // Singleton dari getPrisma() sudah memakai extension soft delete. Jangan
  // memanggil setPrisma() tanpa syarat: setter ini sengaja dilarang di
  // production dan sebelumnya membuat production gagal boot.
  const effectivePrisma = prisma ? applySoftDeleteExtension(prisma) : getPrisma();
  if (prisma) {
    setPrisma(effectivePrisma);
  }

  // 2. Dependency Injection Container
  const container = createContainer(effectivePrisma);
  const {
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
  } = container.controllers;

  // 3. Middlewares Dasar
  // Jangan percaya header X-Forwarded-* kecuali deployment memang berada di
  // belakang reverse proxy yang jumlah hop-nya diketahui. Default 0 membuat
  // req.ip memakai alamat peer TCP sehingga header klien tidak bisa dipakai
  // untuk memalsukan rate-limit key.
  const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS);
  app.set(
    "trust proxy",
    Number.isInteger(trustProxyHops) && trustProxyHops >= 0 ? trustProxyHops : 0,
  );
  app.use(requestIdMiddleware);
  app.use(securityMiddleware);
  app.use(requestFingerprint);

  // Chrome Private Network Access Support
  app.use((req, res, next) => {
    if (req.method === "OPTIONS") {
      const requestPrivateNetwork = req.headers["access-control-request-private-network"];
      if (requestPrivateNetwork === "true") {
        res.setHeader("Access-Control-Allow-Private-Network", "true");
        const origin = req.headers.origin;
        if (origin && isAllowedOrigin(origin)) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Access-Control-Allow-Credentials", "true");
          res.setHeader(
            "Access-Control-Allow-Headers",
            "Content-Type, Authorization, X-Requested-With, X-CSRF-Token, Idempotency-Key, X-Idempotency-Key, Set-Cookie",
          );
          return res.status(204).end();
        }
      }
    }
    next();
  });

  app.use(cors(corsOptions));

  const morganStream = {
    write: (message) => logger.http(message.trim()),
  };
  app.use(morgan(":method :url :status :res[content-length] - :response-time ms", { stream: morganStream }));

  app.use(cookieParser());
  app.use(express.json({ limit: "10mb" }));

  // JSON Parse Error Handler
  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
      return res.status(400).json({
        status: "fail",
        message: "JSON tidak valid",
      });
    }
    next(err);
  });

  app.use(trafficLogger);
  app.use(csrfValidation);

  // 4. Swagger API Documentation (lazy-loaded dari devDependencies)
  // Dokumentasi hanya tersedia di non-production atau bila ENABLE_SWAGGER
  // secara eksplisit diaktifkan. Endpoint ini tidak boleh menjadi permukaan
  // publik di production.
  const swaggerEnabled =
    process.env.NODE_ENV !== "production" || process.env.ENABLE_SWAGGER === "true";
  if (swaggerEnabled) {
    let swaggerRouterPromise = null;
    app.use("/api-docs", async (req, res, next) => {
      try {
        if (!swaggerRouterPromise) {
          swaggerRouterPromise = Promise.all([
            import("swagger-ui-express"),
            import("swagger-jsdoc"),
          ]).then(([{ default: swaggerUi }, { default: swaggerJsdoc }]) => {
            const router = express.Router();
            const specs = swaggerJsdoc(swaggerConfig);
            router.use(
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
            return router;
          });
        }
        const swaggerRouter = await swaggerRouterPromise;
        return swaggerRouter(req, res, next);
      } catch (err) {
        swaggerRouterPromise = null;
        logger.warn(`[Swagger] Dokumentasi API tidak tersedia di environment ini: ${err.message}`);
        return next(CommonError.NotFound("Dokumentasi API tidak tersedia."));
      }
    });
  }

  // 5. Mounting Routes
  app.use("/api/auth", noStore, createAuthRoutes(authController));
  app.use("/api/users", createUserRoutes(userController, adminController));
  app.use("/api/admin", createAdminRoutes(adminController));
  app.use("/api/documents", createDocumentRoutes(documentController));
  app.use("/api/signatures/assets", signatureAssetRoutes(signatureAssetController));
  app.use("/api/signatures", createSignatureRoutes(signatureController));
  app.use("/api/packages", createPackageRoutes(packageController));
  app.use("/api/dashboard", createDashboardRoutes(dashboardController));
  app.use("/api/history", createHistoryRoutes(historyController));
  app.use("/api/signing-jobs", createSigningJobRoutes(signingJobController));

  app.get("/api/health", (req, res) => {
    res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
  });

  app.get("/api/health/ready", async (req, res) => {
    try {
      await effectivePrisma.$queryRaw`SELECT 1`;
      return res.status(200).json({
        status: "ready",
        db: "up",
        cache: isCacheReady() ? "up" : "fallback",
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      logger.error(`[HealthReady] Database readiness check failed: ${err?.message || err}`);
      return res.status(503).json({
        status: "not_ready",
        db: "down",
        timestamp: new Date().toISOString(),
      });
    }
  });

  app.get("/", (req, res) => {
    res.json({
      message: "API is running",
      status: "success",
      timestamp: new Date().toISOString(),
    });
  });

  // 6. 404 Not Found Catch-All (memastikan semua rute tak dikenal mengembalikan JSON standar)
  app.use((req, res, next) => {
    next(CommonError.NotFound(`Rute ${req.method} ${req.originalUrl} tidak ditemukan.`));
  });

  // 7. Global Error Handler
  app.use(errorHandler);

  return {
    app,
    container,
    prisma: effectivePrisma,
  };
};

export default createApp;
