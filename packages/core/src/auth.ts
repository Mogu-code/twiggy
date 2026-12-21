import bcrypt from "bcryptjs";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  DEFAULT_TOKEN_TTL_MS,
  generateBearerToken,
  hashToken,
} from "./crypto.js";
import { getDb, type Database } from "./db.js";
import { CoreError } from "./errors.js";
import { normalizeAllergens } from "./rules.js";
import { carts, restaurants, tokens, users, type Diet } from "./schema.js";

const BCRYPT_ROUNDS = 10;

export const dietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

export const signUpInputSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8, "Password must be at least 8 characters."),
  diet: dietSchema.default("veg"),
  allergens: z.array(z.string().trim().min(1)).default([]),
  city: z.string().trim().min(1),
  address: z.string().trim().min(1),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  budget: z.number().int().positive().nullable().optional(),
});

export type SignUpInput = z.infer<typeof signUpInputSchema>;

export const loginInputSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export type LoginInput = z.infer<typeof loginInputSchema>;

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  diet: Diet;
  allergens: string[];
  city: string;
  lat: number;
  lng: number;
  address: string;
  budget: number | null;
}

export interface AuthResult {
  token: string;
  user: AuthenticatedUser;
}

export async function resolveCityCentroid(
  city: string,
  db: Database = getDb()
): Promise<{ city: string; avgLat: number; avgLng: number }> {
  const [cityStats] = await db
    .select({
      city: sql<string>`MIN(${restaurants.city})`,
      avgLat: sql<number>`AVG(${restaurants.lat})::double precision`,
      avgLng: sql<number>`AVG(${restaurants.lng})::double precision`,
      restaurantCount: sql<number>`COUNT(*)::int`,
    })
    .from(restaurants)
    .where(sql`LOWER(${restaurants.city}) = LOWER(${city})`);

  if (!cityStats || cityStats.restaurantCount === 0) {
    throw new CoreError(
      "INVALID_CITY",
      `No restaurants found for city "${city}".`,
      400
    );
  }

  return {
    city: cityStats.city,
    avgLat: cityStats.avgLat,
    avgLng: cityStats.avgLng,
  };
}

function toPublicUser(row: {
  id: string;
  email: string | null;
  diet: Diet;
  allergens: string[];
  city: string;
  lat: number;
  lng: number;
  address: string;
  budget: number | null;
}): AuthenticatedUser {
  return {
    id: row.id,
    email: row.email,
    diet: row.diet,
    allergens: row.allergens,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    address: row.address,
    budget: row.budget,
  };
}

export async function createUserWithSession(
  params: {
    email: string | null;
    passwordHash: string | null;
    diet: Diet;
    allergens: string[];
    city: string;
    lat: number;
    lng: number;
    address: string;
    budget: number | null;
    tokenTtlMs?: number;
  },
  db: Database = getDb()
): Promise<AuthResult> {
  const token = generateBearerToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(
    Date.now() + (params.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS)
  );

  const user = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(users)
      .values({
        email: params.email,
        passwordHash: params.passwordHash,
        diet: params.diet,
        allergens: normalizeAllergens(params.allergens),
        city: params.city,
        lat: params.lat,
        lng: params.lng,
        address: params.address,
        budget: params.budget,
      })
      .returning({
        id: users.id,
        email: users.email,
        diet: users.diet,
        allergens: users.allergens,
        city: users.city,
        lat: users.lat,
        lng: users.lng,
        address: users.address,
        budget: users.budget,
      });

    await tx.insert(tokens).values({
      tokenHash,
      userId: created.id,
      expiresAt,
    });

    await tx.insert(carts).values({
      userId: created.id,
      restaurantId: null,
      version: 1,
    });

    return created;
  });

  return { token, user: toPublicUser(user) };
}

export async function signUp(
  rawInput: SignUpInput,
  db: Database = getDb()
): Promise<AuthResult> {
  const input = signUpInputSchema.parse(rawInput);
  const normalizedEmail = input.email.toLowerCase();

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`LOWER(${users.email}) = ${normalizedEmail}`)
    .limit(1);

  if (existing) {
    throw new CoreError(
      "EMAIL_TAKEN",
      "An account with this email already exists.",
      409
    );
  }

  const centroid = await resolveCityCentroid(input.city, db);
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

  return createUserWithSession(
    {
      email: normalizedEmail,
      passwordHash,
      diet: input.diet,
      allergens: input.allergens,
      city: centroid.city,
      lat: input.lat ?? centroid.avgLat,
      lng: input.lng ?? centroid.avgLng,
      address: input.address,
      budget: input.budget ?? null,
    },
    db
  );
}

export async function logIn(
  rawInput: LoginInput,
  db: Database = getDb()
): Promise<AuthResult> {
  const input = loginInputSchema.parse(rawInput);
  const normalizedEmail = input.email.toLowerCase();

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      passwordHash: users.passwordHash,
      diet: users.diet,
      allergens: users.allergens,
      city: users.city,
      lat: users.lat,
      lng: users.lng,
      address: users.address,
      budget: users.budget,
    })
    .from(users)
    .where(sql`LOWER(${users.email}) = ${normalizedEmail}`)
    .limit(1);

  if (!user || !user.passwordHash) {
    throw new CoreError(
      "INVALID_CREDENTIALS",
      "Invalid email or password.",
      401
    );
  }

  const valid = await bcrypt.compare(input.password, user.passwordHash);
  if (!valid) {
    throw new CoreError(
      "INVALID_CREDENTIALS",
      "Invalid email or password.",
      401
    );
  }

  const token = generateBearerToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + DEFAULT_TOKEN_TTL_MS);

  await db.insert(tokens).values({
    tokenHash,
    userId: user.id,
    expiresAt,
  });

  return { token, user: toPublicUser(user) };
}

export async function authenticateToken(
  rawToken: string | undefined,
  db: Database = getDb()
): Promise<AuthenticatedUser> {
  if (!rawToken || !rawToken.trim()) {
    throw new CoreError("UNAUTHORIZED", "Missing bearer token.", 401);
  }

  const tokenHash = hashToken(rawToken.trim());
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      diet: users.diet,
      allergens: users.allergens,
      city: users.city,
      lat: users.lat,
      lng: users.lng,
      address: users.address,
      budget: users.budget,
    })
    .from(tokens)
    .innerJoin(users, eq(tokens.userId, users.id))
    .where(and(eq(tokens.tokenHash, tokenHash), gt(tokens.expiresAt, new Date())))
    .limit(1);

  if (!row) {
    throw new CoreError("UNAUTHORIZED", "Invalid or expired token.", 401);
  }

  return toPublicUser(row);
}
