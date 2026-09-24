// config/prismaClient.js
import { PrismaClient } from "@prisma/client";

let prisma;

if (process.env.NODE_ENV === "production") {
    prisma = new PrismaClient();
} else {
    if (!global.prisma) {
        global.prisma = new PrismaClient();
    }
    prisma = global.prisma;
}

export const getPrisma = () => prisma;

// [P1-06] Guard: setPrisma hanya untuk testing/development.
// Mencegah override global database connection di production.
export const setPrisma = (instance) => {
  if (process.env.NODE_ENV === "production") {
    throw new Error("setPrisma() tidak diizinkan di production environment.");
  }
  prisma = instance;
};

export default prisma;
