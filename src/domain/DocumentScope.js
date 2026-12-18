import { DOCUMENT_TYPES } from "../config/constants.js";

export const DOCUMENT_SCOPE_TYPES = Object.freeze({
  PERSONAL: "personal",
  PACKAGE_ITEM: "packageItem",
});

export const DocumentScope = Object.freeze({
  personal(userId) {
    return { kind: DOCUMENT_SCOPE_TYPES.PERSONAL, userId };
  },

  packageItem(userId) {
    return { kind: DOCUMENT_SCOPE_TYPES.PACKAGE_ITEM, userId };
  },

  isPackageItemType(type) {
    return type === DOCUMENT_TYPES.PACKAGE_ITEM;
  },
});

export function scopeFromDocument(document) {
  if (!document) {
    throw new Error("Document tidak valid untuk scope.");
  }

  if (DocumentScope.isPackageItemType(document.type)) {
    return DocumentScope.packageItem(document.userId);
  }

  return DocumentScope.personal(document.userId);
}

/**
 * @deprecated No-op helper dipertahankan untuk kompatibilitas pemanggil lama.
 */
export function scopeToVersionData(_scope, _ownerUserId = null) {
  return {};
}

export function scopeToWhere(scope) {
  if (!scope?.kind) {
    throw new Error("DocumentScope tidak valid.");
  }

  switch (scope.kind) {
    case DOCUMENT_SCOPE_TYPES.PERSONAL:
      return {
        userId: scope.userId,
        type: { not: DOCUMENT_TYPES.PACKAGE_ITEM },
      };

    case DOCUMENT_SCOPE_TYPES.PACKAGE_ITEM:
      return {
        userId: scope.userId,
        type: DOCUMENT_TYPES.PACKAGE_ITEM,
      };

    default:
      throw new Error(`DocumentScope '${scope.kind}' tidak dikenal.`);
  }
}
