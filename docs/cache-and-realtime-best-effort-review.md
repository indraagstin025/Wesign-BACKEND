# Cache Invalidate dan Socket Emit — Best-Effort Review

Tanggal: 2026-05-25
Status: Review selesai
Bagian dari: [`network-idempotent-finalization-plan.md`](./network-idempotent-finalization-plan.md) Phase 4.

## Tujuan

Phase 4 plan menugaskan review agar:

- Cache invalidate tidak menggagalkan write utama di semua service.
- Socket emit tidak boleh membuat operasi utama gagal.

Dokumen ini meringkas hasil audit dan perubahan minor yang sudah dilakukan.

## Cache Invalidate

### Lokasi yang dipanggil

| File | Fungsi | Operasi |
| --- | --- | --- |
| `services/userService.js` | invalidateUserQuotaCache, dll | `invalidate` |
| `services/historyService.js` | invalidateUserHistoryCache | `invalidate` |
| `services/dashboardService.js` | invalidateDashboardCache | `invalidate` |
| `services/signatureAssetService.js` | delete asset | `invalidate` |
| `services/groupService.js` | _invalidateGroupCache | `invalidatePattern` |
| `application/documents/DocumentUseCases.js` | _invalidateDocsListCache | `invalidatePattern` |
| `application/packages/PackageUseCases.js` | _invalidatePkgsListCache, _invalidateDocsListCacheForUser | `invalidatePattern` |
| `middleware/authMiddleware.js` | logout/refresh blacklist | `invalidate` |
| `middleware/csrfMiddleware.js` | revoke session | `invalidatePattern` |

### Hasil audit

`src/lib/cache.js` membungkus seluruh operasi Redis dalam `try/catch` dan
hanya `console.warn` saat error. Ringkasan dari implementasi yang relevan:

- `invalidate(key)` → `try { client.del } catch { console.warn }`. Tidak
  rethrow.
- `invalidatePattern(pattern)` → SCAN iterator dalam try/catch. Tidak
  rethrow.
- `cacheAside(key, fn, ttl)` → fallback ke `fn()` saat cache read/write
  gagal. Tidak menggagalkan caller.
- `set`, `get`, `getJSON` → semua return `false`/`null` saat error.

Semua call site di tabel di atas memanggil helper di `cache.js`, jadi
mereka sudah best-effort by construction. Tidak ada call site yang
"unwrap" client Redis langsung dengan `await` tanpa pengaman.

### Tindakan

Tidak ada perubahan code yang diperlukan. Audit dicatat di sini untuk
keperluan review berikutnya.

### Catatan

- Bila kemudian ada operasi yang membutuhkan cache invalidate sebagai
  bagian dari kontrak data integrity (mis. immutable cache yang harus
  hilang sebelum response), dokumentasikan dan pakai pola berbeda
  (mis. invalidate sebelum write).
- Saat ini tidak ditemukan kasus seperti itu.

## Socket Emit Realtime

### Lokasi yang dipanggil

| File | Fungsi |
| --- | --- |
| `infrastructure/realtime/RealtimeEmitter.js` | `emitToGroup` (dipakai DocumentUseCases, GroupDocumentUseCases) |
| `services/groupService.js` | `_emitToGroup` |
| `services/groupSignatureService.js` | `_emitToGroup` |
| `socket/socketHandler.js` | event handler: socket.emit / socket.to(room).emit |

### Hasil audit dan tindakan

- `RealtimeEmitter.emitToGroup` sebelumnya tidak membungkus emit dengan
  try/catch. Bila Socket.IO server unhealthy / disconnect, emit sync bisa
  throw dan menggagalkan operasi utama.

  Update: emit sekarang dibungkus try/catch, error dilog dan tidak
  dipropagate. Lihat `src/infrastructure/realtime/RealtimeEmitter.js`.

- `services/groupService.js` punya beberapa emit group member/info. Emit
  tersebut sekarang lewat helper `_emitToGroup` yang membungkus
  `io.to(...).emit(...)` dengan try/catch.

- `services/groupSignatureService.js._emitToGroup` sekarang membungkus
  `this.io.to(...).emit(...)` dengan try/catch, sehingga error socket tidak
  menggagalkan flow tanda tangan grup.

- `socket/socketHandler.js` adalah event handler dari client; emit di sini
  hanya broadcast event yang user trigger sendiri. Tidak ada operasi DB di
  belakangnya yang bisa "gagal" karena emit error.

### Rekomendasi follow-up (di luar scope Phase 4)

1. Pertimbangkan migrasi helper emit lokal di `groupService.js` dan
   `groupSignatureService.js` ke `RealtimeEmitter` agar API realtime makin
   terpusat.
2. Pertimbangkan emit asynchronous queue (bila Socket.IO server di
   instance lain) untuk durabilitas notifikasi penting.

## Kesimpulan

- Cache invalidate sudah best-effort by construction lewat `cache.js`.
  Tidak ada code path yang menggagalkan operasi utama akibat cache error.
- Socket emit sekarang best-effort lewat `RealtimeEmitter` dan helper lokal
  di service grup/signature. Error socket dilog dan tidak dipropagate.
