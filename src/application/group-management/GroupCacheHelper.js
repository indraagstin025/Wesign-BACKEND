import { invalidatePattern } from "../../lib/cache.js";
import { GroupCacheTTL } from "../../config/documentConstants.js";

// Re-export TTL constants untuk backward compatibility.
// Nilai aslinya sekarang terpusat di `documentConstants.js` → GroupCacheTTL.
export const GROUP_SUMMARY_TTL_SECONDS = GroupCacheTTL.SUMMARY_SECONDS;
export const GROUP_MEMBERS_TTL_SECONDS = GroupCacheTTL.MEMBERS_SECONDS;
export const GROUP_DOCUMENTS_TTL_SECONDS = GroupCacheTTL.DOCUMENTS_SECONDS;
export const GROUPS_USER_LIST_TTL_SECONDS = GroupCacheTTL.USER_LIST_SECONDS;

export const groupSummaryKey = (groupId) => `group:${groupId}:summary`;
export const groupMembersKey = (groupId, page, limit, filterHash) =>
  `group:${groupId}:members:p${page}:l${limit}:f${filterHash}`;
export const groupDocumentsKey = (groupId, page, limit, filterHash) =>
  `group:${groupId}:documents:p${page}:l${limit}:f${filterHash}`;

export const groupAllKeysPattern = (groupId) => `group:${groupId}:*`;
export const groupsUserListKey = (userId) => `groups:user:${userId}:list`;
export const groupsUserListPattern = () => "groups:user:*:list";

export async function invalidateGroupCache(groupId) {
  if (!groupId) return 0;
  return invalidatePattern(groupAllKeysPattern(groupId));
}

export async function invalidateGroupsUserListCache() {
  return invalidatePattern(groupsUserListPattern());
}

export async function invalidateGroupDocumentMutationCache(groupId) {
  await Promise.all([
    invalidateGroupCache(groupId),
    invalidateGroupsUserListCache(),
  ]);
}