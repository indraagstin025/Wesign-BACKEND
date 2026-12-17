import logger from "../../utils/logger.js";

/**
 * RealtimeEmitter
 *
 * Wrapper untuk Socket.IO emit ke room grup.
 *
 * ## Best-effort guarantee
 *
 * Emit realtime adalah notifikasi UX, bukan source of truth dokumen/state.
 * Operasi utama (write DB, finalisasi PDF, dll) sudah selesai sebelum
 * emit dipanggil. Bila Socket.IO server unhealthy / disconnect / lempar
 * error sync, kita harus tetap return success ke caller.
 *
 * Bagian dari Phase 4 [`network-idempotent-finalization-plan.md`]:
 * "Socket emit tidak boleh membuat operasi utama gagal."
 */
export class RealtimeEmitter {
  constructor({ io = null } = {}) {
    this.io = io;
  }

  emitToGroup(groupId, event, data) {
    if (!this.io || !groupId) return;
    try {
      this.io.to(`group_${groupId}`).emit(event, data);
    } catch (err) {
      // Best-effort — log saja, jangan propagate ke caller karena emit
      // bukan bagian dari kontrak data integrity.
      logger.warn(
        `[RealtimeEmitter] emit gagal group=${groupId} event=${event}: ${err?.message || err}`
      );
    }
  }
}
