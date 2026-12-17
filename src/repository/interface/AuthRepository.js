/* eslint-disable no-unused-vars */
/**
 * @description Abstraksi untuk operasi data AuthRepository.
 * Otomatis di-generate untuk sinkronisasi dengan implementasi Prisma.
 */
class AuthRepository {
  async registerUser(email, password, additionalData) {
    throw new Error("Metode registerUser belum diimplementasikan.");
  }

  async loginUser(email, password, fingerprint = {}) {
    throw new Error("Metode loginUser belum diimplementasikan.");
  }

  async refreshToken(oldToken, fingerprint = {}) {
    throw new Error("Metode refreshToken belum diimplementasikan.");
  }

  async logoutUser(userId, token) {
    throw new Error("Metode logoutUser belum diimplementasikan.");
  }

  async forgotPassword(email) {
    throw new Error("Metode forgotPassword belum diimplementasikan.");
  }

  async resetPassword(token, newPassword) {
    throw new Error("Metode resetPassword belum diimplementasikan.");
  }

  async resendVerificationEmail(email) {
    throw new Error("Metode resendVerificationEmail belum diimplementasikan.");
  }

  async verifyEmail(token) {
    throw new Error("Metode verifyEmail belum diimplementasikan.");
  }

  async handleGoogleAuth(googleProfile, fingerprint = {}) {
    throw new Error("Metode handleGoogleAuth belum diimplementasikan.");
  }

  async createVerificationToken(userId, type, options = {}, tx = null) {
    throw new Error("Metode createVerificationToken belum diimplementasikan.");
  }

  async verifyAndConsumeToken(token, type) {
    throw new Error("Metode verifyAndConsumeToken belum diimplementasikan.");
  }
}

export default AuthRepository;
