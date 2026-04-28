# Group Module — Performance Analysis

## Critical Bottlenecks (Fix First)

### 1. `_findDraftBySignatureId` — O(N) Redis KEYS Scan
**File:** `src/services/groupSignatureService.js:90-106`

`redis.keys(pattern)` scans ALL keys in Upstash. Per drag frame = 500-800ms.

**Fix:** Reverse index key at `saveDraft` time:
```js
// In saveDraft, after Redis write:
await redis.setEx(`draft_idx:${draft.id}`, DRAFT_TTL, JSON.stringify({ documentId, userId }));

// In _findDraftBySignatureId:
const idx = await redis.get(`draft_idx:${signatureId}`);
if (!idx) return null;
const { documentId, userId } = JSON.parse(idx);
const draft = await redis.get(`draft_sig:${documentId}:${userId}`);
return draft ? { key: `draft_sig:${documentId}:${userId}`, draft: JSON.parse(draft) } : null;
```
Impact: N+1 HTTP → 2 HTTP requests.

### 2. `PrismaGroupSignatureRepository.update()` — Unnecessary INCLUDE on position-only
**File:** `src/repository/prisma/PrismaGroupSignatureRepository.js:95-124`

`include: { signer: { … } }` runs a JOIN on every drag update. Frontend never uses signer data from position response.

**Fix:** Add `updatePositionOnly(id, data)` without `include`. Use full `update()` only for finalization/create flows.

### 3. `updateDraftPosition()` — Sequential PG sync blocks Redis fast-path
**File:** `src/services/groupSignatureService.js:181-222`

PostgreSQL update is awaited synchronously. PG is the slowest layer.

**Fix:** Fire-and-forget PG sync:
```js
// Redis = sync (real-time requirement)
await this._saveDraftToRedis(...);

// PG = async (eventual consistency is fine for drag)
this.groupSignatureRepository.updatePositionOnly(signatureId, updateFields)
    .catch(err => console.error('[updateDraftPosition] PG sync failed:', err.message));
```

---

## High Bottlenecks (Fix Second)

### 4. `PrismaGroupRepository.findById()` — Deep include bomb
**File:** `src/repository/prisma/PrismaGroupRepository.js:57-103`

Fetches members + documents + signerRequests + signatureGroup in one query. Grows O(M×D×S).

**Fix:** Split into 3 parallel queries + lazy load signerRequests per document.

### 5. `groupController.getGroupById()` — Synchronous map loops
**File:** `src/controllers/groupController.js:52-89`

`formatAvatarUrl()` runs on every member + document + signer request. Blocks event loop.

**Fix:** Return raw paths to frontend; let client prepend `SUPABASE_URL`. Or use Prisma `$extends` result transformer.

---

## Caching Strategy

| Data | Cache Key | TTL | Invalidation |
|------|-----------|-----|--------------|
| Group metadata | `group_meta:${groupId}` | 5 min | On update/delete |
| Group members | `group_members:${groupId}` | 5 min | On member join/leave |
| Draft signatures | `draft_sig:${docId}:${userId}` | 24 h | On sign/finalize |
| Draft index | `draft_idx:${signatureId}` | 24 h | On sign/finalize |
| Pending signers (dashboard) | `pending_signers:${userId}` | 1 min | On sign action |

---

## Target Latency Summary

| Endpoint | Current | After Fix | Notes |
|----------|---------|-----------|-------|
| `PATCH position` | 900-1400ms | **< 50ms** | Reverse index + no include + async PG |
| `GET /groups/:id` | 60-200ms | **< 20ms** | Split query + cache meta/members |
| `POST draft` | 700-1000ms | **< 100ms** | Parallel validation where possible |
| `POST finalize` | 2000-3000ms | **< 1500ms** | PDF gen dominates; rest is fast |
| `GET /groups` | 20-40ms | **< 10ms** | Already decent; cache _count |

---

## Recommended Action Order

1. Add `draft_idx` reverse index in `_saveDraftToRedis`
2. Rewrite `_findDraftBySignatureId` to use index
3. Add `updatePositionOnly()` repo method, remove include
4. Make PG update fire-and-forget in `updateDraftPosition`
5. Split `findById` into parallel queries
6. Move `formatAvatarUrl` to frontend or Prisma `$extends`
7. Add Redis cache layer for group metadata + members
