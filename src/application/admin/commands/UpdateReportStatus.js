import CommonError from "../../../errors/CommonError.js";
import { AUDIT_TARGET_TYPE } from "../../../config/constants.js";

const VALID_STATUSES = Object.freeze([
  "PENDING",
  "IN_PROGRESS",
  "RESOLVED",
  "REJECTED",
]);

export default class UpdateReportStatus {
  constructor(adminRepository, auditService) {
    this.adminRepository = adminRepository;
    this.auditService = auditService;
  }

  async execute(adminId, reportId, status, req) {
    if (!VALID_STATUSES.includes(status)) {
      throw CommonError.BadRequest("Status laporan tidak valid.");
    }

    const previousReport =
      typeof this.adminRepository.findReportById === "function"
        ? await this.adminRepository.findReportById(reportId)
        : null;

    if (!previousReport) {
      throw CommonError.NotFound(`Laporan dengan ID ${reportId} tidak ditemukan.`);
    }

    const updatedReport = await this.adminRepository.updateReportStatus(reportId, status);

    if (this.auditService) {
      await this.auditService.log(
        "RESOLVE_USER_REPORT",
        adminId,
        previousReport.userId,
        `Admin mengubah status laporan dari ${previousReport.status} menjadi ${status}.`,
        req,
        {
          targetType: AUDIT_TARGET_TYPE.USER,
          previousData: {
            reportId,
            status: previousReport.status,
          },
          newData: {
            reportId,
            status,
          },
        },
      );
    }

    return updatedReport;
  }
}
