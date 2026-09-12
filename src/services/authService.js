import CommonError from "../errors/CommonError.js";
import RegisterUser from "../application/auth/commands/RegisterUser.js";
import LoginUser from "../application/auth/commands/LoginUser.js";
import RefreshToken from "../application/auth/commands/RefreshToken.js";
import LogoutUser from "../application/auth/commands/LogoutUser.js";
import ForgotPassword from "../application/auth/commands/ForgotPassword.js";
import ResetPassword from "../application/auth/commands/ResetPassword.js";
import HandleGoogleCallback from "../application/auth/commands/HandleGoogleCallback.js";
import VerifyEmail from "../application/auth/commands/VerifyEmail.js";

/**
 * @class AuthService
 * @description Service untuk menangani logika bisnis autentikasi.
 */
export class AuthService {
  /**
   * @constructor
   * @param {import('../repositories/authRepository.js').AuthRepository} authRepository - Dependency repository autentikasi yang di-inject.
   * @throws {CommonError} Jika repository tidak disediakan.
   */
  constructor(authRepository) {
    if (!authRepository) {
      throw CommonError.InternalServerError("AuthRepository harus disediakan.");
    }
    
    this.registerUserUseCase = new RegisterUser(authRepository);
    this.loginUserUseCase = new LoginUser(authRepository);
    this.refreshTokenUseCase = new RefreshToken(authRepository);
    this.logoutUserUseCase = new LogoutUser(authRepository);
    this.forgotPasswordUseCase = new ForgotPassword(authRepository);
    this.resetPasswordUseCase = new ResetPassword(authRepository);
    this.handleGoogleCallbackUseCase = new HandleGoogleCallback(authRepository);
    this.verifyEmailUseCase = new VerifyEmail(authRepository);
  }

  async registerUser(email, password, additionalData) {
    return this.registerUserUseCase.execute(email, password, additionalData);
  }

  async loginUser(email, password, fingerprint) {
    return this.loginUserUseCase.execute(email, password, fingerprint);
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

  async handleGoogleCallback(accessToken, refreshToken) {
    return this.handleGoogleCallbackUseCase.execute(accessToken, refreshToken);
  }

  async verifyEmail(token) {
    return this.verifyEmailUseCase.execute(token);
  }
}
