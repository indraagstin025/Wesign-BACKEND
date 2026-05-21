export class RealtimeEmitter {
  constructor({ io = null } = {}) {
    this.io = io;
  }

  emitToGroup(groupId, event, data) {
    if (!this.io || !groupId) return;
    this.io.to(`group_${groupId}`).emit(event, data);
  }
}
