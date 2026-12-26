export const TOKEN_COOKIE_NAME = "twiggy_token";
export const USER_COOKIE_NAME = "twiggy_user";

export type LlmProvider = "gemini" | "groq";

export function getServerUrl(): string {
  const raw =
    process.env.TWIGGY_SERVER_URL ||
    process.env.NEXT_PUBLIC_TWIGGY_SERVER_URL ||
    "http://localhost:3001";
  return raw.replace(/\/+$/, "");
}

export function getLlmProvider(): LlmProvider {
  const raw = (process.env.LLM_PROVIDER || "gemini").trim().toLowerCase();
  if (raw === "groq") return "groq";
  return "gemini";
}

export function getLlmModel(provider: LlmProvider = getLlmProvider()): string {
  if (process.env.LLM_MODEL?.trim()) {
    return process.env.LLM_MODEL.trim();
  }
  if (provider === "groq") {
    return process.env.GROQ_MODEL?.trim() || "llama-3.3-70b-versatile";
  }
  return process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
}

export function getGeminiModel(): string {
  return getLlmModel("gemini");
}
