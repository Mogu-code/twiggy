"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { AlertTriangle, LogOut, RefreshCw, Send } from "lucide-react";
import { TwiggyMark } from "@/components/TwiggyMark";
import { extractStatedBudget } from "@/lib/budget";
import { getExpiredPreviewKeys } from "@/lib/confirmation-gate";
import type { SessionUser } from "@/lib/session";

interface CartItem {
  dish_id: string;
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
}

interface CartState {
  restaurant_id: string | null;
  restaurant_name?: string | null;
  items: CartItem[];
  total: number;
  version: number;
}

interface OrderSummary {
  order_id: string;
  status: string;
  eta_minutes: number;
}

const STARTERS = [
  "Order something spicy under ₹300 that arrives fast",
  "Koi achha veg dinner dikhao ₹350 ke andar",
  "Show me open restaurants near me",
  "View my cart",
];

function TagDots() {
  return (
    <span className="tag-dots" aria-hidden="true">
      <span className="tag-dot mint" />
      <span className="tag-dot butter" />
      <span className="tag-dot pink" />
    </span>
  );
}

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((chunk, i) => {
    if (chunk.startsWith("**") && chunk.endsWith("**")) {
      return <strong key={i}>{chunk.slice(2, -2)}</strong>;
    }
    if (chunk.startsWith("`") && chunk.endsWith("`")) {
      return (
        <code key={i} className="inline-code">
          {chunk.slice(1, -1)}
        </code>
      );
    }
    return chunk;
  });
}

function RichMessageText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let bullets: string[] = [];

  const flushBullets = (keyPrefix: number) => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={`ul-${keyPrefix}`} className="msg-list">
        {bullets.map((b, i) => (
          <li key={i}>{renderInline(b)}</li>
        ))}
      </ul>
    );
    bullets = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      bullets.push(bulletMatch[1]);
      return;
    }
    flushBullets(idx);
    if (!line) return;
    blocks.push(
      <p key={`p-${idx}`} className="msg-para">
        {renderInline(line)}
      </p>
    );
  });

  flushBullets(lines.length);
  return <>{blocks}</>;
}

function renderToolPart(
  part: Record<string, unknown>,
  key: string,
  statedBudget: number | null,
  isPreviewExpired: boolean
) {
  const type = typeof part.type === "string" ? part.type : "";
  const toolName =
    type === "dynamic-tool"
      ? String(part.toolName ?? "tool")
      : type.replace(/^tool-/, "");
  const state = typeof part.state === "string" ? part.state : "";

  if (state !== "output-available" && state !== "output-error") {
    return (
      <div key={key} className="bubble-wrap full">
        <div className="bubble-tag">
          <TagDots /> {toolName.replaceAll("_", " ")}
        </div>
        <div className="tool-card">
          <div className="muted">Checking...</div>
        </div>
      </div>
    );
  }

  const output = (part.output ?? {}) as Record<string, unknown>;
  if (state === "output-error" || output.error === true) {
    return (
      <div key={key} className="bubble-wrap full">
        <div className="bubble-tag error">
          <span className="tag-dot pink" /> blocked ·{" "}
          {String(output.code ?? "ERROR")}
        </div>
        <div className="tool-card error">
          <div>{String(output.message ?? "Tool call failed.")}</div>
        </div>
      </div>
    );
  }

  if (toolName === "search_restaurants" && Array.isArray(output.restaurants)) {
    const list = output.restaurants as Array<Record<string, unknown>>;
    return (
      <div key={key} className="bubble-wrap full">
        <div className="bubble-tag">
          <TagDots /> restaurants · {list.length}
        </div>
        <div className="tool-card">
          <div className="mini-grid">
            {list.slice(0, 6).map((r) => (
              <div key={String(r.id)} className="mini-item">
                <div className="mini-item-title">{String(r.name)}</div>
                <div className="mini-item-meta">
                  {String(r.cuisine)} · ★ {String(r.rating)} ·{" "}
                  {String(r.eta_minutes)} min ·{" "}
                  {r.is_open ? "Open" : "Closed"}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (toolName === "get_menu" && Array.isArray(output.dishes)) {
    const list = output.dishes as Array<Record<string, unknown>>;
    return (
      <div key={key} className="bubble-wrap full">
        <div className="bubble-tag">
          <TagDots /> safe menu · {list.length}
          {statedBudget !== null ? ` · ≤ ₹${statedBudget}` : ""}
        </div>
        <div className="tool-card">
          <div className="mini-grid">
            {list.slice(0, 8).map((d) => {
              const price =
                typeof d.price === "number" ? d.price : Number(d.price);
              const overBudget =
                statedBudget !== null &&
                Number.isFinite(price) &&
                price > statedBudget;
              return (
                <div
                  key={String(d.id)}
                  className={`mini-item ${overBudget ? "over-budget" : ""}`}
                >
                  <div className="mini-item-title">
                    {String(d.name)} — ₹{String(d.price)}
                    {overBudget && (
                      <span className="over-budget-badge">
                        Over ₹{statedBudget}
                      </span>
                    )}
                  </div>
                  <div className="mini-item-meta">
                    {String(d.veg_type)} · spice {String(d.spice_level)}/5 ·{" "}
                    {String(d.prep_minutes)} min
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  if (toolName === "preview_order") {
    const cart = (output.cart ?? {}) as CartState;
    const restaurantLabel = cart.restaurant_name || cart.restaurant_id;
    const warnings = Array.isArray(output.warnings)
      ? (output.warnings as string[])
      : [];
    const needsConfirm =
      Boolean(output.needs_high_value_confirmation) ||
      Boolean(output.needs_budget_confirmation);

    return (
      <div key={key} className="bubble-wrap full">
        <div
          className={`bubble-tag ${isPreviewExpired ? "expired" : "pink"}`}
        >
          <TagDots />{" "}
          {isPreviewExpired
            ? "preview · expired"
            : output.confirmation_id
              ? "preview · ready"
              : "preview · confirm"}
        </div>
        <div
          className={`tool-card preview ${isPreviewExpired ? "expired" : ""}`}
        >
          {restaurantLabel && (
            <div className="restaurant-tag">{restaurantLabel}</div>
          )}
          {(cart.items ?? []).map((item) => (
            <div key={item.dish_id} className="cart-row">
              <span>
                {item.qty}× {item.name}
              </span>
              <span>₹{item.line_total}</span>
            </div>
          ))}
          <div className="cart-total">
            <span>Total · {String(output.eta_minutes ?? "?")} min ETA</span>
            <span>₹{String(output.total ?? 0)}</span>
          </div>
          <div className="muted" style={{ marginTop: 4 }}>
            Deliver to: {String(output.address ?? "")}
          </div>
          {warnings.map((w, i) => (
            <div key={i} className="warning-box">
              <AlertTriangle
                size={13}
                style={{ verticalAlign: "middle", marginRight: 6 }}
              />
              {w}
            </div>
          ))}
          {!isPreviewExpired && typeof output.confirmation_id === "string" && (
            <div className="muted" style={{ marginTop: 9, fontWeight: 700 }}>
              Reply <strong>&ldquo;yes&rdquo;</strong> or{" "}
              <strong>&ldquo;haan&rdquo;</strong> to place this order.
            </div>
          )}
          {!isPreviewExpired && needsConfirm && (
            <div className="muted" style={{ marginTop: 9, fontWeight: 700 }}>
              Reply <strong>&ldquo;yes&rdquo;</strong> or{" "}
              <strong>&ldquo;haan&rdquo;</strong> to acknowledge the warning
              first.
            </div>
          )}
        </div>
      </div>
    );
  }

  if (toolName === "place_order" || toolName === "track_order") {
    return (
      <div key={key} className="bubble-wrap full">
        <div className="bubble-tag">
          <span className="tag-dot mint" />{" "}
          {toolName === "place_order" ? "order placed" : "order status"} ·{" "}
          {String(output.status)}
        </div>
        <div className="tool-card">
          <div>
            Order <code>{String(output.order_id)}</code> · ETA{" "}
            {String(output.eta_minutes)} min
          </div>
        </div>
      </div>
    );
  }

  if (toolName === "cancel_order") {
    return (
      <div key={key} className="bubble-wrap full">
        <div className="bubble-tag error">
          <span className="tag-dot pink" /> order cancelled
        </div>
        <div className="tool-card">
          <div>
            Order <code>{String(output.order_id)}</code>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div key={key} className="bubble-wrap full">
      <div className="bubble-tag">
        <TagDots /> {toolName.replaceAll("_", " ")}
      </div>
      <div className="tool-card">
        <div className="muted">
          {toolName === "add_to_cart" || toolName === "view_cart"
            ? `${Array.isArray(output.items) ? output.items.length : 0} item(s) · ₹${String(output.total ?? 0)} · v${String(output.version ?? 1)}`
            : "Completed"}
        </div>
      </div>
    </div>
  );
}

export function GenieWorkspace({ initialUser }: { initialUser: SessionUser }) {
  const router = useRouter();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [input, setInput] = useState("");
  const [cart, setCart] = useState<CartState>({
    restaurant_id: null,
    items: [],
    total: 0,
    version: 1,
  });
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const { messages, sendMessage, status, error } = useChat({
    transport: new DefaultChatTransport({ api: "/api/chat" }),
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, status]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const expiredPreviewKeys = getExpiredPreviewKeys(
    messages.map((m) => ({
      id: m.id,
      role: m.role,
      parts: m.parts as Array<Record<string, unknown>> | undefined,
    })),
    nowMs
  );

  const refreshCart = useCallback(async () => {
    try {
      const res = await fetch("/api/cart", { cache: "no-store" });
      if (res.ok) {
        setCart((await res.json()) as CartState);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void refreshCart();
  }, [refreshCart]);

  useEffect(() => {
    if (status === "streaming" || status === "submitted") return;
    void refreshCart();

    const found = new Map<string, OrderSummary>();
    for (const msg of messages) {
      for (const part of msg.parts ?? []) {
        const p = part as Record<string, unknown>;
        const type = typeof p.type === "string" ? p.type : "";
        const toolName =
          type === "dynamic-tool"
            ? String(p.toolName ?? "")
            : type.replace(/^tool-/, "");
        if (
          p.state === "output-available" &&
          (toolName === "place_order" ||
            toolName === "track_order" ||
            toolName === "cancel_order")
        ) {
          const out = (p.output ?? {}) as Record<string, unknown>;
          if (typeof out.order_id === "string") {
            const prev = found.get(out.order_id);
            found.set(out.order_id, {
              order_id: out.order_id,
              status: String(out.status ?? prev?.status ?? "PLACED"),
              eta_minutes:
                typeof out.eta_minutes === "number"
                  ? out.eta_minutes
                  : (prev?.eta_minutes ?? 0),
            });
          }
        }
      }
    }
    if (found.size > 0) {
      setOrders((prev) => {
        const prevMap = new Map(prev.map((o) => [o.order_id, o]));
        return [...found.values()].reverse().map((entry) => {
          const existing = prevMap.get(entry.order_id);
          if (!existing) return entry;
          if (entry.status === "CANCELLED") return entry;
          return existing;
        });
      });
    }
  }, [messages, status, refreshCart]);

  const refreshOrder = useCallback(async (orderId: string) => {
    try {
      const res = await fetch(`/api/orders/${orderId}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as OrderSummary;
      setOrders((prev) =>
        prev.map((o) => (o.order_id === orderId ? data : o))
      );
    } catch {
      // ignore transient network errors
    }
  }, []);

  const activeOrderIdsKey = orders
    .filter((o) => o.status !== "DELIVERED" && o.status !== "CANCELLED")
    .map((o) => o.order_id)
    .join(",");

  useEffect(() => {
    if (!activeOrderIdsKey) return;
    const ids = activeOrderIdsKey.split(",");
    const timer = setInterval(() => {
      for (const id of ids) {
        void refreshOrder(id);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [activeOrderIdsKey, refreshOrder]);

  async function handleCancelOrder(orderId: string) {
    const res = await fetch(`/api/orders/${orderId}/cancel`, {
      method: "POST",
    });
    if (res.ok) {
      await refreshOrder(orderId);
    }
  }

  async function handleSignOut() {
    await fetch("/api/session/logout", { method: "POST" });
    router.refresh();
  }

  function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || status === "streaming" || status === "submitted") return;
    setInput("");
    void sendMessage({ text: trimmed });
  }

  const busy = status === "streaming" || status === "submitted";
  const hasActiveOrders = Boolean(activeOrderIdsKey);

  return (
    <>
      <div className="bg-deco">
        <div className="bg-ring one" />
        <div className="bg-ring two" />
        <div className="bg-dot one" />
        <div className="bg-dot two" />
      </div>

      <div className="workspace">
        <header className="topbar">
          <div className="brand-row">
            <div className="brand-badge">
              <TwiggyMark size={19} />
            </div>
            <div className="brand-title">Twiggy Genie</div>
          </div>

          <div className="pill-row">
            <span className="pill">{initialUser.city}</span>
            <span className="pill accent">{initialUser.diet}</span>
            {initialUser.allergens.map((a) => (
              <span key={a} className="pill red">
                no {a}
              </span>
            ))}
            {initialUser.budget !== null && (
              <span className="pill amber">budget ₹{initialUser.budget}</span>
            )}
            <button type="button" className="ghost-btn" onClick={handleSignOut}>
              <LogOut size={13} /> Sign Out
            </button>
          </div>
        </header>

        <div className="main-grid">
          <section className="chat-pane">
            <div className="chat-scroll" ref={scrollRef}>
              {messages.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-eyebrow">
                    <TagDots /> {initialUser.city} · {initialUser.diet}
                  </div>
                  <h2>What sounds good tonight?</h2>
                  <p>
                    Ask in English or Hinglish. I&apos;ll filter out unsafe
                    dishes, show a preview card first, and wait for your yes
                    before placing anything.
                  </p>
                  <div className="starter-grid">
                    {STARTERS.map((text) => (
                      <button
                        key={text}
                        type="button"
                        className="starter-btn"
                        onClick={() => void sendMessage({ text })}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg, msgIdx) => {
                  let statedBudget: number | null = null;
                  if (msg.role === "assistant") {
                    for (let j = msgIdx - 1; j >= 0; j--) {
                      if (messages[j].role === "user") {
                        const text = (messages[j].parts ?? [])
                          .filter(
                            (pt) =>
                              pt.type === "text" &&
                              typeof (pt as { text?: unknown }).text === "string"
                          )
                          .map((pt) => String((pt as { text: string }).text))
                          .join(" ");
                        statedBudget = extractStatedBudget(text);
                        break;
                      }
                    }
                  }

                  return (
                    <div key={msg.id} className={`msg ${msg.role}`}>
                      {(msg.parts ?? []).map((part, idx) => {
                        const p = part as Record<string, unknown>;
                        if (p.type === "text" && typeof p.text === "string") {
                          return p.text.trim() ? (
                            <div key={`${msg.id}-${idx}`} className="bubble-wrap">
                              <div
                                className={`bubble-tag ${msg.role === "user" ? "light" : ""}`}
                              >
                                <TagDots />{" "}
                                {msg.role === "user" ? "you" : "genie"}
                              </div>
                              <div className="msg-bubble">
                                {msg.role === "assistant" ? (
                                  <RichMessageText text={p.text} />
                                ) : (
                                  p.text
                                )}
                              </div>
                            </div>
                          ) : null;
                        }
                        if (
                          typeof p.type === "string" &&
                          (p.type.startsWith("tool-") ||
                            p.type === "dynamic-tool")
                        ) {
                          return renderToolPart(
                            p,
                            `${msg.id}-${idx}`,
                            statedBudget,
                            expiredPreviewKeys.has(`${msg.id}-${idx}`)
                          );
                        }
                        return null;
                      })}
                    </div>
                  );
                })
              )}

              {error && (
                <div className="error-banner">
                  {error.message || "Failed to contact Genie."}
                </div>
              )}
            </div>

            <form className="composer" onSubmit={handleSend}>
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder='Ask in English or Hinglish... (e.g. "kuch spicy under 300" or "haan")'
              />
              <button
                type="submit"
                className="primary-btn send-btn"
                disabled={busy || !input.trim()}
              >
                <Send size={15} /> {busy ? "..." : "Send"}
              </button>
            </form>
          </section>

          <aside className="sidebar">
            <div className="rail-card">
              <div className="rail-card-tag">
                <TagDots /> cart
              </div>
              <div className="version-pill">v{cart.version}</div>

              {cart.items.length === 0 ? (
                <div className="muted">Your cart is empty.</div>
              ) : (
                <>
                  {(cart.restaurant_name || cart.restaurant_id) && (
                    <div className="restaurant-tag">
                      {cart.restaurant_name || cart.restaurant_id}
                    </div>
                  )}
                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="cart-row">
                      <span>
                        {item.qty}× {item.name}
                      </span>
                      <span>₹{item.line_total}</span>
                    </div>
                  ))}
                  <div className="cart-total">
                    <span>Total</span>
                    <span>₹{cart.total}</span>
                  </div>
                </>
              )}
            </div>

            <div className="rail-card">
              <div className="rail-card-tag">
                {hasActiveOrders ? <span className="live-dot" /> : <TagDots />}
                orders
              </div>

              {orders.length === 0 ? (
                <div className="muted">No orders placed in this session.</div>
              ) : (
                orders.map((order) => (
                  <div key={order.order_id} className="order-card">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 6,
                      }}
                    >
                      <span
                        className={`pill ${
                          order.status === "CANCELLED"
                            ? "red"
                            : order.status === "DELIVERED"
                              ? "green"
                              : "accent"
                        }`}
                      >
                        {order.status}
                      </span>
                      <span className="muted">{order.eta_minutes} min</span>
                    </div>
                    <div
                      className="muted"
                      style={{
                        wordBreak: "break-all",
                        marginBottom: 10,
                        fontSize: 12,
                      }}
                    >
                      {order.order_id}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => void refreshOrder(order.order_id)}
                      >
                        <RefreshCw size={12} /> Refresh
                      </button>
                      {(order.status === "PLACED" ||
                        order.status === "ACCEPTED") && (
                        <button
                          type="button"
                          className="danger-btn"
                          onClick={() => void handleCancelOrder(order.order_id)}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      </div>
    </>
  );
}
