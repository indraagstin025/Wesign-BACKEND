import { invalidatePattern } from "../../lib/cache.js";

export const GROUP_SUMMARY_TTL_SECONDS = 3 * 60;
export const GROUP_MEMBERS_TTL_SECONDS = 60;
export const GROUP_DOCUMENTS_TTL_SECONDS = 45;
export const GROUPS_USER_LIST_TTL_SECONDS = 60;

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
