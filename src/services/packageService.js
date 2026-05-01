import crypto from "crypto";
import CommonError from "../errors/CommonError.js";
import DocumentError from "../errors/DocumentError.js";
import PaymentError from "../errors/PaymentError.js";
import { DOCUMENT_LIMITS } from "../config/constants.js";
import { BaseDocumentService } from "./baseDocumentService.js";

/**
 * @file packageService.js
 * @description Service untuk manajemen paket dokumen (Bulk Signing).
 * Mewarisi BaseDocumentService untuk validasi dan pengunggahan dokumen standar.
 */
export class PackageService extends BaseDocumentService {
  /**
   * @param {Object} packageRepository
   * @param {Object} documentRepository
   * @param {Object} versionRepository
   * @param {Object} pdfService
   * @param {Object} auditService
   * @param {Object} userService
   * @param {Object} fileStorage
   */
  constructor(packageRepository, documentRepository, versionRepository, pdfService, auditService, userService, fileStorage) {
    super(fileStorage, userService);

    if (!packageRepository || !documentRepository || !versionRepository || !pdfService || !auditService) {
      throw CommonError.InternalServerError("PackageService: Semua Repository dan Service pendukung wajib diberikan.");
    }
    
    this.packageRepository = packageRepository;
    this.documentRepository = documentRepository;
    this.versionRepository = versionRepository;
    this.pdfService = pdfService;
    this.auditService = auditService;
  }

  /**
   * Membuat paket dari dokumen-dokumen yang sudah ada di sistem.
   */
  async createPackage(userId, title, documentIds) {
    const isPremium = await this.userService.isUserPremium(userId);
    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS_FREE; // Bypassed

    if (documentIds.length > limit) {
      throw PaymentError.PremiumRequired(`Maksimal ${limit} dokumen per paket.`);
    }

    const docVersionIds = [];
    const docs = await Promise.all(
      documentIds.map((docId) => this.documentRepository.findById(docId, userId))
    );

    for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        if (!doc) throw DocumentError.NotFound(`Dokumen dengan ID '${documentIds[i]}' tidak ditemukan.`);
        // [FIX #31, #45] Repo tidak lagi melakukan auth check sendiri (return doc
        // apa adanya), jadi kita harus eksplisit verify access di service.
        // Sebelumnya `findById` mengembalikan `null` untuk dokumen yg user tidak
        // berwenang -> diatur sebagai NotFound; sekarang `_verifyAccess` melempar
        // Forbidden 403 yang lebih akurat secara semantik.
        await this._verifyAccess(doc, userId, `Anda tidak memiliki izin atas dokumen '${doc.title}'.`);
        if (!doc.currentVersionId) throw DocumentError.InvalidVersion("Dokumen tidak memiliki versi aktif.", doc.id);
        if (doc.status === "completed") throw CommonError.BadRequest(`Dokumen '${doc.title}' sudah selesai.`);
        docVersionIds.push(doc.currentVersionId);
    }

    if (docVersionIds.length === 0) throw CommonError.BadRequest("Daftar dokumen tidak boleh kosong.");

    return await this.packageRepository.createPackageWithDocuments(userId, title || "Paket Baru", docVersionIds);
  }

  /**
   * Membuat paket sekaligus mengunggah file-file baru secara bulk.
   */
  async createPackageMultiUpload(userId, title, label, files) {
    const limit = DOCUMENT_LIMITS.MAX_PACKAGE_DOCUMENTS_FREE; // Bypassed
    if (files.length > limit) {
      throw PaymentError.PremiumRequired("Terlalu banyak dokumen dalam satu paket.");
    }

    const seenFiles = new Set();
    for (const f of files) {
      const key = `${f.originalname}_${f.size}`;
      if (seenFiles.has(key)) throw CommonError.BadRequest(`File duplikat dalam paket: ${f.originalname}`);
      seenFiles.add(key);
    }

    const filePromises = files.map(async (file) => {
      const { hash, filePath } = await this._processDocumentUpload(userId, file);
      
      const document = await this.documentRepository.createWithFirstVersion(
        userId, 
        file.originalname, 
        filePath, 
        hash, 
        "PackageItem"
      );
      return document.currentVersionId;
    });

    const docVersionIds = await Promise.all(filePromises);

    return await this.packageRepository.createPackageWithDocuments(
        userId, 
        title || "Paket Multi-Upload", 
        label || "General", 
        docVersionIds
    );
  }

  /**
   * Mengambil semua paket milik seorang user.
   */
  async getAllPackages(userId) {
    const packages = await this.packageRepository.findAllPackages(userId);
    return packages.map(pkg => ({
      id: pkg.id,
      title: pkg.title,
      label: pkg.label,
      status: pkg.status,
      createdAt: pkg.createdAt,
      documentCount: pkg._count.documents,
      previewDoc: pkg.documents[0]?.docVersion?.document?.title || pkg.title || "Untitled Package"
    }));
  }

  /**
   * Mengambil detail lengkap isi paket (Dokumen & Versi).
   */
  async getPackageDetails(packageId, userId) {
    const pkg = await this.packageRepository.findPackageById(packageId, userId);
    if (!pkg) throw CommonError.NotFound("Paket tidak ditemukan.");
    return pkg;
  }

  /**
   * Menandatangani seluruh dokumen dalam sebuah paket (Bulk Signing).
   */
  async signPackage(packageId, userId, signaturesPayload, userIpAddress, req = null) {
    const pkg = await this.getPackageDetails(packageId, userId);
    if (pkg.status === "completed") throw CommonError.BadRequest("Paket ini sudah difinalisasi.");

    const user = await this.userService.findById(userId);
    if (!user) throw CommonError.NotFound("User tidak ditemukan.");

    const results = { success: [], failed: [] };
    const versionLimit = DOCUMENT_LIMITS.MAX_VERSION_LIMIT_FREE; // Bypassed

    const processPromises = pkg.documents.map(async (packageDoc) => {
      const originalDocId = packageDoc.docVersion.document.id;
      const originalVersionId = packageDoc.docVersion.id;
      const docTitle = packageDoc.docVersion.document.title;

      try {
        const currentVersionCount = await this.versionRepository.countByDocumentId(originalDocId);
        if (currentVersionCount >= versionLimit) {
            throw DocumentError.RevisionLimitReached(`Batas revisi "${docTitle}" tercapai.`);
        }

        const signaturesForThisDoc = signaturesPayload.filter((sig) => sig.packageDocId === packageDoc.id);
        if (signaturesForThisDoc.length === 0) throw new Error("Konfigurasi tanda tangan tidak ditemukan.");

        await this._signSinglePackageItem(
            userId, 
            user, 
            packageDoc, 
            signaturesForThisDoc, 
            userIpAddress
        );

        results.success.push(originalDocId);
      } catch (error) {
        console.error(`[PackageService] ❌ Failed signing: ${docTitle}:`, error.message);
        results.failed.push({ documentId: originalDocId, error: error.message });
      }
    });

    await Promise.all(processPromises);

    const status = results.failed.length === 0 ? "completed" : "partial_failure";
    await this.packageRepository.updatePackageStatus(packageId, status);

    if (this.auditService) {
      await this.auditService.log("SIGN_PACKAGE", userId, packageId, "Menandatangani paket dokumen secara bulk.", req);
    }

    return { packageId, status, ...results };
  }

  /**
   * Helper internal untuk memproses signing satu dokumen di dalam paket.
   * @private
   */
  async _signSinglePackageItem(userId, user, packageDoc, signaturesForThisDoc, userIpAddress) {
    const originalDocId = packageDoc.docVersion.document.id;
    const originalVersionId = packageDoc.docVersion.id;
    const packageId = packageDoc.packageId;

    const signaturesToCreate = signaturesForThisDoc.map((sig) => ({
      packageDocumentId: packageDoc.id,
      signerId: userId,
      signatureImageUrl: sig.signatureImageUrl,
      pageNumber: sig.pageNumber, positionX: sig.positionX, positionY: sig.positionY,
      width: sig.width, height: sig.height,
      ipAddress: userIpAddress,
    }));

    const createdSignatures = await this.packageRepository.createPackageSignatures(signaturesToCreate);
    const firstSignatureId = createdSignatures[0].id;

    const base = (process.env.VERIFICATION_URL || "http://localhost:5173").replace(/\/$/, "");
    const verificationUrl = `${base}/verify/${firstSignatureId}`;
    const displayQrCode = signaturesForThisDoc[0].displayQrCode ?? true;

    const signaturesForPdf = signaturesForThisDoc.map((sig, index) => ({
      ...sig,
      id: createdSignatures[index].id,
      signerName: user.name,
      signerEmail: user.email,
      ipAddress: userIpAddress,
      signedAt: new Date(),
    }));

    const { signedFileBuffer, publicUrl, accessCode } = await this.pdfService.generateSignedPdf(
        originalVersionId, 
        signaturesForPdf, 
        { displayQrCode, verificationUrl }
    );

    if (accessCode) {
      await this.packageRepository.updateSignature(firstSignatureId, { accessCode });
    }

    const hash = crypto.createHash("sha256").update(signedFileBuffer).digest("hex");

    const newVersion = await this.versionRepository.create({
      documentId: originalDocId,
      userId,
      url: publicUrl,
      hash,
      signedFileHash: hash,
    });

    await this.packageRepository.updatePackageDocumentVersion(packageId, originalVersionId, newVersion.id);
    await this.documentRepository.update(originalDocId, {
      currentVersionId: newVersion.id,
      status: "completed",
      signedFileUrl: publicUrl,
    });

    return { publicUrl, accessCode };
  }

  /**
   * Mengubah judul atau label paket.
   */
  async updatePackage(packageId, userId, data) {
    await this.getPackageDetails(packageId, userId);
    return await this.packageRepository.updatePackage(packageId, data);
  }

  /**
   * Menghapus paket beserta seluruh physical documents di dalamnya.
   */
  async deletePackage(packageId, userId) {
    const pkg = await this.getPackageDetails(packageId, userId);
    
    for (const packageDoc of pkg.documents) {
      const docId = packageDoc.docVersion?.document?.id;
      if (docId) {
        try {
          // 1. Break circular dependency first
          await this.documentRepository.update(docId, { currentVersionId: null });

          // 2. Clear ALL physical files from all versions of this document
          const allVersions = await this.versionRepository.findUrlsByDocumentId(docId);
          for (const v of allVersions) {
            if (v.url) await this.fileStorage.deleteFile(v.url);
          }

          // 3. Delete document record (cascade will handle signatures, requests, etc.)
          await this.documentRepository.deleteById(docId);
        } catch (e) {
          console.error(`[PackageService] ❌ Failed deep cleanup for doc ${docId}:`, e.message);
        }
      }
    }

    // 4. Finally delete the package record
    await this.packageRepository.deletePackage(packageId);

    if (this.auditService) {
      await this.auditService.log("DELETE_PACKAGE", userId, packageId, "Menghapus paket.");
    }
    return true;
  }
}
