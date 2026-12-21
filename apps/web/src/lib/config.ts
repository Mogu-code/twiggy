export const TOKEN_COOKIE_NAME = "twiggy_token";
export const USER_COOKIE_NAME = "twiggy_user";

export function getServerUrl(): string {
  const raw =
    process.env.TWIGGY_SERVER_URL ||
    process.env.NEXT_PUBLIC_TWIGGY_SERVER_URL ||
    "http://localhost:3001";
  return raw.replace(/\/+$/, "");
}

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL || "gemini-2.5-flash";
}
