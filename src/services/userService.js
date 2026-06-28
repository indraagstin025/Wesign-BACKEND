/**
 * [PROXY/STRANGLER FIG PATTERN]
 * File ini sekarang hanya bertindak sebagai proxy agar kompatibel dengan Controller lama.
 * Semua logika bisnis (Use Cases) telah dipindahkan ke folder src/application/users/
 */

export { UserUseCases as UserService } from "../application/users/UserUseCases.js";
export { 
  invalidateUserCache, 
  invalidateUserQuotaCache 
} from "../application/users/UserCacheHelper.js";
