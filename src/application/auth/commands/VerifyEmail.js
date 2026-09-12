import CommonError from "../../../errors/CommonError.js";

/**
 * @class VerifyEmail
 * @description Use case untuk memverifikasi email pengguna.
 */
class VerifyEmail {
  /**
   * @param {import('../../../repository/interface/AuthRepository').default} authRepository
   */
  constructor(authRepository) {
    if (!authRepository) {
      throw CommonError.InternalServerError("AuthRepository harus disediakan.");
    }
    this.authRepository = authRepository;
  }

  async execute(token) {
    return this.authRepository.verifyEmail(token);
  }
}

export default VerifyEmail;
