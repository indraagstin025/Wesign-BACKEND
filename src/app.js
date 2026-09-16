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
import swaggerUi from "swagger-ui-express";
import swaggerJsdoc from "swagger-jsdoc";

import { getPrisma, setPrisma } from "./config/prismaClient.js";
import { applySoftDeleteExtension } from "./infrastructure/prisma/softDeleteMiddleware.js";
import { initCache } from "./lib/cache.js";
import logger from "./utils/logger.js";
import requestIdMiddleware from "./middleware/requestIdMiddleware.js";
import { securityMiddleware, requestFingerprint } from "./middleware/securityMiddleware.js";
import { csrfValidation } from "./middleware/csrfMiddleware.js";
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
import { createGroupSignatureRoutes } from "./routes/groupSignatureRoutes.js";
import createAdminRoutes from "./routes/adminRoutes.js";
import createGroupRoutes from "./routes/groupRoutes.js";
import { createPackageRoutes } from "./routes/packageRoutes.js";
import createDashboardRoutes from "./routes/dashboardRoutes.js";
import { createHistoryRoutes } from "./routes/historyRoutes.js";
import { createSigningJobRoutes } from "./routes/signingJobRoutes.js";

// Inisialisasi cache di top-level
await initCache();

export const allowedOrigins = [
  "https://www.moodvis.my.id",
  "https://moodvis.my.id",
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:4173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://we-sign-frontend-version2.vercel.app",
];

const envFrontendUrl = (process.env.FRONTEND_URL || process.env.CLIENT_URL)?.replace(/\/$/, "");
if (envFrontendUrl && !allowedOrigins.includes(envFrontendUrl)) {
  allowedOrigins.push(envFrontendUrl);
}

export const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      console.warn(`[CORS Blocked] Origin: ${origin} not in allowed list.`);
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
  exposedHeaders: ["X-Total-Count", "X-Page-Count"],
  optionsSuccessStatus: 200,
  maxAge: 86400,
};

/**
 * Factory untuk membuat aplikasi Express yang terkonfigurasi lengkap.
 * 
 * @param {object} [options]
 * @param {import('@prisma/client').PrismaClient} [options.prisma]
 * @param {import('socket.io').Server} [options.io]
 * @returns {{ app: import('express').Application, container: object, prisma: object }}
 */
export const createApp = ({ prisma = null, io = null } = {}) => {
  const app = express();
  app.disable("x-powered-by");

  // 1. Prisma setup
  const effectivePrisma = prisma || applySoftDeleteExtension(getPrisma());
  setPrisma(effectivePrisma);

  // 2. Dependency Injection Container
  const container = createContainer(effectivePrisma, io);
  const {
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
  } = container.controllers;

  // 3. Middlewares Dasar
  app.set("trust proxy", 1);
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
        if (origin && allowedOrigins.includes(origin)) {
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
  app.use(express.urlencoded({ extended: true, limit: "10mb" }));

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

  // 4. Swagger API Documentation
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

  // 5. Mounting Routes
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

// Default singleton instance untuk backward-compatibility & testing
export const { app, container, prisma } = createApp();

export default app;
