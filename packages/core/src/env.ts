import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

let loaded = false;

export function getWorkspaceRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../..");
}

export function loadEnv(): void {
  if (loaded) return;
  loaded = true;

  const candidates = [
    resolve(getWorkspaceRoot(), ".env"),
    resolve(process.cwd(), ".env"),
  ];

  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      dotenv.config({ path: envPath });
      return;
    }
  }
}

export function getDatabaseUrl(options?: { unpooled?: boolean }): string {
  loadEnv();
  const url = options?.unpooled
    ? process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
    : process.env.DATABASE_URL;

  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and configure your Neon connection string."
    );
  }
  return url;
}
