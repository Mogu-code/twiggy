import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { jsonSchema, tool, type ToolSet } from "ai";
import { getServerUrl } from "./config";
import type { ConfirmationGateState } from "./confirmation-gate";

function parseMcpToolResult(result: unknown): unknown {
  const r = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: Array<{ type: string; text?: string }>;
  };

  if (r.isError) {
    const text = r.content?.[0]?.text ?? '{"code":"TOOL_ERROR","message":"Tool call failed."}';
    try {
      return { error: true, ...JSON.parse(text) };
    } catch {
      return { error: true, code: "TOOL_ERROR", message: text };
    }
  }

  if (r.structuredContent !== undefined) {
    return r.structuredContent;
  }

  const text = r.content?.[0]?.text;
  if (typeof text === "string") {
    try {
      return JSON.parse(text);
    } catch {
      return { text };
    }
  }
  return r;
}

export async function connectMcpTools(
  bearerToken: string,
  gate: ConfirmationGateState
): Promise<{ client: Client; tools: ToolSet }> {
  const transport = new StreamableHTTPClientTransport(
    new URL(`${getServerUrl()}/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    }
  );

  const client = new Client({
    name: "twiggy-genie-web",
    version: "0.1.0",
  });

  await client.connect(transport);
  const { tools: mcpTools } = await client.listTools();

  const tools: ToolSet = {};

  for (const mcpTool of mcpTools) {
    // Hard server-side guardrail: never expose place_order unless the latest
    // user message is an explicit yes to a preceding valid preview.
    if (mcpTool.name === "place_order" && !gate.exposePlaceOrder) {
      continue;
    }

    const rawSchema =
      mcpTool.inputSchema && typeof mcpTool.inputSchema === "object"
        ? (mcpTool.inputSchema as Record<string, unknown>)
        : { type: "object", properties: {} };

    tools[mcpTool.name] = tool({
      description: mcpTool.description ?? mcpTool.name,
      inputSchema: jsonSchema<Record<string, unknown>>(rawSchema),
      execute: async (inputArgs) => {
        const args: Record<string, unknown> = { ...(inputArgs ?? {}) };

        // Hard server-side guardrail: strip high-value / budget confirmation
        // flags unless the user explicitly replied yes to that warning.
        if (mcpTool.name === "preview_order") {
          args.confirm_high_value =
            gate.allowConfirmHighValue && Boolean(args.confirm_high_value);
          args.confirm_over_budget =
            gate.allowConfirmOverBudget && Boolean(args.confirm_over_budget);
        }

        // Extra guardrail: enforce placing only the active preview's id.
        if (mcpTool.name === "place_order" && gate.activePreview) {
          args.confirmation_id = gate.activePreview.confirmationId;
        }

        const result = await client.callTool({
          name: mcpTool.name,
          arguments: args,
        });
        return parseMcpToolResult(result);
      },
    });
  }

  return { client, tools };
}
