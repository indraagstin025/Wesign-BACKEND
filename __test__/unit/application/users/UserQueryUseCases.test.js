import { jest } from "@jest/globals";
import { UserQueryUseCases } from "../../../../src/application/users/UserQueryUseCases.js";
import { AVATAR_LIMITS, USER_QUOTAS } from "../../../../src/config/constants.js";

const buildContext = () => ({
  userRepository: {
    findById: jest.fn().mockResolvedValue({
      id: "u-1",
      userStatus: "ACTIVE",
      profilePictureUrl: "u-1/avatar.webp",
    }),
    findAllProfilePictures: jest.fn().mockResolvedValue([
      { id: "p-1", url: "u-1/first.webp", isActive: true },
    ]),
    getUserUsageStats: jest.fn().mockResolvedValue({
      ownedGroupsCount: 2,
      personalDocsCount: 50,
    }),
  },
  fileStorage: {
    getPublicUrl: jest.fn((path) => `https://cdn.example/${path}`),
  },
});

describe("UserQueryUseCases - history dan kuota", () => {
  it("membatasi limit history dan memakai default 20", async () => {
    const context = buildContext();
    const useCases = new UserQueryUseCases(context);

    await useCases.getUserProfilePictures("u-1");
    await useCases.getUserProfilePictures("u-1", 2, 999);
    await useCases.getUserProfilePictures("u-1", 0, -5);

    expect(context.userRepository.findAllProfilePictures).toHaveBeenNthCalledWith(
      1,
      "u-1",
      1,
      AVATAR_LIMITS.HISTORY_DEFAULT_LIMIT,
    );
    expect(context.userRepository.findAllProfilePictures).toHaveBeenNthCalledWith(
      2,
      "u-1",
      2,
      AVATAR_LIMITS.HISTORY_MAX_LIMIT,
    );
    expect(context.userRepository.findAllProfilePictures).toHaveBeenNthCalledWith(
      3,
      "u-1",
      1,
      AVATAR_LIMITS.HISTORY_DEFAULT_LIMIT,
    );
  });

  it("mengubah path foto menjadi public URL", async () => {
    const context = buildContext();
    const useCases = new UserQueryUseCases(context);

    const pictures = await useCases.getUserProfilePictures("u-1");

    expect(pictures[0].url).toBe("https://cdn.example/u-1/first.webp");
    expect(context.fileStorage.getPublicUrl).toHaveBeenCalledWith("u-1/first.webp");
  });

  it("membangun kuota dari usage personal yang sudah difilter repository", async () => {
    const context = buildContext();
    const useCases = new UserQueryUseCases(context);

    const quota = await useCases._buildUserQuota("u-1");

    expect(quota.userStatus).toBe("ACTIVE");
    expect(quota.limits.maxPersonalDocs).toBe(USER_QUOTAS.MAX_PERSONAL_DOCS);
    expect(quota.usage).toEqual({
      ownedGroups: 2,
      totalPersonalDocuments: 50,
    });
    expect(quota.quotaPercentages).toEqual({
      ownedGroups: 20,
      personalDocuments: 25,
    });
  });

  it("mengubah avatar profil menjadi public URL", async () => {
    const context = buildContext();
    const useCases = new UserQueryUseCases(context);

    const user = await useCases.getMyProfile("u-1");

    expect(user.profilePictureUrl).toBe("https://cdn.example/u-1/avatar.webp");
  });
});
