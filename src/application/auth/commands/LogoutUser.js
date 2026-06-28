import { invalidateAuthUserCache } from "../../../middleware/authMiddleware.js";
import { invalidateUserTokens } from "../../../middleware/csrfMiddleware.js";

export default class LogoutUser {
  constructor(authRepository) {
    this.authRepository = authRepository;
  }

  async execute(userId, refreshToken) {
    const [result] = await Promise.all([
      this.authRepository.logoutUser(userId, refreshToken),
      Promise.all([
        invalidateAuthUserCache(userId),
        invalidateUserTokens(userId),
      ]).catch((err) => {
        console.warn(`[authService.logout] cache invalidation failed: ${err.message}`);
      }),
    ]);

    return result;
  }
}
