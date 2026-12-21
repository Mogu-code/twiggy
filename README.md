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
