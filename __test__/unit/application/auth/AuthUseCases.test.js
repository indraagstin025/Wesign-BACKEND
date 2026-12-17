import { jest } from "@jest/globals";
import { AuthUseCases } from "../../../../src/application/auth/AuthUseCases.js";
import CommonError from "../../../../src/errors/CommonError.js";
import AuthError from "../../../../src/errors/AuthError.js";

describe("AuthUseCases & Commands (AAA Pattern)", () => {
  let authUseCases;
  let mockAuthRepo;
  let mockGoogleOAuthService;

  beforeEach(() => {
    // -------------------------------------------------------------
    // Arrange: Siapkan mock untuk AuthRepository dan GoogleOAuthService
    // -------------------------------------------------------------
    mockAuthRepo = {
      registerUser: jest.fn().mockResolvedValue({
        id: "user-new-01",
        email: "user@example.com",
        name: "User Baru",
      }),
      loginUser: jest.fn().mockResolvedValue({
        user: { id: "user-01", email: "user@example.com" },
        accessToken: "access-token-xyz",
        refreshToken: "refresh-token-xyz",
      }),
      refreshSession: jest.fn().mockResolvedValue({
        user: { id: "user-01", email: "user@example.com" },
        accessToken: "new-access-token",
        refreshToken: "new-refresh-token",
      }),
      revokeRefreshToken: jest.fn().mockResolvedValue(true),
      logoutUser: jest.fn().mockResolvedValue({
        success: true,
        message: "Berhasil keluar dan sesi dicabut.",
      }),
      forgotPassword: jest.fn().mockResolvedValue({ message: "Email reset terkirim" }),
      resetPassword: jest.fn().mockResolvedValue({ message: "Password berhasil diubah" }),
      verifyEmail: jest.fn().mockResolvedValue({ message: "Email berhasil diverifikasi" }),
      handleGoogleAuth: jest.fn().mockResolvedValue({
        user: { id: "user-google-01", email: "google.user@gmail.com" },
        session: { accessToken: "acc-token-google", refreshToken: "ref-token-google" },
      }),
    };

    mockGoogleOAuthService = {
      getAuthorizationUrl: jest.fn().mockReturnValue("https://accounts.google.com/o/oauth2/v2/auth?client_id=123"),
      exchangeCodeForTokens: jest.fn().mockResolvedValue({
        access_token: "google-access-token-valid",
        id_token: "google-id-token-valid",
      }),
      getUserInfo: jest.fn().mockResolvedValue({
        id: "google-uid-12345",
        email: "google.user@gmail.com",
        name: "Google User",
        isVerified: true,
      }),
    };

    authUseCases = new AuthUseCases(mockAuthRepo, mockGoogleOAuthService);
  });

  // =================================================================
  // 1. HAPPY PATH SCENARIOS
  // =================================================================
  describe("Happy Path Scenarios", () => {
    it("berhasil mendaftarkan pengguna baru lewat registerUser", async () => {
      // Arrange
      const email = "user@example.com";
      const password = "Password123!";
      const additionalData = { name: "User Baru" };

      // Act
      const result = await authUseCases.registerUser(email, password, additionalData);

      // Assert
      expect(result).toBeDefined();
      expect(result.id).toBe("user-new-01");
      expect(mockAuthRepo.registerUser).toHaveBeenCalledWith(email, password, additionalData);
    });

    it("berhasil melakukan login pengguna dengan kredensial valid", async () => {
      // Arrange
      const email = "user@example.com";
      const password = "Password123!";
      const fingerprint = { ipAddress: "127.0.0.1", userAgent: "Jest" };

      // Act
      const result = await authUseCases.loginUser(email, password, fingerprint);

      // Assert
      expect(result).toBeDefined();
      expect(result.accessToken).toBe("access-token-xyz");
      expect(mockAuthRepo.loginUser).toHaveBeenCalledWith(email, password, fingerprint);
    });

    it("berhasil menghasilkan Google Auth URL", () => {
      // Arrange
      const state = "csrf-state-token";

      // Act
      const url = authUseCases.getGoogleAuthUrl(state);

      // Assert
      expect(url).toContain("https://accounts.google.com");
      expect(mockGoogleOAuthService.getAuthorizationUrl).toHaveBeenCalledWith(state, {});
    });

    it("berhasil menangani Google Callback dan membuat sesi login", async () => {
      // Arrange
      const code = "valid-google-auth-code";
      const fingerprint = { ipAddress: "127.0.0.1" };

      // Act
      const result = await authUseCases.handleGoogleCallback(code, fingerprint);

      // Assert
      expect(result).toBeDefined();
      expect(mockGoogleOAuthService.exchangeCodeForTokens).toHaveBeenCalledWith(code);
      expect(mockGoogleOAuthService.getUserInfo).toHaveBeenCalledWith("google-access-token-valid");
      expect(mockAuthRepo.handleGoogleAuth).toHaveBeenCalledWith(
        expect.objectContaining({ email: "google.user@gmail.com", isVerified: true }),
        fingerprint
      );
    });

    it("berhasil melakukan logout dan mencabut refresh token", async () => {
      // Arrange
      const userId = "user-01";
      const refreshToken = "refresh-token-xyz";

      // Act
      const result = await authUseCases.logoutUser(userId, refreshToken);

      // Assert
      expect(result.success).toBe(true);
      expect(mockAuthRepo.logoutUser).toHaveBeenCalledWith(userId, refreshToken);
    });

    it("berhasil memverifikasi email dengan token yang valid", async () => {
      // Arrange
      const token = "raw-verification-token-6digit";

      // Act
      const result = await authUseCases.verifyEmail(token);

      // Assert
      expect(result).toEqual({ message: "Email berhasil diverifikasi" });
      expect(mockAuthRepo.verifyEmail).toHaveBeenCalledWith(token);
    });

    it("berhasil melakukan reset password dengan token dan password baru", async () => {
      // Arrange
      const token = "reset-token-valid";
      const newPassword = "NewSecretPassword123!";

      // Act
      const result = await authUseCases.resetPassword(token, newPassword);

      // Assert
      expect(result).toEqual({ message: "Password berhasil diubah" });
      expect(mockAuthRepo.resetPassword).toHaveBeenCalledWith(token, newPassword);
    });
  });

  // =================================================================
  // 2. NEGATIVE PATH & ERROR HANDLING
  // =================================================================
  describe("Negative Path & Error Handling", () => {
    it("melempar CommonError.InternalServerError jika AuthUseCases diinisialisasi tanpa AuthRepository", () => {
      // Arrange & Act & Assert
      expect(() => new AuthUseCases(null)).toThrow(CommonError);
    });

    it("melempar CommonError.InternalServerError jika getGoogleAuthUrl dipanggil saat googleOAuthService belum dikonfigurasi", () => {
      // Arrange: Buat instance tanpa google service
      const noGoogleAuth = new AuthUseCases(mockAuthRepo, null);

      // Act & Assert
      expect(() => noGoogleAuth.getGoogleAuthUrl("state")).toThrow("GoogleOAuthService belum dikonfigurasi.");
    });

    it("melempar AuthError.InvalidCredentials jika kode Google kosong atau tidak valid", async () => {
      // Arrange
      const emptyCode = "   ";

      // Act & Assert
      await expect(
        authUseCases.handleGoogleCallback(emptyCode, {})
      ).rejects.toThrow(AuthError);

      expect(mockGoogleOAuthService.exchangeCodeForTokens).not.toHaveBeenCalled();
    });

    it("melempar AuthError.EmailNotVerified jika email akun Google belum terverifikasi (isVerified !== true)", async () => {
      // Arrange: Google mengembalikan profil unverified
      mockGoogleOAuthService.getUserInfo.mockResolvedValue({
        id: "google-uid-12345",
        email: "unverified.user@gmail.com",
        isVerified: false, // Belum terverifikasi di Google
      });

      // Act & Assert
      await expect(
        authUseCases.handleGoogleCallback("valid-code", {})
      ).rejects.toThrow("Email akun Google belum diverifikasi.");

      expect(mockAuthRepo.handleGoogleAuth).not.toHaveBeenCalled();
    });

    it("melempar AuthError.InvalidCredentials jika pertukaran kode Google gagal", async () => {
      // Arrange: Google exchange gagal
      mockGoogleOAuthService.exchangeCodeForTokens.mockResolvedValue(null);

      // Act & Assert
      await expect(
        authUseCases.handleGoogleCallback("expired-code", {})
      ).rejects.toThrow("Gagal memperoleh access token dari Google OAuth.");

      expect(mockGoogleOAuthService.getUserInfo).not.toHaveBeenCalled();
    });

    it("meneruskan kegagalan revoke logout agar client dapat memberi peringatan", async () => {
      // Arrange: database gagal saat revoke
      mockAuthRepo.logoutUser.mockRejectedValueOnce(
        CommonError.InternalServerError("Database tidak tersedia")
      );

      // Act & Assert
      await expect(
        authUseCases.logoutUser("user-01", "refresh-token-xyz")
      ).rejects.toThrow("Database tidak tersedia");
    });
  });
});
