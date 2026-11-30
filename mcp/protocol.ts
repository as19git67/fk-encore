/**
 * The Model Context Protocol over one HTTP POST (Streamable HTTP, stateless;
 * Haus › Anlagen, stage 6). No session, no server-sent stream: every request
 * carries its bearer token and gets one JSON answer. Implemented by hand —
 * the server side needs four methods, and a dependency for them would bring
 * more surface than it saves.
 */

import { APIError } from "encore.dev/api";
import log from "encore.dev/log";
import { checkRateLimit } from "../user/rateLimiter";
import { McpToolError } from "./resolve";
import { MCP_TOOLS, mayUse, type McpTool } from "./tools";
import type { McpCaller } from "./tokens.service";

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const SERVER_INFO = { name: "f4mil-haus", title: "F4mil Haus", version: "1.0.0" };
/** Writes per token and minute. */
export const WRITES_PER_MINUTE = 30;

const INSTRUCTIONS =
  "The handbook of the user's house: technical systems, their guides, items in place, spare parts, notes and meters. " +
  "Refer to systems, meters and parts by the name the user says; when a name fits several, the tool lists them — ask the user, never pick one. " +
  "Read a tool's sentence back to the user. Every write can be undone by the user in the app.";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string } };

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

function error(id: JsonRpcRequest["id"], code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function ok(id: JsonRpcRequest["id"], result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function describe(tool: McpTool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      title: tool.title,
      readOnlyHint: !tool.writes,
      destructiveHint: false,
      idempotentHint: !tool.writes,
      openWorldHint: false,
    },
  };
}

function toolError(message: string) {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** An error of the module the client can act on, as plain text. */
function moduleMessage(err: unknown): string | null {
  if (err instanceof McpToolError) return err.message;
  if (err instanceof APIError) {
    switch (err.code) {
      case "invalid_argument":
      case "failed_precondition":
      case "already_exists":
      case "not_found":
      case "permission_denied":
      case "out_of_range":
        return `${err.message}. Nothing was written.`;
      case "resource_exhausted":
        return err.message;
      default:
        return null;
    }
  }
  return null;
}

async function callTool(caller: McpCaller, params: Record<string, unknown>) {
  const name = params.name;
  const tool = MCP_TOOLS.find((t) => t.name === name);
  if (!tool) return null;
  if (!mayUse(caller, tool)) {
    return toolError(
      `This connection may not use ${tool.name}: it needs the scope ${tool.scope} and the matching permission in the app.`,
    );
  }
  const args = params.arguments ?? {};
  if (typeof args !== "object" || Array.isArray(args)) return toolError("arguments must be an object.");
  try {
    if (tool.writes) {
      checkRateLimit(`mcp-write:${caller.tokenId}`, {
        maxAttempts: WRITES_PER_MINUTE,
        windowMs: 60_000,
        message: `At most ${WRITES_PER_MINUTE} writes a minute. Nothing was written; try again shortly.`,
      });
    }
    const result = await tool.run(caller, args as Record<string, unknown>);
    return {
      content: [{ type: "text", text: `${result.text}\n\n${JSON.stringify(result.data)}` }],
      structuredContent: { message: result.text, data: result.data },
      isError: false,
    };
  } catch (err) {
    const message = moduleMessage(err);
    if (message) return toolError(message);
    log.error(err as Error, "mcp tool failed", { tool: tool.name });
    return toolError("The app could not do this. Nothing was written.");
  }
}

/** One JSON-RPC message; null for a notification, which gets no answer. */
export async function handleMessage(caller: McpCaller, msg: unknown): Promise<JsonRpcResponse | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return error(null, INVALID_REQUEST, "invalid request");
  const req = msg as JsonRpcRequest;
  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") return error(req.id, INVALID_REQUEST, "invalid request");
  const isNotification = req.id === undefined;
  if (isNotification) return null;
  const params = req.params && typeof req.params === "object" ? req.params : {};

  try {
    switch (req.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const version = PROTOCOL_VERSIONS.includes(asked as never) ? asked : PROTOCOL_VERSIONS[0];
        return ok(req.id, {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return ok(req.id, {});
      case "tools/list":
        return ok(req.id, { tools: MCP_TOOLS.filter((t) => mayUse(caller, t)).map(describe) });
      case "tools/call": {
        const result = await callTool(caller, params);
        if (!result) return error(req.id, INVALID_PARAMS, `unknown tool: ${String(params.name)}`);
        return ok(req.id, result);
      }
      case "resources/list":
        return ok(req.id, { resources: [] });
      case "prompts/list":
        return ok(req.id, { prompts: [] });
      default:
        return error(req.id, METHOD_NOT_FOUND, `method not found: ${req.method}`);
    }
  } catch (err) {
    log.error(err as Error, "mcp request failed", { method: req.method });
    return error(req.id, INTERNAL_ERROR, "internal error");
  }
}

/** A body: one message or a batch. Undefined = nothing to answer (202). */
export async function handleBody(caller: McpCaller, body: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | undefined> {
  if (Array.isArray(body)) {
    if (body.length === 0) return error(null, INVALID_REQUEST, "empty batch");
    const out: JsonRpcResponse[] = [];
    for (const m of body.slice(0, 20)) {
      const r = await handleMessage(caller, m);
      if (r) out.push(r);
    }
    return out.length ? out : undefined;
  }
  return (await handleMessage(caller, body)) ?? undefined;
}

export const PARSE_ERROR_RESPONSE = error(null, PARSE_ERROR, "parse error");
