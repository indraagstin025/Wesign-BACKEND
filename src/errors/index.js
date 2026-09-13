/**
 * @file index.js
 * @description Barrel export untuk seluruh error classes di Backend-DigiSign.
 * Memungkinkan modular import: import { CommonError, DocumentError, AuthError } from '../errors/index.js';
 * Import langsung per file tetap didukung untuk backward compatibility.
 */

export { default as BaseError } from "./BaseError.js";
export { default as CommonError } from "./CommonError.js";
export { default as AuthError } from "./AuthError.js";
export { default as DocumentError } from "./DocumentError.js";
export { default as GroupError } from "./GroupError.js";
export { default as SignatureError } from "./SignatureError.js";
export { default as StorageError } from "./StorageError.js";
export { default as UserError } from "./UserError.js";
export { default as AdminError } from "./AdminError.js";
export { mapWorkerError } from "./workerErrorMapper.js";
