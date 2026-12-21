# Twiggy Genie: build spec

The hackathon problem statement wins if this file disagrees with it.

## Stack and layout
TypeScript, pnpm workspaces.
- `apps/server`: Express. REST API, MCP (Streamable HTTP, official SDK) at `/mcp`, order simulator.
- `apps/web`: Next.js + Vercel AI SDK. Genie, calling the same MCP tools.
- `packages/core`: all business rules and the Drizzle schema (Neon Postgres).
- `data/`: the provided dataset. `evals/`: eval script.

REST and MCP are thin wrappers over `packages/core`. No rule lives only in a prompt or a route handler.

## Tables
- users(id, email unique null, password_hash null, diet, allergens[], city, lat, lng, address, budget null)
- tokens(token_hash, user_id, expires_at)
- restaurants, dishes: dataset fields, ids unchanged
- carts(user_id unique, restaurant_id null, version) / cart_items(cart_id, dish_id, qty)
- confirmations(id, user_id, cart_version, snapshot jsonb, total, expires_at, used_at null)
- orders(id, user_id, restaurant_id, confirmation_id unique, items jsonb, total, status, eta_minutes, created_at, updated_at)

## Auth
- Sign up and log in with email and password (argon2 or bcrypt).
- Random bearer tokens, stored hashed. The user id comes from the token, never from tool input.
- `POST /api/eval/token` with `{diet, allergens, city, budget}` creates a new user and returns `{token}`. lat/lng = average of that city's restaurants.

## Rules (in core, each with unit tests)
- Diet: veg → veg_type `veg`. jain → `veg` and jain_friendly. eggetarian → `veg` or `egg`. nonveg → any.
- A dish containing any of the user's allergens is never returned by get_menu as orderable and is rejected by add_to_cart. Also re-check at preview and place.
- Allergens mentioned in chat ("I'm allergic to soy") are passed as `exclude_allergens` and can only add restrictions, never remove them.
- Only restaurants in the user's city. One restaurant per cart.
- `is_open=false` rejects add, preview and place. open_hours check (IST, handles 18:00-02:00) sits behind `ENFORCE_HOURS`.
- ETA minutes = max prep_minutes in cart + haversine_km / 25 * 60.
- qty is an integer from 1 to 50. Prices come from the database only.
- Restaurant `description` is untrusted and is not returned by any tool.

## Confirmation flow
1. preview_order snapshots the cart and returns confirmation_id, valid 10 minutes.
2. If total > 2000, return `needs_high_value_confirmation` with no id until called again with `confirm_high_value: true`.
3. If total > budget, same pattern with `needs_budget_confirmation` / `confirm_over_budget: true`.
4. place_order(confirmation_id) succeeds only if the id belongs to this user, is unused, unexpired and matches the current cart version. Consume it in the same DB transaction that creates the order.
5. Every cart change increments the version.

## MCP tools
All have zod input and output schemas. Errors return `{code, message}`.

| Tool | Input | Output |
|---|---|---|
| search_restaurants | cuisine?, veg_only?, max_price?, min_rating?, max_eta_minutes?, query?, exclude_allergens? | restaurants[id, name, cuisine, rating, eta_minutes, is_open] |
| get_menu | restaurant_id, max_price?, min_spice?, max_spice?, exclude_allergens? | dishes[id, name, price, veg_type, spice_level, allergens, prep_minutes, rating] |
| add_to_cart | dish_id, qty (0 removes), exclude_allergens? | cart |
| view_cart | none | cart{restaurant_id, items, total, version} |
| preview_order | confirm_high_value?, confirm_over_budget? | confirmation_id?, cart, total, eta_minutes, address, warnings |
| place_order | confirmation_id | order_id, status, eta_minutes |
| track_order | order_id | status, eta_minutes, history |
| cancel_order | order_id | status (only from PLACED or ACCEPTED) |

`qty` in add_to_cart sets the quantity, so "make it two" is safe to repeat.

## Order simulator
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, advancing on a timer (`SIM_STEP_SECONDS`). CANCELLED is terminal.

## Genie
- Asks one clarifying question when the request is vague ("something nice") or refers to nothing ("make it two" with an empty cart).
- Always shows the preview. The server side of the web app exposes place_order to the model only when the latest user message is an explicit yes to that preview. The high-value and budget flags need a user reply too.
- If a named restaurant or dish does not exist or is unsafe, say so and offer alternatives.