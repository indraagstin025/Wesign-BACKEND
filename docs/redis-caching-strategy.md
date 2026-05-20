# Strategi Cache Redis — Backend DigiSign

**Project:** Backend-DigiSign
**Tanggal:** 18 Mei 2026
**Status:** Planning — siap eksekusi
**Estimasi total:** 12-16 jam (3 phase)

---

## Status Saat Ini

Redis sudah ada di backend, **tapi belum dipakai untuk cache data** — hanya untuk Socket.IO adapter (cluster mode).

| Komponen | Status | Lokasi |
|----------|--------|--------|
| Socket.IO Redis adapter | ✅ Active (multi-instance support) | `src/socket/socketHandler.js` |
| Signed URL cache (Backblaze/Supabase) | ⚠️ In-memory `Map` (single-instance only) | `src/services/signatureAssetService.js:14` |
| CSRF token storage | ⚠️ In-memory `Map` (multi-instance break — explicit di komentar code) | `src/middleware/csrfMiddleware.js:24` |
| Database query cache | ❌ Tidak ada |
| Status counts cache | ❌ Tidak ada (4× cascade query setiap dashboard load) |
| Refresh token blacklist | ❌ Tidak ada (implement DB-only) |

**Implication**: Setiap horizontal scale (lebih dari 1 instance) akan break CSRF validation, dan signed URL HMAC compute duplicated antar instance.

---

## Use Case Cache (Prioritized)

### Tier 1 — Wajib (high frequency reads + cost-saving)

| Use Case | TTL | Key Pattern | Alasan |
|----------|-----|-------------|--------|
| Signed URL Backblaze/Supabase | 24h | `signurl:{storageKey}` | HMAC compute setiap request, sudah ada in-memory cache. Pindah ke Redis = shared antar instance |
| User profile | 5 min | `user:{userId}:profile` | `/users/me` di-call di setiap halaman |
| User quota | 5 min | `user:{userId}:quota` | Backend Sprint 4 [L-4](./code-review/04-low.md#l-4) — getTrendsStats sudah di-cache, quota juga harus |
| CSRF token storage | 30 min | `csrf:{userId}` | In-memory hari ini → multi-instance break |
| Document list (paginated) | 1-2 min | `docs:{userId}:p{page}:s{status}:q{searchHash}` | Pagination cache untuk reduce DB hit |
| Document status counts | 1-2 min | `counts:docs:{userId}` | Backend [M-1](./code-review/03-medium.md#m-1) — 4× DB cascade per page load |
| Package status counts | 1-2 min | `counts:packages:{userId}` | Sama issue dengan docs |
| Group detail + members | 2-5 min | `group:{groupId}:detail`, `group:{groupId}:members` | Multi-user di same group → repeat query |

### Tier 2 — Nice to Have

| Use Case | TTL | Key Pattern |
|----------|-----|-------------|
| Refresh token revocation list | sampai exp | `revoked:{tokenJti}` |
| Document type whitelist (`/api/documents/types`) | 1 jam | `doc:types:list` (global) |
| Audit trail signed URL | 6h | `audit:url:{docId}:{versionId}` |
| User picture history | 5 min | `user:{userId}:pictures` |

### Tier 3 — Tidak Cache

- ❌ Audit logs (write-heavy, retention-driven, query rare)
- ❌ Signature mutations (real-time, harus fresh)
- ❌ Group invitations (one-time use, low traffic)
- ❌ Login attempts (security-sensitive, harus konsisten)

---

## Pattern Cache yang Direkomendasikan

### A. Cache-Aside (Lazy Load)

Default pattern untuk most read-heavy resources.

```js
// src/lib/cache.js (baru)
import { createClient } from 'redis';

let client = null;

export async function initCache() {
  if (client) return client;
  if (!process.env.REDIS_URL) {
    console.warn('[cache] REDIS_URL not set, cache disabled');
    return null;
  }
  client = createClient({
    url: process.env.REDIS_URL,
    socket: {
      tls: process.env.REDIS_URL.startsWith('rediss://'),
      rejectUnauthorized: false,
    },
  });
  client.on('error', (err) => console.error('[cache] redis error:', err));
  await client.connect();
  console.log('✅ [cache] Redis connected');
  return client;
}

export function getClient() { return client; }

/**
 * Cache-aside helper. Kalau Redis down, fallback ke source langsung.
 */
export async function cacheAside(key, fn, ttlSeconds = 300) {
  if (!client) return fn();

  try {
    const cached = await client.get(key);
    if (cached) return JSON.parse(cached);
  } catch (err) {
    console.warn('[cache] read fail, fallback to source:', err.message);
  }

  const value = await fn();

  try {
    await client.setEx(key, ttlSeconds, JSON.stringify(value));
  } catch (err) {
    console.warn('[cache] write fail:', err.message);
  }

  return value;
}

export async function invalidate(key) {
  if (!client) return;
  try { await client.del(key); }
  catch (err) { console.warn('[cache] invalidate fail:', err.message); }
}

export async function invalidatePattern(pattern) {
  if (!client) return;
  try {
    const stream = client.scanIterator({ MATCH: pattern, COUNT: 100 });
    for await (const key of stream) {
      await client.del(key);
    }
  } catch (err) {
    console.warn('[cache] invalidatePattern fail:', err.message);
  }
}
```

### B. Write-Through Invalidation

Untuk write yang harus immediately reflect:

```js
async updateProfile(userId, data) {
  const updated = await prisma.user.update({ where: { id: userId }, data });
  await invalidate(`user:${userId}:profile`);
  return updated;
}
```

### C. Tag-Based Invalidation (untuk relasi kompleks)

Misal grup di-update → invalidate semua user yang affected:

```js
async invalidateGroup(groupId) {
  await invalidate(`group:${groupId}:detail`);
  await invalidate(`group:${groupId}:members`);
  await invalidatePattern(`groups:user:*:list`);
  // SCAN bukan KEYS — non-blocking di production besar
}
```

---

## Phase 1 — Quick Wins (3-4 jam)

**Branch:** `feat/redis-cache-phase-1`

### Progress Tracker

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| P1-1 | Setup `src/lib/cache.js` dengan Redis client + fallback | ⬜ Belum | `src/lib/cache.js` (baru) | 30 min | — |
| P1-2 | Migrate signedUrlCache (Map) → Redis | ⬜ Belum | `src/services/signatureAssetService.js` | 1 jam | — |
| P1-3 | Migrate CSRF token storage (Map) → Redis | ⬜ Belum | `src/middleware/csrfMiddleware.js` | 1 jam | — |
| P1-4 | Cache user profile + quota | ⬜ Belum | `src/services/userService.js` | 1-1.5 jam | — |

### Validation Checklist

- [ ] Redis connect log "✅ [cache] Redis connected" muncul saat startup
- [ ] Restart instance → signedUrlCache survive (sebelumnya hilang)
- [ ] Run 2 instance → CSRF token issue di instance A valid di instance B
- [ ] User profile fetch `/users/me`: 1st call ~50ms (DB), 2nd call <5ms (cache)
- [ ] Update profile → invalidate cache → next fetch return data baru
- [ ] Redis down (kill server) → app tetap jalan (fallback to DB), no crash

### Detail Implementation

#### P1-2: Migrate `signedUrlCache`

Sebelum:
```js
// src/services/signatureAssetService.js
const signedUrlCache = new Map();
const getCachedSignedUrl = async (fileStorage, storageKey) => {
  const cached = signedUrlCache.get(storageKey);
  if (cached && cached.expiresAt > Date.now()) return cached.url;
  const url = await fileStorage.getSignedUrl(storageKey, SIGNED_URL_TTL_SECONDS);
  signedUrlCache.set(storageKey, { url, expiresAt: Date.now() + CACHE_TTL_MS });
  return url;
};
```

Sesudah:
```js
import { cacheAside, invalidate } from '../lib/cache.js';

const SIGNED_URL_CACHE_TTL = 24 * 60 * 60; // 24 jam
const SIGNED_URL_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 hari

const getCachedSignedUrl = async (fileStorage, storageKey) => {
  return cacheAside(
    `signurl:${storageKey}`,
    () => fileStorage.getSignedUrl(storageKey, SIGNED_URL_TTL_SECONDS),
    SIGNED_URL_CACHE_TTL
  );
};

// Saat asset dihapus:
async deleteAsset(userId, id) {
  // ...
  await invalidate(`signurl:${asset.storageKey}`);
  // ... existing logic
}
```

#### P1-3: Migrate CSRF tokens

Sebelum:
```js
// src/middleware/csrfMiddleware.js
const validTokens = new Map();
// Trade-off: token yang di-issue di instance A tidak valid di instance B
```

Sesudah:
```js
import { getClient } from '../lib/cache.js';
import crypto from 'crypto';

const CSRF_TTL = 30 * 60; // 30 menit

export async function issueCsrfToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const client = getClient();
  if (client) {
    await client.setEx(`csrf:${userId}:${token}`, CSRF_TTL, '1');
  }
  return token;
}

export async function validateCsrfToken(userId, token) {
  if (!token) return false;
  const client = getClient();
  if (!client) return true; // Fallback: skip CSRF kalau Redis down (atau pakai in-memory backup)
  
  const exists = await client.get(`csrf:${userId}:${token}`);
  return exists === '1';
}

export async function revokeCsrfTokens(userId) {
  const client = getClient();
  if (!client) return;
  const stream = client.scanIterator({ MATCH: `csrf:${userId}:*`, COUNT: 100 });
  for await (const key of stream) {
    await client.del(key);
  }
}
```

#### P1-4: Cache user profile + quota

```js
// src/services/userService.js
import { cacheAside, invalidate } from '../lib/cache.js';

const USER_PROFILE_TTL = 300; // 5 menit
const USER_QUOTA_TTL = 300;

export async function getMyProfile(userId) {
  return cacheAside(
    `user:${userId}:profile`,
    () => prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, phoneNumber: true, ... }
    }),
    USER_PROFILE_TTL
  );
}

export async function getUserQuota(userId) {
  return cacheAside(
    `user:${userId}:quota`,
    () => /* existing quota calculation logic */,
    USER_QUOTA_TTL
  );
}

export async function updateProfile(userId, data) {
  const updated = await prisma.user.update({ where: { id: userId }, data });
  await invalidate(`user:${userId}:profile`);
  return updated;
}
```

---

## Phase 2 — Reduce DB Load (5-6 jam)

**Branch:** `feat/redis-cache-phase-2`

### Progress Tracker

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| P2-1 | Cache document list (paginated) per filter | ✅ Selesai | `src/application/documents/DocumentUseCases.js` | 1.5 jam | `974f4d7` |
| P2-2 | Cache package list (paginated) per filter | ✅ Selesai | `src/application/packages/PackageUseCases.js` | 1.5 jam | `974f4d7` |
| P2-3 | Cache document status counts (4× cascade → 1) | ✅ Covered by BE-2 | `src/services/dashboardService.js` | — | `ad78bfd` |
| P2-4 | Cache package status counts | ✅ Covered by BE-2 | `src/services/dashboardService.js` | — | `ad78bfd` |
| P2-5 | Cache document type whitelist (global) | ✅ N/A | `src/config/constants.js` | — | (static const, no DB query) |

### Validation Checklist

- [ ] Dashboard load: total query < 5 (sebelumnya: 8-10)
- [ ] Page load < 1s di Slow 3G (sebelumnya: 2-3s)
- [ ] Update document → cache invalidate untuk owner + pagination key
- [ ] Status count benar setelah create/delete document
- [ ] Document type whitelist cache 1 jam, refresh otomatis

### Detail Implementation

#### P2-1: Cache document list

```js
// Hash search query untuk key safety
import crypto from 'crypto';

function hashFilters(filters) {
  return crypto
    .createHash('md5')
    .update(JSON.stringify(filters))
    .digest('hex')
    .slice(0, 8);
}

const DOCS_LIST_TTL = 60; // 1 menit (write biasa, prefer fresher)

export async function findAllDocuments(userId, { page, limit, status, search }) {
  const filterHash = hashFilters({ status, search });
  const key = `docs:${userId}:p${page}:l${limit}:f${filterHash}`;

  return cacheAside(
    key,
    async () => {
      // existing pagination logic
      const [data, total] = await Promise.all([
        prisma.document.findMany({...}),
        prisma.document.count({...}),
      ]);
      return { data, meta: { total, page, limit, totalPages: Math.ceil(total/limit) } };
    },
    DOCS_LIST_TTL
  );
}

// Saat create/update/delete:
async function invalidateDocsList(userId) {
  await invalidatePattern(`docs:${userId}:*`);
}
```

#### P2-3: Cache document counts

Sebelum (4× cascade):
```js
const [all, draft, completed, archived] = await Promise.all([
  countDocuments(userId, ''),
  countDocuments(userId, 'draft'),
  countDocuments(userId, 'completed'),
  countDocuments(userId, 'archived'),
]);
```

Sesudah (1 cached call):
```js
async function getDocumentCounts(userId) {
  return cacheAside(
    `counts:docs:${userId}`,
    async () => {
      const grouped = await prisma.document.groupBy({
        by: ['status'],
        where: { ownerId: userId, deletedAt: null },
        _count: true,
      });
      const counts = grouped.reduce((acc, g) => {
        acc[g.status.toLowerCase()] = g._count;
        return acc;
      }, { draft: 0, completed: 0, archived: 0, all: 0 });
      counts.all = Object.values(counts).reduce((a, b) => a + b, 0) - counts.all;
      return counts;
    },
    60 // 1 menit
  );
}
```

Frontend bisa pakai endpoint `GET /api/documents/counts` (baru) untuk replace 4× cascade. Lihat documents review M-1 + packages review M-1.

---

## Phase 3 — Advanced (kalau scale terbukti perlu) (4-6 jam)

**Branch:** `feat/redis-cache-phase-3`

### Progress Tracker

| ID | Issue | Status | File Utama | Effort | Commit |
|----|-------|--------|------------|--------|--------|
| P3-1 | Cache group detail + members (cross-user shared) | ✅ Selesai | `src/services/groupService.js` | 1.5 jam | `2e74adf` |
| P3-2 | Refresh token revocation list | ✅ Covered | `src/repository/prisma/PrismaAuthRepository.js` | — | (DB-level isRevoked + grace period detection) |
| P3-3 | Rate limiting per user/IP (shared store) | ✅ Selesai | `src/middleware/rateLimitMiddleware.js` | 1.5 jam | `2e74adf` |
| P3-4 | Audit trail signed URL cache | ✅ Selesai | `src/application/documents/DocumentUseCases.js` | 30 min | `2e74adf` |
| P3-5 | User picture history cache | ✅ Selesai | `src/services/userService.js` | 30 min | `2e74adf` |

### Validation Checklist

- [ ] 5 user di same group, fetch detail bersamaan → 1 DB query (cache hit lain)
- [ ] Logout → refresh token revoked, tidak bisa di-pakai ulang
- [ ] Rate limiting 100 req/menit per user — endpoint heavy ter-throttle
- [ ] Audit trail PDF preview pakai cached signed URL (skip HMAC)

### Detail Implementation

#### P3-1: Group detail cache

```js
const GROUP_TTL = 180; // 3 menit (group changes infrequent)

export async function getGroupDetail(groupId) {
  return cacheAside(
    `group:${groupId}:detail`,
    () => prisma.group.findUnique({
      where: { id: groupId },
      include: { members: { include: { user: true } } },
    }),
    GROUP_TTL
  );
}

// Saat invitations/kick/update:
async function invalidateGroup(groupId) {
  await invalidate(`group:${groupId}:detail`);
  await invalidate(`group:${groupId}:members`);
  await invalidatePattern(`groups:user:*:list`); // affects all member's group list
}
```

#### P3-2: Refresh token revocation

```js
// Saat logout:
async function logout(userId, refreshToken) {
  const decoded = jwt.decode(refreshToken);
  const ttlSec = decoded.exp - Math.floor(Date.now() / 1000);
  if (ttlSec > 0) {
    const client = getClient();
    if (client) {
      await client.setEx(`revoked:${decoded.jti}`, ttlSec, '1');
    }
  }
}

// Saat verify refresh token:
async function isRefreshTokenRevoked(jti) {
  const client = getClient();
  if (!client) return false;
  return (await client.get(`revoked:${jti}`)) === '1';
}
```

#### P3-3: Rate limiting

```js
// src/middleware/rateLimiter.js (baru)
import { getClient } from '../lib/cache.js';

export function rateLimit({ windowSec = 60, max = 100, keyFn = (req) => req.user?.id || req.ip }) {
  return async (req, res, next) => {
    const client = getClient();
    if (!client) return next(); // Fallback: skip rate limit
    
    const key = `rl:${keyFn(req)}:${req.path}`;
    const count = await client.incr(key);
    if (count === 1) await client.expire(key, windowSec);
    if (count > max) {
      return res.status(429).json({
        status: 'error',
        message: 'Terlalu banyak permintaan. Tunggu sebentar.',
      });
    }
    next();
  };
}

// Pakai di route:
router.post('/api/signatures/personal', rateLimit({ max: 10, windowSec: 60 }), ...);
```

---

## Hal yang Wajib Diperhatikan

### 1. TTL Strategy

| Data Type | TTL | Justifikasi |
|-----------|-----|-------------|
| User profile | 5 min | User sometimes edit, perlu visible cepat |
| Quota | 5 min | Counts berubah setelah upload/delete |
| Doc list (paginated) | 1-2 min | Frequent CRUD, prefer fresher |
| Status counts | 1-2 min | Sama dengan list |
| Group detail | 3-5 min | Members rarely change |
| Signed URL | 24h (cache TTL) | URL itu sendiri valid 7 hari |
| Document types | 1h | Global, very rare change |

**Rule**: Kalau update flow sudah pakai write-through invalidation, TTL bisa lebih panjang. Kalau tidak, TTL pendek = lower stale risk.

### 2. Cache Stampede Prevention

Saat banyak request concurrent miss bersamaan (mis. setelah Redis restart), 100 request hit DB sekaligus → DB load spike.

**Mitigasi**: Pakai distributed lock untuk regenerate (single flight):
```js
async function cacheAsideWithLock(key, fn, ttl = 300, lockTtl = 5) {
  const cached = await client.get(key);
  if (cached) return JSON.parse(cached);
  
  const lockKey = `lock:${key}`;
  const acquired = await client.set(lockKey, '1', { NX: true, EX: lockTtl });
  
  if (!acquired) {
    // Wait + retry (or return stale-if-error)
    await new Promise(r => setTimeout(r, 100));
    const retry = await client.get(key);
    if (retry) return JSON.parse(retry);
  }
  
  try {
    const value = await fn();
    await client.setEx(key, ttl, JSON.stringify(value));
    return value;
  } finally {
    await client.del(lockKey);
  }
}
```

### 3. Memory Budget

Railway Redis biasanya 256MB-1GB. Estimasi rough:

| Data | Size | Count | Total |
|------|------|-------|-------|
| User profile | 2KB | 1000 | 2MB |
| User quota | 1KB | 1000 | 1MB |
| Doc list page | 10KB | 5000 keys | 50MB |
| Status counts | 200B | 1000 | 200KB |
| Group detail | 5KB | 100 | 500KB |
| Signed URL | 500B | 5000 | 2.5MB |

Total estimated: ~60MB di steady state. Manageable di 256MB tier.

**Monitor**: `INFO memory` di Redis CLI atau Railway dashboard. Set `maxmemory-policy allkeys-lru` untuk auto-evict oldest keys.

### 4. Serialization Cost

`JSON.stringify` untuk objek besar (group dengan 100 members) bisa lambat (~5-10ms).

**Mitigasi**:
- Cache hanya field yang di-query (jangan whole object)
- Pakai MessagePack kalau benar-benar perlu (`msgpack-lite` library)
- Atau pakai Redis hash untuk struktur data (HSET/HGET) — bypass JSON

### 5. Invalidation Discipline

**Setiap kali tambah cache, anda WAJIB identify semua write path yang harus invalidate.**

Contoh: kalau `user:{id}:profile` di-cache, maka invalidate di:
- `updateProfile`
- `updateProfilePicture`
- `selectOldPicture`
- `deletePicture`

Skip invalidation = stale data bug yang sulit di-debug.

**Best practice**: Buat helper invalidate per-resource:
```js
async function invalidateUser(userId) {
  await Promise.all([
    invalidate(`user:${userId}:profile`),
    invalidate(`user:${userId}:quota`),
    invalidate(`user:${userId}:pictures`),
  ]);
}
```

Pakai di setiap mutation, bukan re-do invalidation per call site.

### 6. Fallback Graceful

**Redis down ≠ app down.** Cache helper harus catch error dan fallback ke source:

```js
export async function cacheAside(key, fn, ttl) {
  if (!client) return fn(); // Redis disabled
  try {
    const cached = await client.get(key);
    if (cached) return JSON.parse(cached);
  } catch (err) {
    console.warn('[cache] read fail:', err.message);
  }
  return fn(); // ← always reachable kalau cache fail
}
```

Sudah ada pattern ini di `socketHandler.js` (fallback ke memory). Apply sama untuk cache layer.

### 7. Testing Cache Behavior

Test scenarios:
- [ ] Cache hit → return cached value, no DB query
- [ ] Cache miss → execute fn, set cache, return value
- [ ] Cache write-through invalidation → cache cleared, next read = fresh DB
- [ ] Redis down (mock) → fallback to DB, no crash
- [ ] TTL expired → re-fetch dari DB
- [ ] Concurrent miss → tidak duplicate DB call (cache stampede protection)

```js
// Example test
describe('cacheAside', () => {
  it('returns cached value on hit', async () => {
    await client.setEx('test:1', 60, JSON.stringify({ x: 1 }));
    const result = await cacheAside('test:1', () => ({ x: 2 }), 60);
    expect(result).toEqual({ x: 1 }); // dari cache, bukan fn
  });

  it('falls back to fn on Redis down', async () => {
    await client.disconnect();
    const result = await cacheAside('test:2', () => ({ x: 3 }), 60);
    expect(result).toEqual({ x: 3 });
  });
});
```

---

## Compatibility dengan Existing Code

### Tidak Break

- ✅ Socket.IO Redis adapter tetap berjalan (separate connection)
- ✅ All existing endpoints tetap berfungsi (cache transparent)
- ✅ Migration backward-compatible (Redis down → fallback ke DB)

### Perlu Migration

- ⚠️ `signedUrlCache` Map di `signatureAssetService.js` → hapus, ganti dengan Redis
- ⚠️ `validTokens` Map di `csrfMiddleware.js` → hapus, ganti dengan Redis
- ⚠️ Endpoint `/api/documents/counts` baru (frontend butuh ini, lihat documents review M-1)

### Env Variables

Tambah:
```
# .env
REDIS_URL=redis://localhost:6379  # Dev
REDIS_URL=rediss://default:xxx@xxx.railway.app:6379  # Production
```

Sudah ada `REDIS_URL` di `.env` untuk Socket.IO — tinggal pakai sama.

---

## Rollback Plan

| Phase | Strategy |
|-------|----------|
| **P1** | Kembalikan in-memory Map untuk signedUrlCache + CSRF. Disable cache layer di env (`CACHE_ENABLED=false`). |
| **P2** | Per-feature: revert call ke `cacheAside` jadi langsung ke service. Kalau cache broken, set `CACHE_ENABLED=false`. |
| **P3** | Hapus rate limiting middleware kalau menyebabkan regression. Refresh token revocation tetap di DB sebagai fallback. |

---

## Final Validation Checklist (Pre-Production)

### Functional
- [ ] App startup: Redis connect sukses, fallback graceful kalau Redis down
- [ ] Multi-instance: CSRF token dari instance A valid di instance B
- [ ] All cached endpoints: 1st call = DB, 2nd call = cache (verify dengan logging)
- [ ] Update mutation → cache invalidated, next read = fresh data
- [ ] TTL expired → re-fetch otomatis

### Performance
- [ ] Dashboard page load: 8-10 queries → 2-3 queries (after Phase 2)
- [ ] User profile fetch: 50ms → 5ms cached
- [ ] Status counts: 4 queries → 1 query cached
- [ ] Memory usage Redis < 80% capacity

### Resilience
- [ ] Redis restart (kill server) → app tetap jalan, fallback ke DB
- [ ] Redis slow (artificial 1s delay) → tidak block request, fallback gracefully
- [ ] Cache stampede test: 100 concurrent miss → distributed lock prevent duplicate DB hits

### Monitoring
- [ ] Add metric: cache hit ratio per key pattern
- [ ] Add log: cache invalidation events
- [ ] Add alert: Redis disconnect / memory > 90%

---

## Summary

**Status saat ini**: Redis ada untuk Socket.IO, in-memory cache untuk signed URL + CSRF (single-instance only).

**Goal**: Redis sebagai layer cache shared antar instance, mengurangi DB load 60-70%, menyiapkan multi-instance horizontal scaling.

**Effort**: 12-16 jam total dipecah jadi 3 phase.

**Phase 1 (3-4 jam)**: Multi-instance fix — wajib kalau scale ke 2+ instance.

**Phase 2 (5-6 jam)**: DB load reduction — visible UX improvement (page load 2-3x lebih cepat).

**Phase 3 (4-6 jam)**: Advanced security & rate limiting — kalau load production terbukti perlu.

**Recommendation**: Eksekusi Phase 1 dulu (high ROI, low risk), monitor production metrics, lanjut Phase 2 berdasarkan data load. Phase 3 tunda sampai concrete need (sign-up surge, abuse attempts, dll).
