import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { GroupUseCases } from "../../../../src/application/group-management/GroupUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";

describe("GroupUseCases (Facade)", () => {
  let groupUseCases;
  let mockGroupRepo;
  let mockMemberRepo;
  let mockInvitationRepo;
  let mockIo;
  let mockUserService;
  let mockSignerRepo;

  beforeEach(() => {
    mockGroupRepo = {
      countByAdminId: jest.fn(),
      createWithAdmin: jest.fn(),
      update: jest.fn(),
      findById: jest.fn(),
      deleteById: jest.fn(),
      findSummaryById: jest.fn(),
      findDocumentsByGroupId: jest.fn(),
    };

    mockMemberRepo = {
      findByGroupAndUser: jest.fn(),
      countByGroupId: jest.fn(),
      createFromInvitation: jest.fn(),
      deleteById: jest.fn(),
      findMembersByGroupId: jest.fn(),
      findAllByUserId: jest.fn(),
    };

    mockInvitationRepo = {
      create: jest.fn(),
      findByToken: jest.fn(),
    };

    mockIo = {
      to: jest.fn().mockReturnThis(),
      emit: jest.fn(),
    };

    mockUserService = {};
    mockSignerRepo = {};

    groupUseCases = new GroupUseCases(
      mockGroupRepo,
      mockMemberRepo,
      mockInvitationRepo,
      mockIo,
      mockUserService,
      mockSignerRepo
    );
  });

  describe("constructor", () => {
    it("Negative Path: melempar InternalServerError jika dependensi repo tidak lengkap", () => {
      expect(() => new GroupUseCases(null, mockMemberRepo, mockInvitationRepo)).toThrow(
        "Dependensi untuk GroupService tidak lengkap."
      );
      expect(() => new GroupUseCases(mockGroupRepo, null, mockInvitationRepo)).toThrow(
        "Dependensi untuk GroupService tidak lengkap."
      );
      expect(() => new GroupUseCases(mockGroupRepo, mockMemberRepo, null)).toThrow(
        "Dependensi untuk GroupService tidak lengkap."
      );
    });

    it("Happy Path: berhasil menginisialisasi sub-use-cases", () => {
      expect(groupUseCases.queryUseCases).toBeDefined();
      expect(groupUseCases.adminUseCases).toBeDefined();
      expect(groupUseCases.memberUseCases).toBeDefined();
    });
  });

  describe("_emitToGroup", () => {
    it("Happy Path: memancarkan event ke room socket group", () => {
      groupUseCases._emitToGroup(10, "test_event", { msg: "halo" });

      expect(mockIo.to).toHaveBeenCalledWith("group_10");
      expect(mockIo.emit).toHaveBeenCalledWith("test_event", { msg: "halo" });
    });

    it("Boundary Case: tidak crash jika io null atau groupId falsy", () => {
      const noIoCases = new GroupUseCases(mockGroupRepo, mockMemberRepo, mockInvitationRepo, null);
      expect(() => noIoCases._emitToGroup(10, "event", {})).not.toThrow();
      expect(() => groupUseCases._emitToGroup(null, "event", {})).not.toThrow();
    });
  });

  describe("Delegation Methods", () => {
    it("mendelegasikan query methods ke queryUseCases", async () => {
      const spySummary = jest.spyOn(groupUseCases.queryUseCases, "getGroupSummary").mockResolvedValue({ id: 1 });
      const spyMembers = jest.spyOn(groupUseCases.queryUseCases, "getGroupMembers").mockResolvedValue([]);
      const spyById = jest.spyOn(groupUseCases.queryUseCases, "getGroupById").mockResolvedValue({ id: 1 });
      const spyAll = jest.spyOn(groupUseCases.queryUseCases, "getAllUserGroups").mockResolvedValue([]);
      const spyDocs = jest.spyOn(groupUseCases.queryUseCases, "getGroupDocuments").mockResolvedValue([]);

      await groupUseCases.getGroupSummary(1, "u1");
      await groupUseCases.getGroupMembers(1, "u1", {});
      await groupUseCases.getGroupById(1, "u1", {});
      await groupUseCases.getAllUserGroups("u1");
      await groupUseCases.getGroupDocuments(1, "u1", {});

      expect(spySummary).toHaveBeenCalledWith(1, "u1");
      expect(spyMembers).toHaveBeenCalledWith(1, "u1", {});
      expect(spyById).toHaveBeenCalledWith(1, "u1", {});
      expect(spyAll).toHaveBeenCalledWith("u1");
      expect(spyDocs).toHaveBeenCalledWith(1, "u1", {});
    });

    it("mendelegasikan admin methods ke adminUseCases", async () => {
      const spyCreate = jest.spyOn(groupUseCases.adminUseCases, "createGroup").mockResolvedValue({ id: 1 });
      const spyUpdate = jest.spyOn(groupUseCases.adminUseCases, "updateGroup").mockResolvedValue({ id: 1 });
      const spyDelete = jest.spyOn(groupUseCases.adminUseCases, "deleteGroup").mockResolvedValue();

      await groupUseCases.createGroup("u1", "Grup A");
      await groupUseCases.updateGroup(1, "u1", "Grup B");
      await groupUseCases.deleteGroup(1, "u1");

      expect(spyCreate).toHaveBeenCalledWith("u1", "Grup A");
      expect(spyUpdate).toHaveBeenCalledWith(1, "u1", "Grup B");
      expect(spyDelete).toHaveBeenCalledWith(1, "u1");
    });

    it("mendelegasikan member methods ke memberUseCases", async () => {
      const spyInvite = jest.spyOn(groupUseCases.memberUseCases, "createInvitation").mockResolvedValue({ token: "t" });
      const spyAccept = jest.spyOn(groupUseCases.memberUseCases, "acceptInvitation").mockResolvedValue({ id: 2 });
      const spyRemove = jest.spyOn(groupUseCases.memberUseCases, "removeMember").mockResolvedValue();

      await groupUseCases.createInvitation(1, "u1", "member");
      await groupUseCases.acceptInvitation("tok", "u2");
      await groupUseCases.removeMember(1, "u1", "u2");

      expect(spyInvite).toHaveBeenCalledWith(1, "u1", "member");
      expect(spyAccept).toHaveBeenCalledWith("tok", "u2");
      expect(spyRemove).toHaveBeenCalledWith(1, "u1", "u2");
    });
  });
});
