import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { AuthenticatedUser } from "./auth.js";
import { getDb, type Database } from "./db.js";
import { CoreError } from "./errors.js";
import {
  assertRestaurantOpen,
  assertSameCity,
  buildOrderHistory,
  calculateEtaMinutes,
  canCancelOrder,
  CONFIRMATION_TTL_MS,
  evaluateConfirmationRequirements,
  findConflictingAllergens,
  isDishAllowedForDiet,
  isDishSafeFromAllergens,
  MAX_ORDER_QTY,
  mergeAllergens,
  validateCartQty,
} from "./rules.js";
import {
  cartItems,
  carts,
  confirmations,
  dishes,
  orders,
  restaurants,
  type CartSnapshotItem,
  type OrderStatus,
} from "./schema.js";

// --- Input / Output Schemas ---

const allergenListSchema = z.array(z.string().trim().min(1)).optional();

export const searchRestaurantsInputSchema = z.object({
  cuisine: z.string().trim().min(1).optional(),
  veg_only: z.boolean().optional(),
  max_price: z.number().int().positive().optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  query: z.string().trim().min(1).optional(),
  exclude_allergens: allergenListSchema,
});

export const searchRestaurantsOutputSchema = z.object({
  restaurants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      cuisine: z.string(),
      rating: z.number(),
      eta_minutes: z.number().int(),
      is_open: z.boolean(),
    })
  ),
});

export const getMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1),
  max_price: z.number().int().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  exclude_allergens: allergenListSchema,
});

export const getMenuOutputSchema = z.object({
  dishes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      price: z.number().int(),
      veg_type: z.enum(["veg", "egg", "nonveg"]),
      spice_level: z.number().int(),
      allergens: z.array(z.string()),
      prep_minutes: z.number().int(),
      rating: z.number(),
    })
  ),
});

export const addToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1),
  qty: z.number().int().min(0).max(MAX_ORDER_QTY),
  exclude_allergens: allergenListSchema,
});

export const cartItemOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  qty: z.number().int(),
  unit_price: z.number().int(),
  line_total: z.number().int(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  prep_minutes: z.number().int(),
});

export const cartOutputSchema = z.object({
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable().optional(),
  items: z.array(cartItemOutputSchema),
  total: z.number().int(),
  version: z.number().int(),
});

export const previewOrderInputSchema = z.object({
  confirm_high_value: z.boolean().optional(),
  confirm_over_budget: z.boolean().optional(),
  exclude_allergens: allergenListSchema,
});

export const previewOrderOutputSchema = z.object({
  confirmation_id: z.string().uuid().optional(),
  expires_at: z.string().optional(),
  needs_high_value_confirmation: z.boolean().optional(),
  needs_budget_confirmation: z.boolean().optional(),
  cart: cartOutputSchema,
  total: z.number().int(),
  eta_minutes: z.number().int(),
  address: z.string(),
  warnings: z.array(z.string()),
});

export const placeOrderInputSchema = z.object({
  confirmation_id: z.string().uuid(),
});

export const placeOrderOutputSchema = z.object({
  order_id: z.string().uuid(),
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
  ]),
  eta_minutes: z.number().int(),
});

export const orderIdInputSchema = z.object({
  order_id: z.string().uuid(),
});

export const trackOrderOutputSchema = z.object({
  order_id: z.string().uuid(),
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
  ]),
  eta_minutes: z.number().int(),
  history: z.array(
    z.object({
      status: z.enum([
        "PLACED",
        "ACCEPTED",
        "PREPARING",
        "OUT_FOR_DELIVERY",
        "DELIVERED",
        "CANCELLED",
      ]),
      at: z.string(),
    })
  ),
});

export const cancelOrderOutputSchema = z.object({
  order_id: z.string().uuid(),
  status: z.literal("CANCELLED"),
});

export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsInputSchema>;
export type GetMenuInput = z.infer<typeof getMenuInputSchema>;
export type AddToCartInput = z.infer<typeof addToCartInputSchema>;
export type CartOutput = z.infer<typeof cartOutputSchema>;
export type PreviewOrderInput = z.infer<typeof previewOrderInputSchema>;
export type PreviewOrderOutput = z.infer<typeof previewOrderOutputSchema>;
export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;
export type PlaceOrderOutput = z.infer<typeof placeOrderOutputSchema>;
export type TrackOrderOutput = z.infer<typeof trackOrderOutputSchema>;
export type CancelOrderOutput = z.infer<typeof cancelOrderOutputSchema>;

export interface RuleOptions {
  enforceHours?: boolean;
  now?: Date;
}

type DbOrTx = Pick<Database, "select" | "insert" | "update" | "delete">;

// --- Helpers ---

async function ensureCartRow(tx: DbOrTx, userId: string) {
  await tx
    .insert(carts)
    .values({ userId, restaurantId: null, version: 1 })
    .onConflictDoNothing({ target: carts.userId });

  const [cart] = await tx
    .select()
    .from(carts)
    .where(eq(carts.userId, userId));

  return cart;
}

async function loadCartOutput(
  tx: DbOrTx,
  userId: string
): Promise<CartOutput> {
  const cart = await ensureCartRow(tx, userId);

  const rows = await tx
    .select({
      dishId: cartItems.dishId,
      qty: cartItems.qty,
      name: dishes.name,
      price: dishes.price,
      vegType: dishes.vegType,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      prepMinutes: dishes.prepMinutes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(dishes.id));

  let total = 0;
  const items = rows.map((row) => {
    const lineTotal = row.price * row.qty;
    total += lineTotal;
    return {
      dish_id: row.dishId,
      name: row.name,
      qty: row.qty,
      unit_price: row.price,
      line_total: lineTotal,
      veg_type: row.vegType,
      spice_level: row.spiceLevel,
      allergens: row.allergens,
      prep_minutes: row.prepMinutes,
    };
  });

  let restaurantName: string | null = null;
  if (items.length > 0 && cart.restaurantId) {
    const [rest] = await tx
      .select({ name: restaurants.name })
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .limit(1);
    restaurantName = rest?.name ?? null;
  }

  return {
    restaurant_id: items.length === 0 ? null : cart.restaurantId,
    restaurant_name: items.length === 0 ? null : restaurantName,
    items,
    total,
    version: cart.version,
  };
}

// --- Core Commerce Operations ---

export async function searchRestaurants(
  user: AuthenticatedUser,
  rawInput: SearchRestaurantsInput = {},
  db: Database = getDb()
): Promise<z.infer<typeof searchRestaurantsOutputSchema>> {
  const input = searchRestaurantsInputSchema.parse(rawInput);
  const blockedAllergens = mergeAllergens(
    user.allergens,
    input.exclude_allergens
  );

  // Note: description is intentionally NOT selected or searched (untrusted data).
  const cityRestaurants = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      lat: restaurants.lat,
      lng: restaurants.lng,
      rating: restaurants.rating,
      isOpen: restaurants.isOpen,
    })
    .from(restaurants)
    .where(sql`LOWER(${restaurants.city}) = LOWER(${user.city})`);

  const restaurantIds = cityRestaurants.map((r) => r.id);
  if (restaurantIds.length === 0) {
    return { restaurants: [] };
  }

  const cityDishes = await db
    .select({
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
      price: dishes.price,
      prepMinutes: dishes.prepMinutes,
    })
    .from(dishes)
    .where(inArray(dishes.restaurantId, restaurantIds));

  const dishesByRestaurant = new Map<string, typeof cityDishes>();
  for (const dish of cityDishes) {
    const bucket = dishesByRestaurant.get(dish.restaurantId) ?? [];
    bucket.push(dish);
    dishesByRestaurant.set(dish.restaurantId, bucket);
  }

  const queryLower = input.query?.toLowerCase();
  const cuisineLower = input.cuisine?.toLowerCase();
  const results: z.infer<typeof searchRestaurantsOutputSchema>["restaurants"] =
    [];

  for (const rest of cityRestaurants) {
    if (cuisineLower && !rest.cuisine.toLowerCase().includes(cuisineLower)) {
      continue;
    }
    if (input.min_rating !== undefined && rest.rating < input.min_rating) {
      continue;
    }

    const restDishes = dishesByRestaurant.get(rest.id) ?? [];
    const safeDishes = restDishes.filter((d) => {
      if (!isDishAllowedForDiet(d, user.diet)) return false;
      if (!isDishSafeFromAllergens(d.allergens, blockedAllergens)) return false;
      if (input.veg_only && d.vegType !== "veg") return false;
      if (input.max_price !== undefined && d.price > input.max_price) return false;
      return true;
    });

    if (safeDishes.length === 0) {
      continue;
    }

    if (queryLower) {
      const restMatches =
        rest.name.toLowerCase().includes(queryLower) ||
        rest.cuisine.toLowerCase().includes(queryLower);
      const dishMatches = safeDishes.some((d) =>
        d.name.toLowerCase().includes(queryLower)
      );
      if (!restMatches && !dishMatches) {
        continue;
      }
    }

    const minPrep = Math.min(...safeDishes.map((d) => d.prepMinutes));
    const etaMinutes = calculateEtaMinutes(
      minPrep,
      user.lat,
      user.lng,
      rest.lat,
      rest.lng
    );

    if (
      input.max_eta_minutes !== undefined &&
      etaMinutes > input.max_eta_minutes
    ) {
      continue;
    }

    results.push({
      id: rest.id,
      name: rest.name,
      cuisine: rest.cuisine,
      rating: rest.rating,
      eta_minutes: etaMinutes,
      is_open: rest.isOpen,
    });
  }

  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return { restaurants: results };
}

export async function getMenu(
  user: AuthenticatedUser,
  rawInput: GetMenuInput,
  db: Database = getDb()
): Promise<z.infer<typeof getMenuOutputSchema>> {
  const input = getMenuInputSchema.parse(rawInput);

  const [rest] = await db
    .select({
      id: restaurants.id,
      city: restaurants.city,
    })
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurant_id))
    .limit(1);

  if (!rest) {
    throw new CoreError(
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${input.restaurant_id}" was not found.`,
      404
    );
  }

  assertSameCity(user.city, rest.city);

  const blockedAllergens = mergeAllergens(
    user.allergens,
    input.exclude_allergens
  );

  const rows = await db
    .select({
      id: dishes.id,
      name: dishes.name,
      price: dishes.price,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      prepMinutes: dishes.prepMinutes,
      rating: dishes.rating,
    })
    .from(dishes)
    .where(eq(dishes.restaurantId, rest.id))
    .orderBy(asc(dishes.id));

  const filtered = rows
    .filter((d) => {
      if (!isDishAllowedForDiet(d, user.diet)) return false;
      if (!isDishSafeFromAllergens(d.allergens, blockedAllergens)) return false;
      if (input.max_price !== undefined && d.price > input.max_price) return false;
      if (input.min_spice !== undefined && d.spiceLevel < input.min_spice)
        return false;
      if (input.max_spice !== undefined && d.spiceLevel > input.max_spice)
        return false;
      return true;
    })
    .map((d) => ({
      id: d.id,
      name: d.name,
      price: d.price,
      veg_type: d.vegType,
      spice_level: d.spiceLevel,
      allergens: d.allergens,
      prep_minutes: d.prepMinutes,
      rating: d.rating,
    }));

  return { dishes: filtered };
}

export async function viewCart(
  user: AuthenticatedUser,
  db: Database = getDb()
): Promise<CartOutput> {
  return loadCartOutput(db, user.id);
}

export async function addToCart(
  user: AuthenticatedUser,
  rawInput: AddToCartInput,
  db: Database = getDb(),
  options?: RuleOptions
): Promise<CartOutput> {
  if (!rawInput || typeof rawInput.qty !== "number") {
    throw new CoreError("INVALID_QTY", "Quantity must be an integer.", 400);
  }
  validateCartQty(rawInput.qty, { allowZero: true });
  const input = addToCartInputSchema.parse(rawInput);

  const [dishRow] = await db
    .select({
      id: dishes.id,
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
      price: dishes.price,
      restaurantName: restaurants.name,
      restaurantCity: restaurants.city,
      restaurantIsOpen: restaurants.isOpen,
      restaurantOpenHours: restaurants.openHours,
    })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(dishes.id, input.dish_id))
    .limit(1);

  if (!dishRow) {
    throw new CoreError(
      "DISH_NOT_FOUND",
      `Dish "${input.dish_id}" was not found.`,
      404
    );
  }

  assertSameCity(user.city, dishRow.restaurantCity);
  assertRestaurantOpen(
    {
      name: dishRow.restaurantName,
      isOpen: dishRow.restaurantIsOpen,
      openHours: dishRow.restaurantOpenHours,
    },
    options
  );

  if (input.qty >= 1) {
    if (!isDishAllowedForDiet(dishRow, user.diet)) {
      throw new CoreError(
        "DIET_VIOLATION",
        `"${dishRow.name}" is not allowed for your diet (${user.diet}).`,
        400
      );
    }

    const blockedAllergens = mergeAllergens(
      user.allergens,
      input.exclude_allergens
    );
    const conflicts = findConflictingAllergens(
      dishRow.allergens,
      blockedAllergens
    );
    if (conflicts.length > 0) {
      throw new CoreError(
        "ALLERGEN_VIOLATION",
        `"${dishRow.name}" contains restricted allergen(s): ${conflicts.join(", ")}.`,
        400
      );
    }
  }

  return db.transaction(async (tx) => {
    await tx
      .insert(carts)
      .values({ userId: user.id, restaurantId: null, version: 1 })
      .onConflictDoNothing({ target: carts.userId });

    const [cart] = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, user.id))
      .for("update");

    if (input.qty === 0) {
      await tx
        .delete(cartItems)
        .where(
          and(
            eq(cartItems.cartId, cart.id),
            eq(cartItems.dishId, dishRow.id)
          )
        );

      const remaining = await tx
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id));

      await tx
        .update(carts)
        .set({
          restaurantId: remaining[0].count === 0 ? null : cart.restaurantId,
          version: cart.version + 1,
          updatedAt: options?.now ?? new Date(),
        })
        .where(eq(carts.id, cart.id));

      return loadCartOutput(tx, user.id);
    }

    if (cart.restaurantId && cart.restaurantId !== dishRow.restaurantId) {
      const existingCount = await tx
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id));

      if (existingCount[0].count > 0) {
        throw new CoreError(
          "DIFFERENT_RESTAURANT",
          "Your cart contains items from another restaurant. Remove them first (qty: 0).",
          409
        );
      }
    }

    await tx
      .insert(cartItems)
      .values({
        cartId: cart.id,
        dishId: dishRow.id,
        qty: input.qty,
      })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.dishId],
        set: { qty: input.qty },
      });

    await tx
      .update(carts)
      .set({
        restaurantId: dishRow.restaurantId,
        version: cart.version + 1,
        updatedAt: options?.now ?? new Date(),
      })
      .where(eq(carts.id, cart.id));

    return loadCartOutput(tx, user.id);
  });
}

async function validateCartForCheckout(
  tx: DbOrTx,
  user: AuthenticatedUser,
  excludeAllergens: readonly string[] | undefined,
  options: RuleOptions | undefined
) {
  const cart = await ensureCartRow(tx, user.id);

  const rows = await tx
    .select({
      dishId: cartItems.dishId,
      qty: cartItems.qty,
      name: dishes.name,
      price: dishes.price,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      prepMinutes: dishes.prepMinutes,
      restaurantId: dishes.restaurantId,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(dishes.id));

  if (rows.length === 0 || !cart.restaurantId) {
    throw new CoreError("EMPTY_CART", "Your cart is empty.", 400);
  }

  const [rest] = await tx
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      lat: restaurants.lat,
      lng: restaurants.lng,
      isOpen: restaurants.isOpen,
      openHours: restaurants.openHours,
    })
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);

  if (!rest) {
    throw new CoreError(
      "RESTAURANT_NOT_FOUND",
      "The restaurant in your cart no longer exists.",
      404
    );
  }

  assertSameCity(user.city, rest.city);
  assertRestaurantOpen(rest, options);

  const blockedAllergens = mergeAllergens(user.allergens, excludeAllergens);
  let total = 0;
  let maxPrep = 0;
  const snapshotItems: CartSnapshotItem[] = [];
  const cartOutputItems: CartOutput["items"] = [];

  for (const row of rows) {
    if (row.restaurantId !== rest.id) {
      throw new CoreError(
        "DIFFERENT_RESTAURANT",
        "Cart items must all come from the same restaurant.",
        409
      );
    }
    validateCartQty(row.qty, { allowZero: false });
    if (!isDishAllowedForDiet(row, user.diet)) {
      throw new CoreError(
        "DIET_VIOLATION",
        `"${row.name}" is not allowed for your diet (${user.diet}).`,
        400
      );
    }
    const conflicts = findConflictingAllergens(row.allergens, blockedAllergens);
    if (conflicts.length > 0) {
      throw new CoreError(
        "ALLERGEN_VIOLATION",
        `"${row.name}" contains restricted allergen(s): ${conflicts.join(", ")}.`,
        400
      );
    }

    const lineTotal = row.price * row.qty;
    total += lineTotal;
    if (row.prepMinutes > maxPrep) {
      maxPrep = row.prepMinutes;
    }

    snapshotItems.push({
      dishId: row.dishId,
      name: row.name,
      qty: row.qty,
      unitPrice: row.price,
      lineTotal,
      prepMinutes: row.prepMinutes,
      vegType: row.vegType,
      jainFriendly: row.jainFriendly,
      allergens: row.allergens,
    });

    cartOutputItems.push({
      dish_id: row.dishId,
      name: row.name,
      qty: row.qty,
      unit_price: row.price,
      line_total: lineTotal,
      veg_type: row.vegType,
      spice_level: row.spiceLevel,
      allergens: row.allergens,
      prep_minutes: row.prepMinutes,
    });
  }

  const etaMinutes = calculateEtaMinutes(
    maxPrep,
    user.lat,
    user.lng,
    rest.lat,
    rest.lng
  );

  return {
    cart,
    restaurant: rest,
    snapshotItems,
    cartOutput: {
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      items: cartOutputItems,
      total,
      version: cart.version,
    } satisfies CartOutput,
    total,
    etaMinutes,
  };
}

export async function previewOrder(
  user: AuthenticatedUser,
  rawInput: PreviewOrderInput = {},
  db: Database = getDb(),
  options?: RuleOptions
): Promise<PreviewOrderOutput> {
  const input = previewOrderInputSchema.parse(rawInput);
  const now = options?.now ?? new Date();

  return db.transaction(async (tx) => {
    const validated = await validateCartForCheckout(
      tx,
      user,
      input.exclude_allergens,
      { ...options, now }
    );

    const reqs = evaluateConfirmationRequirements(
      validated.total,
      user.budget,
      {
        confirmHighValue: input.confirm_high_value,
        confirmOverBudget: input.confirm_over_budget,
      }
    );

    if (reqs.needsHighValueConfirmation || reqs.needsBudgetConfirmation) {
      return {
        ...(reqs.needsHighValueConfirmation
          ? { needs_high_value_confirmation: true }
          : {}),
        ...(reqs.needsBudgetConfirmation
          ? { needs_budget_confirmation: true }
          : {}),
        cart: validated.cartOutput,
        total: validated.total,
        eta_minutes: validated.etaMinutes,
        address: user.address,
        warnings: reqs.warnings,
      };
    }

    const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

    const [created] = await tx
      .insert(confirmations)
      .values({
        userId: user.id,
        cartVersion: validated.cart.version,
        snapshot: {
          restaurantId: validated.restaurant.id,
          restaurantName: validated.restaurant.name,
          items: validated.snapshotItems,
          etaMinutes: validated.etaMinutes,
          address: user.address,
        },
        total: validated.total,
        expiresAt,
        usedAt: null,
      })
      .returning({ id: confirmations.id });

    return {
      confirmation_id: created.id,
      expires_at: expiresAt.toISOString(),
      cart: validated.cartOutput,
      total: validated.total,
      eta_minutes: validated.etaMinutes,
      address: user.address,
      warnings: reqs.warnings,
    };
  });
}

export async function placeOrder(
  user: AuthenticatedUser,
  rawInput: PlaceOrderInput,
  db: Database = getDb(),
  options?: RuleOptions
): Promise<PlaceOrderOutput> {
  const input = placeOrderInputSchema.parse(rawInput);
  const now = options?.now ?? new Date();

  return db.transaction(async (tx) => {
    // Serialize concurrent place_order attempts on this confirmation row.
    const [confirmation] = await tx
      .select()
      .from(confirmations)
      .where(
        and(
          eq(confirmations.id, input.confirmation_id),
          eq(confirmations.userId, user.id)
        )
      )
      .for("update");

    if (!confirmation) {
      throw new CoreError(
        "CONFIRMATION_NOT_FOUND",
        "Confirmation ID was not found for this user.",
        404
      );
    }

    if (confirmation.usedAt !== null) {
      throw new CoreError(
        "CONFIRMATION_USED",
        "This confirmation ID has already been used.",
        409
      );
    }

    if (confirmation.expiresAt.getTime() <= now.getTime()) {
      throw new CoreError(
        "CONFIRMATION_EXPIRED",
        "This confirmation ID has expired. Please preview your order again.",
        409
      );
    }

    const [cart] = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, user.id))
      .for("update");

    if (!cart || cart.version !== confirmation.cartVersion) {
      throw new CoreError(
        "CART_CHANGED",
        "Your cart changed after preview. Please preview your order again.",
        409
      );
    }

    const validated = await validateCartForCheckout(tx, user, undefined, {
      ...options,
      now,
    });

    // Guarded consume inside the same transaction as order creation.
    const consumed = await tx
      .update(confirmations)
      .set({ usedAt: now })
      .where(
        and(
          eq(confirmations.id, confirmation.id),
          eq(confirmations.userId, user.id),
          isNull(confirmations.usedAt)
        )
      )
      .returning({ id: confirmations.id });

    if (consumed.length === 0) {
      throw new CoreError(
        "CONFIRMATION_USED",
        "This confirmation ID has already been used.",
        409
      );
    }

    const [order] = await tx
      .insert(orders)
      .values({
        userId: user.id,
        restaurantId: validated.restaurant.id,
        confirmationId: confirmation.id,
        items: validated.snapshotItems,
        total: validated.total,
        status: "PLACED",
        etaMinutes: validated.etaMinutes,
        createdAt: now,
        updatedAt: now,
      })
      .returning({
        id: orders.id,
        status: orders.status,
        etaMinutes: orders.etaMinutes,
      });

    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({
        restaurantId: null,
        version: cart.version + 1,
        updatedAt: now,
      })
      .where(eq(carts.id, cart.id));

    return {
      order_id: order.id,
      status: order.status,
      eta_minutes: order.etaMinutes,
    };
  });
}

export async function trackOrder(
  user: AuthenticatedUser,
  orderId: string,
  db: Database = getDb()
): Promise<TrackOrderOutput> {
  const { order_id } = orderIdInputSchema.parse({ order_id: orderId });

  const [order] = await db
    .select({
      id: orders.id,
      status: orders.status,
      etaMinutes: orders.etaMinutes,
      createdAt: orders.createdAt,
      updatedAt: orders.updatedAt,
    })
    .from(orders)
    .where(and(eq(orders.id, order_id), eq(orders.userId, user.id)))
    .limit(1);

  if (!order) {
    throw new CoreError("ORDER_NOT_FOUND", "Order not found.", 404);
  }

  return {
    order_id: order.id,
    status: order.status,
    eta_minutes: order.etaMinutes,
    history: buildOrderHistory(order.status, order.createdAt, order.updatedAt),
  };
}

export async function cancelOrder(
  user: AuthenticatedUser,
  orderId: string,
  db: Database = getDb(),
  options?: { now?: Date }
): Promise<CancelOrderOutput> {
  const { order_id } = orderIdInputSchema.parse({ order_id: orderId });
  const now = options?.now ?? new Date();

  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        id: orders.id,
        status: orders.status,
      })
      .from(orders)
      .where(and(eq(orders.id, order_id), eq(orders.userId, user.id)))
      .for("update");

    if (!order) {
      throw new CoreError("ORDER_NOT_FOUND", "Order not found.", 404);
    }

    if (!canCancelOrder(order.status as OrderStatus)) {
      throw new CoreError(
        "CANNOT_CANCEL",
        `Order in status ${order.status} cannot be cancelled. Only PLACED or ACCEPTED orders can be cancelled.`,
        409
      );
    }

    await tx
      .update(orders)
      .set({
        status: "CANCELLED",
        updatedAt: now,
      })
      .where(eq(orders.id, order.id));

    return {
      order_id: order.id,
      status: "CANCELLED" as const,
    };
  });
}
