import logger from "../utils/logger.js";

const parseOrigins = (value) =>
  String(value || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);

const configuredOrigins = parseOrigins(process.env.CORS_ALLOWED_ORIGINS);
const frontendOrigins = [process.env.FRONTEND_URL, process.env.CLIENT_URL]
  .map((origin) => String(origin || "").trim().replace(/\/$/, ""))
  .filter(Boolean);

const developmentOrigins =
  process.env.NODE_ENV === "production"
    ? []
    : [
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:4173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
      ];

export const allowedOrigins = [
  ...new Set([...configuredOrigins, ...frontendOrigins, ...developmentOrigins]),
];

if (process.env.NODE_ENV === "production" && allowedOrigins.length === 0) {
  logger.warn(
    "[CORS] Tidak ada origin yang dikonfigurasi. Set CORS_ALLOWED_ORIGINS atau FRONTEND_URL di production.",
  );
}

export const isAllowedOrigin = (origin) => allowedOrigins.includes(origin);
