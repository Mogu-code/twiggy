import { z } from "zod";
import {
  createUserWithSession,
  dietSchema,
  resolveCityCentroid,
} from "./auth.js";
import { getDb, type Database } from "./db.js";
import { CoreError } from "./errors.js";

export { CoreError };

export const evalTokenInputSchema = z.object({
  diet: dietSchema,
  allergens: z.array(z.string().trim().min(1)).default([]),
  city: z.string().trim().min(1),
  budget: z.number().int().positive().nullable().optional(),
  address: z.string().trim().min(1).optional(),
});

export type EvalTokenInput = z.infer<typeof evalTokenInputSchema>;

export interface EvalTokenResult {
  token: string;
}

export async function createEvalToken(
  rawInput: EvalTokenInput,
  db: Database = getDb()
): Promise<EvalTokenResult> {
  const input = evalTokenInputSchema.parse(rawInput);
  const cityStats = await resolveCityCentroid(input.city, db);

  const { token } = await createUserWithSession(
    {
      email: null,
      passwordHash: null,
      diet: input.diet,
      allergens: input.allergens,
      city: cityStats.city,
      lat: cityStats.avgLat,
      lng: cityStats.avgLng,
      address: input.address ?? `${cityStats.city} (eval)`,
      budget: input.budget ?? null,
    },
    db
  );

  return { token };
}
