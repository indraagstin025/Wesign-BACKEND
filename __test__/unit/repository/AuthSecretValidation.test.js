import crypto from "node:crypto";

process.env.NODE_ENV = "test";
process.env.ACCESS_TOKEN_SECRET = "test-access-token-secret-for-jest-unit-tests-32chars";
process.env.REFRESH_TOKEN_SECRET = "test-refresh-token-secret-for-jest-unit-tests-32chars";
process.env.VERIFICATION_TOKEN_PEPPER = "test-pepper-for-jest-tests-12345";

import { validateAuthSecrets } from "../../../src/repository/prisma/PrismaAuthRepository.js";

const strongSecret = () => crypto.randomBytes(48).toString("base64url");

const ENV_KEYS = [
  "NODE_ENV",
  "ACCESS_TOKEN_SECRET",
  "REFRESH_TOKEN_SECRET",
  "VERIFICATION_TOKEN_PEPPER",
];

describe("validateAuthSecrets", () => {
  let originalEnv;

  beforeEach(() => {
    originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    process.env.NODE_ENV = "production";
    process.env.ACCESS_TOKEN_SECRET = strongSecret();
    process.env.REFRESH_TOKEN_SECRET = strongSecret();
    process.env.VERIFICATION_TOKEN_PEPPER = strongSecret();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  it("menerima secret minimal 32 byte yang berbeda", () => {
    expect(() => validateAuthSecrets()).not.toThrow();
  });

  it("menolak refresh token secret yang terlalu pendek", () => {
    process.env.REFRESH_TOKEN_SECRET = "abcdefghijklmnop";
    expect(() => validateAuthSecrets()).toThrow(/REFRESH_TOKEN_SECRET/);
  });

  it("menolak secret yang dipakai ulang", () => {
    process.env.VERIFICATION_TOKEN_PEPPER = process.env.ACCESS_TOKEN_SECRET;
    expect(() => validateAuthSecrets()).toThrow(/harus berbeda/);
  });
});
