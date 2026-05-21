# Production Readiness Roadmap — WeSign Backend

**Konteks**: Aplikasi akan dipakai di production prodi kampus dengan **multi-user concurrent**, bukan demo single-user. Railway saat ini untuk pengetesan; deployment final ke **PC Server kampus** (full kontrol resource).

**Status saat ini**: Stable untuk demo single-user (~150 MB idle, ~280 MB peak per sign). Untuk production multi-user perlu fix ber tier:

- **Tier 1 (Critical)**: blocking issues yang akan crash atau bottleneck saat multi-user
- **Tier 2 (Important)**: optimasi yang signifikan reduce cost / improve UX
- **Tier 3 (Nice-to-have)**: polish dan observability untuk operasional jangka panjang

---

## Estimasi Beban Production Prodi Kampus

```
Asumsi prodi (mahasiswa + dosen): 200-500 user
Sign per user per minggu: 2-5 dokumen (TA, surat keterangan, persetujuan, dll)
Total sign rate: 400-2500 sign/minggu = 60-360/hari = 3-15/jam (peak hour)
Concurrent peak: 5-20 user simultaneous (rapat thesis defense, deadline)
Storage data: ~10 GB tahun pertama (dokumen + audit trail PDF)
```

**Karakteristik beban**:
- Burst pattern (rapat / deadline) lebih berat dari load steady
- 80% read (preview, list, dashboard), 20% write (upload, sign, finalize)
- Peak terberat: end-of-semester defense session (50-100 sign dalam 2 jam)

---

## TIER 1 — Critical Fixes (WAJIB sebelum production)

### T1-1. Memory Leak per Sign (8 MB sustained per dokumen)

**Severity**: 🔴 Blocking
**Estimated effort**: 4-6 jam

#### Symptom
Memory naik bertahap tanpa kembali ke baseline setelah operation:
- Single sign: +20 MB delta (turun 0-5 MB) → net **+15 MB sustained**
- Batch 5 dokumen: +40 MB total (~8 MB per dokumen)
- Setelah 100 sign sequential: estimasi RAM bisa naik 800 MB-1 GB

#### Root Cause Analysis

**1. Buffer copies redundant di hot path (`pdfService.generateSignedPdf`)**

```js
// Line ~330: Buffer.from(pdfVisualBytes) — copy dari Uint8Array ke Buffer (double memory)
const pdfWithPlaceholder = plainAddPlaceholder({
  pdfBuffer: Buffer.from(pdfVisualBytes), // <-- copy
  ...
});

// Line ~370: Buffer.from(signedPdfBuffer) — copy lagi di return
return {
  signedFileBuffer: Buffer.from(signedPdfBuffer), // <-- copy lagi
  ...
};
```

**2. Closure retention via `dataUriById` Map**

`buildAuditSigner` + `buildAuditData` capture `dataUriById` Map yang isi base64 string per signature. Saat ada 5+ signature, Map bisa hold ~500 KB-2 MB string yang nempel di V8 heap sampai function selesai.

**3. pdf-lib internal cache**

Font subsetting (Helvetica, HelveticaBold) di-embed lewat `AuditTrailGenerator` — pdf-lib cache subset glyph maps internal. Tidak ada API public untuk clear.

**4. P12 cert buffer cache (intentional)**

`getP12Buffer()` cache module-level. Ini bagian dari BE-1 fix (sebelumnya `fs.readFileSync` per call). **Bukan leak**, tapi nyumbang baseline ~6-10 KB.

#### Solution

**Step 1: Eliminate redundant Buffer copies**

```js
// Sebelum
const pdfWithPlaceholder = plainAddPlaceholder({
  pdfBuffer: Buffer.from(pdfVisualBytes),
  ...
});

// Sesudah - pdfVisualBytes sudah Uint8Array, plainAddPlaceholder accept itu
const pdfWithPlaceholder = plainAddPlaceholder({
  pdfBuffer: pdfVisualBytes,
  ...
});

// Sebelum return - jangan copy
return {
  signedFileBuffer: signedPdfBuffer, // <-- tanpa Buffer.from()
  ...
};
```

**Estimated saving**: ~5-8 MB per sign (size PDF + signed PDF tidak di-double).

**Step 2: Clear references explicit setelah usage**

```js
async generateSignedPdf(documentVersionId, signaturesToEmbed, options = {}) {
  let pdfDoc, pdfBuffer, pdfVisualBytes, signedPdfBuffer;
  const dataUriById = new Map();

  try {
    // ... existing code ...
    return {
      signedFileBuffer: signedPdfBuffer,
      publicUrl: finalUrl,
      accessCode,
      auditTrailBuffer,
    };
  } finally {
    // Clear references untuk hint GC
    pdfDoc = null;
    pdfBuffer = null;
    pdfVisualBytes = null;
    dataUriById.clear();
  }
}
```

**Step 3: Stream upload untuk file besar (kalau pdf >2 MB)**

Daripada:
```js
const finalUrl = await this.fileStorage.uploadFile(signedPath, signedPdfBuffer, ...);
```

Pakai stream:
```js
const stream = Readable.from(signedPdfBuffer);
const finalUrl = await this.fileStorage.uploadStream(signedPath, stream, ...);
// Buffer bisa di-GC lebih cepat
```

#### Validation

Setelah fix, jalankan load test:

```bash
# Tools: autocannon
autocannon -c 5 -d 60 -m POST \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -b @sign-payload.json \
  https://api.wesign.kampus.id/api/signatures/personal

# Expected: 50-100 signs in 60s, RAM should plateau (not unbounded growth)
```

Pre-fix vs post-fix RAM curve:
- Pre-fix: linear growth → 600 MB+ setelah 50 sign
- Post-fix: plateau di ~300-400 MB setelah saturation

---

### T1-2. Concurrent User Saturation Protection

**Severity**: 🔴 Blocking
**Estimated effort**: 3-4 jam

#### Symptom potential
Saat 10+ user concurrent finalize document group:
- RAM spike additive (10 × 280 MB = 2.8 GB peak)
- CPU saturation (signing CPU-bound, antri sequential)
- Response time p99 > 30 detik → timeout
- Service crash atau hang

#### Solution: Sign Queue dengan Semaphore

Implementasi queue untuk batasi concurrent signing:

```js
// src/lib/signQueue.js (file baru)
import { EventEmitter } from 'events';

const MAX_CONCURRENT_SIGNS = parseInt(process.env.MAX_CONCURRENT_SIGNS || '3', 10);
let inFlight = 0;
const waitQueue = [];

export async function acquireSignSlot() {
  if (inFlight < MAX_CONCURRENT_SIGNS) {
    inFlight++;
    return;
  }
  await new Promise((resolve) => waitQueue.push(resolve));
  inFlight++;
}

export function releaseSignSlot() {
  inFlight--;
  const next = waitQueue.shift();
  if (next) next();
}

// Wrap pdfService.generateSignedPdf
export async function withSignSlot(fn) {
  await acquireSignSlot();
  try {
    return await fn();
  } finally {
    releaseSignSlot();
  }
}
```

**Pakai di service**:
```js
// signatureService.js
const result = await withSignSlot(() =>
  this.pdfService.generateSignedPdf(...)
);
```

**Konfigurasi via env**:
```
MAX_CONCURRENT_SIGNS=3   # default; tune based on RAM headroom
```

#### Tuning Guide

| RAM tersedia | MAX_CONCURRENT_SIGNS | Reasoning |
|---|---|---|
| 1 GB | 1 | Sequential safe |
| 2 GB | 2 | Cap protection |
| 4 GB | 3 | Sweet spot |
| 8 GB (kampus) | 4-5 | Moderate parallelism |
| 16 GB+ | 6-8 | Diminishing returns above 8 |

**Bukan hardcoded**: harus env-driven supaya tunable per environment tanpa redeploy.

---

### T1-3. Database Connection Pool Tuning

**Severity**: 🔴 Blocking
**Estimated effort**: 1 jam

#### Issue

Default Prisma `connection_limit` = `num_physical_cpus × 2 + 1`. Untuk Railway 2 vCPU = 5 connection. Saat 20 user concurrent, antri di pool → request timeout 5 detik default.

#### Solution

Set explicit di `DATABASE_URL`:

```
DATABASE_URL="postgresql://user:pass@host:5432/db?connection_limit=20&pool_timeout=20"
```

**Sizing per environment**:

| Environment | connection_limit | pool_timeout | Reason |
|---|---|---|---|
| Railway (2 vCPU) | 10 | 10s | Limited DB, prevent saturation |
| VPS kampus 8 vCPU | 20-30 | 20s | More headroom, longer wait OK |
| Postgres-as-a-service (Neon, Supabase) | check provider limit | 10-20s | Provider-specific |

Hindari set terlalu tinggi: tiap connection ~2-3 MB di Postgres + idle TCP handshake overhead.

---

### T1-4. Rate Limiting Production-Ready

**Severity**: 🟠 High
**Estimated effort**: 2 jam

#### Issue

`express-rate-limit` saat ini in-memory only:
- Tidak share antar instance (kalau scale ke 2+ replicas)
- Reset saat restart
- Bisa di-bypass dengan IP rotation

#### Solution

Sudah ada `rate-limit-redis` di `package.json`. Aktifkan di config:

```js
// src/middleware/rateLimitMiddleware.js
import RedisStore from "rate-limit-redis";
import { getRedisClient } from "../config/redisClient.js";

const redis = getRedisClient();
const baseConfig = {
  windowMs: 15 * 60 * 1000,
  max: 100,
  // Pakai Redis store kalau Redis tersedia, fallback ke memory
  store: redis ? new RedisStore({
    sendCommand: (...args) => redis.sendCommand(args),
  }) : undefined,
};
```

**Config production**:

| Endpoint | Window | Max | Reasoning |
|---|---|---|---|
| `/auth/login` | 15 min | 5 | Brute force protection |
| `/auth/refresh-token` | 1 min | 30 | Tab burst tolerance |
| `/signatures/personal` | 1 min | 10 | CPU-heavy, prevent abuse |
| `/documents/upload` | 1 min | 5 | Bandwidth + storage |
| Default | 15 min | 200 | General API |

---

## TIER 2 — Important Optimizations

### T2-1. Activate `--max-old-space-size` & Cluster Mode

**Severity**: 🟡 Medium
**Estimated effort**: 30 menit

#### Single Process (Railway, VPS dengan limited core)

```bash
# package.json
"start": "node --max-old-space-size=1536 --expose-gc src/app.js"
```

- `--max-old-space-size=1536` (75% dari RAM allocation, sisanya untuk OS + native modules)
- `--expose-gc` enable manual GC trigger di endpoint admin (untuk emergency RAM relief)

#### Multi-Process (VPS kampus 8 cores)

Pakai PM2 cluster mode untuk leverage multi-core:

```bash
# ecosystem.config.cjs
module.exports = {
  apps: [{
    name: 'wesign-backend',
    script: 'src/app.js',
    instances: 4,             // 4 worker untuk 8 cores (sisain 4 untuk DB + system)
    exec_mode: 'cluster',
    node_args: '--max-old-space-size=1536',
    env: { NODE_ENV: 'production' },
    max_memory_restart: '1800M', // auto-restart kalau >1.8 GB
    kill_timeout: 30000,
  }]
};
```

**Caveat**: Cluster mode butuh **stateless application**. Pastikan:
- Session di Redis (sudah)
- Socket.IO pakai Redis adapter (sudah, BE-22)
- File upload tidak di local fs (pakai B2/Supabase, sudah)

---

### T2-2. Memory Profiling & Health Check Endpoint

**Severity**: 🟡 Medium
**Estimated effort**: 2 jam

#### Health endpoint sehat

```js
// src/routes/healthRoutes.js
router.get('/health', (req, res) => {
  const mem = process.memoryUsage();
  const heap = mem.heapUsed / 1024 / 1024;
  const rss = mem.rss / 1024 / 1024;

  res.json({
    status: heap < 1500 ? 'healthy' : 'critical',
    uptime: process.uptime(),
    memory: {
      heapUsed_mb: Math.round(heap),
      rss_mb: Math.round(rss),
      external_mb: Math.round(mem.external / 1024 / 1024),
    },
    timestamp: new Date().toISOString(),
  });
});

// Admin-only manual GC trigger
router.post('/admin/gc', authMiddleware, requireAdmin, (req, res) => {
  if (!global.gc) {
    return res.status(503).json({ error: 'GC not exposed (run with --expose-gc)' });
  }
  const before = process.memoryUsage().heapUsed;
  global.gc();
  const after = process.memoryUsage().heapUsed;
  res.json({
    freed_mb: Math.round((before - after) / 1024 / 1024),
    heap_after_mb: Math.round(after / 1024 / 1024),
  });
});
```

Pakai endpoint ini untuk:
- Railway healthcheck → auto-restart kalau unhealthy
- Monitoring dashboard (Grafana scrape)
- Emergency relief saat RAM tinggi

#### Monitor

Tambah ke `package.json`:

```json
"scripts": {
  "monitor:mem": "node --inspect src/app.js"
}
```

Connect Chrome DevTools → Memory tab → Take heap snapshot, compare sebelum/sesudah load test.

---

### T2-3. Background Job Queue untuk Audit Trail Generation

**Severity**: 🟡 Medium
**Estimated effort**: 4-6 jam

#### Issue

Saat ini `generateSignedPdf` synchronously generate audit trail di akhir flow:
1. Sign PDF (CPU heavy)
2. Generate audit trail PDF (CPU heavy lagi)
3. Upload signed PDF
4. Upload audit trail
5. Return ke user

User tunggu semua step → response time p99 4-6 detik. Step 2+4 (audit trail) bisa di-defer ke background.

#### Solution: BullMQ atau pg-boss

Pakai BullMQ (Redis-backed queue):

```js
// src/queue/auditTrailQueue.js
import { Queue, Worker } from 'bullmq';
import { getRedisClient } from '../config/redisClient.js';

export const auditTrailQueue = new Queue('audit-trail', {
  connection: getRedisClient(),
});

// Worker (jalan di process terpisah atau cluster worker)
new Worker('audit-trail', async (job) => {
  const { signatureId, auditData } = job.data;
  const buffer = await new AuditTrailGenerator().generateSeparate(auditData);
  await uploader.upload(auditData.userId, buffer);
  // Update DB dengan auditTrailUrl
}, { connection: getRedisClient() });
```

**Trade-off**:
- ✅ Response time turun ~30% (p99 dari 4-6 detik → 2.5-4 detik)
- ✅ User experience better (signed PDF available langsung)
- ❌ Audit trail tidak instant — butuh 5-10 detik sebelum link tersedia
- ❌ Operational complexity (perlu monitor queue)

**Rekomendasi**: kerjakan **kalau** load test menunjukkan audit trail jadi bottleneck > 30% response time.

---

### T2-4. CDN untuk Static Assets Frontend

**Severity**: 🟡 Medium
**Estimated effort**: 30 menit

Vercel sudah CDN otomatis. **TIDAK PERLU effort** kecuali:
- Mau pakai Cloudflare di depan Vercel (untuk DDoS protection ekstra)
- Mau ada custom edge function

Bisa di-defer kalau Vercel sudah cukup.

---

### T2-5. Database Read Replica (Optional Phase 2)

**Severity**: 🟡 Medium (kalau scale > 500 user aktif)
**Estimated effort**: 4 jam

PostgreSQL master-replica setup:
- Master: write (sign, upload, finalize)
- Replica: read-heavy (dashboard, list, preview)

Prisma middleware route:
```js
prisma.$use(async (params, next) => {
  if (['findMany', 'findUnique', 'count'].includes(params.action)) {
    // Route to replica
  }
  return next(params);
});
```

**Bukan urgent** untuk prodi 200-500 user. Pertimbangkan kalau load > 100 req/detik sustained.

---

## TIER 3 — Nice-to-Have (Polish)

### T3-1. APM (Application Performance Monitoring)

**Tools** (gratis untuk small project):
- **Sentry** (5K events/bulan free) — error tracking
- **Datadog Free** (limited) — metrics + logs
- **Self-hosted**: Grafana + Prometheus + Loki

**Yang penting di-monitor**:
- p50/p95/p99 response time per endpoint
- Memory growth rate
- Error rate per route
- Database query duration
- Redis hit/miss ratio
- Concurrent signing count

### T3-2. Structured Logging Migration

Migrate dari `console.log/warn/error` ke Pino/Winston (sudah ada Winston di deps).

```js
// Sebelum
console.warn('[apiFetch] 401 detected');

// Sesudah
logger.warn({ event: 'auth.401_detected', endpoint, userId }, '401 detected');
```

Manfaat:
- JSON structured → parseable di log aggregator
- Log level filtering (production: warn+)
- Request correlation ID (trace request flow)

### T3-3. Backup Strategy

**Database**:
- Daily snapshot ke S3/B2 (kalau hosting di kampus PC server)
- Point-in-Time Recovery setup (kalau pakai managed Postgres)
- Test restore quarterly

**File storage**:
- Backblaze B2 sudah punya versioning bawaan
- Setup retention policy: keep 30 days

**Konfigurasi backup script** (untuk PC server kampus):
```bash
# /etc/cron.d/wesign-backup
0 2 * * * postgres pg_dump $DB_URL | gzip > /backup/wesign-$(date +\%Y\%m\%d).sql.gz
0 3 * * 0 find /backup -name "*.sql.gz" -mtime +30 -delete
```

### T3-4. Disaster Recovery Plan

Document untuk operational handover:

| Skenario | Recovery Step | RTO | RPO |
|---|---|---|---|
| Backend crash | PM2 auto-restart | 30 detik | 0 |
| DB corruption | Restore latest backup | 30 menit | 24 jam |
| VPS down | Spin up new VPS dari IaC | 1 jam | 24 jam |
| Storage (B2) outage | Read-only mode + alert admin | hours | depend on B2 |

---

## Migrasi ke PC Server Kampus — Checklist

### Hardware Recommended

```
CPU: 4-8 cores (Intel Xeon / AMD EPYC older gen ok)
RAM: minimum 8 GB, recommended 16 GB
Storage: 500 GB SSD (data + 30 days backup)
Network: minimum 100 Mbps to LAN, 50 Mbps to internet
OS: Ubuntu 22.04 LTS atau 24.04 LTS
```

### Software Stack

```bash
# Install
- Node.js 22 LTS (via nvm)
- PostgreSQL 16
- Redis 7 (kalau tidak pakai Upstash)
- Nginx (reverse proxy + SSL)
- PM2 (process manager)
- certbot (Let's Encrypt SSL)
- ufw (firewall)
- fail2ban (SSH protection)
```

### Network Setup

```
Domain: api.wesign.kampus.id (subdomain prodi)
SSL: Let's Encrypt auto-renew
Reverse proxy: Nginx → http://localhost:3000
Static IP: dari kampus IT
DDoS: Cloudflare proxy (free tier ok)
```

### Migration Sequence

1. **Setup PC Server** (Day 1)
   - Install OS + base packages
   - Configure firewall, SSH key, fail2ban
   - Install Node 22, Postgres 16, Redis, Nginx, PM2

2. **Database Migration** (Day 2)
   - Backup Railway Postgres
   - Restore to PC server Postgres
   - Run `prisma migrate deploy` to verify schema

3. **Application Deploy** (Day 3)
   - Clone repo, `npm ci`, build
   - Setup `.env` production (semua env Railway → PC)
   - PM2 start dengan ecosystem.config.cjs
   - Test health endpoint

4. **Frontend Cutover** (Day 4)
   - Update `VITE_API_BASE_URL` di Vercel → `https://api.wesign.kampus.id`
   - Test full flow signing
   - Update CORS allowed origins di backend

5. **Monitoring & Cleanup** (Day 5)
   - Setup APM (Sentry / Grafana)
   - Setup backup cron
   - Decommission Railway service (keep DB snapshot for 30 days)

### Rollback Plan

Kalau cutover bermasalah:
- Revert Vercel env to Railway URL (5 menit)
- Document issue, fix di staging server, re-attempt cutover
- Railway tetap jalan parallel selama 1 minggu setelah cutover

---

## Quick Wins — Bisa Aktifkan SEKARANG di Railway (tanpa ubah code)

### QW-1. Set NODE_ENV=production

Cek di Railway env: `NODE_ENV=production`. Pastikan **set**, bukan kosong atau "development".

Effect:
- Express skip view caching warm-up
- Pino/Winston log level production
- `errorHandler` hide stack trace dari response (security)

### QW-2. Set Node.js heap limit via env

Di Railway → Variables → tambah:
```
NODE_OPTIONS=--max-old-space-size=400
```

(400 MB untuk Railway Free Trial 0.5 GB RAM, sisain 100 MB untuk OS + Prisma engine + native modules)

Untuk Hobby plan / VPS kampus, naikkan ke `1536` atau `3072`.

### QW-3. Aktifkan Gzip compression di Express

Cek `app.js` apakah ada `compression()` middleware. Kalau belum, tambah:
```js
import compression from 'compression';
app.use(compression());
```

Effect: response size turun ~70% untuk JSON, lebih ramah bandwidth Railway 4 GB egress limit.

### QW-4. Set rate limit lebih ketat untuk auth endpoint

Sudah ada `authRateLimiter`. Pastikan `max: 5` per `windowMs: 15 * 60 * 1000` untuk login. Kalau belum strict, update di `rateLimitMiddleware.js`.

### QW-5. Connection pool tuning via DATABASE_URL

Update di Railway env:
```
DATABASE_URL="postgresql://...?connection_limit=15&pool_timeout=10"
```

(Railway PG limit 100 connections, kasih app 15-20 supaya ada headroom untuk migration / backup tools)

---

## Decision Matrix — Mana yang Diprioritaskan

| Prioritas | Item | When to do |
|---|---|---|
| 1 | T1-1 Memory leak fix | Sebelum production go-live |
| 2 | T1-3 DB connection pool | Bisa sekarang via env |
| 3 | T1-2 Concurrent sign queue | Sebelum deploy ke kampus PC |
| 4 | T2-1 max-old-space-size + cluster | Saat migrasi ke kampus PC |
| 5 | T1-4 Rate limit Redis store | Saat migrasi ke kampus PC |
| 6 | QW-1..QW-5 | **NOW** (zero code change) |
| 7 | T2-2 Health & GC endpoint | Bersama T1-1 |
| 8 | T2-3 Audit trail queue | Phase 2 (kalau load tinggi) |
| 9 | T3-1..T3-4 | Phase 3 (operational) |

---

## Test Plan — Validasi Production Readiness

### Load Test Scenario

```bash
# Tools: k6 atau autocannon
# Scenario 1: Single endpoint stress
autocannon -c 10 -d 60 https://api.wesign.kampus.id/api/health

# Scenario 2: Realistic mix (login + dashboard + sign)
# Pakai k6 dengan scripted scenario

# Expected hasil:
# - Error rate < 1%
# - p95 < 2 detik
# - p99 < 5 detik
# - RAM tidak unbounded growth
# - CPU < 70% sustained
```

### Soak Test

Run load 20% peak selama 24 jam:
```bash
autocannon -c 5 -d 86400 -m POST ...
```

**Expected**:
- RAM plateau (stable di angka tertentu, bukan terus naik)
- No memory leak detection di heap snapshot
- DB connections stable di pool limit
- Redis cache hit ratio > 80%

### Failure Scenarios to Test

1. Backend OOM kill → PM2 auto-restart, downtime < 30s
2. DB connection lost → graceful retry, no data loss
3. Redis down → fallback ke no-cache mode, no crash
4. B2 storage timeout → retry with exponential backoff

---

## Cost Comparison: Railway vs PC Server Kampus

### Railway (Pro plan, untuk reference)

| Item | Cost/bulan |
|---|---|
| Compute (Pro) | $20 base + usage |
| Postgres | $0.50/GB storage + $0.10/GB bandwidth |
| Redis (Upstash REST) | $0 (free tier) atau $10/bulan paid |
| Domain | $0 (railway.app subdomain) |
| **Total estimasi 200-500 user** | **$30-50/bulan** ≈ Rp 500-800rb |

### PC Server Kampus (yang akan dipakai)

| Item | Cost/bulan |
|---|---|
| Hardware | Rp 0 (dari kampus) |
| Listrik 24/7 (~50W) | Rp 50-80rb |
| Internet (sudah ada) | Rp 0 |
| Domain `.id` / `.ac.id` | Rp 5-15rb (annual) |
| SSL Let's Encrypt | Rp 0 |
| **Total** | **Rp 50-100rb/bulan** |

**Saving**: ~Rp 400-700rb/bulan vs cloud setup.

**Trade-off**: butuh effort operasional (backup, monitoring, security patches), tapi worth it untuk skala prodi internal.

---

## Notes Operasional untuk Maintenance

### Restart Schedule

PM2 cron-restart tiap 6 jam (refresh memory + cache):
```
0 */6 * * * pm2 restart wesign-backend
```

Atau `max_memory_restart` di ecosystem (recommended):
```js
max_memory_restart: '1800M'
```

### Monitoring Alerts

Setup alert (via PM2 + email/Slack atau Grafana):
- Memory > 90% → warning
- Memory > 95% → critical (auto-restart)
- Error rate > 5% → notify admin
- Response time p99 > 10s → notify admin
- Disk usage > 80% → cleanup audit trail / old logs

### Logs Rotation

Pakai `logrotate` di Linux:
```
/var/log/wesign/*.log {
    daily
    rotate 14
    compress
    delaycompress
    missingok
    notifempty
}
```

Atau PM2 built-in:
```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 100M
pm2 set pm2-logrotate:retain 14
```

---

## Risk Register

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Memory leak crash di peak | High | Severe | T1-1 fix + max_memory_restart |
| DB connection exhausted | Medium | Severe | T1-3 pool tuning |
| Redis cache stampede | Low | Medium | Singleflight pattern (sudah di sprint Redis Phase 3) |
| Concurrent sign timeout | High | Medium | T1-2 sign queue |
| Disk full di PC server | Medium | High | Logrotate + audit trail TTL |
| SSL cert expired | Low | Medium | Certbot auto-renew + monitoring |
| DDoS attack | Low | Severe | Cloudflare proxy + rate limit |
| Data loss tanpa backup | Low | Catastrophic | Daily backup cron + offsite copy |

---

## Sign-Off Checklist Pre-Production

Sebelum announce launch ke prodi, pastikan:

- [ ] T1-1 Memory leak fix verified via 1-hour soak test
- [ ] T1-2 Sign queue active dengan MAX_CONCURRENT_SIGNS sesuai RAM
- [ ] T1-3 DB pool tuned berdasarkan benchmark
- [ ] T1-4 Rate limit Redis store active
- [ ] PM2 cluster mode jalan dengan 4 instance (kalau VPS 8 cores)
- [ ] Health endpoint return 200 dan metrics akurat
- [ ] Backup cron jalan dan tested restore
- [ ] SSL cert valid dan auto-renew configured
- [ ] DNS A record point ke PC server IP
- [ ] Frontend CORS update ke domain final
- [ ] Monitoring dashboard accessible (Grafana / Sentry)
- [ ] Documentation handover untuk admin kampus
- [ ] Disaster recovery plan dokumented

---

**Last updated**: 2026-05-22
**Owner**: Backend Team
**Review cycle**: setelah load test, sebelum final cutover
