import { describe, expect, it } from "vitest";
import {
  evaluateConfirmationGate,
  isExplicitConfirmation,
  type MessageLike,
} from "./confirmation-gate";

function previewMsg(output: Record<string, unknown>): MessageLike {
  return {
    role: "assistant",
    parts: [
      {
        type: "tool-preview_order",
        state: "output-available",
        output,
      },
    ],
  };
}

function toolMsg(
  toolName: string,
  output: Record<string, unknown>,
  isError = false
): MessageLike {
  return {
    role: "assistant",
    parts: [
      {
        type: `tool-${toolName}`,
        state: isError ? "output-error" : "output-available",
        output,
      },
    ],
  };
}

function userMsg(text: string): MessageLike {
  return {
    role: "user",
    parts: [{ type: "text", text }],
  };
}

describe("isExplicitConfirmation", () => {
  it("accepts clear yes replies", () => {
    expect(isExplicitConfirmation("yes")).toBe(true);
    expect(isExplicitConfirmation("Yes, place the order!")).toBe(true);
    expect(isExplicitConfirmation("go ahead")).toBe(true);
    expect(isExplicitConfirmation("Confirm")).toBe(true);
    expect(isExplicitConfirmation("Looks good, order it")).toBe(true);
    expect(isExplicitConfirmation("okay proceed")).toBe(true);
  });

  it("rejects negatives, questions, modifications, and vague messages", () => {
    expect(isExplicitConfirmation("")).toBe(false);
    expect(isExplicitConfirmation("no")).toBe(false);
    expect(isExplicitConfirmation("cancel")).toBe(false);
    expect(isExplicitConfirmation("yes, wait")).toBe(false);
    expect(isExplicitConfirmation("yes but remove the dosa")).toBe(false);
    expect(isExplicitConfirmation("yes?")).toBe(false);
    expect(isExplicitConfirmation("make it two")).toBe(false);
    expect(isExplicitConfirmation("something nice")).toBe(false);
    expect(isExplicitConfirmation("order paneer biryani")).toBe(false);
    expect(isExplicitConfirmation("actually add one more")).toBe(false);
  });
});

describe("evaluateConfirmationGate", () => {
  const confId = "11111111-1111-4111-8111-111111111111";

  it("never exposes place_order without a prior preview", () => {
    const state = evaluateConfirmationGate([userMsg("yes, place the order")]);
    expect(state.exposePlaceOrder).toBe(false);
    expect(state.allowConfirmHighValue).toBe(false);
    expect(state.allowConfirmOverBudget).toBe(false);
  });

  it("exposes place_order only on explicit yes after a valid preview", () => {
    const yesState = evaluateConfirmationGate([
      previewMsg({ confirmation_id: confId, total: 450 }),
      userMsg("Yes, place the order"),
    ]);
    expect(yesState.exposePlaceOrder).toBe(true);
    expect(yesState.activePreview?.confirmationId).toBe(confId);

    const modState = evaluateConfirmationGate([
      previewMsg({ confirmation_id: confId, total: 450 }),
      userMsg("yes, but make it two"),
    ]);
    expect(modState.exposePlaceOrder).toBe(false);
  });

  it("hides place_order again after add_to_cart or place_order", () => {
    const afterCartChange = evaluateConfirmationGate([
      previewMsg({ confirmation_id: confId, total: 450 }),
      toolMsg("add_to_cart", { total: 900, version: 3 }),
      userMsg("yes"),
    ]);
    expect(afterCartChange.exposePlaceOrder).toBe(false);
    expect(afterCartChange.activePreview).toBeNull();

    const afterPlace = evaluateConfirmationGate([
      previewMsg({ confirmation_id: confId, total: 450 }),
      toolMsg("place_order", { order_id: "abc", status: "PLACED" }),
      userMsg("yes"),
    ]);
    expect(afterPlace.exposePlaceOrder).toBe(false);
    expect(afterPlace.activePreview).toBeNull();
  });

  it("gates confirm_high_value and confirm_over_budget independently of place_order", () => {
    const pending = evaluateConfirmationGate([
      previewMsg({
        needs_high_value_confirmation: true,
        needs_budget_confirmation: true,
        total: 2500,
      }),
      userMsg("yes, go ahead"),
    ]);

    // User approved the warnings, so next preview_order may send the flags —
    // but place_order stays hidden until the user confirms the resulting preview.
    expect(pending.allowConfirmHighValue).toBe(true);
    expect(pending.allowConfirmOverBudget).toBe(true);
    expect(pending.exposePlaceOrder).toBe(false);

    const declined = evaluateConfirmationGate([
      previewMsg({
        needs_high_value_confirmation: true,
        total: 2500,
      }),
      userMsg("no, too expensive"),
    ]);
    expect(declined.allowConfirmHighValue).toBe(false);
    expect(declined.exposePlaceOrder).toBe(false);
  });

  it("supports dynamic-tool message parts too", () => {
    const state = evaluateConfirmationGate([
      {
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolName: "preview_order",
            state: "output-available",
            output: { confirmation_id: confId, total: 320 },
          },
        ],
      },
      userMsg("confirm"),
    ]);
    expect(state.exposePlaceOrder).toBe(true);
  });
});
