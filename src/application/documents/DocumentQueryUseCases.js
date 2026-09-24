import CommonError from "../../errors/CommonError.js";
import { cacheAside } from "../../lib/cache.js";
import { docsListCacheKey } from "../../utils/cacheKeys.js";

const DOCS_LIST_CACHE_TTL_SECONDS = 60;

export class DocumentQueryUseCases {
  constructor(context) {
    this.context = context;
  }

  async getAllDocuments(userId, search = "", page = 1, limit = 10, status = "") {
    if (!userId) throw CommonError.BadRequest("ID user tidak ditemukan.");

    return cacheAside(
      docsListCacheKey(userId, page, limit, { search, status }),
      () => this.context.documentRepository.findAllByUserId(userId, search, page, limit, status),
      DOCS_LIST_CACHE_TTL_SECONDS,
    );
  }

  async getDocumentHistory(documentId, userId) {
    const ctx = this.context;
    const document = await ctx.getDocumentById(documentId, userId);

    const history = await ctx.versionRepository.findHistoryByDocumentId(document.id);

    const sortedAsc = [...history].sort(
      (a, b) => new Date(a.createdAt) - new Date(b.createdAt),
    );
    const numberById = new Map();
    sortedAsc.forEach((v, idx) => numberById.set(v.id, idx + 1));

    return history.map((v) => ({
      ...v,
      versionNumber: numberById.get(v.id),
    }));
  }
}

export default DocumentQueryUseCases;
