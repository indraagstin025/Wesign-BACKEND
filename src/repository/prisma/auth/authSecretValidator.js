import crypto from "node:crypto";

export const getAccessTokenSecret = () => process.env.ACCESS_TOKEN_SECRET;
export const getRefreshTokenSecret = () => process.env.REFRESH_TOKEN_SECRET;
export const getVerificationTokenPepper = () => process.env.VERIFICATION_TOKEN_PEPPER;

const MIN_AUTH_SECRET_BYTES = 32;
const MIN_AUTH_SECRET_UNIQUE_CHARS = 16;

export class RefreshRotationConflictError extends Error {
  constructor() {
    super("Refresh token sudah diklaim oleh request lain.");
    this.name = "RefreshRotationConflictError";
  }
}

export function assertStrongAuthSecret(name, value) {
  if (!value) {
    throw new Error(`${name} harus didefinisikan di environment variables.`);
  }
  if (value !== value.trim()) {
    throw new Error(`${name} tidak boleh mengandung spasi di awal atau akhir.`);
  }
  if (Buffer.byteLength(value, "utf8") < MIN_AUTH_SECRET_BYTES) {
    throw new Error(`${name} minimal ${MIN_AUTH_SECRET_BYTES} byte (256-bit).`);
  }
  if (new Set(value).size < MIN_AUTH_SECRET_UNIQUE_CHARS) {
    throw new Error(`${name} terlalu lemah; gunakan nilai acak dengan variasi karakter yang cukup.`);
  }
}

export function validateAuthSecrets() {
  if (process.env.NODE_ENV === "test") return;

  const secrets = [
    ["ACCESS_TOKEN_SECRET", getAccessTokenSecret()],
    ["REFRESH_TOKEN_SECRET", getRefreshTokenSecret()],
    ["VERIFICATION_TOKEN_PEPPER", getVerificationTokenPepper()],
  ];

  for (const [name, value] of secrets) {
    assertStrongAuthSecret(name, value);
  }

  if (new Set(secrets.map(([, value]) => value)).size !== secrets.length) {
    throw new Error("ACCESS_TOKEN_SECRET, REFRESH_TOKEN_SECRET, dan VERIFICATION_TOKEN_PEPPER harus berbeda.");
  }
}

export function hashVerificationToken(token, type) {
  const pepper = getVerificationTokenPepper() || "";
  return crypto.createHmac("sha256", pepper).update(`${type}:${token}`).digest("hex");
}
