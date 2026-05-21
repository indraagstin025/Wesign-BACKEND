import { DOCUMENT_TYPES } from "../config/constants.js";

export const DOCUMENT_SCOPE_TYPES = Object.freeze({
  PERSONAL: "personal",
  GROUP: "group",
  PACKAGE_ITEM: "packageItem",
});

export const DocumentScope = Object.freeze({
  personal(userId) {
    return { kind: DOCUMENT_SCOPE_TYPES.PERSONAL, userId };
  },

  group(groupId) {
    return { kind: DOCUMENT_SCOPE_TYPES.GROUP, groupId };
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

  if (document.groupId !== null && document.groupId !== undefined) {
    return DocumentScope.group(document.groupId);
  }

  if (DocumentScope.isPackageItemType(document.type)) {
    return DocumentScope.packageItem(document.userId);
  }

  return DocumentScope.personal(document.userId);
}

export function scopeToVersionData(scope, ownerUserId = null) {
  if (!scope?.kind) {
    throw new Error("DocumentScope tidak valid.");
  }

  return {
    scopeKind: scope.kind,
    scopeUserId: scope.userId ?? ownerUserId,
    scopeGroupId: scope.groupId ?? null,
  };
}

export function scopeToWhere(scope) {
  if (!scope?.kind) {
    throw new Error("DocumentScope tidak valid.");
  }

  switch (scope.kind) {
    case DOCUMENT_SCOPE_TYPES.PERSONAL:
      return {
        userId: scope.userId,
        groupId: null,
        type: { not: DOCUMENT_TYPES.PACKAGE_ITEM },
      };

    case DOCUMENT_SCOPE_TYPES.GROUP:
      return { groupId: scope.groupId };

    case DOCUMENT_SCOPE_TYPES.PACKAGE_ITEM:
      return {
        userId: scope.userId,
        groupId: null,
        type: DOCUMENT_TYPES.PACKAGE_ITEM,
      };

    default:
      throw new Error(`DocumentScope '${scope.kind}' tidak dikenal.`);
  }
}
