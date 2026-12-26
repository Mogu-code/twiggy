export interface ToolEvent {
  toolName: string;
  output: unknown;
  isError: boolean;
}

export interface MessageLike {
  id?: string;
  role: string;
  content?: unknown;
  parts?: Array<Record<string, unknown>>;
}

export interface PreviewState {
  confirmationId: string;
  expiresAt?: string;
  total?: number;
  etaMinutes?: number;
  address?: string;
}

export interface ConfirmationGateState {
  exposePlaceOrder: boolean;
  allowConfirmHighValue: boolean;
  allowConfirmOverBudget: boolean;
  activePreview: PreviewState | null;
  pendingHighValue: boolean;
  pendingBudget: boolean;
  latestUserText: string;
  isExplicitYes: boolean;
}

export const DEAD_CONFIRMATION_ERROR_CODES = new Set([
  "CONFIRMATION_EXPIRED",
  "CART_CHANGED",
  "CONFIRMATION_USED",
  "CONFIRMATION_NOT_FOUND",
]);

const DISQUALIFYING_PATTERN =
  /\b(no|nope|nah|not|don't|dont|cannot|can't|cant|cancel|stop|wait|hold|maybe|later|change|modify|remove|delete|replace|instead|actually|but|however|except|add|swap|make it|how|what|why|when|where|who|if|unless|never|skip|nahi|nahin|mat|ruko|rukiye|lekin|par|badlo|hata do|aur|kya|kitna|(?:ek|do|teen|char|paanch|\d+)\s+kar\s+do)\b/i;

const EXPLICIT_YES_PATTERN =
  /\b(yes|yeah|yep|yup|confirm|confirmed|approved|approve|proceed|go ahead|do it|order it|order now|place it|place the order|place my order|place order|looks good|sounds good|submit|ok|okay|sure|buy it|ji haan|ji han|haan|han|ha|theek hai|thik hai|order kar do|confirm kar do)\b/i;

export function isExplicitConfirmation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.includes("?")) return false;
  if (DISQUALIFYING_PATTERN.test(trimmed)) return false;
  return EXPLICIT_YES_PATTERN.test(trimmed);
}

export function extractMessageText(message: MessageLike | undefined): string {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;

  if (Array.isArray(message.parts)) {
    return message.parts
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => String(p.text))
      .join(" ")
      .trim();
  }

  if (Array.isArray(message.content)) {
    return message.content
      .filter(
        (p) =>
          p &&
          typeof p === "object" &&
          (p as Record<string, unknown>).type === "text" &&
          typeof (p as Record<string, unknown>).text === "string"
      )
      .map((p) => String((p as Record<string, unknown>).text))
      .join(" ")
      .trim();
  }

  return "";
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function isConfirmationExpired(
  expiresAt: unknown,
  nowMs: number = Date.now()
): boolean {
  if (typeof expiresAt !== "string" || !expiresAt.trim()) return false;
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return false;
  return ts <= nowMs;
}

function getToolOutputObject(
  output: unknown
): Record<string, unknown> | null {
  return output && typeof output === "object"
    ? (output as Record<string, unknown>)
    : null;
}

export function isFatalPlaceOrderError(ev: ToolEvent): boolean {
  if (ev.toolName !== "place_order") return false;
  if (ev.isError) return true;
  const out = getToolOutputObject(ev.output);
  if (!out || out.error !== true) return false;
  return (
    typeof out.code === "string" && DEAD_CONFIRMATION_ERROR_CODES.has(out.code)
  );
}

export function isToolResultError(ev: ToolEvent): boolean {
  if (ev.isError) return true;
  const out = getToolOutputObject(ev.output);
  return Boolean(out && out.error === true);
}

export function extractToolEvents(message: MessageLike): ToolEvent[] {
  const events: ToolEvent[] = [];

  if (Array.isArray(message.parts)) {
    for (const part of message.parts) {
      const type = typeof part.type === "string" ? part.type : "";
      const state = typeof part.state === "string" ? part.state : "";

      if (
        type.startsWith("tool-") &&
        (state === "output-available" || state === "output-error")
      ) {
        events.push({
          toolName: type.slice("tool-".length),
          output: parseMaybeJson(part.output ?? part.result),
          isError: state === "output-error",
        });
        continue;
      }

      if (
        type === "dynamic-tool" &&
        typeof part.toolName === "string" &&
        (state === "output-available" || state === "output-error")
      ) {
        events.push({
          toolName: part.toolName,
          output: parseMaybeJson(part.output ?? part.result),
          isError: state === "output-error",
        });
      }
    }
  }

  return events;
}

/**
 * Evaluates server-side gating strictly from conversation history BEFORE the latest user message.
 * - place_order is exposed only when an unexpired, valid preview_order confirmation_id preceded
 *   the latest user message (with no subsequent add_to_cart, place_order success, or fatal
 *   place_order error) AND the latest user message is an explicit yes.
 * - confirm_high_value / confirm_over_budget are allowed only when the corresponding warning gate
 *   preceded the latest user message AND the latest user message is an explicit yes.
 */
export function evaluateConfirmationGate(
  messages: readonly MessageLike[],
  nowMs: number = Date.now()
): ConfirmationGateState {
  if (messages.length === 0) {
    return {
      exposePlaceOrder: false,
      allowConfirmHighValue: false,
      allowConfirmOverBudget: false,
      activePreview: null,
      pendingHighValue: false,
      pendingBudget: false,
      latestUserText: "",
      isExplicitYes: false,
    };
  }

  const lastMessage = messages[messages.length - 1];
  const isLatestUser = lastMessage.role === "user";
  const latestUserText = isLatestUser ? extractMessageText(lastMessage) : "";
  const isExplicitYes = isLatestUser && isExplicitConfirmation(latestUserText);

  const priorMessages = isLatestUser ? messages.slice(0, -1) : messages;

  let activePreview: PreviewState | null = null;
  let pendingHighValue = false;
  let pendingBudget = false;

  for (const msg of priorMessages) {
    for (const ev of extractToolEvents(msg)) {
      // Any fatal place_order error permanently kills the preview until a fresh preview_order succeeds.
      if (isFatalPlaceOrderError(ev)) {
        activePreview = null;
        pendingHighValue = false;
        pendingBudget = false;
        continue;
      }

      if (isToolResultError(ev)) {
        continue;
      }

      if (ev.toolName === "add_to_cart" || ev.toolName === "place_order") {
        activePreview = null;
        pendingHighValue = false;
        pendingBudget = false;
        continue;
      }

      if (ev.toolName === "preview_order") {
        const out = getToolOutputObject(ev.output);
        if (!out) continue;

        const needsHigh = Boolean(out.needs_high_value_confirmation);
        const needsBudget = Boolean(out.needs_budget_confirmation);

        pendingHighValue = needsHigh;
        pendingBudget = needsBudget;

        const expiresAt =
          typeof out.expires_at === "string" ? out.expires_at : undefined;
        const expired = isConfirmationExpired(expiresAt, nowMs);

        if (
          !needsHigh &&
          !needsBudget &&
          typeof out.confirmation_id === "string" &&
          out.confirmation_id.length > 0 &&
          !expired
        ) {
          activePreview = {
            confirmationId: out.confirmation_id,
            expiresAt,
            total: typeof out.total === "number" ? out.total : undefined,
            etaMinutes:
              typeof out.eta_minutes === "number" ? out.eta_minutes : undefined,
            address: typeof out.address === "string" ? out.address : undefined,
          };
        } else {
          activePreview = null;
        }
      }
    }
  }

  return {
    exposePlaceOrder: Boolean(activePreview) && isExplicitYes,
    allowConfirmHighValue: pendingHighValue && isExplicitYes,
    allowConfirmOverBudget: pendingBudget && isExplicitYes,
    activePreview,
    pendingHighValue,
    pendingBudget,
    latestUserText,
    isExplicitYes,
  };
}

/**
 * Computes keys (`${msg.id ?? msgIdx}-${partIdx}`) for preview_order cards that should render
 * as "Expired" in the UI: a newer preview_order, add_to_cart, place_order (or fatal error)
 * followed it, or its expires_at timestamp has passed.
 */
export function getExpiredPreviewKeys(
  messages: readonly MessageLike[],
  nowMs: number = Date.now()
): Set<string> {
  const expired = new Set<string>();
  const allPreviews: Array<{ key: string; expiresAt?: string; index: number }> =
    [];
  const invalidatingEvents: number[] = [];

  let cursor = 0;
  for (let mIdx = 0; mIdx < messages.length; mIdx++) {
    const msg = messages[mIdx];
    const parts = Array.isArray(msg.parts) ? msg.parts : [];
    const msgKey = msg.id ?? String(mIdx);

    for (let pIdx = 0; pIdx < parts.length; pIdx++) {
      const part = parts[pIdx];
      const type = typeof part.type === "string" ? part.type : "";
      const state = typeof part.state === "string" ? part.state : "";
      if (state !== "output-available" && state !== "output-error") continue;

      const toolName =
        type === "dynamic-tool" && typeof part.toolName === "string"
          ? part.toolName
          : type.startsWith("tool-")
            ? type.slice("tool-".length)
            : "";
      if (!toolName) continue;

      const ev: ToolEvent = {
        toolName,
        output: parseMaybeJson(part.output ?? part.result),
        isError: state === "output-error",
      };

      if (toolName === "preview_order" && !isToolResultError(ev)) {
        const out = getToolOutputObject(ev.output);
        allPreviews.push({
          key: `${msgKey}-${pIdx}`,
          expiresAt:
            typeof out?.expires_at === "string" ? out.expires_at : undefined,
          index: cursor,
        });
      } else if (
        isFatalPlaceOrderError(ev) ||
        (!isToolResultError(ev) &&
          (toolName === "add_to_cart" || toolName === "place_order"))
      ) {
        invalidatingEvents.push(cursor);
      }

      cursor++;
    }
  }

  for (let i = 0; i < allPreviews.length; i++) {
    const preview = allPreviews[i];
    const hasNewerPreview = i < allPreviews.length - 1;
    const invalidatedAfter = invalidatingEvents.some((idx) => idx > preview.index);
    const timeExpired = isConfirmationExpired(preview.expiresAt, nowMs);

    if (hasNewerPreview || invalidatedAfter || timeExpired) {
      expired.add(preview.key);
    }
  }

  return expired;
}

/**
 * Ensures place_order is attempted at most once per user turn.
 */
export function createPlaceOrderAttemptGuard(): {
  tryClaim: () => boolean;
} {
  let attempted = false;
  return {
    tryClaim() {
      if (attempted) return false;
      attempted = true;
      return true;
    },
  };
}
