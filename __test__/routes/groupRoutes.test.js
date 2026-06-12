import { jest } from "@jest/globals";

import createGroupRoutes from "../../src/routes/groupRoutes.js";
import { documentUploadRateLimiter } from "../../src/middleware/rateLimitMiddleware.js";

describe("groupRoutes", () => {
  const noop = jest.fn((req, res, next) => next?.());

  const groupController = {
    createGroup: noop,
    getAllUserGroups: noop,
    getGroupSummary: noop,
    getGroupMembers: noop,
    getGroupById: noop,
    updateGroup: noop,
    deleteGroup: noop,
    removeMember: noop,
    acceptInvitation: noop,
    createInvitation: noop,
    getGroupDocuments: noop,
  };

  const groupDocumentController = {
    getDeletedGroupDocuments: noop,
    restoreGroupDocument: noop,
    uploadGroupDocument: noop,
    assignDocumentToGroup: noop,
    unassignDocumentFromGroup: noop,
    getGroupDocumentDetail: noop,
    deleteGroupDocument: noop,
    updateDocumentSigners: noop,
    finalizeDocument: noop,
  };

  it("memasang documentUploadRateLimiter sebelum handler upload dokumen group", () => {
    const router = createGroupRoutes(groupController, groupDocumentController);

    const uploadRoute = router.stack.find(
      (layer) => layer.route?.path === "/:groupId/documents/upload",
    )?.route;

    expect(uploadRoute).toBeDefined();

    const handles = uploadRoute.stack.map((layer) => layer.handle);
    const limiterIndex = handles.indexOf(documentUploadRateLimiter);
    const controllerIndex = handles.indexOf(groupDocumentController.uploadGroupDocument);

    expect(limiterIndex).toBeGreaterThanOrEqual(0);
    expect(controllerIndex).toBeGreaterThanOrEqual(0);
    expect(limiterIndex).toBeLessThan(controllerIndex);
    expect(handles[limiterIndex + 1]).not.toBe(groupDocumentController.uploadGroupDocument);
  });
});
