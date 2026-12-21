import { cookies } from "next/headers";
import { TOKEN_COOKIE_NAME, USER_COOKIE_NAME } from "./config";

export interface SessionUser {
  id?: string;
  email?: string | null;
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  address?: string;
  budget: number | null;
}

const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 24 * 60 * 60,
};

export async function setSessionCookies(
  token: string,
  user: SessionUser
): Promise<void> {
  const store = await cookies();
  store.set(TOKEN_COOKIE_NAME, token, COOKIE_OPTIONS);
  store.set(USER_COOKIE_NAME, JSON.stringify(user), COOKIE_OPTIONS);
}

export async function clearSessionCookies(): Promise<void> {
  const store = await cookies();
  store.delete(TOKEN_COOKIE_NAME);
  store.delete(USER_COOKIE_NAME);
}

export async function getSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(TOKEN_COOKIE_NAME)?.value ?? null;
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const raw = store.get(USER_COOKIE_NAME)?.value;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionUser;
  } catch {
    return null;
  }
}
