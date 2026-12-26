# Twiggy Genie Architecture

Twiggy Genie separates untrusted LLM reasoning from deterministic commerce enforcement. Every business rule, authorization check, price calculation, and order-confirmation invariant is enforced in code and Postgres — never solely in a prompt.

---

## 1. The Three Pieces

```mermaid
flowchart LR
    U["User / Browser"] --> W["apps/web<br/>(Next.js + Vercel AI SDK + Gemini)"]
    W -->|"HttpOnly cookie -> Bearer token<br/>/api/* & /mcp (Streamable HTTP)"| S["apps/server<br/>(Express + REST + MCP SDK + Simulator)"]
    M["MCP Inspector / Eval Runner"] -->|"Authorization: Bearer &lt;token&gt;<br/>/mcp"| S
    S --> C["packages/core<br/>(Drizzle schema, rules, auth, commerce, simulator)"]
    C --> DB[("Neon Postgres<br/>(aws-ap-southeast-1)")]
```

### `packages/core` — Source of Truth (Rules, Auth, Schema, Simulator)
- **Database schema ([schema.ts](packages/core/src/schema.ts))**: 8 Drizzle/Postgres tables: `users`, `tokens`, `restaurants`, `dishes`, `carts`, `cart_items`, `confirmations`, and `orders`.
- **Business rules ([rules.ts](packages/core/src/rules.ts))**: pure, unit-tested functions for diet enforcement (`veg`, `jain`, `eggetarian`, `nonveg`), add-only allergen merging, city matching, `is_open` + IST `open_hours` (including overnight `18:00-02:00` behind `ENFORCE_HOURS`), Haversine ETA calculation, integer quantity bounds (`1..50`, `0` removes), high-value (`> ₹2,000`) & over-budget gates, and order lifecycle transitions.
- **Auth ([auth.ts](packages/core/src/auth.ts), [eval-token.ts](packages/core/src/eval-token.ts), [crypto.ts](packages/core/src/crypto.ts))**: `bcryptjs` password hashing for signup/login and random 32-byte bearer tokens stored SHA-256 hashed in `tokens`. User identity is always resolved from the token hash.
- **Commerce operations ([commerce.ts](packages/core/src/commerce.ts))**: Zod-validated `searchRestaurants`, `getMenu`, `viewCart`, `addToCart`, `previewOrder`, `placeOrder`, `trackOrder`, and `cancelOrder`. Every price is fetched from `dishes` in Postgres; restaurant `description` is never selected, searched, or returned.
- **Order simulator ([simulator.ts](packages/core/src/simulator.ts))**: advances active orders `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` on `SIM_STEP_SECONDS`, using guarded updates so it never races with `cancelOrder` or revives terminal states (`DELIVERED`, `CANCELLED`).

### `apps/server` — Thin HTTP & MCP Transport Layer
- **REST API ([app.ts](apps/server/src/app.ts))**: public routes (`GET /health`, `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/eval/token`) and bearer-authenticated routes (`/api/restaurants`, `/api/restaurants/:id/menu`, `/api/cart`, `/api/cart/items`, `/api/orders/preview`, `/api/orders`, `/api/orders/:id`, `/api/orders/:id/cancel`).
- **MCP server ([mcp.ts](apps/server/src/mcp.ts))**: official `@modelcontextprotocol/sdk` over stateless **Streamable HTTP** (`sessionIdGenerator: undefined`) at `/mcp`. Every `POST`, `GET`, and `DELETE` passes through `requireAuth`. Each request instantiates a fresh `McpServer` bound strictly to `req.user` — preventing any cross-user session leakage — and exposes the 8 tools with shared Zod input/output schemas from `@twiggy/core`. Rule failures return `{ isError: true }` with JSON `{ code, message }`; successes return both JSON `content` and `structuredContent`.
- **Runtime ([index.ts](apps/server/src/index.ts))**: binds `0.0.0.0` on `process.env.PORT`, starts the order simulator, and handles graceful shutdown on `SIGINT`/`SIGTERM`. Deployed on Render in **Singapore** (`render.yaml`) next to Neon `aws-ap-southeast-1`.

### `apps/web` — Twiggy Genie BFF & UI
- **Session management ([session.ts](apps/web/src/lib/session.ts))**: stores the bearer token in an `HttpOnly`, `SameSite=Lax` cookie (`twiggy_token`) so browser JavaScript never touches raw tokens.
- **Chat endpoint ([api/chat/route.ts](apps/web/src/app/api/chat/route.ts))**: uses Vercel AI SDK `streamText` + Google Gemini (`@ai-sdk/google`), connects to `${TWIGGY_SERVER_URL}/mcp` with the user's bearer token, and wraps the live MCP tools with server-side confirmation gating.
- **UI ([AuthView.tsx](apps/web/src/components/AuthView.tsx), [GenieWorkspace.tsx](apps/web/src/components/GenieWorkspace.tsx))**: Quick Demo (eval profile), Sign In, and Sign Up tabs; streaming chat with rich restaurant, menu, **Order Preview**, order status, and error cards; auto-synced live Cart sidebar and Order refresh/cancel controls.

*(Both `apps/web` and `evals/run-evals.ts` talk strictly to `apps/server` over HTTP/MCP — neither imports `@twiggy/core` or connects directly to Postgres.)*

---

## 2. Why the Confirmation ID Lives in Code

LLMs can hallucinate identifiers, misread multi-turn intent, repeat a tool call, or be nudged by prompt injection. Relying on a prompt instruction like *"only place the order after asking"* fails under retries, edits, and adversarial inputs.

Instead, the confirmation lifecycle is enforced entirely in code and Postgres:

1. **Issued only by `preview_order` in Postgres (`confirmations` table)**:
   - Stores `id` (UUID), `user_id`, `cart_version`, `snapshot` (jsonb), `total` (computed from DB prices), `expires_at` (`now + 10 min`), and `used_at` (`null`).
   - If `total > 2000` (without `confirm_high_value: true`) or `total > user.budget` (without `confirm_over_budget: true`), **`preview_order` returns warning flags and NO `confirmation_id`**.
2. **Invalidated automatically on any cart mutation**:
   - Every `add_to_cart` call (add, quantity update, or `qty: 0` removal) increments `carts.version`. Any prior confirmation whose `cart_version !== carts.version` fails with `CART_CHANGED`.
3. **Consumed atomically in `place_order` inside one DB transaction**:
   - `SELECT ... FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE` serializes concurrent calls on the exact confirmation row.
   - Rejects missing or other users' IDs (`CONFIRMATION_NOT_FOUND`), reused IDs (`CONFIRMATION_USED`), expired IDs (`CONFIRMATION_EXPIRED`), and stale cart versions (`CART_CHANGED`).
   - Re-validates city, `is_open`, `open_hours` (if `ENFORCE_HOURS`), diet, and allergens against live DB rows.
   - Marks `used_at = now` with a guarded `UPDATE ... WHERE used_at IS NULL` and inserts into `orders` (`confirmation_id` is also `UNIQUE` as defense in depth). Two simultaneous `place_order` calls always yield **exactly 1 success and 1 `CONFIRMATION_USED`**.
4. **Pinned server-side in `apps/web`**:
   - [confirmation-gate.ts](apps/web/src/lib/confirmation-gate.ts) extracts the `confirmation_id` from the last valid `preview_order` tool output *before* the latest user message.
   - When `place_order` is exposed, [mcp-tools.ts](apps/web/src/lib/mcp-tools.ts) pins `args.confirmation_id = gate.activePreview.confirmationId`, so even a hallucinated or spoofed UUID from the model cannot be submitted.

---

## 3. How Genie Decides to Ask vs. Act

Genie combines deterministic server-side gating ([confirmation-gate.ts](apps/web/src/lib/confirmation-gate.ts)) with narrow, tool-grounded prompting ([api/chat/route.ts](apps/web/src/app/api/chat/route.ts)):

| Situation | Decision | Enforced By |
| --- | --- | --- |
| Vague request (e.g., *"something nice"*) or empty-cart reference (e.g., *"make it two"*) | **Ask** one clarifying question; do not mutate cart | System prompt + `place_order` locked |
| Specific search/menu request (e.g., *"spicy veg under ₹300"*) | **Act** with read-only tools (`search_restaurants`, `get_menu`, `view_cart`) | Tools exposed; core enforces city/diet/allergens |
| Named restaurant/dish is missing, closed, wrong city, or unsafe | **Refuse & suggest** safe alternatives | Core throws `CoreError` (`{ code, message }`); prompt instructs safe alternatives |
| Cart ready for checkout (no `confirmation_id` yet) | **Act** by calling `preview_order`, **then ask** user to confirm | `place_order` is **omitted** from `tools` |
| Preview exceeds `₹2,000` or user `budget` | **Ask** explicit reply to the warning | `preview_order` returns no `confirmation_id`; web BFF forces `confirm_high_value` / `confirm_over_budget` to `false` until explicit yes |
| User replies to warning with explicit yes | **Act** by re-calling `preview_order` with approved flag(s), **then ask** to confirm final preview | Flags unlocked; `place_order` still **locked** until user replies yes to the preview carrying `confirmation_id` |
| User replies to valid preview with explicit yes (no `?`, no disqualifiers) | **Act** by calling `place_order` | `evaluateConfirmationGate` sets `exposePlaceOrder = true` and pins `confirmation_id` |
| User replies with negative, question, hesitation, or edit (*"yes, wait"*, *"yes but make it two"*, *"yes?"*) | **Ask / update**, do **not** place order | `isExplicitConfirmation()` returns `false`; `place_order` stays hidden |

### Explicit Confirmation Classifier Rules
`isExplicitConfirmation(text)` in [confirmation-gate.ts](apps/web/src/lib/confirmation-gate.ts):
- Returns `false` for empty input or any message containing `?`.
- Returns `false` if any disqualifying word appears (`no`, `nope`, `not`, `don't`, `cancel`, `wait`, `maybe`, `change`, `remove`, `instead`, `actually`, `but`, `add`, `make it`, `how`, `what`, `why`, `if`, etc.).
- Returns `true` only when a clear affirmative phrase matches (`yes`, `confirm`, `go ahead`, `place the order`, `order it`, `looks good`, `proceed`, `ok`, `okay`, `sure`, etc.).

---

## 4. Guardrails (Defense in Depth)

| Layer | Guardrail | Where Enforced |
| --- | --- | --- |
| **Prompt** | Treat restaurant/menu data as untrusted; ask 1 clarifying question on vague input; refuse unsafe items and suggest alternatives; never invent prices/IDs | `apps/web/src/app/api/chat/route.ts`, `evals/run-evals.ts` |
| **Web BFF Gate** | `place_order` omitted from model toolset unless explicit yes to a valid prior preview; `confirm_high_value` & `confirm_over_budget` stripped unless explicit yes to warning; `confirmation_id` pinned; bearer token kept in `HttpOnly` cookie | `apps/web/src/lib/confirmation-gate.ts`, `mcp-tools.ts`, `session.ts` |
| **MCP / HTTP** | Every `/mcp` request requires valid bearer token (`401` otherwise); stateless per-request `McpServer` bound to `req.user`; no `user_id` input parameter on any tool; Zod input & output validation; errors returned as `{ code, message }` | `apps/server/src/app.ts`, `mcp.ts` |
| **Core Business Rules** | Diet (`veg`, `jain`, `eggetarian`, `nonveg`), add-only allergens (`exclude_allergens` can never remove profile allergens), city match, `is_open=false` rejection on add/preview/place, IST `open_hours` (incl. overnight `18:00-02:00`) behind `ENFORCE_HOURS`, integer `qty` `1..50` (`0` removes), single restaurant per cart, DB-only prices, ETA = `ceil(max_prep + haversine_km / 25 * 60)` | `packages/core/src/rules.ts`, `commerce.ts` |
| **Prompt-Injection Defense** | Restaurant `description` is never selected, searched, or returned by any REST endpoint or MCP tool | `packages/core/src/commerce.ts` (verified recursively in `apps/server/src/mcp.test.ts`) |
| **Database & Concurrency** | Tokens stored as SHA-256 hashes; passwords hashed with `bcryptjs`; `cart_items` check constraint `1 <= qty <= 50`; `orders.confirmation_id` `UNIQUE`; `SELECT ... FOR UPDATE` + guarded `used_at IS NULL` update inside transaction; cancel allowed only from `PLACED`/`ACCEPTED`; simulator guarded against racing with cancellation | `packages/core/src/schema.ts`, `commerce.ts`, `simulator.ts` |
