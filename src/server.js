/**
 * @file server.js
 * @description Titik masuk eksekusi server (Runnable Entrypoint).
 * Menginisialisasi HTTP server, WebSockets (Socket.io), scheduled cron jobs,
 * dan menangani Graceful Shutdown.
 */

import "dotenv/config";
import { createServer } from "http";
import { Server } from "socket.io";

import { createApp, allowedOrigins } from "./app.js";
import { initSocket } from "./socket/socketHandler.js";
import { initAllCronJobs } from "./cron/index.js";
import { flushTrafficLoggerOnShutdown } from "./middleware/trafficLogger.js";
import { closeCache } from "./lib/cache.js";
import logger from "./utils/logger.js";

const port = process.env.PORT || 3000;

// 1. Inisialisasi HTTP Server
const httpServer = createServer();

// 2. Inisialisasi Socket.io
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
 * Graceful shutdown — flush trafficLogger buffer ke DB sebelum process exit.
 * Menutup koneksi database dan cache client dengan bersih.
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

  // Force exit setelah 10 detik bila server.close hang
  setTimeout(() => {
    logger.error("[Shutdown] Forced exit setelah 10 detik timeout.");
    process.exit(1);
  }, 10000);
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
