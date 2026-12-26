const BUDGET_PATTERN =
  /\b(?:under|below|less than|within|max(?:imum)?|up to|at most|budget(?:\s+of|\s+is)?|<=?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/i;

export function extractStatedBudget(text: string): number | null {
  if (!text) return null;
  const match = BUDGET_PATTERN.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}
