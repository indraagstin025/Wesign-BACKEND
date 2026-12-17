import { jest } from "@jest/globals";
import sharp from "sharp";
import UserError from "../../../../src/errors/UserError.js";

const req = { headers: { "user-agent": "jest" } };

const buildContext = () => {
  const userRepository = {
    findById: jest.fn().mockResolvedValue({
      id: "u-1",
      name: "Nama Lama",
      company: null,
      profilePictureUrl: null,
    }),
    update: jest.fn().mockImplementation((id, data) => Promise.resolve({ id, ...data })),
    findProfilePictureByHash: jest.fn().mockResolvedValue(null),
    createProfilePictureAndActivate: jest.fn().mockResolvedValue({
      id: "p-new",
      url: "u-1/new.webp",
    }),
    selectProfilePictureForUser: jest.fn().mockResolvedValue({
      id: "p-old",
      url: "u-1/old.webp",
    }),
    deleteProfilePictureForUser: jest.fn().mockResolvedValue({
      id: "p-old",
      url: "u-1/old.webp",
    }),
    mergeTourProgress: jest.fn().mockResolvedValue({
      dashboard_intro: true,
      document_tour: true,
    }),
    createUserReport: jest.fn().mockResolvedValue({ id: "r-1" }),
  };

  const fileStorage = {
    uploadProfilePicture: jest.fn().mockResolvedValue("u-1/new.webp"),
    deleteFile: jest.fn().mockResolvedValue(undefined),
    getPublicUrl: jest.fn((path) => `https://storage.example/${path}`),
  };

  const queryUseCases = {
    getMyProfile: jest.fn().mockResolvedValue({ id: "u-1", name: "Nama Baru" }),
    getFullUserProfileData: jest.fn().mockResolvedValue({
      user: { id: "u-1", profilePictureUrl: "https://storage.example/u-1/new.webp" },
      profilePictures: [],
    }),
  };

  const auditService = { log: jest.fn().mockResolvedValue(undefined) };

  return { userRepository, fileStorage, queryUseCases, auditService };
};

describe("UserProfileUseCases - allowlist, audit, dan lifecycle foto", () => {
  let UserProfileUseCases;

  beforeAll(async () => {
    process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
    ({ UserProfileUseCases } = await import(
      "../../../../src/application/users/UserProfileUseCases.js"
    ));
  });

  it("hanya meneruskan field allowlist dan mencatat audit UPDATE_USER", async () => {
    const context = buildContext();
    const useCases = new UserProfileUseCases(context);

    await useCases.updateUserProfile(
      "u-1",
      {
        name: "Nama Baru",
        email: "attacker@example.com",
        isSuperAdmin: true,
        userStatus: "SUSPENDED",
      },
      req,
    );

    expect(context.userRepository.update).toHaveBeenCalledWith("u-1", {
      name: "Nama Baru",
    });
    expect(context.auditService.log).toHaveBeenCalledWith(
      "UPDATE_USER",
      "u-1",
      "u-1",
      expect.any(String),
      req,
      expect.objectContaining({
        targetType: "USER",
        previousData: { name: "Nama Lama" },
        newData: { name: "Nama Baru" },
      }),
    );
  });

  it("menolak field sensitif pada jalur pakai foto lama", async () => {
    const context = buildContext();
    const useCases = new UserProfileUseCases(context);

    await useCases.updateUserProfileWithOldPicture(
      "u-1",
      { name: "Nama Baru", isSuperAdmin: true },
      "p-old",
      req,
    );

    expect(context.userRepository.selectProfilePictureForUser).toHaveBeenCalledWith(
      "u-1",
      "p-old",
      { name: "Nama Baru" },
    );
  });

  it("mengunggah hasil re-encode WEBP, bukan buffer asli", async () => {
    const context = buildContext();
    const useCases = new UserProfileUseCases(context);
    const input = await sharp({
      create: {
        width: 20,
        height: 20,
        channels: 3,
        background: { r: 1, g: 2, b: 3 },
      },
    })
      .png()
      .toBuffer();

    await useCases.updateUserProfileWithNewPicture(
      "u-1",
      { company: "PT Contoh", isSuperAdmin: true, email: "attacker@example.com" },
      { buffer: input, mimetype: "image/png", originalname: "avatar.png" },
      req,
    );

    const uploadArgs = context.fileStorage.uploadProfilePicture.mock.calls[0][0];
    expect(uploadArgs.mimetype).toBe("image/webp");
    expect(uploadArgs.extension).toBe("webp");
    expect(uploadArgs.buffer).not.toEqual(input);
    expect(context.userRepository.createProfilePictureAndActivate).toHaveBeenCalledWith(
      "u-1",
      expect.objectContaining({ url: "u-1/new.webp" }),
      { company: "PT Contoh" },
    );
    expect(context.auditService.log).toHaveBeenCalledWith(
      "UPDATE_USER",
      "u-1",
      "u-1",
      "User mengunggah foto profil baru.",
      req,
      expect.objectContaining({
        targetType: "USER",
        newData: expect.objectContaining({
          company: "PT Contoh",
          profilePictureUrl: "u-1/new.webp",
        }),
      }),
    );
  });

  it("mengaktifkan kembali foto lama yang sudah ada tanpa upload ulang", async () => {
    const context = buildContext();
    context.userRepository.findProfilePictureByHash.mockResolvedValue({
      id: "p-old",
      url: "u-1/old.webp",
      isActive: false,
    });
    const useCases = new UserProfileUseCases(context);
    const input = await sharp({
      create: { width: 10, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();

    await useCases.updateUserProfileWithNewPicture(
      "u-1",
      { isSuperAdmin: true },
      { buffer: input, mimetype: "image/png" },
      req,
    );

    expect(context.fileStorage.uploadProfilePicture).not.toHaveBeenCalled();
    expect(context.userRepository.createProfilePictureAndActivate).not.toHaveBeenCalled();
    expect(context.userRepository.selectProfilePictureForUser).toHaveBeenCalledWith(
      "u-1",
      "p-old",
      {},
    );
  });

  it("menolak upload ulang foto yang sedang aktif", async () => {
    const context = buildContext();
    context.userRepository.findProfilePictureByHash.mockResolvedValue({
      id: "p-active",
      url: "u-1/active.webp",
      isActive: true,
    });
    const useCases = new UserProfileUseCases(context);
    const input = await sharp({
      create: { width: 10, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();

    await expect(
      useCases.updateUserProfileWithNewPicture(
        "u-1",
        {},
        { buffer: input, mimetype: "image/png" },
        req,
      ),
    ).rejects.toMatchObject({ code: "DUPLICATE_PROFILE_PICTURE" });

    expect(context.fileStorage.uploadProfilePicture).not.toHaveBeenCalled();
  });

  it("menghapus baris foto lebih dulu lalu objek storage", async () => {
    const context = buildContext();
    const useCases = new UserProfileUseCases(context);

    await useCases.deleteUserProfilePicture("u-1", "p-old", req);

    expect(context.userRepository.deleteProfilePictureForUser).toHaveBeenCalledWith(
      "u-1",
      "p-old",
    );
    expect(context.fileStorage.deleteFile).toHaveBeenCalledWith("u-1/old.webp");
    expect(context.auditService.log).toHaveBeenCalledWith(
      "UPDATE_USER",
      "u-1",
      "u-1",
      "User menghapus foto profil dari riwayat.",
      req,
      expect.objectContaining({ targetType: "USER" }),
    );
  });

  it("tidak menyentuh storage jika database menolak hapus foto aktif", async () => {
    const context = buildContext();
    context.userRepository.deleteProfilePictureForUser.mockRejectedValue(
      UserError.CannotDeleteActivePicture(),
    );
    const useCases = new UserProfileUseCases(context);

    await expect(
      useCases.deleteUserProfilePicture("u-1", "p-active", req),
    ).rejects.toMatchObject({ code: "CANNOT_DELETE_ACTIVE_PICTURE" });

    expect(context.fileStorage.deleteFile).not.toHaveBeenCalled();
  });

  it("melempar PictureNotFound jika foto yang dihapus tidak ada", async () => {
    const context = buildContext();
    context.userRepository.deleteProfilePictureForUser.mockResolvedValue(null);
    const useCases = new UserProfileUseCases(context);

    await expect(
      useCases.deleteUserProfilePicture("u-1", "p-missing", req),
    ).rejects.toMatchObject({ code: "PICTURE_NOT_FOUND" });

    expect(context.fileStorage.deleteFile).not.toHaveBeenCalled();
  });

  it("membersihkan objek storage jika transaksi foto gagal", async () => {
    const context = buildContext();
    context.userRepository.createProfilePictureAndActivate.mockRejectedValue(
      UserError.ProfilePictureQuotaReached(10),
    );
    const useCases = new UserProfileUseCases(context);
    const input = await sharp({
      create: {
        width: 10,
        height: 10,
        channels: 3,
        background: { r: 1, g: 2, b: 3 },
      },
    })
      .png()
      .toBuffer();

    await expect(
      useCases.updateUserProfileWithNewPicture(
        "u-1",
        {},
        { buffer: input, mimetype: "image/png" },
        req,
      ),
    ).rejects.toMatchObject({ code: "PROFILE_PICTURE_QUOTA_REACHED" });

    expect(context.fileStorage.deleteFile).toHaveBeenCalledWith("u-1/new.webp");
  });
});

describe("UserMiscUseCases - tour dan laporan", () => {
  let UserMiscUseCases;

  beforeAll(async () => {
    process.env.ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET || "test-secret";
    ({ UserMiscUseCases } = await import(
      "../../../../src/application/users/UserMiscUseCases.js"
    ));
  });

  it("menggabungkan tour progress secara atomik dan mencatat audit", async () => {
    const context = buildContext();
    const useCases = new UserMiscUseCases(context);

    const result = await useCases.updateTourProgress("u-1", "document_tour", req);

    expect(context.userRepository.mergeTourProgress).toHaveBeenCalledWith(
      "u-1",
      "document_tour",
      expect.any(Number),
    );
    expect(result.document_tour).toBe(true);
    expect(context.auditService.log).toHaveBeenCalledWith(
      "UPDATE_USER",
      "u-1",
      "u-1",
      expect.any(String),
      req,
      expect.objectContaining({
        targetType: "USER",
        newData: expect.objectContaining({ tourKey: "document_tour" }),
      }),
    );
  });

  it("menolak tourKey yang tidak sesuai format", async () => {
    const context = buildContext();
    const useCases = new UserMiscUseCases(context);

    await expect(
      useCases.updateTourProgress("u-1", "Key Dengan Spasi", req),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(context.userRepository.mergeTourProgress).not.toHaveBeenCalled();
  });

  it("memvalidasi dan mencatat laporan baru", async () => {
    const context = buildContext();
    const useCases = new UserMiscUseCases(context);

    await useCases.createReport(
      "u-1",
      { title: "  Bug upload  ", description: "  Detail bug  " },
      req,
    );

    expect(context.userRepository.createUserReport).toHaveBeenCalledWith("u-1", {
      title: "Bug upload",
      description: "Detail bug",
    });
    expect(context.auditService.log).toHaveBeenCalledWith(
      "CREATE_USER_REPORT",
      "u-1",
      "u-1",
      expect.any(String),
      req,
      expect.objectContaining({ targetType: "USER" }),
    );
  });

  it("menolak laporan dengan deskripsi melebihi 5000 karakter", async () => {
    const context = buildContext();
    const useCases = new UserMiscUseCases(context);

    await expect(
      useCases.createReport(
        "u-1",
        { title: "Judul", description: "x".repeat(5001) },
        req,
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(context.userRepository.createUserReport).not.toHaveBeenCalled();
  });
});
