import CommonError from "../../errors/CommonError.js";
import RegisterUser from "./commands/RegisterUser.js";
import LoginUser from "./commands/LoginUser.js";
import RefreshToken from "./commands/RefreshToken.js";
import LogoutUser from "./commands/LogoutUser.js";
import ForgotPassword from "./commands/ForgotPassword.js";
import ResetPassword from "./commands/ResetPassword.js";
import HandleGoogleCallback from "./commands/HandleGoogleCallback.js";
import VerifyEmail from "./commands/VerifyEmail.js";
import ResendVerification from "./commands/ResendVerification.js";

/**
 * UseCases untuk menangani logika bisnis autentikasi.
 */
export class AuthUseCases {
  constructor(authRepository, googleOAuthService = null) {
    if (!authRepository) {
      throw CommonError.InternalServerError("AuthRepository harus disediakan.");
    }

    this.authRepository = authRepository;
    this.googleOAuthService = googleOAuthService;

    this.registerUserUseCase = new RegisterUser(authRepository);
    this.loginUserUseCase = new LoginUser(authRepository);
    this.refreshTokenUseCase = new RefreshToken(authRepository);
    this.logoutUserUseCase = new LogoutUser(authRepository);
    this.forgotPasswordUseCase = new ForgotPassword(authRepository);
    this.resetPasswordUseCase = new ResetPassword(authRepository);
    this.handleGoogleCallbackUseCase = new HandleGoogleCallback(authRepository, googleOAuthService);
    this.verifyEmailUseCase = new VerifyEmail(authRepository);
    this.resendVerificationUseCase = new ResendVerification(authRepository);
  }

  getGoogleAuthUrl(state, options = {}) {
    if (!this.googleOAuthService) {
      throw CommonError.InternalServerError("GoogleOAuthService belum dikonfigurasi.");
    }
    return this.googleOAuthService.getAuthorizationUrl(state, options);
  }

  async registerUser(email, password, additionalData) {
    return this.registerUserUseCase.execute(email, password, additionalData);
  }

  async loginUser(email, password, fingerprint, options) {
    if (options === undefined) {
      return this.loginUserUseCase.execute(email, password, fingerprint);
    }
    return this.loginUserUseCase.execute(email, password, fingerprint, options);
  }

  async refreshToken(token, fingerprint) {
    return this.refreshTokenUseCase.execute(token, fingerprint);
  }

  async logoutUser(userId, refreshToken) {
    return this.logoutUserUseCase.execute(userId, refreshToken);
  }

  async forgotPassword(email) {
    return this.forgotPasswordUseCase.execute(email);
  }

  async resetPassword(token, newPassword) {
    return this.resetPasswordUseCase.execute(token, newPassword);
  }

  async handleGoogleCallback(codeOrParams, fingerprint) {
    return this.handleGoogleCallbackUseCase.execute(codeOrParams, fingerprint);
  }

  async verifyEmail(token) {
    return this.verifyEmailUseCase.execute(token);
  }

  async resendVerificationEmail(email) {
    return this.resendVerificationUseCase.execute(email);
  }
}

export default AuthUseCases;
