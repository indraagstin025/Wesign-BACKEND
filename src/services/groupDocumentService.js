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
    
    // Cek duplikasi hash di grup
    const existingFileInGroup = await this.versionRepository.findFirst({  
      where: { hash, document: { groupId } },
    });
    if (existingFileInGroup) {
      await this.fileStorage.deleteFile(filePath);
      throw DocumentError.AlreadyExists();
    }

    // Cek duplikasi judul di grup
    const existingTitleInGroup = await this.documentRepository.findFirst({
      where: { groupId, title },
    });
    if (existingTitleInGroup) {
      await this.fileStorage.deleteFile(filePath);
      throw DocumentError.DuplicateTitle(title);
    }

    const newDoc = await this.documentRepository.createGroupDocument(userId, groupId, title, filePath, hash, signerUserIds);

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

    // [FIX #2.6 + #3.6] findByGroupAndUser sekarang sudah include 'group' relation secara default
    const member = await this.groupMemberRepository.findByGroupAndUser(groupId, userId);
    if (!member) throw CommonError.Forbidden("Anda bukan anggota grup ini.");

    // Cek limit grup — member.group.adminId sekarang tersedia
    const isAdminPremium = await this.userService.isUserPremium(member.group.adminId);
    const maxFiles = USER_QUOTAS.MAX_DOCS_PER_GROUP_FREE; // Bypassed
    const currentDocCount = await this.documentRepository.countByGroupId(groupId);
    if (currentDocCount >= maxFiles) throw CommonError.Forbidden("Kapasitas grup penuh.");

    const dataToUpdate = { groupId, status: signerUserIds.length > 0 ? DOCUMENT_STATUS.PENDING : DOCUMENT_STATUS.DRAFT };

    if (signerUserIds.length > 0) {
      await this.groupDocumentSignerRepository.createSigners(documentId, signerUserIds);
      // [FIX] member.group.name sekarang tersedia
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

    if (toRemove.length > 0) {
      await Promise.all(toRemove.map(rid => this.groupDocumentSignerRepository.deleteSpecificSigner(documentId, rid)));
    }
    if (toAdd.length > 0) {
      await this.groupDocumentSignerRepository.createSigners(documentId, toAdd);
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
    
    console.log("[GroupDocumentService] Finalize - signaturesPayload:", signaturesPayload.length, "signatures");
    console.log("[GroupDocumentService] Finalize - verificationUrl:", verificationUrl);
    console.log("[GroupDocumentService] Finalize - sample signer:", signaturesPayload[0]?.signerName, signaturesPayload[0]?.signerEmail);

    const { signedFileBuffer, publicUrl, accessCode } = await this.pdfService.generateSignedPdf(
      document.currentVersionId, 
      signaturesPayload, 
      { displayQrCode: true, verificationUrl }
    );

    // [FIX #3.7 - BENAR] Gunakan this.documentRepository.prisma untuk akses $transaction
    // Semua operasi DB (accessCode, version baru, update dokumen) berjalan atomik.
    // Jika langkah manapun gagal, semua di-rollback otomatis oleh Prisma.
    const prisma = this.documentRepository.prisma;
    const newHash = crypto.createHash("sha256").update(signedFileBuffer).digest("hex");

    const { newVersion, updatedDoc } = await prisma.$transaction(async (tx) => {
      // Langkah 1: Update accessCode pada signature pertama (jika ada)
      if (accessCode) {
        await tx.signatureGroup.update({
          where: { id: allSignatures[0].id },
          data: { accessCode },
        });
      }

      // Langkah 2: Buat versi baru dengan PDF yang sudah ditandatangani
      const nv = await tx.documentVersion.create({
        data: {
          documentId,
          userId,
          url: publicUrl,
          hash: newHash,
          signedFileHash: newHash,
        },
      });

      // Langkah 3: Update dokumen ke status COMPLETED dan tautkan ke versi baru
      const ud = await tx.document.update({
        where: { id: documentId },
        data: {
          currentVersionId: nv.id,
          status: DOCUMENT_STATUS.COMPLETED,
          signedFileUrl: publicUrl,
        },
      });

      return { newVersion: nv, updatedDoc: ud };
    });


    // Emit real-time notifikasi ke semua member grup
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

    await this._verifyAccess(document, userId);

    // 1. Ambil semua URL versi sebelum dihapus dari DB untuk cleanup storage
    const allVersions = await this.versionRepository.findUrlsByDocumentId(documentId);
    
    // 2. Putus hubungan currentVersionId (Break circular reference)
    // Gunakan update aman agar tidak crash jika record sedang bertransisi
    await this.documentRepository.update(documentId, { currentVersionId: null });

    // 3. Cleanup storage fisik (diluar transaksi agar tidak lambat)
    await Promise.all(allVersions.map(v => v.url && this.fileStorage.deleteFile(v.url)));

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

    const allVersions = await this.versionRepository.findAllByDocumentId(documentId);
    allVersions.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    if (allVersions.length === 0 || allVersions[0].id !== versionId) {
      throw CommonError.BadRequest("Hanya dapat rollback ke versi asli (V1).");
    }

    const v1 = allVersions[0];

    // Hapus V2+
    // [FIX #3.8] Ubah sequential loop menjadi Promise.all untuk eksekusi paralel
    await Promise.all(
      allVersions.slice(1).map(async (ver) => {
        if (ver.url) await this.fileStorage.deleteFile(ver.url);
        await this.versionRepository.deleteById(ver.id);
      })
    );

    // Reset signers status
    await this.groupDocumentSignerRepository.resetSigners(documentId);

    const updatedDoc = await this.documentRepository.update(documentId, {
      currentVersionId: v1.id,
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
