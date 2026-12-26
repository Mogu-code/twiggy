import { describe, expect, it } from "vitest";
import {
  createPlaceOrderAttemptGuard,
  evaluateConfirmationGate,
  getExpiredPreviewKeys,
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

  it("handles Hinglish affirmatives and disqualifiers strictly", () => {
    // Clear Hinglish affirmatives
    expect(isExplicitConfirmation("haan")).toBe(true);
    expect(isExplicitConfirmation("han")).toBe(true);
    expect(isExplicitConfirmation("ha")).toBe(true);
    expect(isExplicitConfirmation("ji haan")).toBe(true);
    expect(isExplicitConfirmation("ji han")).toBe(true);
    expect(isExplicitConfirmation("haan kar do")).toBe(true);
    expect(isExplicitConfirmation("han kar do")).toBe(true);
    expect(isExplicitConfirmation("theek hai")).toBe(true);
    expect(isExplicitConfirmation("thik hai")).toBe(true);
    expect(isExplicitConfirmation("order kar do")).toBe(true);
    expect(isExplicitConfirmation("confirm kar do")).toBe(true);

    // Risky, modifying, negative, or questioning Hinglish phrases
    expect(isExplicitConfirmation("nahi")).toBe(false);
    expect(isExplicitConfirmation("nahin")).toBe(false);
    expect(isExplicitConfirmation("mat")).toBe(false);
    expect(isExplicitConfirmation("haan par do kar do")).toBe(false);
    expect(isExplicitConfirmation("theek hai, 2 kar do")).toBe(false);
    expect(isExplicitConfirmation("do kar do")).toBe(false);
    expect(isExplicitConfirmation("2 kar do")).toBe(false);
    expect(isExplicitConfirmation("ruko")).toBe(false);
    expect(isExplicitConfirmation("rukiye")).toBe(false);
    expect(isExplicitConfirmation("haan lekin ruko")).toBe(false);
    expect(isExplicitConfirmation("badlo")).toBe(false);
    expect(isExplicitConfirmation("hata do")).toBe(false);
    expect(isExplicitConfirmation("aur ek add")).toBe(false);
    expect(isExplicitConfirmation("kitna hai")).toBe(false);
    expect(isExplicitConfirmation("kya ye spicy hai?")).toBe(false);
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

  it("kills the preview after CONFIRMATION_EXPIRED, CART_CHANGED, CONFIRMATION_USED, or CONFIRMATION_NOT_FOUND", () => {
    const codes = [
      "CONFIRMATION_EXPIRED",
      "CART_CHANGED",
      "CONFIRMATION_USED",
      "CONFIRMATION_NOT_FOUND",
    ];

    for (const code of codes) {
      const state = evaluateConfirmationGate([
        previewMsg({ confirmation_id: confId, total: 450 }),
        toolMsg("place_order", { error: true, code, message: `${code} error` }),
        userMsg("yes"),
      ]);
      expect(state.exposePlaceOrder, code).toBe(false);
      expect(state.activePreview, code).toBeNull();
      expect(state.allowConfirmHighValue, code).toBe(false);
      expect(state.allowConfirmOverBudget, code).toBe(false);
    }

    // Also handles SDK output-error state directly.
    const sdkErr = evaluateConfirmationGate([
      previewMsg({ confirmation_id: confId, total: 450 }),
      toolMsg("place_order", { message: "failed" }, true),
      userMsg("yes"),
    ]);
    expect(sdkErr.exposePlaceOrder).toBe(false);
    expect(sdkErr.activePreview).toBeNull();
  });

  it("re-enables place_order only after a NEW preview_order succeeds and user sends a fresh yes", () => {
    const newConfId = "22222222-2222-4222-8222-222222222222";
    const messages: MessageLike[] = [
      previewMsg({ confirmation_id: confId, total: 450 }),
      toolMsg("place_order", {
        error: true,
        code: "CONFIRMATION_EXPIRED",
        message: "Expired",
      }),
      previewMsg({ confirmation_id: newConfId, total: 450 }),
    ];

    // Without a fresh yes, place_order stays locked.
    expect(
      evaluateConfirmationGate([...messages, userMsg("what is the total?")])
        .exposePlaceOrder
    ).toBe(false);

    // With a fresh explicit yes, place_order unlocks with the NEW confirmation_id.
    const freshYes = evaluateConfirmationGate([...messages, userMsg("yes")]);
    expect(freshYes.exposePlaceOrder).toBe(true);
    expect(freshYes.activePreview?.confirmationId).toBe(newConfId);
  });

  it("treats preview as dead when expires_at is in the past", () => {
    const now = Date.parse("2026-12-26T14:00:00.000Z");
    const expired = evaluateConfirmationGate(
      [
        previewMsg({
          confirmation_id: confId,
          expires_at: "2026-12-26T13:59:59.000Z",
          total: 450,
        }),
        userMsg("yes"),
      ],
      now
    );
    expect(expired.exposePlaceOrder).toBe(false);
    expect(expired.activePreview).toBeNull();

    const valid = evaluateConfirmationGate(
      [
        previewMsg({
          confirmation_id: confId,
          expires_at: "2026-12-26T14:10:00.000Z",
          total: 450,
        }),
        userMsg("yes"),
      ],
      now
    );
    expect(valid.exposePlaceOrder).toBe(true);
  });

  it("gates place_order accurately for Hinglish replies", () => {
    for (const okReply of ["haan", "han", "haan kar do", "han kar do", "theek hai"]) {
      const state = evaluateConfirmationGate([
        previewMsg({ confirmation_id: confId, total: 450 }),
        userMsg(okReply),
      ]);
      expect(state.exposePlaceOrder, okReply).toBe(true);
    }

    for (const riskyReply of [
      "nahi",
      "haan par do kar do",
      "han par do kar do",
      "ruko",
      "kya ye spicy hai?",
      "do kar do",
      "2 kar do",
    ]) {
      const state = evaluateConfirmationGate([
        previewMsg({ confirmation_id: confId, total: 450 }),
        userMsg(riskyReply),
      ]);
      expect(state.exposePlaceOrder, riskyReply).toBe(false);
    }
  });
});

describe("getExpiredPreviewKeys", () => {
  const conf1 = "11111111-1111-4111-8111-111111111111";
  const conf2 = "22222222-2222-4222-8222-222222222222";
  const now = Date.parse("2026-12-26T14:00:00.000Z");

  it("marks older preview expired when a newer preview exists", () => {
    const msgs: MessageLike[] = [
      { id: "m1", ...previewMsg({ confirmation_id: conf1, total: 300 }) },
      { id: "m2", ...previewMsg({ confirmation_id: conf2, total: 350 }) },
    ];
    const expired = getExpiredPreviewKeys(msgs, now);
    expect(expired.has("m1-0")).toBe(true);
    expect(expired.has("m2-0")).toBe(false);
  });

  it("marks preview expired when a fatal place_order error follows it", () => {
    const msgs: MessageLike[] = [
      { id: "m1", ...previewMsg({ confirmation_id: conf1, total: 300 }) },
      {
        id: "m2",
        ...toolMsg("place_order", {
          error: true,
          code: "CONFIRMATION_EXPIRED",
          message: "Expired",
        }),
      },
    ];
    expect(getExpiredPreviewKeys(msgs, now).has("m1-0")).toBe(true);
  });

  it("marks preview expired when expires_at has passed", () => {
    const msgs: MessageLike[] = [
      {
        id: "m1",
        ...previewMsg({
          confirmation_id: conf1,
          expires_at: "2026-12-26T13:55:00.000Z",
          total: 300,
        }),
      },
      {
        id: "m2",
        ...previewMsg({
          confirmation_id: conf2,
          expires_at: "2026-12-26T14:10:00.000Z",
          total: 300,
        }),
      },
    ];
    const expired = getExpiredPreviewKeys(msgs, now);
    expect(expired.has("m1-0")).toBe(true);
    expect(expired.has("m2-0")).toBe(false);
  });
});

describe("createPlaceOrderAttemptGuard", () => {
  it("allows only one place_order attempt per user turn", () => {
    const guard = createPlaceOrderAttemptGuard();
    expect(guard.tryClaim()).toBe(true);
    expect(guard.tryClaim()).toBe(false);
    expect(guard.tryClaim()).toBe(false);
  });
});
