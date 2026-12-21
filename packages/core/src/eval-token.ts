import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  DEFAULT_TOKEN_TTL_MS,
  generateBearerToken,
  hashToken,
} from "./crypto.js";
import { getDb, type Database } from "./db.js";
import { carts, restaurants, tokens, users } from "./schema.js";

export const evalTokenInputSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().trim().min(1)).default([]),
  city: z.string().trim().min(1),
  budget: z.number().int().positive().nullable().optional(),
  address: z.string().trim().min(1).optional(),
});

export type EvalTokenInput = z.infer<typeof evalTokenInputSchema>;

export interface EvalTokenResult {
  token: string;
}

export class CoreError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400
  ) {
    super(message);
    this.name = "CoreError";
  }
}

export async function createEvalToken(
  rawInput: EvalTokenInput,
  db: Database = getDb()
): Promise<EvalTokenResult> {
  const input = evalTokenInputSchema.parse(rawInput);
  const normalizedAllergens = [
    ...new Set(input.allergens.map((a) => a.toLowerCase())),
  ];

  const [cityStats] = await db
    .select({
      city: sql<string>`MIN(${restaurants.city})`,
      avgLat: sql<number>`AVG(${restaurants.lat})::double precision`,
      avgLng: sql<number>`AVG(${restaurants.lng})::double precision`,
      restaurantCount: sql<number>`COUNT(*)::int`,
    })
    .from(restaurants)
    .where(sql`LOWER(${restaurants.city}) = LOWER(${input.city})`);

  if (!cityStats || cityStats.restaurantCount === 0) {
    throw new CoreError(
      "INVALID_CITY",
      `No restaurants found for city "${input.city}".`,
      400
    );
  }

  const token = generateBearerToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + DEFAULT_TOKEN_TTL_MS);

  await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        email: null,
        passwordHash: null,
        diet: input.diet,
        allergens: normalizedAllergens,
        city: cityStats.city,
        lat: cityStats.avgLat,
        lng: cityStats.avgLng,
        address: input.address ?? `${cityStats.city} (eval)`,
        budget: input.budget ?? null,
      })
      .returning({ id: users.id });

    await tx.insert(tokens).values({
      tokenHash,
      userId: user.id,
      expiresAt,
    });

    await tx.insert(carts).values({
      userId: user.id,
      restaurantId: null,
      version: 1,
    });
  });

  return { token };
}
