/**
 * The OAuth endpoints for /mcp (Haus › Anlagen, stage 7). The rules are in
 * oauth.service.ts; this file speaks HTTP: discovery, registration, the
 * authorization redirect to the app's consent page, the consent itself
 * (with the user's session) and the token endpoint.
 */

import { api, APIError } from "encore.dev/api";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getAuthData } from "~encore/auth";
import log from "encore.dev/log";
import { dailyAtUtc, schedule } from "../lib/local-cron";
import { checkRateLimit } from "../user/rateLimiter";
import {
  answerConsent,
  authorizationServerMetadata,
  checkAuthorizeRequest,
  consentInfo,
  handleTokenRequest,
  OAuthError,
  protectedResourceMetadata,
  redirectWith,
  registerClient,
  sweepOAuth,
  UntrustedRedirectError,
  type AuthorizeParams,
  type ConsentInfo,
  type TokenRequest,
} from "./oauth.service";

const MAX_BODY = 32 * 1024;
const REGISTRATIONS_PER_HOUR = 20;
const TOKEN_REQUESTS_PER_MINUTE = 60;

/** Metadata, registration and token are called by programs, also from a browser (CORS without cookies). */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
};

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...CORS,
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function preflight(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== "OPTIONS") return false;
  res.writeHead(204, CORS);
  res.end();
  return true;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new OAuthError("invalid_request", "body too large", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** The caller's address, only behind a proxy that is trusted to set it (as user/rateLimiter.ts). */
function clientIp(req: IncomingMessage): string {
  if (process.env.TRUST_PROXY_HEADERS !== "true") return "all";
  const forwarded = req.headers["x-forwarded-for"];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return value?.split(",")[0]?.trim() || "all";
}

function limited(key: string, max: number, windowMs: number): OAuthError | null {
  try {
    checkRateLimit(key, { maxAttempts: max, windowMs, message: "rate limit exceeded" });
    return null;
  } catch {
    return new OAuthError("slow_down", "rate limit exceeded; try again later", 429);
  }
}

function fail(res: ServerResponse, err: unknown, what: string): void {
  if (err instanceof OAuthError) {
    send(res, err.status, err.body(), err.status === 429 ? { "Retry-After": "60" } : {});
    return;
  }
  log.error(err, `oauth ${what} failed`);
  send(res, 500, { error: "server_error", error_description: "internal error" });
}

// ── Discovery ─────────────────────────────────────────────────────────────

function metadataHandler(body: () => Record<string, unknown>) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (preflight(req, res)) return;
    send(res, 200, body(), { "Cache-Control": "public, max-age=3600" });
  };
}

export const protectedResource = api.raw(
  { expose: true, method: "*", path: "/.well-known/oauth-protected-resource", auth: false },
  metadataHandler(protectedResourceMetadata),
);

/** RFC 9728 §3.1: the resource's path appended to the well-known name. */
export const protectedResourceMcp = api.raw(
  { expose: true, method: "*", path: "/.well-known/oauth-protected-resource/mcp", auth: false },
  metadataHandler(protectedResourceMetadata),
);

export const authorizationServer = api.raw(
  { expose: true, method: "*", path: "/.well-known/oauth-authorization-server", auth: false },
  metadataHandler(authorizationServerMetadata),
);

// ── Registration ──────────────────────────────────────────────────────────

export const oauthRegister = api.raw(
  { expose: true, method: "*", path: "/oauth/register", auth: false },
  async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (preflight(req, res)) return;
    try {
      if (req.method !== "POST") throw new OAuthError("invalid_request", "use POST", 405);
      const slow = limited(`oauth-register:${clientIp(req)}`, REGISTRATIONS_PER_HOUR, 60 * 60_000);
      if (slow) throw slow;
      let body: unknown;
      try {
        body = JSON.parse(await readBody(req));
      } catch (err) {
        if (err instanceof OAuthError) throw err;
        throw new OAuthError("invalid_client_metadata", "body must be JSON");
      }
      send(res, 201, await registerClient(body));
    } catch (err) {
      fail(res, err, "registration");
    }
  },
);

// ── Authorization ─────────────────────────────────────────────────────────

const AUTHORIZE_KEYS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "state",
  "resource",
] as const;

function authorizeParams(search: URLSearchParams): AuthorizeParams {
  const out: Record<string, string> = {};
  for (const k of AUTHORIZE_KEYS) {
    const v = search.get(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

function plainError(res: ServerResponse, message: string): void {
  res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(`Diese Anmeldung lässt sich nicht fortsetzen: ${message}`);
}

/**
 * The browser arrives here from the client. A request that checks out is sent
 * on to the consent page of the app (which signs in first if needed); one
 * with an unknown client or redirect address ends here, never redirected.
 */
export const oauthAuthorize = api.raw(
  { expose: true, method: "GET", path: "/oauth/authorize", auth: false },
  async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const search = new URL(req.url ?? "/", "http://x").searchParams;
    const params = authorizeParams(search);
    try {
      await checkAuthorizeRequest(params);
    } catch (err) {
      if (err instanceof UntrustedRedirectError) {
        plainError(res, err.message);
        return;
      }
      if (err instanceof OAuthError && params.redirect_uri) {
        res.writeHead(302, {
          Location: redirectWith(params.redirect_uri, { error: err.error, error_description: err.description, state: params.state }),
        });
        res.end();
        return;
      }
      log.error(err, "oauth authorize failed");
      plainError(res, "interner Fehler");
      return;
    }
    const next = new URLSearchParams(params as Record<string, string>);
    res.writeHead(302, { Location: `/app/verbindung-erlauben?${next.toString()}`, "Cache-Control": "no-store" });
    res.end();
  },
);

function sessionCaller(): { userId: number; permissions: string[] } {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  if (auth.scope === "media") throw APIError.permissionDenied("not available to a URL-borne token");
  return { userId: parseInt(auth.userID, 10), permissions: auth.permissions };
}

interface ConsentRequest {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  scope?: string;
  state?: string;
  resource?: string;
}

async function checked(p: ConsentRequest) {
  try {
    return await checkAuthorizeRequest(p);
  } catch (err) {
    if (err instanceof UntrustedRedirectError || err instanceof OAuthError) throw APIError.invalidArgument(err.message);
    throw err;
  }
}

/** What the consent page shows: who asks, where it goes back to, and for what. */
export const oauthConsentInfo = api(
  { expose: true, method: "POST", path: "/oauth/consent/info", auth: true },
  async (p: ConsentRequest): Promise<ConsentInfo> => {
    const { permissions } = sessionCaller();
    return consentInfo(await checked(p), permissions);
  },
);

interface ConsentAnswer extends ConsentRequest {
  allow: boolean;
  /** The scopes the user left ticked; omitted: all requested. */
  scopes?: string[];
}

/** Allow or decline; the page then sends the browser to `redirectTo`. */
export const oauthConsent = api(
  { expose: true, method: "POST", path: "/oauth/consent", auth: true },
  async (p: ConsentAnswer): Promise<{ redirectTo: string }> => {
    const { userId, permissions } = sessionCaller();
    const req = await checked(p);
    try {
      return { redirectTo: await answerConsent(userId, permissions, req, p.allow, p.scopes) };
    } catch (err) {
      if (err instanceof OAuthError) throw APIError.invalidArgument(err.message);
      throw err;
    }
  },
);

// ── Token ─────────────────────────────────────────────────────────────────

function basicAuth(req: IncomingMessage): TokenRequest["basic"] {
  const header = req.headers["authorization"];
  const value = Array.isArray(header) ? header[0] : header;
  const m = value?.match(/^Basic\s+(\S+)$/i);
  if (!m) return null;
  const decoded = Buffer.from(m[1]!, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 0) return null;
  // RFC 6749 §2.3.1: both parts are form-encoded.
  const dec = (s: string) => decodeURIComponent(s.replace(/\+/g, " "));
  try {
    return { id: dec(decoded.slice(0, colon)), secret: dec(decoded.slice(colon + 1)) };
  } catch {
    return null;
  }
}

function tokenFields(raw: string, contentType: string | undefined): Record<string, string> {
  if (contentType?.includes("application/json")) {
    const body = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(body).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

export const oauthToken = api.raw(
  { expose: true, method: "*", path: "/oauth/token", auth: false },
  async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (preflight(req, res)) return;
    try {
      if (req.method !== "POST") throw new OAuthError("invalid_request", "use POST", 405);
      const slow = limited(`oauth-token:${clientIp(req)}`, TOKEN_REQUESTS_PER_MINUTE, 60_000);
      if (slow) throw slow;
      let fields: Record<string, string>;
      try {
        fields = tokenFields(await readBody(req), req.headers["content-type"]);
      } catch (err) {
        if (err instanceof OAuthError) throw err;
        throw new OAuthError("invalid_request", "body must be form-encoded or JSON");
      }
      send(res, 200, await handleTokenRequest({ ...fields, basic: basicAuth(req) }));
    } catch (err) {
      const headers: Record<string, string> =
        err instanceof OAuthError && err.status === 401 ? { "WWW-Authenticate": 'Basic realm="oauth"' } : {};
      if (err instanceof OAuthError) send(res, err.status, err.body(), headers);
      else fail(res, err, "token");
    }
  },
);

schedule({
  name: "mcp-oauth-sweep",
  description: "Remove OAuth clients nobody allowed within a day, and expired authorization codes",
  service: "mcp",
  scheduleLabel: "daily 03:10 UTC",
  nextFire: dailyAtUtc(3, 10),
  run: async () => {
    const result = await sweepOAuth();
    if (result.clients || result.codes) log.info("mcp oauth sweep", result);
  },
});
