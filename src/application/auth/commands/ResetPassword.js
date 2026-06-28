import AuthError from "../../../errors/AuthError.js";
import { validatePasswordStrength } from "../../../utils/validationUtils.js";

export default class ResetPassword {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(token, newPassword) {
    if (!token) {
      throw AuthError.ResetPasswordInvalid("Token reset password tidak ditemukan.");
    }

    validatePasswordStrength(newPassword);

    return this.authRepository.resetPassword(token, newPassword);
  }
}
