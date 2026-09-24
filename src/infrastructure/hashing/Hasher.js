import crypto from "node:crypto";

export class Hasher {
  sha256Hex(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
  }
}
