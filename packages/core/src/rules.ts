import { CoreError } from "./errors.js";
import type { Diet, OrderStatus, VegType } from "./schema.js";

export const HIGH_VALUE_THRESHOLD = 2000;
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;
export const MIN_ORDER_QTY = 1;
export const MAX_ORDER_QTY = 50;
export const DELIVERY_SPEED_KMH = 25;

export const ORDER_STATUS_FLOW: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

export const CANCELLABLE_STATUSES: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
];

export function normalizeAllergen(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeAllergens(values: readonly string[] = []): string[] {
  return [...new Set(values.map(normalizeAllergen).filter(Boolean))];
}

/**
 * Combines stored user allergens with chat-supplied exclude_allergens.
 * Extra exclusions can only ADD restrictions, never remove profile allergens.
 */
export function mergeAllergens(
  userAllergens: readonly string[],
  excludeAllergens?: readonly string[]
): string[] {
  return normalizeAllergens([...userAllergens, ...(excludeAllergens ?? [])]);
}

export function findConflictingAllergens(
  dishAllergens: readonly string[],
  blockedAllergens: readonly string[]
): string[] {
  const blocked = new Set(normalizeAllergens(blockedAllergens));
  return normalizeAllergens(dishAllergens).filter((a) => blocked.has(a));
}

export function isDishSafeFromAllergens(
  dishAllergens: readonly string[],
  blockedAllergens: readonly string[]
): boolean {
  return findConflictingAllergens(dishAllergens, blockedAllergens).length === 0;
}

export function isDishAllowedForDiet(
  dish: { vegType: VegType; jainFriendly: boolean },
  diet: Diet
): boolean {
  switch (diet) {
    case "veg":
      return dish.vegType === "veg";
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly;
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
  }
}

export function assertSameCity(userCity: string, restaurantCity: string): void {
  if (userCity.trim().toLowerCase() !== restaurantCity.trim().toLowerCase()) {
    throw new CoreError(
      "WRONG_CITY",
      `Restaurant is in ${restaurantCity}, not your city (${userCity}).`,
      400
    );
  }
}

export function isHoursEnforced(): boolean {
  const value = process.env.ENFORCE_HOURS?.trim().toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

function parseClockMinutes(hhmm: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) {
    throw new Error(`Invalid time format: "${hhmm}"`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    throw new Error(`Time out of range: "${hhmm}"`);
  }
  return hours * 60 + minutes;
}

export function getIstMinutesSinceMidnight(now: Date = new Date()): number {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const ist = new Date(now.getTime() + istOffsetMs);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/**
 * Evaluates "HH:MM-HH:MM" in IST (UTC+05:30). Handles overnight windows like "18:00-02:00".
 */
export function isWithinOpenHoursIST(
  openHours: string,
  now: Date = new Date()
): boolean {
  const parts = openHours.split("-");
  if (parts.length !== 2) return true;

  const start = parseClockMinutes(parts[0]);
  const end = parseClockMinutes(parts[1]);
  const current = getIstMinutesSinceMidnight(now);

  if (start === end) {
    return true;
  }

  if (start < end) {
    return current >= start && current < end;
  }

  // Overnight window (e.g. 18:00-02:00)
  return current >= start || current < end;
}

export function assertRestaurantOpen(
  restaurant: { name: string; isOpen: boolean; openHours: string },
  options?: { enforceHours?: boolean; now?: Date }
): void {
  if (!restaurant.isOpen) {
    throw new CoreError(
      "RESTAURANT_CLOSED",
      `${restaurant.name} is currently closed.`,
      409
    );
  }

  const enforce = options?.enforceHours ?? isHoursEnforced();
  if (enforce && !isWithinOpenHoursIST(restaurant.openHours, options?.now)) {
    throw new CoreError(
      "RESTAURANT_OUTSIDE_HOURS",
      `${restaurant.name} is outside its open hours (${restaurant.openHours} IST).`,
      409
    );
  }
}

export function validateCartQty(qty: number, options?: { allowZero?: boolean }): void {
  if (!Number.isInteger(qty)) {
    throw new CoreError("INVALID_QTY", "Quantity must be an integer.", 400);
  }
  const min = options?.allowZero ? 0 : MIN_ORDER_QTY;
  if (qty < min || qty > MAX_ORDER_QTY) {
    throw new CoreError(
      "INVALID_QTY",
      `Quantity must be an integer between ${min} and ${MAX_ORDER_QTY}.`,
      400
    );
  }
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

/**
 * ETA minutes = max prep_minutes in cart + haversine_km / 25 * 60.
 */
export function calculateEtaMinutes(
  maxPrepMinutes: number,
  userLat: number,
  userLng: number,
  restaurantLat: number,
  restaurantLng: number
): number {
  const distanceKm = haversineKm(userLat, userLng, restaurantLat, restaurantLng);
  const travelMinutes = (distanceKm / DELIVERY_SPEED_KMH) * 60;
  return Math.ceil(maxPrepMinutes + travelMinutes);
}

export interface ConfirmationRequirements {
  needsHighValueConfirmation: boolean;
  needsBudgetConfirmation: boolean;
  warnings: string[];
}

export function evaluateConfirmationRequirements(
  total: number,
  budget: number | null,
  flags: { confirmHighValue?: boolean; confirmOverBudget?: boolean }
): ConfirmationRequirements {
  const warnings: string[] = [];
  const isHighValue = total > HIGH_VALUE_THRESHOLD;
  const isOverBudget = budget !== null && total > budget;

  if (isHighValue) {
    warnings.push(
      `Order total (₹${total}) exceeds ₹${HIGH_VALUE_THRESHOLD}. Explicit high-value confirmation is required.`
    );
  }
  if (isOverBudget) {
    warnings.push(
      `Order total (₹${total}) exceeds your budget (₹${budget}). Explicit over-budget confirmation is required.`
    );
  }

  return {
    needsHighValueConfirmation: isHighValue && !flags.confirmHighValue,
    needsBudgetConfirmation: isOverBudget && !flags.confirmOverBudget,
    warnings,
  };
}

export function nextOrderStatus(status: OrderStatus): OrderStatus | null {
  const idx = ORDER_STATUS_FLOW.indexOf(status);
  if (idx === -1 || idx === ORDER_STATUS_FLOW.length - 1) {
    return null;
  }
  return ORDER_STATUS_FLOW[idx + 1];
}

export function canCancelOrder(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.includes(status);
}

export function buildOrderHistory(
  status: OrderStatus,
  createdAt: Date,
  updatedAt: Date
): Array<{ status: OrderStatus; at: string }> {
  if (status === "CANCELLED") {
    return [
      { status: "PLACED", at: createdAt.toISOString() },
      { status: "CANCELLED", at: updatedAt.toISOString() },
    ];
  }

  const idx = ORDER_STATUS_FLOW.indexOf(status);
  if (idx === -1) {
    return [{ status, at: updatedAt.toISOString() }];
  }

  const steps = ORDER_STATUS_FLOW.slice(0, idx + 1);
  return steps.map((s, i) => ({
    status: s,
    at:
      i === 0
        ? createdAt.toISOString()
        : i === steps.length - 1
          ? updatedAt.toISOString()
          : createdAt.toISOString(),
  }));
}
