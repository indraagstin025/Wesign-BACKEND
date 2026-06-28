import AuthError from "../../../errors/AuthError.js";
import { validatePasswordStrength } from "../../../utils/validationUtils.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default class RegisterUser {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(email, password, additionalData) {
    if (!email || !EMAIL_REGEX.test(email)) {
      throw AuthError.InvalidCredentials("Format email tidak valid.");
    }
    validatePasswordStrength(password);
    return this.authRepository.registerUser(email, password, additionalData);
  }
}
