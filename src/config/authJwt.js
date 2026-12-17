/**
 * @file authJwt.js
 * @description Parameter JWT yang dipakai bersama oleh penerbit dan verifikator.
 * Issuer/audience membuat token dari aplikasi lain tidak bisa dipakai di sini
 * meskipun secret-nya sama.
 */

export const JWT_ISSUER = process.env.JWT_ISSUER || "digisign-api";
export const JWT_AUDIENCE = process.env.JWT_AUDIENCE || "digisign-client";
export const JWT_ALGORITHMS = Object.freeze(["HS256"]);

export const ACCESS_TOKEN_EXPIRES_IN = "15m";
export const REFRESH_TOKEN_EXPIRES_IN = "7d";

export const jwtVerifyOptions = Object.freeze({
  algorithms: JWT_ALGORITHMS,
  issuer: JWT_ISSUER,
  audience: JWT_AUDIENCE,
});

export const jwtSignOptions = (expiresIn) => ({
  algorithm: "HS256",
  expiresIn,
  issuer: JWT_ISSUER,
  audience: JWT_AUDIENCE,
});
