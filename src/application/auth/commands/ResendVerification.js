export default class ResendVerification {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(email) {
    return this.authRepository.resendVerificationEmail(email);
  }
}
