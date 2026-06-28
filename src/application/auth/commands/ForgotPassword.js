import AuthError from "../../../errors/AuthError.js";

export default class ForgotPassword {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(email) {
    if (!email) {
      throw AuthError.UserNotFound("Email wajib diisi.");
    }
    return this.authRepository.forgotPassword(email);
  }
}
