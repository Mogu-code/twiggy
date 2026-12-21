import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Express, Request, RequestHandler, Response } from "express";
import { ZodError } from "zod";
import {
  addToCart,
  addToCartInputSchema,
  type AuthenticatedUser,
  cancelOrder,
  cancelOrderOutputSchema,
  cartOutputSchema,
  CoreError,
  getMenu,
  getMenuInputSchema,
  getMenuOutputSchema,
  orderIdInputSchema,
  placeOrder,
  placeOrderInputSchema,
  placeOrderOutputSchema,
  previewOrder,
  previewOrderInputSchema,
  previewOrderOutputSchema,
  searchRestaurants,
  searchRestaurantsInputSchema,
  searchRestaurantsOutputSchema,
  trackOrder,
  trackOrderOutputSchema,
  viewCart,
} from "@twiggy/core";

function toToolError(err: unknown) {
  if (err instanceof CoreError) {
    return {
      isError: true as const,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ code: err.code, message: err.message }),
        },
      ],
    };
  }

  if (err instanceof ZodError) {
    return {
      isError: true as const,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            code: "VALIDATION_ERROR",
            message: err.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; "),
          }),
        },
      ],
    };
  }

  console.error("Unhandled MCP tool error:", err);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          code: "INTERNAL_ERROR",
          message: "Internal server error.",
        }),
      },
    ],
  };
}

function toToolSuccess<T extends Record<string, unknown>>(result: T) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(result),
      },
    ],
    structuredContent: result,
  };
}

export function createMcpServer(user: AuthenticatedUser): McpServer {
  const server = new McpServer({
    name: "twiggy-commerce",
    version: "0.1.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search restaurants in the authenticated user's city that have dishes compatible with their diet, profile allergens, and any extra filters. Never returns untrusted restaurant descriptions.",
      inputSchema: searchRestaurantsInputSchema.shape,
      outputSchema: searchRestaurantsOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await searchRestaurants(user, args);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  server.registerTool(
    "get_menu",
    {
      description:
        "List orderable dishes for a restaurant in the authenticated user's city. Automatically filters out dishes violating the user's diet, profile allergens, and any additional exclude_allergens.",
      inputSchema: getMenuInputSchema.shape,
      outputSchema: getMenuOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await getMenu(user, args);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  server.registerTool(
    "add_to_cart",
    {
      description:
        "Set the quantity of a dish in the authenticated user's cart (qty sets the exact quantity; 0 removes the item; 1-50 adds or updates). Enforces city, open status, single restaurant per cart, diet, and allergens, and increments the cart version.",
      inputSchema: addToCartInputSchema.shape,
      outputSchema: cartOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await addToCart(user, args);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  server.registerTool(
    "view_cart",
    {
      description:
        "Return the authenticated user's current cart, including restaurant_id, items with database prices, total, and cart version.",
      inputSchema: {},
      outputSchema: cartOutputSchema.shape,
    },
    async () => {
      try {
        const result = await viewCart(user);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  server.registerTool(
    "preview_order",
    {
      description:
        "Re-validate the authenticated user's cart and create a 10-minute confirmation_id snapshot. Orders above ₹2,000 require confirm_high_value: true, and orders above the user's budget require confirm_over_budget: true; no confirmation_id is returned until required confirmations are set.",
      inputSchema: previewOrderInputSchema.shape,
      outputSchema: previewOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await previewOrder(user, args);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  server.registerTool(
    "place_order",
    {
      description:
        "Place an order atomically using an unused, unexpired confirmation_id owned by the authenticated user that matches the current cart version. Re-checks restaurant status, city, diet, and allergens inside the database transaction.",
      inputSchema: placeOrderInputSchema.shape,
      outputSchema: placeOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await placeOrder(user, args);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  server.registerTool(
    "track_order",
    {
      description:
        "Return the current status, ETA minutes, and status history for an order owned by the authenticated user.",
      inputSchema: orderIdInputSchema.shape,
      outputSchema: trackOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await trackOrder(user, args.order_id);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  server.registerTool(
    "cancel_order",
    {
      description:
        "Cancel an order owned by the authenticated user. Only orders in PLACED or ACCEPTED status can be cancelled.",
      inputSchema: orderIdInputSchema.shape,
      outputSchema: cancelOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await cancelOrder(user, args.order_id);
        return toToolSuccess(result);
      } catch (err) {
        return toToolError(err);
      }
    }
  );

  return server;
}

export function mountMcpRoutes(app: Express, requireAuth: RequestHandler): void {
  // Stateless Streamable HTTP MCP endpoint: every request authenticates via Bearer
  // token and creates a fresh McpServer scoped strictly to req.user.
  app.post("/mcp", requireAuth, async (req: Request, res: Response) => {
    const server = createMcpServer(req.user!);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("MCP transport error:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: "Internal server error",
          },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", requireAuth, (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed in stateless MCP mode.",
      },
      id: null,
    });
  });

  app.delete("/mcp", requireAuth, (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed in stateless MCP mode.",
      },
      id: null,
    });
  });
}
