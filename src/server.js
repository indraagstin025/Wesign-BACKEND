/**
 * @file server.js
 * @description Titik masuk eksekusi server (Runnable Entrypoint).
 * Menginisialisasi HTTP server, WebSockets (Socket.io), scheduled cron jobs,
 * dan menangani Graceful Shutdown.
 */

import "dotenv/config";
import { createServer } from "http";
import { Server } from "socket.io";

import { createApp, isAllowedOrigin } from "./app.js";
import { initSocket, closeSocketAdapter } from "./socket/socketHandler.js";
import { initAllCronJobs } from "./cron/index.js";
import { flushTrafficLoggerOnShutdown } from "./middleware/trafficLogger.js";
import { initCache, closeCache } from "./lib/cache.js";
import logger from "./utils/logger.js";

const port = process.env.PORT || 3000;

// Inisialisasi cache Redis (fail-fast dengan timeout 5s, fallback ke no-cache)
await initCache();

// 1. Inisialisasi HTTP Server
const httpServer = createServer();

// 2. Inisialisasi Socket.io
const io = new Server(httpServer, {
  path: "/socket.io/",
  cors: {
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        logger.warn(`[Socket CORS] Blocked origin: ${origin}`);
        callback(null, false);
      }
    },
    methods: ["GET", "POST"],
    allowedHeaders: ["content-type", "authorization", "x-requested-with"],
    credentials: true,
  },
  transports: ["websocket", "polling"],
  pingTimeout: 30000,
  pingInterval: 35000,
});

initSocket(io);

// 3. Bangun Aplikasi Express dengan Socket.io instance
const { app, container, prisma } = createApp({ io });
httpServer.on("request", app);

// 4. Start Server Listening
const server = httpServer.listen(port, () => {
  logger.info(`Server berjalan pada http://localhost:${port} (WebSocket Ready)`);
  // Jalankan semua scheduled cron jobs
  initAllCronJobs({ prisma, fileStorage: container.services.fileStorage });
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 300000;

/**
 * Graceful shutdown — flush trafficLogger buffer, tutup WebSocket/Redis adapter,
 * tutup cache client, tutup HTTP server, dan disconnect Prisma.
 */
let isShuttingDown = false;
const handleShutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`[Shutdown] Received ${signal}, draining connections and buffers...`);

  // Force exit setelah 10 detik bila graceful cleanup hang
  const forceTimer = setTimeout(() => {
    logger.error("[Shutdown] Forced exit setelah 10 detik timeout.");
    process.exit(1);
  }, 10000);
  forceTimer.unref?.();

  try {
    await flushTrafficLoggerOnShutdown();
    logger.info("[Shutdown] Traffic logger flushed.");
  } catch (err) {
    logger.error(`[Shutdown] Error saat flush traffic logger: ${err.message}`);
  }

  try {
    await closeSocketAdapter();
    await new Promise((resolve) => io.close(() => resolve()));
    logger.info("[Shutdown] Socket.IO & Redis adapter closed.");
  } catch (err) {
    logger.error(`[Shutdown] Error saat close Socket.IO: ${err.message}`);
  }

  try {
    await closeCache();
    logger.info("[Shutdown] Cache client closed.");
  } catch (err) {
    logger.error(`[Shutdown] Error saat close cache: ${err.message}`);
  }

  try {
    await new Promise((resolve) => server.close(() => resolve()));
    logger.info("[Shutdown] HTTP server closed.");
  } catch (err) {
    logger.error(`[Shutdown] Error saat close HTTP server: ${err.message}`);
  }

  try {
    await prisma.$disconnect();
    logger.info("[Shutdown] Prisma disconnected.");
  } catch (err) {
    logger.error(`[Shutdown] Error saat disconnect Prisma: ${err.message}`);
  }

  clearTimeout(forceTimer);
  process.exit(0);
};

process.on("SIGTERM", () => handleShutdown("SIGTERM"));
process.on("SIGINT", () => handleShutdown("SIGINT"));

// Safety net untuk unhandled promise rejection dan uncaught exceptions
process.on("unhandledRejection", (reason) => {
  logger.error("[Process] Unhandled Promise Rejection:", reason);
});

process.on("uncaughtException", (error) => {
  logger.error("[Process] Uncaught Exception:", error);
});

export { server, io, app };
