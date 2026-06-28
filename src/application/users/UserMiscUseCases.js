import UserError from "../../errors/UserError.js";
import CommonError from "../../errors/CommonError.js";

export class UserMiscUseCases {
  /**
   * @param {import('./UserUseCases.js').UserUseCases} context 
   */
  constructor(context) {
    this.context = context;
  }

  /**
   * [BARU] Update status Tour Progress user.
   * @param {string} userId
   * @param {string} tourKey - ID unik untuk tour (misal: 'dashboard_intro')
   */
  async updateTourProgress(userId, tourKey) {
    const user = await this.context.userRepository.findById(userId);
    if (!user) throw UserError.NotFound();

    const currentProgress = user.tourProgress || {};

    const newProgress = {
      ...currentProgress,
      [tourKey]: true,
    };

    await this.context.userRepository.update(userId, {
      tourProgress: newProgress,
    });

    return newProgress;
  }

  /**
   * [BARU] Membuat laporan user baru.
   */
  async createReport(userId, { title, description }) {
    if (!title || !description) {
      throw CommonError.BadRequest("Judul dan deskripsi laporan wajib diisi.");
    }
    return this.context.userRepository.createUserReport(userId, { title, description });
  }
}
