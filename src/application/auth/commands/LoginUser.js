export default class LoginUser {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(email, password, fingerprint, options) {
    if (options === undefined) {
      return this.authRepository.loginUser(email, password, fingerprint);
    }
    return this.authRepository.loginUser(email, password, fingerprint, options);
  }
}
