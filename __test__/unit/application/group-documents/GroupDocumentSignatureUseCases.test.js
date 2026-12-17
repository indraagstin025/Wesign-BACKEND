import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupDocumentSignatureUseCases } from "../../../../src/application/group-documents/GroupDocumentSignatureUseCases.js";

describe("GroupDocumentSignatureUseCases (Facade)", () => {
  let facade;
  let mockDeps;

  beforeEach(() => {
    mockDeps = {
      groupSignatureRepository: {},
      groupDocumentSignerRepository: {},
      documentRepository: {},
      versionRepository: {},
      groupMemberRepository: {},
      auditService: {},
      io: { to: jest.fn().mockReturnValue({ emit: jest.fn() }) },
      notificationService: {},
    };

    facade = new GroupDocumentSignatureUseCases(mockDeps);
  });

  it("mendelegasikan saveDraft ke draftUseCases.saveDraft", async () => {
    // Arrange
    const spy = jest.spyOn(facade.draftUseCases, "saveDraft").mockResolvedValue({ id: "draft-1" });

    // Act
    const result = await facade.saveDraft("u1", "d1", { positionX: 10 });

    // Assert
    expect(spy).toHaveBeenCalledWith("u1", "d1", { positionX: 10 });
    expect(result).toEqual({ id: "draft-1" });
  });

  it("mendelegasikan updateDraftPosition ke draftUseCases.updateDraftPosition", async () => {
    // Arrange
    const spy = jest.spyOn(facade.draftUseCases, "updateDraftPosition").mockResolvedValue({ id: "draft-1", positionX: 20 });

    // Act
    const result = await facade.updateDraftPosition("u1", "sig-1", { positionX: 20 });

    // Assert
    expect(spy).toHaveBeenCalledWith("u1", "sig-1", { positionX: 20 });
    expect(result).toEqual({ id: "draft-1", positionX: 20 });
  });

  it("mendelegasikan deleteDraft ke draftUseCases.deleteDraft", async () => {
    // Arrange
    const spy = jest.spyOn(facade.draftUseCases, "deleteDraft").mockResolvedValue(true);

    // Act
    const result = await facade.deleteDraft("u1", "sig-1");

    // Assert
    expect(spy).toHaveBeenCalledWith("u1", "sig-1");
    expect(result).toBe(true);
  });

  it("mendelegasikan signDocument ke signingUseCases.signDocument", async () => {
    // Arrange
    const spy = jest.spyOn(facade.signingUseCases, "signDocument").mockResolvedValue({ status: "SIGNED" });

    // Act
    const result = await facade.signDocument("u1", "d1", {}, {});

    // Assert
    expect(spy).toHaveBeenCalledWith("u1", "d1", {}, {}, null);
    expect(result).toEqual({ status: "SIGNED" });
  });

  it("mendelegasikan rejectDocument ke rejectionUseCases.rejectDocument", async () => {
    // Arrange
    const spy = jest.spyOn(facade.rejectionUseCases, "rejectDocument").mockResolvedValue({ message: "Rejected" });

    // Act
    const result = await facade.rejectDocument("u1", "d1", "Alasan");

    // Assert
    expect(spy).toHaveBeenCalledWith("u1", "d1", "Alasan");
    expect(result).toEqual({ message: "Rejected" });
  });
});
