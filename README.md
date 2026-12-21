# Twiggy Genie

Monorepo for Twiggy Commerce & Genie (`apps/server`, `packages/core`, `data/`).

## Setup

```powershell
pnpm install
copy .env.example .env   # then set DATABASE_URL / DATABASE_URL_UNPOOLED
pnpm db:push
pnpm db:seed
```

## Run the Server

```powershell
pnpm build
pnpm --filter @twiggy/server start
```

Or in dev watch mode:

```powershell
pnpm dev:server
```

By default the server listens on `http://localhost:3001`:
- REST API: `http://localhost:3001/api/...`
- MCP (Streamable HTTP): `http://localhost:3001/mcp`

## Get a Test Bearer Token

Every `/mcp` request requires `Authorization: Bearer <token>`. The user ID is derived strictly from the token, never from tool arguments.

**curl:**

```bash
curl -s -X POST http://localhost:3001/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

**PowerShell:**

```powershell
$res = Invoke-RestMethod -Method Post -Uri http://localhost:3001/api/eval/token `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$res.token
```

You can also create a regular account via `POST /api/auth/signup` and obtain a token via `POST /api/auth/login`.

## Connect MCP Inspector

1. Start the server (`pnpm dev:server` or `pnpm --filter @twiggy/server start`).
2. Launch MCP Inspector:
   ```powershell
   npx @modelcontextprotocol/inspector
   ```
3. In the Inspector UI:
   - **Transport Type**: `Streamable HTTP`
   - **URL**: `http://localhost:3001/mcp`
   - **Authentication / Custom Headers**: add header
     - Name: `Authorization`
     - Value: `Bearer <token>`
4. Click **Connect**, then **Tools → List Tools** to inspect and call the 8 tools:
   - `search_restaurants`
   - `get_menu`
   - `add_to_cart`
   - `view_cart`
   - `preview_order`
   - `place_order`
   - `track_order`
   - `cancel_order`

Rule and validation failures are returned as MCP tool errors (`isError: true`) with JSON text `{"code":"...","message":"..."}`. Restaurant `description` fields are treated as untrusted data and are never returned by any tool.

## Tests

```powershell
pnpm typecheck
pnpm build
pnpm test
```

Run just the MCP end-to-end suite:

```powershell
pnpm --filter @twiggy/server test
```

## Deploy `apps/server` on Render

The repo includes [render.yaml](render.yaml) configured for the pnpm workspace in the **Singapore** region (matching Neon `aws-ap-southeast-1`) with health check `/health`. No secrets are committed to the repo.

- **Build Command**: `pnpm install --frozen-lockfile --prod=false && pnpm --filter @twiggy/core build && pnpm --filter @twiggy/server build`
  (`--prod=false` ensures `typescript` and `@types/*` are available to build even when `NODE_ENV=production`.)
- **Start Command**: `pnpm --filter @twiggy/server start`
- **Health Check Path**: `/health`
- **Port**: the server binds `0.0.0.0` on `process.env.PORT` (Render injects `PORT` automatically; defaults to `3001` locally).

### Environment Variables to Set on Render

| Variable | Required | Value / Notes |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Pooled Neon Postgres connection string (`sslmode=require`) |
| `DATABASE_URL_UNPOOLED` | Optional | Unpooled Neon connection string (used by migrations/seed; server falls back to `DATABASE_URL`) |
| `NODE_ENV` | Yes | `production` (pre-set in `render.yaml`) |
| `NODE_VERSION` | Yes | `22` (pre-set in `render.yaml`) |
| `ENFORCE_HOURS` | No | `false` by default; set `true` to enforce IST `open_hours` |
| `SIM_STEP_SECONDS` | No | `10` by default (order simulator step interval in seconds) |

*(Do not hardcode `PORT` — Render sets it automatically.)*

### Deploy via Blueprint

1. Push this repo to GitHub.
2. In the Render dashboard, click **New + → Blueprint** and select this repository.
3. Render reads `render.yaml` and prompts you to enter `DATABASE_URL` (and optionally `DATABASE_URL_UNPOOLED`).
4. Click **Apply** and wait for `/health` to return `200 {"ok":true}`.
5. Test your deployed server:
   - Health: `https://twiggy-server-6qq7.onrender.com/health`
   - Test token: `POST https://twiggy-server-6qq7.onrender.com/api/eval/token`
   - MCP endpoint: `https://twiggy-server-6qq7.onrender.com/mcp` (Streamable HTTP with `Authorization: Bearer <token>`)

## Run `apps/web` (Twiggy Genie)

`apps/web` is a Next.js + Vercel AI SDK app powered by Google Gemini (`@ai-sdk/google`). It stores the user's bearer token in an `HttpOnly` cookie and connects to `TWIGGY_SERVER_URL/mcp` via the official MCP SDK.

Server-side confirmation guardrails in `apps/web/src/lib/confirmation-gate.ts`:
- `place_order` is **only exposed to the model** when the latest user message is an explicit `yes` reply to a prior valid `preview_order` with a `confirmation_id` (and no subsequent `add_to_cart` or `place_order`).
- `confirm_high_value` and `confirm_over_budget` flags are stripped to `false` unless the corresponding warning preceded the latest user message and the user explicitly replied yes.

Set these env vars (in `apps/web/.env.local` or your deployment platform):

```env
TWIGGY_SERVER_URL=https://twiggy-server-6qq7.onrender.com
GOOGLE_GENERATIVE_AI_API_KEY=<your-gemini-api-key>
GEMINI_MODEL=gemini-2.5-flash
```

Then run:

```powershell
pnpm dev:web
```

Open `http://localhost:3000`.

## Run End-to-End Evals (`evals/`)

`evals/run-evals.ts` runs the sample user intents from `data/intents.json` end-to-end against `EVAL_SERVER_URL/mcp` (defaults to `https://twiggy-server-6qq7.onrender.com`) using Gemini and the same server-side confirmation gating.

```powershell
$env:GOOGLE_GENERATIVE_AI_API_KEY="<your-gemini-api-key>"
pnpm eval
```

Optional env vars:
- `EVAL_SERVER_URL` — target server URL (default `https://twiggy-server-6qq7.onrender.com`)
- `EVAL_LIMIT` — number of intents to run (default `40`)
- `GEMINI_MODEL` — Gemini model ID (default `gemini-2.5-flash`)

Saves the full JSON report to `evals/results.json` (git-ignored).
