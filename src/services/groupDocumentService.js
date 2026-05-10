import crypto from "crypto";
import DocumentError from "../errors/DocumentError.js";
import CommonError from "../errors/CommonError.js";
import { DOCUMENT_STATUS, USER_QUOTAS } from "../config/constants.js";
import { BaseDocumentService } from "./baseDocumentService.js";

/**
 * Service khusus untuk menangani operasional dokumen di dalam grup.
 * Memisahkan tanggung jawab dari GroupService agar lebih fokus pada kolaborasi.
 */
export class GroupDocumentService extends BaseDocumentService {
  /**
   * @param {Object} documentRepository
   * @param {Object} versionRepository
   * @param {Object} groupMemberRepository
   * @param {Object} groupDocumentSignerRepository
   * @param {Object} groupSignatureRepository
   * @param {Object} fileStorage
   * @param {Object} userService
   * @param {Object} pdfService
   * @param {Object} notificationService
   * @param {Object} io
   */
  constructor(
    documentRepository,
    versionRepository,
    groupMemberRepository,
    groupDocumentSignerRepository,
    groupSignatureRepository,
    fileStorage,
    userService,
    pdfService,
    notificationService,
    io
  ) {
    super(fileStorage, userService, groupMemberRepository);
    
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.groupMemberRepository = groupMemberRepository;
    this.groupDocumentSignerRepository = groupDocumentSignerRepository;
    this.groupSignatureRepository = groupSignatureRepository;
    this.pdfService = pdfService;
    this.notificationService = notificationService;
    this.io = io;
  }

  /**
   * Membuat dokumen baru untuk grup.
   */
  async createGroupDocument(userId, groupId, file, title, signerUserIds) {
    const { hash, filePath } = await this._processDocumentUpload(userId, file);

    // [FIX SECURITY-L10] Pre-check sebagai fast-path UX agar bisa kasih pesan
    // error spesifik (AlreadyExists / DuplicateTitle) sebelum transaksi DB.
    // Pengecekan transaksional final ada di repo `createGroupDocument` (race-safe).
    // Pre-check di sini bisa rusak oleh race window (req concurrent), tapi repo
    // akan tetap menolak — pre-check hanya menghemat round-trip pada happy-path.

    // Cek duplikasi hash di grup
    const existingFileInGroup = await this.versionRepository.findFirst({
      where: { hash, document: { groupId } },
    });
    if (existingFileInGroup) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    // Cek duplikasi judul di grup
    const existingTitleInGroup = await this.documentRepository.findFirst({
      where: { groupId, title },
    });
    if (existingTitleInGroup) {
      await this._safeDeleteUploadedFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    let newDoc;
    try {
      newDoc = await this.documentRepository.createGroupDocument(
        userId,
        groupId,
        title,
        filePath,
        hash,
        signerUserIds
      );
    } catch (err) {
      // [FIX SECURITY-L10] Bila transactional dedup di repo menolak (race window),
      // file fisik sudah ter-upload ke B2 — bersihkan supaya tidak orphan.
      await this._safeDeleteUploadedFile(filePath);
      throw err;
    }

    // Notifikasi & Realtime
    if (signerUserIds?.length > 0) {
      const group = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
      await this.notificationService.notifySigners(signerUserIds, title, group?.group?.name);
    }

    this._emitToGroup(groupId, "group_document_update", {
      action: "new_document",
      document: newDoc,
      message: `Dokumen baru "${title}" ditambahkan.`,
    });

    return newDoc;
  }

  /**
   * Memindahkan dokumen draft personal ke grup.
   */
  async assignDocumentToGroup(documentId, groupId, userId, signerUserIds = []) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document) throw DocumentError.NotFound(documentId);
    if (document.userId !== userId) throw DocumentError.Unauthorized();
    if (document.status !== DOCUMENT_STATUS.DRAFT) throw CommonError.BadRequest("Hanya dokumen draft yang bisa dipindahkan.");

    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw CommonError.Forbidden("Anda bukan anggota grup ini.");

    // Cek limit grup
    const isAdminPremium = await this.userService.isUserPremium(member.group.adminId);
    const maxFiles = USER_QUOTAS.MAX_DOCS_PER_GROUP_FREE; // Bypassed
    const currentDocCount = await this.documentRepository.countByGroupId(groupId);
    if (currentDocCount >= maxFiles) throw CommonError.Forbidden("Kapasitas grup penuh.");

    // [FIX SECURITY-M8] Dedup hash & title di scope grup tujuan SEBELUM move.
    // `assignDocumentToGroup` adalah pintu masuk kedua ke bucket Group selain
    // `createGroupDocument`. Tanpa cek ini, user bisa "menyelundupkan" dokumen
    // dengan judul/hash yang bentrok ke grup, bypassing dedup ketat di
    // `createGroupDocument` (pre-check + race-safe transaction).
    //
    // Hash check: bandingkan hash currentVersion dokumen ini dengan version
    // mana pun di dokumen lain yang sudah ada di grup tujuan. Pola query
    // sama dengan `createGroupDocument` line 61-63 & race-safe di
    // `PrismaDocumentRepository.createGroupDocument` (FIX SECURITY-L10).
    //
    // Title check: bandingkan title dokumen ini dengan dokumen lain di grup
    // tujuan. Pola sama dengan `createGroupDocument` line 70-72.
    //
    // `NOT: { id: documentId }` defensive untuk kasus edge di mana dokumen
    // sudah berstatus DRAFT tapi groupId tidak null (mis. data corrupt) —
    // tidak boleh self-bentrok dengan diri sendiri.
    const currentVersion = document.currentVersionId
      ? await this.versionRepository.findByIdSimple(document.currentVersionId)
      : null;
    if (currentVersion?.hash) {
      const existingFileInGroup = await this.versionRepository.findFirst({
        where: {
          hash: currentVersion.hash,
          document: { groupId, NOT: { id: documentId } },
        },
      });
      if (existingFileInGroup) throw DocumentError.AlreadyExists();
    }

    const existingTitleInGroup = await this.documentRepository.findFirst({
      where: { groupId, title: document.title, NOT: { id: documentId } },
    });
    if (existingTitleInGroup) throw DocumentError.DuplicateTitle(document.title);

    const dataToUpdate = { groupId, status: signerUserIds.length > 0 ? DOCUMENT_STATUS.PENDING : DOCUMENT_STATUS.DRAFT };

    if (signerUserIds.length > 0) {
      await this.groupDocumentSignerRepository.createSigners(documentId, signerUserIds);
      await this.notificationService.notifySigners(signerUserIds, document.title, member.group.name);
    }

    const updatedDoc = await this.documentRepository.update(documentId, dataToUpdate);

    this._emitToGroup(groupId, "group_document_update", {
      action: "new_document",
      document: updatedDoc,
      message: `Dokumen "${document.title}" dipindahkan ke grup.`,
    });

    return updatedDoc;
  }

  /**
   * Mengeluarkan dokumen dari grup (Kembali ke Privat).
   */
  async unassignDocumentFromGroup(groupId, documentId, userId) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document || document.groupId !== groupId) throw DocumentError.NotFound();

    await this._verifyAccess(document, userId, "Hanya pemilik atau admin grup yang dapat membatalkan penugasan grup.");

    await this.groupDocumentSignerRepository.deleteByDocumentId(documentId);
    
    const result = await this.documentRepository.update(documentId, {
      groupId: null,
      status: DOCUMENT_STATUS.DRAFT,
    });

    this._emitToGroup(groupId, "group_document_update", {
      action: "removed_document",
      documentId,
      message: `Dokumen "${document.title}" dikeluarkan dari grup.`,
    });

    return result;
  }

  /**
   * Memperbarui daftar penanda tangan dokumen grup.
   */
  async updateGroupDocumentSigners(groupId, documentId, userId, newUserIds) {
    const document = await this.documentRepository.findById(documentId, userId);
    if (!document || document.groupId !== groupId) throw DocumentError.NotFound();

    await this._verifyAccess(document, userId);

    if (document.status === DOCUMENT_STATUS.COMPLETED) throw CommonError.BadRequest("Dokumen sudah selesai.");

    const currentSigners = document.signerRequests || [];
    const currentSignerIds = currentSigners.map(s => s.userId);
    const toAdd = newUserIds.filter(id => !currentSignerIds.includes(id));
    const toRemove = currentSignerIds.filter(id => !newUserIds.includes(id));

    // Validasi remove
    for (const rid of toRemove) {
      const s = currentSigners.find(x => x.userId === rid);
      if (s?.status === "SIGNED") throw CommonError.BadRequest(`User ${s.user?.name} sudah tanda tangan.`);
    }

    // [FIX #10] Gabungkan delete + create dalam satu transaksi atomik
    // (sebelumnya `Promise.all(deleteSpecificSigner)` + `createSigners` terpisah,
    // bila salah satu gagal -> state inkonsisten).
    if (toRemove.length > 0 || toAdd.length > 0) {
      await this.groupDocumentSignerRepository.replacePendingSigners(documentId, toRemove, toAdd);
    }
    if (toAdd.length > 0) {
      // Notifikasi di luar transaksi DB — kegagalan kirim email tidak boleh
      // mengubah state signer di database.
      await this.notificationService.notifySigners(toAdd, document.title, document.group?.name);
    }

    const newStatus = newUserIds.length > 0 ? DOCUMENT_STATUS.PENDING : DOCUMENT_STATUS.DRAFT;
    const updatedDoc = await this.documentRepository.update(documentId, { status: newStatus });

    this._emitToGroup(groupId, "group_document_update", {
      action: "signer_update",
      documentId,
      message: "Daftar penanda tangan diperbarui.",
    });

    return updatedDoc;
  }

  /**
   * Finalisasi Dokumen Grup (Burn PDF).
   */
  async finalizeGroupDocument(groupId, documentId, userId) {
    const document = await this.documentRepository.findFirst({
      where: { id: documentId, groupId },
      include: { currentVersion: true, group: { include: { admin: true } } },
    });

    if (!document || !document.currentVersion) throw DocumentError.NotFound();

    await this._verifyAccess(document, userId);

    const pendingCount = await this.groupDocumentSignerRepository.countPendingSigners(documentId);
    if (pendingCount > 0) throw CommonError.BadRequest(`Masih ada ${pendingCount} orang yang belum tanda tangan.`);

    // Burn Logic - HANYA ambil yang statusnya 'final'
    const signaturesData = await this.groupSignatureRepository.findAllByVersionId(document.currentVersionId);
    const allSignatures = (signaturesData || []).filter(sig => sig.status === 'final');
    
    if (!allSignatures?.length) throw CommonError.BadRequest("Tidak ada tanda tangan final untuk dibakar.");

    // Gunakan Map untuk memastikan hanya ada 1 tanda tangan per User (Pencegahan Duplikasi Ekstra)
    const uniqueSignaturesMap = new Map();
    allSignatures.forEach(sig => {
      uniqueSignaturesMap.set(String(sig.signerId), sig);
    });

    const finalSignatures = Array.from(uniqueSignaturesMap.values());

    const signaturesPayload = finalSignatures.map(sig => ({
      ...sig,
      signerName: sig.signer?.name || "Unknown",
      signerEmail: sig.signer?.email || "-",
    }));

    const verificationUrl = `${(process.env.VERIFICATION_URL || "http://localhost:5173").replace(/\/$/, "")}/verify/${allSignatures[0].id}`;

    const { signedFileBuffer, publicUrl, accessCode } = await this.pdfService.generateSignedPdf(
      document.currentVersionId, 
      signaturesPayload, 
      { displayQrCode: true, verificationUrl }
    );

    if (accessCode) {
      await this.groupSignatureRepository.update(allSignatures[0].id, { accessCode });
    }

    const newHash = crypto.createHash("sha256").update(signedFileBuffer).digest("hex");
    const newVersion = await this.versionRepository.create({
      documentId,
      userId,
      url: publicUrl,
      hash: newHash,
      signedFileHash: newHash,
    });

    const updatedDoc = await this.documentRepository.update(documentId, {
      currentVersionId: newVersion.id,
      status: DOCUMENT_STATUS.COMPLETED,
      signedFileUrl: publicUrl,
    });

    this._emitToGroup(groupId, "group_document_update", {
      action: "finalized",
      documentId,
      status: DOCUMENT_STATUS.COMPLETED,
      signedFileUrl: publicUrl,
    });

    return { document: updatedDoc, url: publicUrl, accessCode };
  }

  /**
   * Menghapus dokumen grup.
   * Dipastikan aman dari error P2025 circular reference.
   */
  async deleteGroupDocument(documentId, userId) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document || !document.groupId) throw DocumentError.NotFound();

    // [FIX SECURITY] Otorisasi strict untuk delete: hanya OWNER (uploader) atau
    // ADMIN GRUP. `_verifyAccess` dari baseService terlalu permissive (signer
    // pun lolos), tidak boleh dipakai untuk operasi destructive.
    const sUserId = String(userId);
    const isOwner = String(document.userId) === sUserId;
    let isAdmin = false;
    if (!isOwner && this.groupMemberRepository) {
      const member = await this.groupMemberRepository.findByGroupAndUser(document.groupId, userId);
      isAdmin = !!(member && member.role === "admin_group");
    }
    if (!isOwner && !isAdmin) {
      throw DocumentError.Forbidden("Hanya pengunggah atau admin grup yang dapat menghapus dokumen ini.");
    }

    // 1. Ambil semua URL versi sebelum dihapus dari DB untuk cleanup storage
    const allVersions = await this.versionRepository.findUrlsByDocumentId(documentId);
    
    // 2. Putus hubungan currentVersionId (Break circular reference)
    // Gunakan update aman agar tidak crash jika record sedang bertransisi
    await this.documentRepository.update(documentId, { currentVersionId: null });

    // 3. Cleanup storage fisik (diluar transaksi agar tidak lambat).
    // [FIX SECURITY-L11] Pakai Promise.allSettled — Promise.all reject pada error
    // pertama menyisakan file lain yang sudah di-resolve atau yang belum jalan
    // (orphan B2 storage). allSettled memastikan SEMUA versi dicoba dihapus
    // walau ada yang gagal. Error individual cuma di-log; eksekusi delete DB
    // tetap lanjut karena cleanup fisik bersifat best-effort (consistent
    // dengan pattern di deleteDocument & deleteVersion).
    const cleanupResults = await Promise.allSettled(
      allVersions.map((v) =>
        v.url ? this.fileStorage.deleteFile(v.url) : Promise.resolve()
      )
    );
    cleanupResults.forEach((r, idx) => {
      if (r.status === "rejected") {
        console.warn(
          `[deleteGroupDocument] Gagal hapus file fisik ${allVersions[idx]?.url}:`,
          r.reason?.message || r.reason
        );
      }
    });

    // 4. Hapus record dokumen utama
    // Cascade delete akan menangani Record Version, Signers, Signatures dll di DB
    await this.documentRepository.deleteById(documentId);

    this._emitToGroup(document.groupId, "group_document_update", {
      action: "removed_document",
      document: { id: documentId, title: document.title },
      message: `Dokumen "${document.title}" telah dihapus.`,
    });

    return { message: "Dokumen berhasil dihapus." };
  }

  /**
   * Helper internal untuk realtime emit ke room grup.
   */
  _emitToGroup(groupId, event, data) {
    if (this.io) {
      this.io.to(`group_${groupId}`).emit(event, data);
    }
  }

  /**
   * Rollback dokumen grup ke versi awal (V1).
   */
  async rollbackGroupDocument(documentId, versionId, userId) {
    const document = await this.documentRepository.findByIdSimple(documentId);
    if (!document || !document.groupId) throw DocumentError.NotFound();

    await this._verifyAccess(document, userId, "Hanya admin grup yang dapat membatalkan dokumen.");

    // Cek jika sudah ditandatangani secara final
    if (document.status === DOCUMENT_STATUS.COMPLETED) {
        throw CommonError.BadRequest("Dokumen yang sudah selesai tidak dapat di-rollback.");
    }

    // [FIX #40] Pakai light variant \u2014 hanya butuh `id`, `url`, `createdAt`
    // untuk rollback (sudah di-order ASC dari repo, jadi tidak perlu sort lagi).
    const allVersions = await this.versionRepository.findAllIdsByDocumentId(documentId);

    if (allVersions.length === 0 || allVersions[0].id !== versionId) {
      throw CommonError.BadRequest("Hanya dapat rollback ke versi asli (V1).");
    }

    const v1 = allVersions[0];
    const versionsToRemove = allVersions.slice(1);
    const removedVersionIds = versionsToRemove.map((v) => v.id);

    // [FIX #2] STEP 1: Reset currentVersionId ke V1 SEBELUM menghapus V2+.
    // Bila tidak, currentVersionId masih menunjuk versi yang akan dihapus
    // -> potensi FK constraint error / circular reference.
    await this.documentRepository.update(documentId, { currentVersionId: v1.id });

    // [FIX #37] STEP 2: Loop file storage delete TETAP per-versi (tidak ada
    // bulk API di FileStorage), namun DB delete dijalankan satu kali via
    // `deleteManyByIds` (1 round-trip, bukan N).
    for (const v of versionsToRemove) {
      if (v.url) {
        try {
          await this.fileStorage.deleteFile(v.url);
        } catch (err) {
          console.warn(`[rollbackGroupDocument] Gagal hapus file ${v.url}:`, err.message);
        }
      }
    }
    await this.versionRepository.deleteManyByIds(removedVersionIds);

    // STEP 3: Reset signers status (kembali ke PENDING, signatureGroupId di-null-kan).
    await this.groupDocumentSignerRepository.resetSigners(documentId);

    // STEP 4: Update status & signedFileUrl.
    const updatedDoc = await this.documentRepository.update(documentId, {
      status: DOCUMENT_STATUS.PENDING,
      signedFileUrl: null,
    });

    this._emitToGroup(document.groupId, "group_document_update", {
        action: "signer_update",
        message: "Dokumen di-rollback ke versi awal.",
    });

    return updatedDoc;
  }
}
