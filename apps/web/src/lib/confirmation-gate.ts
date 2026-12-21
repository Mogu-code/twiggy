export interface ToolEvent {
  toolName: string;
  output: unknown;
  isError: boolean;
}

export interface MessageLike {
  role: string;
  content?: unknown;
  parts?: Array<Record<string, unknown>>;
}

export interface PreviewState {
  confirmationId: string;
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

const DISQUALIFYING_PATTERN =
  /\b(no|nope|nah|not|don't|dont|cannot|can't|cant|cancel|stop|wait|hold|maybe|later|change|modify|remove|delete|replace|instead|actually|but|however|except|add|swap|make it|how|what|why|when|where|who|if|unless|never|skip)\b/i;

const EXPLICIT_YES_PATTERN =
  /\b(yes|yeah|yep|yup|confirm|confirmed|approved|approve|proceed|go ahead|do it|order it|order now|place it|place the order|place my order|place order|looks good|sounds good|submit|ok|okay|sure|buy it)\b/i;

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

export function extractToolEvents(message: MessageLike): ToolEvent[] {
  const events: ToolEvent[] = [];

  if (Array.isArray(message.parts)) {
    for (const part of message.parts) {
      const type = typeof part.type === "string" ? part.type : "";
      const state = typeof part.state === "string" ? part.state : "";

      // AI SDK v5 static tool parts: "tool-<name>"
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

      // AI SDK v5 dynamic tool parts: "dynamic-tool"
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
 * - place_order is exposed only when a valid preview_order confirmation_id preceded the latest
 *   user message (with no subsequent cart mutation or order placement) AND the latest user message
 *   is an explicit yes.
 * - confirm_high_value / confirm_over_budget are allowed only when the corresponding warning gate
 *   preceded the latest user message AND the latest user message is an explicit yes.
 */
export function evaluateConfirmationGate(
  messages: readonly MessageLike[]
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

  // Inspect only history BEFORE the latest user turn.
  const priorMessages = isLatestUser ? messages.slice(0, -1) : messages;

  let activePreview: PreviewState | null = null;
  let pendingHighValue = false;
  let pendingBudget = false;

  for (const msg of priorMessages) {
    for (const ev of extractToolEvents(msg)) {
      if (ev.isError) continue;

      if (ev.toolName === "add_to_cart" || ev.toolName === "place_order") {
        activePreview = null;
        pendingHighValue = false;
        pendingBudget = false;
        continue;
      }

      if (ev.toolName === "preview_order") {
        const out =
          ev.output && typeof ev.output === "object"
            ? (ev.output as Record<string, unknown>)
            : null;
        if (!out) continue;

        const needsHigh = Boolean(out.needs_high_value_confirmation);
        const needsBudget = Boolean(out.needs_budget_confirmation);

        pendingHighValue = needsHigh;
        pendingBudget = needsBudget;

        if (
          !needsHigh &&
          !needsBudget &&
          typeof out.confirmation_id === "string" &&
          out.confirmation_id.length > 0
        ) {
          activePreview = {
            confirmationId: out.confirmation_id,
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
