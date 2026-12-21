import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "./db.js";
import { getWorkspaceRoot } from "./env.js";
import { dishes, restaurants, type VegType } from "./schema.js";

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}

async function seed(): Promise<void> {
  const root = getWorkspaceRoot();
  const dataDir = resolve(root, "data");

  const [rawRestaurantsText, rawDishesText] = await Promise.all([
    readFile(resolve(dataDir, "restaurants.json"), "utf8"),
    readFile(resolve(dataDir, "dishes.json"), "utf8"),
  ]);

  const rawRestaurants: RawRestaurant[] = JSON.parse(rawRestaurantsText);
  const rawDishes: RawDish[] = JSON.parse(rawDishesText);

  const db = getDb({ unpooled: true });

  await db.transaction(async (tx) => {
    for (const batch of chunk(rawRestaurants, 100)) {
      await tx
        .insert(restaurants)
        .values(
          batch.map((r) => ({
            id: r.id,
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: r.description,
            lat: r.lat,
            lng: r.lng,
            rating: r.rating,
            openHours: r.open_hours,
            isOpen: r.is_open,
            priceBand: r.price_band,
          }))
        )
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            description: sql`excluded.description`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }

    for (const batch of chunk(rawDishes, 250)) {
      await tx
        .insert(dishes)
        .values(
          batch.map((d) => ({
            id: d.id,
            restaurantId: d.restaurant_id,
            name: d.name,
            vegType: d.veg_type,
            jainFriendly: d.jain_friendly,
            spiceLevel: d.spice_level,
            allergens: d.allergens,
            price: d.price,
            prepMinutes: d.prep_minutes,
            rating: d.rating,
          }))
        )
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  const [restaurantCount] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(restaurants);
  const [dishCount] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(dishes);

  console.log("Seed complete.");
  console.log(`restaurants: ${restaurantCount.count}`);
  console.log(`dishes:      ${dishCount.count}`);
}

seed()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
