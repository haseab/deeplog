import { createHash, randomBytes } from "node:crypto";

export const shareSecret = () => randomBytes(32).toString("base64url");
export const shareHash = (secret: string) => createHash("sha256").update(secret).digest("hex");
export const validSecret = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
