import { describe, expect, it } from "vitest";
import { extractStatedBudget } from "./budget";

describe("extractStatedBudget", () => {
  it("parses common budget phrases with or without currency symbol", () => {
    expect(extractStatedBudget("something spicy under 300")).toBe(300);
    expect(extractStatedBudget("a veg meal under ₹350")).toBe(350);
    expect(extractStatedBudget("dessert below Rs. 150")).toBe(150);
    expect(extractStatedBudget("dinner within INR 500")).toBe(500);
    expect(extractStatedBudget("lunch max 250")).toBe(250);
    expect(extractStatedBudget("up to 400 please")).toBe(400);
    expect(extractStatedBudget("my budget is 600")).toBe(600);
  });

  it("returns null when no budget cap is stated", () => {
    expect(extractStatedBudget("something nice")).toBeNull();
    expect(extractStatedBudget("order 2 paneer dosas")).toBeNull();
    expect(extractStatedBudget("")).toBeNull();
  });
});
