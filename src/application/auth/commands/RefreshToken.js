import AuthError from "../../../errors/AuthError.js";

export default class RefreshToken {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(token, fingerprint) {
    if (!token) throw AuthError.InvalidToken("Refresh token tidak ditemukan.");
    return this.authRepository.refreshToken(token, fingerprint);
  }
}
