/**
 * The MCP endpoint (Haus › Anlagen, stage 6): `POST /mcp`, Streamable HTTP
 * without sessions or a stream. Authenticated by a personal access token
 * (`Authorization: Bearer f4mil_pat_…`) or an OAuth access token
 * (`f4mil_oat_…`, stage 7, oauth.ts), not by the app's session — the
 * gateway's auth handler does not know these tokens, and this endpoint
 * accepts nothing else.
 */

import { api } from "encore.dev/api";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { checkRateLimit } from "../user/rateLimiter";
import { handleBody, PARSE_ERROR_RESPONSE } from "./protocol";
import { resolveToken, type McpCaller } from "./tokens.service";
import { resourceMetadataUrl } from "./oauth.service";

/**
 * Largest request body: a photo of at most 10 MB as base64 (attach_photo),
 * with room for the JSON around it. Text arguments have their own, smaller
 * limits (a guide section is at most 20,000 characters).
 */
const MAX_BODY = 14 * 1024 * 1024;
const REQUESTS_PER_MINUTE = 120;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  if (body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function bearer(req: IncomingMessage): string | null {
  const header = req.headers["authorization"];
  const value = Array.isArray(header) ? header[0] : header;
  const m = value?.match(/^Bearer\s+(\S+)$/);
  return m ? m[1]! : null;
}

/** The caller of a request, or the HTTP answer that refuses it. */
export async function authenticate(token: string | null): Promise<McpCaller> {
  if (!token) throw new HttpError(401, "missing bearer token");
  checkRateLimit(`mcp:${createHash("sha256").update(token).digest("hex")}`, {
    maxAttempts: REQUESTS_PER_MINUTE,
    windowMs: 60_000,
    message: "rate limit exceeded",
  });
  const caller = await resolveToken(token);
  if (!caller) throw new HttpError(401, "invalid, revoked or expired token");
  return caller;
}

export const mcpEndpoint = api.raw(
  { expose: true, method: "*", path: "/mcp", auth: false },
  async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method === "GET" || req.method === "DELETE") {
        // No server-sent stream and no sessions to end.
        send(res, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      if (req.method !== "POST") {
        send(res, 405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      const caller = await authenticate(bearer(req));
      const raw = await readBody(req);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        send(res, 400, PARSE_ERROR_RESPONSE);
        return;
      }
      const answer = await handleBody(caller, body);
      if (answer === undefined) send(res, 202);
      else send(res, 200, answer);
    } catch (err: any) {
      if (err instanceof HttpError) {
        // RFC 9728 §5.1: tells an OAuth client where to start (stage 7).
        const challenge = `Bearer realm="mcp", resource_metadata="${resourceMetadataUrl()}"`;
        send(res, err.status, { error: err.message }, err.status === 401 ? { "WWW-Authenticate": challenge } : {});
        return;
      }
      if (err?.code === "resource_exhausted") {
        send(res, 429, { error: "rate limit exceeded" }, { "Retry-After": "60" });
        return;
      }
      send(res, 500, { error: "internal error" });
    }
  },
);
