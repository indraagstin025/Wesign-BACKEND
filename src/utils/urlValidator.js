/**
 * @file urlValidator.js
 * @description Helper untuk validasi URL eksternal yang akan di-fetch oleh server.
 * Bertujuan mencegah SSRF (Server-Side Request Forgery) — attacker authenticated
 * yang bisa kontrol URL bisa memaksa server fetch endpoint internal seperti
 * cloud metadata (169.254.169.254), service mesh internal, atau private IP.
 *
 * [CR-5] Sebelumnya `pdfService.generateSignedPdf` menerima `signatureImageUrl`
 * apapun yang `startsWith('http')` tanpa whitelist. Sekarang setiap URL eksternal
 * harus lolos `assertSafeOutboundUrl` sebelum di-fetch.
 */

import dns from "dns";
import { promisify } from "util";

const dnsLookup = promisify(dns.lookup);

/**
 * Daftar host yang diizinkan untuk fetch di server.
 *
 * Dibangun dari env var:
 * - `SUPABASE_URL` (untuk avatar storage)
 * - `B2_ENDPOINT` (Backblaze S3 endpoint, fallback ke `BACKBLAZE_S3_ENDPOINT` legacy)
 * - Plus root domain `backblazeb2.com` di-whitelist via suffix match
 *   supaya region apapun (S3-compatible: `s3.us-west-XXX.backblazeb2.com`,
 *   atau native API: `fXXX.backblazeb2.com`) bisa di-fetch.
 *
 * Tambahkan host lain via env `OUTBOUND_HOST_ALLOWLIST` (comma-separated).
 */
const buildAllowedHosts = () => {
  const hosts = new Set();

  // Backblaze native API: fXXX.backblazeb2.com
  // (di-cover juga oleh suffix match `backblazeb2.com` di bawah, tapi tetap
  // explicit list-kan supaya exact match jalan untuk URL yang bare)
  const defaultBackblaze = [
    "f000.backblazeb2.com",
    "f001.backblazeb2.com",
    "f002.backblazeb2.com",
    "f003.backblazeb2.com",
    "f004.backblazeb2.com",
    "f005.backblazeb2.com",
    // Root domain — di-pakai suffix-match untuk semua subdomain B2
    // (S3 endpoint: s3.us-west-XXX.backblazeb2.com, native fXXX.backblazeb2.com,
    // bucket-as-subdomain: <bucket>.s3.us-west-XXX.backblazeb2.com)
    "backblazeb2.com",
  ];
  defaultBackblaze.forEach((h) => hosts.add(h));

  // Backblaze custom S3 endpoint dari env (mis. https://s3.us-west-004.backblazeb2.com).
  // Project pakai `B2_ENDPOINT` (lihat config/backblazeClient.js).
  // Plus check `BACKBLAZE_S3_ENDPOINT` untuk back-compat.
  const b2Endpoint = process.env.B2_ENDPOINT || process.env.BACKBLAZE_S3_ENDPOINT;
  if (b2Endpoint) {
    try {
      hosts.add(new URL(b2Endpoint).host);
    } catch {
      /* ignore malformed env */
    }
  }

  // Supabase storage
  if (process.env.SUPABASE_URL) {
    try {
      hosts.add(new URL(process.env.SUPABASE_URL).host);
    } catch {
      /* ignore */
    }
  }

  // Allow-list tambahan dari env (comma-separated host list)
  if (process.env.OUTBOUND_HOST_ALLOWLIST) {
    process.env.OUTBOUND_HOST_ALLOWLIST.split(",")
      .map((h) => h.trim())
      .filter(Boolean)
      .forEach((h) => hosts.add(h));
  }

  return hosts;
};

const ALLOWED_HOSTS = buildAllowedHosts();

/**
 * Cek apakah host termasuk dalam allowlist.
 *
 * Mendukung:
 * - Exact match (mis. `f001.backblazeb2.com`)
 * - Suffix match untuk subdomain (mis. `s3.us-west-004.backblazeb2.com` match
 *   karena `backblazeb2.com` di allowlist; `<bucket>.s3.us-west-004.backblazeb2.com`
 *   juga match)
 *
 * Suffix match aman karena Backblaze adalah trusted provider — siapa pun
 * yang punya akses ke domain *.backblazeb2.com sudah lewat infra Backblaze
 * sendiri.
 */
const isAllowedHost = (host) => {
  if (ALLOWED_HOSTS.has(host)) return true;
  // Suffix match untuk subdomain (Backblaze region/bucket variants)
  for (const allowed of ALLOWED_HOSTS) {
    if (host.endsWith("." + allowed)) return true;
  }
  return false;
};

/**
 * Cek apakah IP address adalah private/loopback/link-local/reserved.
 * Mencegah resolve ke metadata service (AWS: 169.254.169.254) atau service internal.
 */
const isPrivateIp = (ip) => {
  if (!ip) return false;

  // IPv4
  if (ip.includes(".")) {
    const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    // 10.0.0.0/8
    if (a === 10) return true;
    // 172.16.0.0/12
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16
    if (a === 192 && b === 168) return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (link-local + cloud metadata)
    if (a === 169 && b === 254) return true;
    // 0.0.0.0/8
    if (a === 0) return true;
    // Multicast & reserved
    if (a >= 224) return true;
    return false;
  }

  // IPv6
  const lower = ip.toLowerCase();
  // Loopback ::1
  if (lower === "::1") return true;
  // Link-local fe80::/10
  if (lower.startsWith("fe80:") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true;
  // Unique local fc00::/7
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  // Unspecified
  if (lower === "::") return true;
  // IPv4-mapped — extract dan recheck
  if (lower.startsWith("::ffff:")) {
    return isPrivateIp(lower.substring(7));
  }
  return false;
};

/**
 * Validasi URL outbound yang akan di-fetch oleh server.
 * Throw `Error` dengan pesan deskriptif jika tidak aman.
 *
 * Pengecekan:
 * 1. Hanya protokol https (cegah file://, ftp://, gopher://, dll).
 * 2. Host harus ada di allowlist.
 * 3. DNS resolution tidak boleh ke private/loopback/link-local IP
 *    (cegah DNS rebinding ke metadata service).
 *
 * @param {string} rawUrl
 * @param {{ skipDnsCheck?: boolean }} [options]
 *   skipDnsCheck: skip resolusi DNS (untuk testing). Default false.
 * @throws {Error} bila URL tidak aman.
 */
export const assertSafeOutboundUrl = async (rawUrl, { skipDnsCheck = false } = {}) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("URL tidak valid.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`Protokol '${parsed.protocol}' tidak diizinkan untuk outbound fetch.`);
  }

  if (!isAllowedHost(parsed.host)) {
    throw new Error(`Host '${parsed.host}' tidak ada di allowlist outbound.`);
  }

  if (skipDnsCheck) return;

  // DNS check — tolak bila resolve ke private IP (cegah DNS rebinding).
  try {
    const { address } = await dnsLookup(parsed.hostname);
    if (isPrivateIp(address)) {
      throw new Error(`Host '${parsed.hostname}' resolve ke IP privat (${address}) — ditolak.`);
    }
  } catch (err) {
    // Wrap DNS error agar konsisten
    if (err.message?.includes("ditolak")) throw err;
    throw new Error(`DNS lookup gagal untuk '${parsed.hostname}': ${err.message}`);
  }
};

/**
 * Fetch dengan timeout + size limit. Wrapper aman untuk fetch outbound.
 *
 * @param {string} url
 * @param {{ timeoutMs?: number, maxBytes?: number }} [options]
 * @returns {Promise<Buffer>}
 */
export const safeFetchBuffer = async (url, { timeoutMs = 5000, maxBytes = 1024 * 1024 } = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    // Pre-check Content-Length jika ada
    const contentLength = response.headers.get("content-length");
    if (contentLength && Number.parseInt(contentLength, 10) > maxBytes) {
      throw new Error(`Response terlalu besar (${contentLength} bytes > ${maxBytes}).`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new Error(`Response terlalu besar (${buffer.length} bytes > ${maxBytes}).`);
    }

    return buffer;
  } finally {
    clearTimeout(timer);
  }
};

// Export untuk testing
export const __testing = { isPrivateIp, isAllowedHost, ALLOWED_HOSTS };
