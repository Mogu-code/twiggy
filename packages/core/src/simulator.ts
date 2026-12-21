import { and, eq, inArray, lte } from "drizzle-orm";
import { getDb, type Database } from "./db.js";
import { nextOrderStatus } from "./rules.js";
import { orders, type OrderStatus } from "./schema.js";

const ACTIVE_STATUSES: OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
];

export interface AdvanceOrdersOptions {
  stepSeconds?: number;
  now?: Date;
  orderIds?: string[];
}

export function getSimStepSeconds(): number {
  const parsed = Number(process.env.SIM_STEP_SECONDS ?? 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
}

export async function advanceOrdersOnce(
  db: Database = getDb(),
  options?: AdvanceOrdersOptions
): Promise<number> {
  const stepSeconds = options?.stepSeconds ?? getSimStepSeconds();
  const now = options?.now ?? new Date();
  const cutoff = new Date(now.getTime() - stepSeconds * 1000);

  const conditions = [
    inArray(orders.status, ACTIVE_STATUSES),
    lte(orders.updatedAt, cutoff),
  ];
  if (options?.orderIds && options.orderIds.length > 0) {
    conditions.push(inArray(orders.id, options.orderIds));
  }

  const eligible = await db
    .select({
      id: orders.id,
      status: orders.status,
    })
    .from(orders)
    .where(and(...conditions));

  let advanced = 0;
  for (const order of eligible) {
    const next = nextOrderStatus(order.status);
    if (!next) continue;

    // Guard against racing with cancelOrder or another simulator tick.
    const updated = await db
      .update(orders)
      .set({
        status: next,
        updatedAt: now,
      })
      .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
      .returning({ id: orders.id });

    if (updated.length > 0) {
      advanced++;
    }
  }

  return advanced;
}

export function startOrderSimulator(
  db: Database = getDb(),
  options?: { stepSeconds?: number; intervalMs?: number }
): { stop: () => void } {
  const stepSeconds = options?.stepSeconds ?? getSimStepSeconds();
  const intervalMs =
    options?.intervalMs ??
    Math.max(1000, Math.min(Math.floor(stepSeconds * 1000), 5000));

  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await advanceOrdersOnce(db, { stepSeconds });
    } catch (err) {
      console.error("Order simulator tick failed:", err);
    } finally {
      running = false;
    }
  }, intervalMs);

  timer.unref?.();

  return {
    stop: () => clearInterval(timer),
  };
}
