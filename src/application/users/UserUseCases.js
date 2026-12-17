import { UserQueryUseCases } from "./UserQueryUseCases.js";
import { UserProfileUseCases } from "./UserProfileUseCases.js";
import { UserMiscUseCases } from "./UserMiscUseCases.js";
import CommonError from "../../errors/CommonError.js";

export class UserUseCases {
  constructor(userRepository, fileStorage, auditService = null) {
    if (!userRepository || !fileStorage) {
      throw CommonError.InternalServerError("Dependensi untuk UserService tidak lengkap.");
    }
    this.userRepository = userRepository;
    this.fileStorage = fileStorage;
    this.auditService = auditService;

    this.queryUseCases = new UserQueryUseCases(this);
    this.profileUseCases = new UserProfileUseCases(this);
    this.miscUseCases = new UserMiscUseCases(this);
  }

  // --- Delegations for Query ---
  findById(...args) { return this.queryUseCases.findById(...args); }
  getMyProfile(...args) { return this.queryUseCases.getMyProfile(...args); }
  getUserProfilePictures(...args) { return this.queryUseCases.getUserProfilePictures(...args); }
  getFullUserProfileData(...args) { return this.queryUseCases.getFullUserProfileData(...args); }
  getUserQuota(...args) { return this.queryUseCases.getUserQuota(...args); }

  // --- Delegations for Profile ---
  updateUserProfile(...args) { return this.profileUseCases.updateUserProfile(...args); }
  updateUserProfileWithNewPicture(...args) { return this.profileUseCases.updateUserProfileWithNewPicture(...args); }
  updateUserProfileWithOldPicture(...args) { return this.profileUseCases.updateUserProfileWithOldPicture(...args); }
  deleteUserProfilePicture(...args) { return this.profileUseCases.deleteUserProfilePicture(...args); }

  // --- Delegations for Misc ---
  updateTourProgress(...args) { return this.miscUseCases.updateTourProgress(...args); }
  createReport(...args) { return this.miscUseCases.createReport(...args); }
}
