import { createHash, randomBytes } from "node:crypto";

export const DEFAULT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function generateBearerToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
