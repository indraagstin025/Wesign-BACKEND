// File: workers/signingOutcomeHandlers.js
//
// Dispatcher facade untuk DB side-effect setelah PDF signing core SUKSES,
// per tipe job (`personal`, `group_finalize`, `package`).

import CommonError from "../errors/CommonError.js";
import { PersonalOutcomeHandler } from "./outcomes/personalOutcomeHandler.js";
import { GroupFinalizeOutcomeHandler } from "./outcomes/groupFinalizeOutcomeHandler.js";
import { PackageOutcomeHandler } from "./outcomes/packageOutcomeHandler.js";

/**
 * @param {object} deps
 * @param {object} deps.versionRepository
 * @param {object} deps.documentRepository
 * @param {object} [deps.signatureRepository]
 * @param {object} [deps.groupSignatureRepository]
 * @param {object} [deps.groupDocumentWorkflowRepository]
 * @param {object} [deps.packageRepository]
 * @param {object} [deps.auditService]
 */
export class SigningOutcomeHandlers {
  constructor({
    versionRepository,
    documentRepository,
    signatureRepository = null,
    groupSignatureRepository = null,
    groupDocumentWorkflowRepository = null,
    packageRepository = null,
    auditService = null,
  }) {
    if (!versionRepository) throw CommonError.InternalServerError("versionRepository wajib.");
    if (!documentRepository) throw CommonError.InternalServerError("documentRepository wajib.");

    this.versionRepository = versionRepository;
    this.documentRepository = documentRepository;
    this.signatureRepository = signatureRepository;
    this.groupSignatureRepository = groupSignatureRepository;
    this.groupDocumentWorkflowRepository = groupDocumentWorkflowRepository;
    this.packageRepository = packageRepository;
    this.auditService = auditService;

    this.personalHandler = new PersonalOutcomeHandler({
      versionRepository,
      documentRepository,
      signatureRepository,
      auditService,
    });
    this.groupFinalizeHandler = new GroupFinalizeOutcomeHandler({
      versionRepository,
      documentRepository,
      groupSignatureRepository,
      groupDocumentWorkflowRepository,
      auditService,
    });
    this.packageHandler = new PackageOutcomeHandler({
      versionRepository,
      documentRepository,
      packageRepository,
      auditService,
    });
  }

  /**
   * Dispatcher utama berdasarkan `job.type`.
   *
   * @param {object} job
   * @param {object} workerResult
   * @param {object} [extras]
   * @returns {Promise<object>}
   */
  async handle(job, workerResult, extras = {}) {
    switch (job.type) {
      case "personal":
        return this.personalHandler.execute(job, workerResult);
      case "group_finalize":
        return this.groupFinalizeHandler.execute(job, workerResult);
      case "package":
        return this.packageHandler.execute(job, extras);
      default:
        throw CommonError.BadRequest(`Tipe job tidak dikenal: ${job.type}`);
    }
  }
}

export default SigningOutcomeHandlers;
