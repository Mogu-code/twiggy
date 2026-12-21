import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { ZodError } from "zod";
import {
  addToCart,
  type AuthenticatedUser,
  authenticateToken,
  cancelOrder,
  CoreError,
  createEvalToken,
  evalTokenInputSchema,
  getMenu,
  logIn,
  loginInputSchema,
  placeOrder,
  previewOrder,
  searchRestaurants,
  signUp,
  signUpInputSchema,
  trackOrder,
  viewCart,
} from "@twiggy/core";
import { mountMcpRoutes } from "./mcp.js";

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

function parseOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const num = Number(value);
  return Number.isNaN(num) ? (value as number) : num;
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value as boolean;
}

function parseStringList(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (Array.isArray(value)) {
    return value
      .flatMap((v) => String(v).split(","))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractBearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
}

async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req.headers.authorization);
    req.user = await authenticateToken(token);
    next();
  } catch (err) {
    next(err);
  }
}

export function createApp(): express.Express {
  const app = express();
  app.use(express.json());

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // --- Auth & Eval Token ---

  app.post(
    "/api/auth/signup",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const input = signUpInputSchema.parse(req.body);
        const result = await signUp(input);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/auth/login",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const input = loginInputSchema.parse(req.body);
        const result = await logIn(input);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/eval/token",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const input = evalTokenInputSchema.parse(req.body);
        const result = await createEvalToken(input);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // --- Authenticated Commerce API ---

  app.get(
    "/api/restaurants",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await searchRestaurants(req.user!, {
          cuisine:
            typeof req.query.cuisine === "string"
              ? req.query.cuisine
              : undefined,
          veg_only: parseOptionalBoolean(req.query.veg_only),
          max_price: parseOptionalNumber(req.query.max_price),
          min_rating: parseOptionalNumber(req.query.min_rating),
          max_eta_minutes: parseOptionalNumber(req.query.max_eta_minutes),
          query:
            typeof req.query.query === "string" ? req.query.query : undefined,
          exclude_allergens: parseStringList(req.query.exclude_allergens),
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/restaurants/:restaurantId/menu",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const restaurantId = String(req.params.restaurantId);
        const result = await getMenu(req.user!, {
          restaurant_id: restaurantId,
          max_price: parseOptionalNumber(req.query.max_price),
          min_spice: parseOptionalNumber(req.query.min_spice),
          max_spice: parseOptionalNumber(req.query.max_spice),
          exclude_allergens: parseStringList(req.query.exclude_allergens),
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/cart",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await viewCart(req.user!);
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/cart/items",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await addToCart(req.user!, req.body);
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/orders/preview",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await previewOrder(req.user!, req.body ?? {});
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/orders",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await placeOrder(req.user!, req.body);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/orders/:orderId",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await trackOrder(req.user!, String(req.params.orderId));
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/orders/:orderId/cancel",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await cancelOrder(req.user!, String(req.params.orderId));
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // --- MCP (Streamable HTTP) ---
  mountMcpRoutes(app, requireAuth);

  // --- Error Handler ---

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        code: "VALIDATION_ERROR",
        message: err.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; "),
      });
      return;
    }

    if (err instanceof CoreError) {
      res.status(err.status).json({
        code: err.code,
        message: err.message,
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      "status" in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({
        code: "INVALID_JSON",
        message: "Request body must be valid JSON.",
      });
      return;
    }

    console.error("Unhandled server error:", err);
    res.status(500).json({
      code: "INTERNAL_ERROR",
      message: "Internal server error.",
    });
  });

  return app;
}
