import { GroupUseCases } from "../application/group-management/GroupUseCases.js";

/**
 * Proxy export untuk GroupUseCases
 * Memastikan kompatibilitas mundur (backward compatibility) dengan struktur lama.
 */
export const GroupService = GroupUseCases;
