import { describe, it, expect } from "@jest/globals";
import {
  groupSummaryKey,
  groupMembersKey,
  groupDocumentsKey,
  groupsUserListKey,
  groupAllKeysPattern,
  groupsUserListPattern,
  invalidateGroupCache,
  invalidateGroupsUserListCache,
  invalidateGroupDocumentMutationCache,
  GROUP_SUMMARY_TTL_SECONDS,
  GROUP_MEMBERS_TTL_SECONDS,
  GROUP_DOCUMENTS_TTL_SECONDS,
  GROUPS_USER_LIST_TTL_SECONDS,
} from "../../../../src/application/group-management/GroupCacheHelper.js";

describe("GroupCacheHelper", () => {
  it("Happy Path: menghasilkan cache key format yang sesuai", () => {
    expect(groupSummaryKey(10)).toBe("group:10:summary");
    expect(groupMembersKey(10, 1, 20, "hash123")).toBe("group:10:members:p1:l20:fhash123");
    expect(groupDocumentsKey(10, 2, 5, "hash456")).toBe("group:10:documents:p2:l5:fhash456");
    expect(groupsUserListKey("user-1")).toBe("groups:user:user-1:list");
    expect(groupAllKeysPattern(10)).toBe("group:10:*");
    expect(groupsUserListPattern()).toBe("groups:user:*:list");
  });

  it("Happy Path: memvalidasi konstanta TTL", () => {
    expect(GROUP_SUMMARY_TTL_SECONDS).toBe(180);
    expect(GROUP_MEMBERS_TTL_SECONDS).toBe(60);
    expect(GROUP_DOCUMENTS_TTL_SECONDS).toBe(45);
    expect(GROUPS_USER_LIST_TTL_SECONDS).toBe(60);
  });

  it("Boundary Case: invalidateGroupCache mengembalikan 0 jika groupId null atau falsy", async () => {
    const resNull = await invalidateGroupCache(null);
    const resUndefined = await invalidateGroupCache(undefined);
    expect(resNull).toBe(0);
    expect(resUndefined).toBe(0);
  });

  it("Happy Path: fungsi invalidasi cache berjalan aman tanpa melempar exception", async () => {
    await expect(invalidateGroupCache(10)).resolves.not.toThrow();
    await expect(invalidateGroupsUserListCache()).resolves.not.toThrow();
    await expect(invalidateGroupDocumentMutationCache(10)).resolves.not.toThrow();
  });
});
