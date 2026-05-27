import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

dotenv.config({ override: true });

const REQUIRED = [
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_KEY",
];

const bucketName = process.env.SUPABASE_BUCKET || process.env.SUPABASE_BUCKET_NAME;

function fail(message) {
  console.error(`[FAIL] ${message}`);
  process.exitCode = 1;
}

function pass(message) {
  console.log(`[OK] ${message}`);
}

function info(message) {
  console.log(`[INFO] ${message}`);
}

function decodeJwtPayload(token) {
  const [, payload] = String(token || "").split(".");
  if (!payload) return null;
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
}

function maskProjectUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname}`;
  } catch {
    return "<invalid-url>";
  }
}

function getProjectRefFromUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host.endsWith(".supabase.co") ? host.split(".")[0] : null;
  } catch {
    return null;
  }
}

function assertJwt(name, token, expectedRole, expectedRef) {
  const payload = decodeJwtPayload(token);
  if (!payload) {
    fail(`${name} bukan JWT valid.`);
    return null;
  }

  if (payload.role !== expectedRole) {
    fail(`${name} role '${payload.role}' tidak sesuai, expected '${expectedRole}'.`);
  } else {
    pass(`${name} role = ${expectedRole}.`);
  }

  if (expectedRef && payload.ref !== expectedRef) {
    fail(`${name} project ref '${payload.ref}' tidak sama dengan SUPABASE_URL '${expectedRef}'.`);
  } else if (expectedRef) {
    pass(`${name} project ref cocok dengan SUPABASE_URL.`);
  }

  if (typeof payload.exp === "number") {
    const expiresAt = new Date(payload.exp * 1000);
    info(`${name} exp: ${expiresAt.toISOString()}`);
  }

  return payload;
}

async function requestJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { res, body };
}

async function testRestEndpoint(supabaseUrl, key, label) {
  const endpoint = `${supabaseUrl.replace(/\/$/, "")}/rest/v1/`;

  const attempts = [
    {
      name: "apikey only",
      headers: { apikey: key },
    },
    {
      name: "apikey + bearer",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
      },
    },
  ];

  const failures = [];
  for (const attempt of attempts) {
    const { res, body } = await requestJson(endpoint, attempt.headers);
    if (res.ok) {
      pass(`${label} diterima oleh REST API (${res.status}, ${attempt.name}).`);
      return;
    }

    const message =
      typeof body === "object" && body
        ? body.message || body.error || JSON.stringify(body)
        : String(body || res.statusText);
    failures.push(`${attempt.name}: ${res.status} ${message}`);
  }

  fail(`${label} ditolak REST API: ${failures.join(" | ")}`);
}

async function testAuthSettings(supabaseUrl, key, label) {
  const endpoint = `${supabaseUrl.replace(/\/$/, "")}/auth/v1/settings`;
  const { res, body } = await requestJson(endpoint, { apikey: key });

  if (res.ok) {
    pass(`${label} diterima oleh Auth API (${res.status}).`);
    return;
  }

  const message =
    typeof body === "object" && body
      ? body.message || body.error || JSON.stringify(body)
      : String(body || res.statusText);
  fail(`${label} ditolak Auth API (${res.status}): ${message}`);
}

async function probeRestSchema(supabaseUrl, serviceKey) {
  const endpoint = `${supabaseUrl.replace(/\/$/, "")}/rest/v1/users?select=id&limit=1`;
  const { res, body } = await requestJson(endpoint, {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  });

  if (res.ok) {
    pass("REST schema probe: tabel public.users terbaca.");
    return;
  }

  const message =
    typeof body === "object" && body
      ? body.message || body.error || JSON.stringify(body)
      : String(body || res.statusText);

  info(`REST schema probe warning (${res.status}): ${message}`);
  info("Jika ini project Supabase baru, jalankan/migrate schema Prisma sebelum dipakai production.");
}

async function testStorageServiceKey(supabaseUrl, serviceKey, bucket) {
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: buckets, error: listError } = await supabase.storage.listBuckets();
  if (listError) {
    fail(`SUPABASE_SERVICE_KEY gagal list bucket: ${listError.message}`);
    return;
  }
  pass(`SUPABASE_SERVICE_KEY bisa mengakses Storage API (${buckets.length} bucket terbaca).`);

  if (!bucket) {
    fail("SUPABASE_BUCKET / SUPABASE_BUCKET_NAME belum diset.");
    return;
  }

  const found = buckets.some((item) => item.name === bucket);
  if (!found) {
    fail(`Bucket '${bucket}' tidak ditemukan oleh service key.`);
    return;
  }

  pass(`Bucket '${bucket}' ditemukan.`);
}

async function main() {
  console.log("Supabase config check");
  console.log("=====================");

  for (const name of REQUIRED) {
    if (!process.env[name]) fail(`${name} belum diset.`);
    else pass(`${name} tersedia.`);
  }

  if (!bucketName) fail("SUPABASE_BUCKET / SUPABASE_BUCKET_NAME belum diset.");
  else pass("SUPABASE_BUCKET tersedia.");

  if (process.exitCode) return;

  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;
  const projectRef = getProjectRefFromUrl(supabaseUrl);

  info(`Project URL: ${maskProjectUrl(supabaseUrl)}`);
  if (projectRef) info(`Project ref dari URL: ${projectRef}`);

  assertJwt("SUPABASE_ANON_KEY", anonKey, "anon", projectRef);
  assertJwt("SUPABASE_SERVICE_KEY", serviceKey, "service_role", projectRef);
  if (process.exitCode) return;

  await testAuthSettings(supabaseUrl, anonKey, "SUPABASE_ANON_KEY");
  await testAuthSettings(supabaseUrl, serviceKey, "SUPABASE_SERVICE_KEY");
  await testRestEndpoint(supabaseUrl, serviceKey, "SUPABASE_SERVICE_KEY");
  await testStorageServiceKey(supabaseUrl, serviceKey, bucketName);
  await probeRestSchema(supabaseUrl, serviceKey);

  if (!process.exitCode) {
    console.log("=====================");
    pass("Semua Supabase config check lulus.");
  }
}

main().catch((error) => {
  fail(`Unexpected error: ${error.message}`);
});
