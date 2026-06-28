import AuthError from "../../../errors/AuthError.js";

export default class HandleGoogleCallback {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(accessToken, refreshToken) {
    if (!accessToken || !refreshToken) {
      throw AuthError.InvalidCredentials("Access token dan refresh token diperlukan.");
    }
    return this.authRepository.handleOAuthCallback(accessToken, refreshToken);
  }
}
