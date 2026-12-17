// config/prismaClient.js
import { PrismaClient } from "@prisma/client";
import { applySoftDeleteExtension } from "../infrastructure/prisma/softDeleteMiddleware.js";

// Instance default selalu sudah memakai extension soft delete. Dengan begitu
// authMiddleware, socketHandler, dan trafficLogger yang memakai singleton ini
// tidak tertinggal memakai client tanpa extension.
const createPrismaClient = () => applySoftDeleteExtension(new PrismaClient());

let prisma;

if (process.env.NODE_ENV === "production") {
    prisma = createPrismaClient();
} else {
    if (!global.prisma) {
        global.prisma = createPrismaClient();
    }
    prisma = global.prisma;
}

export const getPrisma = () => prisma;

// [P1-06] Guard: setPrisma hanya untuk testing/development.
// Production memakai instance yang dibuat di atas; createApp tidak lagi
// memanggil setter ini pada jalur production.
export const setPrisma = (instance) => {
  if (process.env.NODE_ENV === "production") {
    throw new Error("setPrisma() tidak diizinkan di production environment.");
  }
  prisma = instance;
};
