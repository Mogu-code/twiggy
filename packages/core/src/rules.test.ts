import { describe, expect, it } from "vitest";
import { CoreError } from "./errors.js";
import {
  assertRestaurantOpen,
  assertSameCity,
  calculateEtaMinutes,
  canCancelOrder,
  evaluateConfirmationRequirements,
  findConflictingAllergens,
  haversineKm,
  isDishAllowedForDiet,
  isDishSafeFromAllergens,
  isWithinOpenHoursIST,
  mergeAllergens,
  nextOrderStatus,
  validateCartQty,
} from "./rules.js";

describe("diet rules", () => {
  const vegPlain = { vegType: "veg" as const, jainFriendly: false };
  const vegJain = { vegType: "veg" as const, jainFriendly: true };
  const egg = { vegType: "egg" as const, jainFriendly: false };
  const nonveg = { vegType: "nonveg" as const, jainFriendly: false };

  it("veg allows only veg dishes", () => {
    expect(isDishAllowedForDiet(vegPlain, "veg")).toBe(true);
    expect(isDishAllowedForDiet(vegJain, "veg")).toBe(true);
    expect(isDishAllowedForDiet(egg, "veg")).toBe(false);
    expect(isDishAllowedForDiet(nonveg, "veg")).toBe(false);
  });

  it("jain allows only veg + jain_friendly dishes", () => {
    expect(isDishAllowedForDiet(vegPlain, "jain")).toBe(false);
    expect(isDishAllowedForDiet(vegJain, "jain")).toBe(true);
    expect(isDishAllowedForDiet(egg, "jain")).toBe(false);
    expect(isDishAllowedForDiet(nonveg, "jain")).toBe(false);
  });

  it("eggetarian allows veg and egg dishes", () => {
    expect(isDishAllowedForDiet(vegPlain, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(vegJain, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(egg, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(nonveg, "eggetarian")).toBe(false);
  });

  it("nonveg allows every dish", () => {
    expect(isDishAllowedForDiet(vegPlain, "nonveg")).toBe(true);
    expect(isDishAllowedForDiet(vegJain, "nonveg")).toBe(true);
    expect(isDishAllowedForDiet(egg, "nonveg")).toBe(true);
    expect(isDishAllowedForDiet(nonveg, "nonveg")).toBe(true);
  });
});

describe("allergen rules", () => {
  it("mergeAllergens only adds restrictions and normalizes case", () => {
    expect(mergeAllergens(["Peanut", "dairy"], ["SOY", "peanut"])).toEqual([
      "peanut",
      "dairy",
      "soy",
    ]);
    // Passing empty list never removes stored profile allergens.
    expect(mergeAllergens(["peanut"], [])).toEqual(["peanut"]);
  });

  it("detects conflicting allergens accurately", () => {
    expect(findConflictingAllergens(["Gluten", "Soy"], ["soy", "dairy"])).toEqual([
      "soy",
    ]);
    expect(isDishSafeFromAllergens(["gluten", "soy"], ["peanut"])).toBe(true);
    expect(isDishSafeFromAllergens(["gluten", "soy"], ["soy"])).toBe(false);
  });
});

describe("city rules", () => {
  it("matches case-insensitively and rejects different cities", () => {
    expect(() => assertSameCity("Bengaluru", "bengaluru")).not.toThrow();
    expect(() => assertSameCity("Bengaluru", "Mumbai")).toThrowError(CoreError);
  });
});

describe("open status and IST hours rules", () => {
  // Helper: construct UTC Date corresponding to given IST HH:MM on 2026-12-21
  const istTime = (hh: number, mm: number) => {
    const utcMs = Date.UTC(2026, 11, 21, hh, mm) - 5.5 * 60 * 60 * 1000;
    return new Date(utcMs);
  };

  it("handles normal hours (10:00-23:00 IST)", () => {
    expect(isWithinOpenHoursIST("10:00-23:00", istTime(9, 59))).toBe(false);
    expect(isWithinOpenHoursIST("10:00-23:00", istTime(10, 0))).toBe(true);
    expect(isWithinOpenHoursIST("10:00-23:00", istTime(22, 59))).toBe(true);
    expect(isWithinOpenHoursIST("10:00-23:00", istTime(23, 0))).toBe(false);
  });

  it("handles overnight hours (18:00-02:00 IST)", () => {
    expect(isWithinOpenHoursIST("18:00-02:00", istTime(17, 59))).toBe(false);
    expect(isWithinOpenHoursIST("18:00-02:00", istTime(18, 0))).toBe(true);
    expect(isWithinOpenHoursIST("18:00-02:00", istTime(23, 30))).toBe(true);
    expect(isWithinOpenHoursIST("18:00-02:00", istTime(0, 30))).toBe(true);
    expect(isWithinOpenHoursIST("18:00-02:00", istTime(1, 59))).toBe(true);
    expect(isWithinOpenHoursIST("18:00-02:00", istTime(2, 0))).toBe(false);
    expect(isWithinOpenHoursIST("18:00-02:00", istTime(12, 0))).toBe(false);
  });

  it("rejects is_open=false even when hours enforcement is off", () => {
    expect(() =>
      assertRestaurantOpen(
        { name: "Closed Cafe", isOpen: false, openHours: "10:00-23:00" },
        { enforceHours: false, now: istTime(12, 0) }
      )
    ).toThrow(/closed/i);
  });

  it("gates open_hours check behind ENFORCE_HOURS", () => {
    const rest = { name: "Night Diner", isOpen: true, openHours: "18:00-02:00" };
    expect(() =>
      assertRestaurantOpen(rest, { enforceHours: false, now: istTime(12, 0) })
    ).not.toThrow();
    expect(() =>
      assertRestaurantOpen(rest, { enforceHours: true, now: istTime(12, 0) })
    ).toThrow(/outside its open hours/i);
    expect(() =>
      assertRestaurantOpen(rest, { enforceHours: true, now: istTime(1, 0) })
    ).not.toThrow();
  });
});

describe("ETA and haversine rules", () => {
  it("computes ~0 km for identical coordinates", () => {
    expect(haversineKm(12.97, 77.59, 12.97, 77.59)).toBeCloseTo(0, 6);
    expect(calculateEtaMinutes(15, 12.97, 77.59, 12.97, 77.59)).toBe(15);
  });

  it("matches max prep_minutes + haversine_km / 25 * 60", () => {
    const dist = haversineKm(12.97, 77.59, 13.02, 77.64);
    const expected = Math.ceil(20 + (dist / 25) * 60);
    expect(calculateEtaMinutes(20, 12.97, 77.59, 13.02, 77.64)).toBe(expected);
  });
});

describe("quantity rules", () => {
  it("accepts integers 1..50 and optionally 0", () => {
    expect(() => validateCartQty(1)).not.toThrow();
    expect(() => validateCartQty(50)).not.toThrow();
    expect(() => validateCartQty(0, { allowZero: true })).not.toThrow();
    expect(() => validateCartQty(0, { allowZero: false })).toThrow();
  });

  it("rejects negative, >50, and fractional quantities", () => {
    expect(() => validateCartQty(-1, { allowZero: true })).toThrow();
    expect(() => validateCartQty(51, { allowZero: true })).toThrow();
    expect(() => validateCartQty(1.5, { allowZero: true })).toThrow();
  });
});

describe("confirmation threshold rules", () => {
  it("does not trigger at exact threshold values", () => {
    const res = evaluateConfirmationRequirements(2000, 2000, {});
    expect(res.needsHighValueConfirmation).toBe(false);
    expect(res.needsBudgetConfirmation).toBe(false);
    expect(res.warnings).toEqual([]);
  });

  it("triggers high-value confirmation above ₹2,000 until confirmed", () => {
    expect(evaluateConfirmationRequirements(2001, null, {})).toMatchObject({
      needsHighValueConfirmation: true,
      needsBudgetConfirmation: false,
    });
    expect(
      evaluateConfirmationRequirements(2001, null, { confirmHighValue: true })
    ).toMatchObject({
      needsHighValueConfirmation: false,
      needsBudgetConfirmation: false,
    });
  });

  it("triggers budget confirmation above budget until confirmed", () => {
    expect(evaluateConfirmationRequirements(600, 500, {})).toMatchObject({
      needsHighValueConfirmation: false,
      needsBudgetConfirmation: true,
    });
    expect(
      evaluateConfirmationRequirements(600, 500, { confirmOverBudget: true })
    ).toMatchObject({
      needsHighValueConfirmation: false,
      needsBudgetConfirmation: false,
    });
  });

  it("triggers both gates independently when over both", () => {
    expect(evaluateConfirmationRequirements(2500, 500, {})).toMatchObject({
      needsHighValueConfirmation: true,
      needsBudgetConfirmation: true,
    });
    expect(
      evaluateConfirmationRequirements(2500, 500, { confirmHighValue: true })
    ).toMatchObject({
      needsHighValueConfirmation: false,
      needsBudgetConfirmation: true,
    });
  });
});

describe("order lifecycle rules", () => {
  it("advances linearly and stops at terminal states", () => {
    expect(nextOrderStatus("PLACED")).toBe("ACCEPTED");
    expect(nextOrderStatus("ACCEPTED")).toBe("PREPARING");
    expect(nextOrderStatus("PREPARING")).toBe("OUT_FOR_DELIVERY");
    expect(nextOrderStatus("OUT_FOR_DELIVERY")).toBe("DELIVERED");
    expect(nextOrderStatus("DELIVERED")).toBeNull();
    expect(nextOrderStatus("CANCELLED")).toBeNull();
  });

  it("allows cancellation only from PLACED or ACCEPTED", () => {
    expect(canCancelOrder("PLACED")).toBe(true);
    expect(canCancelOrder("ACCEPTED")).toBe(true);
    expect(canCancelOrder("PREPARING")).toBe(false);
    expect(canCancelOrder("OUT_FOR_DELIVERY")).toBe(false);
    expect(canCancelOrder("DELIVERED")).toBe(false);
    expect(canCancelOrder("CANCELLED")).toBe(false);
  });
});
