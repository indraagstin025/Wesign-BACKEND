import { jest } from "@jest/globals";
import { createUserController } from "../../../src/controllers/userController.js";

const buildResponse = () => {
  const res = {
    locals: {},
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
};

const buildService = () => ({
  getMyProfile: jest.fn(),
  getFullUserProfileData: jest.fn().mockResolvedValue({
    user: { id: "u-1", profilePictureUrl: "u-1/avatar.webp" },
    profilePictures: [{ id: "p-1", url: "u-1/old.webp", isActive: false }],
  }),
  updateUserProfile: jest.fn().mockResolvedValue({
    id: "u-1",
    name: "Nama Baru",
    profilePictureUrl: "u-1/avatar.webp",
  }),
  updateUserProfileWithNewPicture: jest.fn().mockResolvedValue({
    user: { id: "u-1", profilePictureUrl: "u-1/new.webp" },
    profilePictures: [],
  }),
  updateUserProfileWithOldPicture: jest.fn().mockResolvedValue({
    user: { id: "u-1", profilePictureUrl: "u-1/old.webp" },
    profilePictures: [],
  }),
  getUserProfilePictures: jest.fn().mockResolvedValue([]),
  deleteUserProfilePicture: jest.fn().mockResolvedValue({
    user: { id: "u-1", profilePictureUrl: null },
    profilePictures: [],
  }),
  getUserQuota: jest.fn(),
  updateTourProgress: jest.fn(),
  createReport: jest.fn().mockResolvedValue({
    id: "r-1",
    title: "Bug",
    description: "Detail",
    status: "PENDING",
  }),
});

describe("userController - DTO, routing use case, dan response", () => {
  it("hanya meneruskan field allowlist ke use case update profil", async () => {
    const service = buildService();
    const controller = createUserController(service);
    const req = {
      user: { id: "u-1" },
      body: {
        name: "Nama Baru",
        company: "PT Contoh",
        isSuperAdmin: true,
        userStatus: "SUSPENDED",
      },
    };
    const res = buildResponse();
    const next = jest.fn();

    await controller.updateMyProfile(req, res, next);

    expect(service.updateUserProfile).toHaveBeenCalledWith(
      "u-1",
      { name: "Nama Baru", company: "PT Contoh" },
      req,
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          user: expect.objectContaining({ id: "u-1" }),
        }),
      }),
    );
  });

  it("mendelegasikan upload foto baru beserta req", async () => {
    const service = buildService();
    const controller = createUserController(service);
    const file = { buffer: Buffer.from("x"), mimetype: "image/png" };
    const req = { user: { id: "u-1" }, body: { title: "CTO" }, file };
    const res = buildResponse();

    await controller.updateMyProfile(req, res, jest.fn());

    expect(service.updateUserProfileWithNewPicture).toHaveBeenCalledWith(
      "u-1",
      { title: "CTO" },
      file,
      req,
    );
  });

  it("mendelegasikan pemakaian foto lama tanpa memanggil jalur upload", async () => {
    const service = buildService();
    const controller = createUserController(service);
    const req = {
      user: { id: "u-1" },
      body: { name: "Nama", profilePictureId: "p-old" },
    };
    const res = buildResponse();

    await controller.updateMyProfile(req, res, jest.fn());

    expect(service.updateUserProfileWithOldPicture).toHaveBeenCalledWith(
      "u-1",
      { name: "Nama" },
      "p-old",
      req,
    );
    expect(service.updateUserProfileWithNewPicture).not.toHaveBeenCalled();
  });

  it("mengambil history foto dengan pagination default dan limit eksplisit", async () => {
    const service = buildService();
    const controller = createUserController(service);
    const res = buildResponse();

    await controller.getProfilePictures(
      { user: { id: "u-1" }, query: {} },
      res,
      jest.fn(),
    );
    await controller.getProfilePictures(
      { user: { id: "u-1" }, query: { page: "2", limit: "5" } },
      res,
      jest.fn(),
    );

    expect(service.getUserProfilePictures).toHaveBeenNthCalledWith(1, "u-1", 1, 20);
    expect(service.getUserProfilePictures).toHaveBeenNthCalledWith(2, "u-1", 2, 5);
  });

  it("mengembalikan status 201 saat membuat laporan", async () => {
    const service = buildService();
    const controller = createUserController(service);
    const req = {
      user: { id: "u-1" },
      body: { title: "Bug", description: "Detail" },
    };
    const res = buildResponse();

    await controller.createReport(req, res, jest.fn());

    expect(service.createReport).toHaveBeenCalledWith(
      "u-1",
      { title: "Bug", description: "Detail" },
      req,
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it("meneruskan error use case ke middleware error", async () => {
    const service = buildService();
    const failure = new Error("gagal");
    service.updateUserProfile.mockRejectedValue(failure);
    const controller = createUserController(service);
    const next = jest.fn();

    await controller.updateMyProfile(
      { user: { id: "u-1" }, body: { name: "Nama" } },
      buildResponse(),
      next,
    );

    expect(next).toHaveBeenCalledWith(failure);
  });
});
