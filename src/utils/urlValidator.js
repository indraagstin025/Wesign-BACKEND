/**
 * @file urlValidator.js
 * @description Safe outbound URL validation to prevent SSRF.
 */

import dns from "node:dns";
import { promisify } from "node:util";

const dnsLookup = promisify(dns.lookup);

const buildAllowedHosts = () => {
  const hosts = new Set([
    "f000.backblazeb2.com",
    "f001.backblazeb2.com",
    "f002.backblazeb2.com",
    "f003.backblazeb2.com",
    "f004.backblazeb2.com",
    "f005.backblazeb2.com",
    "backblazeb2.com",
  ]);

  const b2Endpoint = process.env.B2_ENDPOINT || process.env.BACKBLAZE_S3_ENDPOINT;
  if (b2Endpoint) {
    try {
      hosts.add(new URL(b2Endpoint).host);
    } catch {
      /* ignore malformed env */
    }
  }

  if (process.env.SUPABASE_URL) {
    try {
      hosts.add(new URL(process.env.SUPABASE_URL).host);
    } catch {
      /* ignore malformed env */
    }
  }

  if (process.env.OUTBOUND_HOST_ALLOWLIST) {
    process.env.OUTBOUND_HOST_ALLOWLIST.split(",")
      .map((host) => host.trim())
      .filter(Boolean)
      .forEach((host) => hosts.add(host));
  }

  return hosts;
};

const ALLOWED_HOSTS = buildAllowedHosts();

const isAllowedHost = (host) => {
  if (ALLOWED_HOSTS.has(host)) return true;
  for (const allowed of ALLOWED_HOSTS) {
    if (host.endsWith(`.${allowed}`)) return true;
  }
  return false;
};

const parseIpv4 = (ip) => {
  const parts = ip.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return null;
  return parts;
};

const isPrivateIpv4 = (ip) => {
  const parts = parseIpv4(ip);
  if (!parts) return true;

  const [a, b] = parts;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    a === 0 ||
    a >= 224
  );
};

const isPrivateIpv6 = (ip) => {
  const lower = ip.toLowerCase();
  if (lower.startsWith("::ffff:")) {
    return isPrivateIp(lower.substring(7));
  }

  return (
    lower === "::1" ||
    lower === "::" ||
    lower.startsWith("fe80:") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd")
  );
};

const isPrivateIp = (ip) => {
  if (!ip) return false;
  return ip.includes(".") ? isPrivateIpv4(ip) : isPrivateIpv6(ip);
};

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

  try {
    const { address } = await dnsLookup(parsed.hostname);
    if (isPrivateIp(address)) {
      throw new Error(`Host '${parsed.hostname}' resolve ke IP privat (${address}) - ditolak.`);
    }
  } catch (err) {
    if (err.message?.includes("ditolak")) throw err;
    throw new Error(`DNS lookup gagal untuk '${parsed.hostname}': ${err.message}`, { cause: err });
  }
};

export const safeFetchBuffer = async (url, { timeoutMs = 5000, maxBytes = 1024 * 1024 } = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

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

export const __testing = { isPrivateIp, isAllowedHost, ALLOWED_HOSTS };
