export default class LogoutUser {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(userId, refreshToken) {
    return this.authRepository.logoutUser(userId, refreshToken);
  }
}
