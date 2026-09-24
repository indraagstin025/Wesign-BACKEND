import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { PrismaGroupInvitationRepository } from "../../../../../src/repository/prisma/PrismaGroupInvitationRepository.js";
import CommonError from "../../../../../src/errors/CommonError.js";

describe("PrismaGroupInvitationRepository", () => {
  let repository;
  let mockPrisma;

  beforeEach(() => {
    mockPrisma = {
      groupInvitation: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };

    repository = new PrismaGroupInvitationRepository(mockPrisma);
  });

  describe("constructor", () => {
    it("Negative Path: melempar InternalServerError jika prisma client null", () => {
      expect(() => new PrismaGroupInvitationRepository(null)).toThrow(
        "Prisma client tidak ditemukan."
      );
    });
  });

  describe("create", () => {
    it("Happy Path: berhasil membuat undangan baru", async () => {
      // Arrange
      const input = { groupId: 10, inviterId: "u1", token: "tok-123", role: "member" };
      const created = { id: 1, ...input };
      mockPrisma.groupInvitation.create.mockResolvedValue(created);

      // Act
      const result = await repository.create(input);

      // Assert
      expect(result).toEqual(created);
      expect(mockPrisma.groupInvitation.create).toHaveBeenCalledWith({ data: input });
    });

    it("Negative Path: melempar DatabaseError jika query create gagal", async () => {
      // Arrange
      mockPrisma.groupInvitation.create.mockRejectedValue(new Error("Connection error"));

      // Act & Assert
      await expect(repository.create({})).rejects.toThrow(CommonError);
    });
  });

  describe("findByToken", () => {
    it("Happy Path: berhasil menemukan undangan berdasarkan token", async () => {
      // Arrange
      const invitation = { id: 1, token: "tok-123", status: "active" };
      mockPrisma.groupInvitation.findUnique.mockResolvedValue(invitation);

      // Act
      const result = await repository.findByToken("tok-123");

      // Assert
      expect(result).toEqual(invitation);
      expect(mockPrisma.groupInvitation.findUnique).toHaveBeenCalledWith({
        where: { token: "tok-123" },
      });
    });

    it("Boundary Case: mengembalikan null jika token tidak ditemukan", async () => {
      // Arrange
      mockPrisma.groupInvitation.findUnique.mockResolvedValue(null);

      // Act
      const result = await repository.findByToken("tok-tidak-ada");

      // Assert
      expect(result).toBeNull();
    });

    it("Negative Path: melempar DatabaseError jika query gagal", async () => {
      // Arrange
      mockPrisma.groupInvitation.findUnique.mockRejectedValue(new Error("Query failed"));

      // Act & Assert
      await expect(repository.findByToken("tok-error")).rejects.toThrow(CommonError);
    });
  });

  describe("update", () => {
    it("Happy Path: berhasil memperbarui data undangan", async () => {
      // Arrange
      const updated = { id: 1, status: "used" };
      mockPrisma.groupInvitation.update.mockResolvedValue(updated);

      // Act
      const result = await repository.update(1, { status: "used" });

      // Assert
      expect(result).toEqual(updated);
      expect(mockPrisma.groupInvitation.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { status: "used" },
      });
    });

    it("Negative Path: melempar DatabaseError jika query update gagal", async () => {
      // Arrange
      mockPrisma.groupInvitation.update.mockRejectedValue(new Error("Update failed"));

      // Act & Assert
      await expect(repository.update(1, { status: "revoked" })).rejects.toThrow(CommonError);
    });
  });
});
