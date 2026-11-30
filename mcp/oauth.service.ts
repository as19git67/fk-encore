/**
 * OAuth 2.1 for /mcp (Haus › Anlagen, stage 7; documentation/plans/haus-anlagen.md).
 *
 * What a hosted AI client expects for a custom connector: discovery of the
 * protected resource (RFC 9728) and of the authorization server (RFC 8414),
 * dynamic client registration (RFC 7591), the authorization code flow with
 * PKCE (S256 only), and refresh tokens. The consent is a page of the app;
 * the grant it makes is a row of `personal_access_tokens` like a hand-made
 * token, so Profil › Verbindungen lists it, revokes it, and "via <name>"
 * names it on what it writes.
 *
 * Anybody can register a client, so registration only stores a name and
 * redirect addresses; nothing is reachable without a user's consent, a
 * client nobody consented to is removed after a day, and registration is
 * rate-limited.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import db from "../db/database";
import { dbAll, dbFirst } from "../db/adapter";
import { oauthClients, oauthCodes, personalAccessTokens, type OAuthClientAuthMethod } from "../db/schema";
import { appUrl } from "../user/mail";
import { MCP_SCOPES, isScope, scopeUsable, type McpScope } from "./scopes";
import { ACCESS_PREFIX, hashToken, MAX_TOKENS_PER_USER, REFRESH_PREFIX } from "./tokens.service";

const CLIENT_PREFIX = "f4mil_client_";
const SECRET_PREFIX = "f4mil_cs_";

/** An access token is good for an hour; the client refreshes it. */
export const ACCESS_TTL_MS = 60 * 60_000;
export const CODE_TTL_MS = 10 * 60_000;
/** A client nobody allowed is removed after this. */
export const UNCONSENTED_CLIENT_TTL_MS = 24 * 60 * 60_000;
/** Registered and not yet allowed, all callers together. */
export const MAX_PENDING_CLIENTS = 200;
const MAX_REDIRECT_URIS = 10;
const MAX_CLIENT_NAME = 100;
const AUTH_METHODS: readonly OAuthClientAuthMethod[] = ["none", "client_secret_post", "client_secret_basic"];

/** An error in the shape of RFC 6749 §5.2. */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
  body(): { error: string; error_description: string } {
    return { error: this.error, error_description: this.description };
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ── Discovery ─────────────────────────────────────────────────────────────

/** The public address of the app without a trailing slash (APP_URL). */
export function publicBase(): string {
  return appUrl().replace(/\/+$/, "");
}

export function resourceUrl(): string {
  return `${publicBase()}/mcp`;
}

export function resourceMetadataUrl(): string {
  return `${publicBase()}/.well-known/oauth-protected-resource`;
}

/** RFC 9728. */
export function protectedResourceMetadata(): Record<string, unknown> {
  return {
    resource: resourceUrl(),
    authorization_servers: [publicBase()],
    scopes_supported: MCP_SCOPES.map((s) => s.scope),
    bearer_methods_supported: ["header"],
    resource_name: "F4mil Hausbuch",
  };
}

/** RFC 8414. */
export function authorizationServerMetadata(): Record<string, unknown> {
  const base = publicBase();
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    scopes_supported: MCP_SCOPES.map((s) => s.scope),
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: AUTH_METHODS,
    code_challenge_methods_supported: ["S256"],
  };
}

// ── Registration (RFC 7591) ───────────────────────────────────────────────

/** https anywhere, http only back to the same machine (a desktop client). */
export function acceptableRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return false;
}

export interface RegisteredClient {
  client_id: string;
  client_secret?: string;
  client_id_issued_at: number;
  client_secret_expires_at?: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: OAuthClientAuthMethod;
  scope: string;
}

export async function registerClient(body: unknown): Promise<RegisteredClient> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new OAuthError("invalid_client_metadata", "body must be a JSON object");
  }
  const meta = body as Record<string, unknown>;
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    throw new OAuthError("invalid_redirect_uri", `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} addresses`);
  }
  if (!uris.every(acceptableRedirectUri)) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https, or http to localhost, without a fragment");
  }
  const grants = meta.grant_types ?? ["authorization_code", "refresh_token"];
  if (!Array.isArray(grants) || !grants.every((g) => g === "authorization_code" || g === "refresh_token")) {
    throw new OAuthError("invalid_client_metadata", "grant_types: only authorization_code and refresh_token");
  }
  const responses = meta.response_types ?? ["code"];
  if (!Array.isArray(responses) || !responses.every((r) => r === "code")) {
    throw new OAuthError("invalid_client_metadata", "response_types: only code");
  }
  // RFC 7591 §2: without a method the default is client_secret_basic.
  const method = (meta.token_endpoint_auth_method ?? "client_secret_basic") as OAuthClientAuthMethod;
  if (!AUTH_METHODS.includes(method)) {
    throw new OAuthError("invalid_client_metadata", `token_endpoint_auth_method: one of ${AUTH_METHODS.join(", ")}`);
  }
  const rawName = typeof meta.client_name === "string" ? meta.client_name.trim() : "";
  // A name only labels the connection; strip control characters.
  const name = rawName.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, MAX_CLIENT_NAME) || "MCP-Client";

  const [{ pending }] = (await dbAll<{ pending: number }>(
    db
      .select({ pending: sql<number>`count(*)::int` })
      .from(oauthClients)
      .where(isNull(oauthClients.consented_at)),
  )) as [{ pending: number }];
  if (pending >= MAX_PENDING_CLIENTS) {
    throw new OAuthError("temporarily_unavailable", "too many registrations waiting for consent; try again later", 503);
  }

  const clientId = CLIENT_PREFIX + randomBytes(16).toString("base64url");
  const secret = method === "none" ? undefined : SECRET_PREFIX + randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(oauthClients)
    .values({
      client_id: clientId,
      client_secret_hash: secret ? sha256(secret) : null,
      client_name: name,
      redirect_uris: uris as string[],
      token_endpoint_auth_method: method,
    })
    .returning();
  return {
    client_id: clientId,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(Date.parse(row!.created_at) / 1000),
    client_name: name,
    redirect_uris: uris as string[],
    grant_types: grants as string[],
    response_types: ["code"],
    token_endpoint_auth_method: method,
    scope: MCP_SCOPES.map((s) => s.scope).join(" "),
  };
}

type ClientRow = typeof oauthClients.$inferSelect;

async function clientById(clientId: string): Promise<ClientRow | null> {
  const row = await dbFirst<ClientRow>(db.select().from(oauthClients).where(eq(oauthClients.client_id, clientId)));
  if (!row) return null;
  if (!row.consented_at && Date.now() - Date.parse(row.created_at) > UNCONSENTED_CLIENT_TTL_MS) return null;
  return row;
}

// ── Authorization request ─────────────────────────────────────────────────

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  scope?: string;
  state?: string;
  resource?: string;
}

export interface CheckedRequest {
  client: ClientRow;
  redirectUri: string;
  state: string | undefined;
  codeChallenge: string;
  scopes: McpScope[];
  resource: string | null;
}

/**
 * An error that must not go back to the client: the client or its redirect
 * address is not known, so redirecting would make the app an open redirect.
 */
export class UntrustedRedirectError extends Error {}

/** The address to send the browser back to with `params`. */
export function redirectWith(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.toString();
}

function requestedScopes(scope: string | undefined): McpScope[] {
  const asked = (scope ?? "").split(/\s+/).filter(isScope);
  // No scope, or only ones this server does not know: offer all; the user picks.
  return asked.length ? [...new Set(asked)] : MCP_SCOPES.map((s) => s.scope);
}

/** The resource indicator (RFC 8707), if any, must name this server's /mcp. */
function checkResource(resource: string | undefined): string | null {
  if (!resource) return null;
  const want = resourceUrl();
  const trimmed = resource.replace(/\/+$/, "");
  if (trimmed !== want && trimmed !== publicBase()) {
    throw new OAuthError("invalid_target", `resource must be ${want}`);
  }
  return trimmed;
}

/**
 * Checks an authorization request. Throws UntrustedRedirectError when the
 * client or the redirect address cannot be trusted, OAuthError (to be sent
 * back to the redirect address) for everything else.
 */
export async function checkAuthorizeRequest(p: AuthorizeParams): Promise<CheckedRequest> {
  const client = p.client_id ? await clientById(p.client_id) : null;
  if (!client) throw new UntrustedRedirectError("unknown or expired client");
  if (!p.redirect_uri || !client.redirect_uris.includes(p.redirect_uri)) {
    throw new UntrustedRedirectError("redirect_uri is not registered for this client");
  }
  if (p.response_type !== "code") throw new OAuthError("unsupported_response_type", "only response_type=code");
  if (!p.code_challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) {
    throw new OAuthError("invalid_request", "code_challenge (PKCE) is required");
  }
  if (p.code_challenge_method !== "S256") throw new OAuthError("invalid_request", "code_challenge_method must be S256");
  return {
    client,
    redirectUri: p.redirect_uri,
    state: p.state,
    codeChallenge: p.code_challenge,
    scopes: requestedScopes(p.scope),
    resource: checkResource(p.resource),
  };
}

export interface ConsentScope {
  scope: McpScope;
  label: string;
  /** The user has the permissions the scope needs. */
  available: boolean;
}

export interface ConsentInfo {
  clientName: string;
  /** Where the browser goes back to, as the user should see it. */
  redirectHost: string;
  scopes: ConsentScope[];
}

export function consentInfo(req: CheckedRequest, permissions: readonly string[]): ConsentInfo {
  return {
    clientName: req.client.client_name,
    redirectHost: new URL(req.redirectUri).host,
    scopes: req.scopes.map((scope) => ({
      scope,
      label: MCP_SCOPES.find((s) => s.scope === scope)!.label,
      available: scopeUsable(scope, permissions),
    })),
  };
}

/**
 * The user answered the consent page. Returns the address to send the
 * browser to: with a code when allowed, with `access_denied` otherwise.
 */
export async function answerConsent(
  userId: number,
  permissions: readonly string[],
  req: CheckedRequest,
  allow: boolean,
  chosen: readonly string[] | undefined,
): Promise<string> {
  if (!allow) {
    return redirectWith(req.redirectUri, { error: "access_denied", error_description: "the user declined", state: req.state });
  }
  const picked = chosen === undefined ? req.scopes : req.scopes.filter((s) => chosen.includes(s));
  const scopes = picked.filter((s) => scopeUsable(s, permissions));
  if (!scopes.length) throw new OAuthError("invalid_scope", "none of the chosen permissions is available to this user");

  const code = randomBytes(32).toString("base64url");
  await db.insert(oauthCodes).values({
    code_hash: sha256(code),
    client_id: req.client.id,
    user_id: userId,
    redirect_uri: req.redirectUri,
    code_challenge: req.codeChallenge,
    scopes,
    resource: req.resource,
    expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
  });
  if (!req.client.consented_at) {
    await db.update(oauthClients).set({ consented_at: new Date().toISOString() }).where(eq(oauthClients.id, req.client.id));
  }
  return redirectWith(req.redirectUri, { code, state: req.state, iss: publicBase() });
}

// ── Token endpoint ────────────────────────────────────────────────────────

export interface TokenRequest {
  grant_type?: string;
  code?: string;
  redirect_uri?: string;
  code_verifier?: string;
  refresh_token?: string;
  client_id?: string;
  client_secret?: string;
  /** From an `Authorization: Basic` header. */
  basic?: { id: string; secret: string } | null;
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function authenticateClient(req: TokenRequest): Promise<ClientRow> {
  const id = req.basic?.id ?? req.client_id;
  const client = id ? await clientById(id) : null;
  if (!client) throw new OAuthError("invalid_client", "unknown client", 401);
  if (client.token_endpoint_auth_method === "none") {
    if (req.basic || req.client_secret) throw new OAuthError("invalid_client", "this client has no secret", 401);
    return client;
  }
  const secret = client.token_endpoint_auth_method === "client_secret_basic" ? req.basic?.secret : req.client_secret;
  if (!secret || !client.client_secret_hash || !sameHash(sha256(secret), client.client_secret_hash)) {
    throw new OAuthError("invalid_client", "client authentication failed", 401);
  }
  return client;
}

function pkceMatches(verifier: string | undefined, challenge: string): boolean {
  if (!verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return sameHash(createHash("sha256").update(verifier).digest("base64url"), challenge);
}

function newPair(): { access: string; refresh: string; accessExpiresAt: string } {
  return {
    access: ACCESS_PREFIX + randomBytes(32).toString("base64url"),
    refresh: REFRESH_PREFIX + randomBytes(32).toString("base64url"),
    accessExpiresAt: new Date(Date.now() + ACCESS_TTL_MS).toISOString(),
  };
}

function tokenResponse(pair: ReturnType<typeof newPair>, scopes: McpScope[]): TokenResponse {
  return {
    access_token: pair.access,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: pair.refresh,
    scope: scopes.join(" "),
  };
}

async function exchangeCode(client: ClientRow, req: TokenRequest): Promise<TokenResponse> {
  if (!req.code) throw new OAuthError("invalid_request", "code is required");
  const row = await dbFirst<typeof oauthCodes.$inferSelect>(
    db.select().from(oauthCodes).where(eq(oauthCodes.code_hash, sha256(req.code))),
  );
  if (!row || row.client_id !== client.id || row.used_at || Date.parse(row.expires_at) <= Date.now()) {
    throw new OAuthError("invalid_grant", "the code is unknown, used or expired");
  }
  if (req.redirect_uri !== row.redirect_uri) throw new OAuthError("invalid_grant", "redirect_uri does not match");
  if (!pkceMatches(req.code_verifier, row.code_challenge)) throw new OAuthError("invalid_grant", "code_verifier does not match");
  // Mark it used first, so a second exchange running alongside loses.
  const used = await db
    .update(oauthCodes)
    .set({ used_at: new Date().toISOString() })
    .where(and(eq(oauthCodes.code_hash, row.code_hash), isNull(oauthCodes.used_at)))
    .returning({ code_hash: oauthCodes.code_hash });
  if (!used.length) throw new OAuthError("invalid_grant", "the code is unknown, used or expired");

  const now = new Date().toISOString();
  // A client that connects again replaces its earlier connection.
  await db
    .update(personalAccessTokens)
    .set({ revoked_at: now, refresh_hash: null })
    .where(
      and(
        eq(personalAccessTokens.user_id, row.user_id),
        eq(personalAccessTokens.oauth_client_id, client.id),
        isNull(personalAccessTokens.revoked_at),
      ),
    );
  const live = await dbAll<{ id: number }>(
    db
      .select({ id: personalAccessTokens.id })
      .from(personalAccessTokens)
      .where(and(eq(personalAccessTokens.user_id, row.user_id), isNull(personalAccessTokens.revoked_at))),
  );
  if (live.length >= MAX_TOKENS_PER_USER) {
    throw new OAuthError("access_denied", `at most ${MAX_TOKENS_PER_USER} connections; revoke one under Profil › Verbindungen`);
  }
  const pair = newPair();
  await db.insert(personalAccessTokens).values({
    user_id: row.user_id,
    name: client.client_name,
    token_hash: hashToken(pair.access),
    scopes: row.scopes,
    oauth_client_id: client.id,
    refresh_hash: sha256(pair.refresh),
    access_expires_at: pair.accessExpiresAt,
  });
  return tokenResponse(pair, row.scopes);
}

async function refresh(client: ClientRow, req: TokenRequest): Promise<TokenResponse> {
  if (!req.refresh_token) throw new OAuthError("invalid_request", "refresh_token is required");
  const grant = await dbFirst<typeof personalAccessTokens.$inferSelect>(
    db.select().from(personalAccessTokens).where(eq(personalAccessTokens.refresh_hash, sha256(req.refresh_token))),
  );
  if (!grant || grant.oauth_client_id !== client.id || grant.revoked_at) {
    throw new OAuthError("invalid_grant", "the refresh token is unknown or revoked");
  }
  // Rotation: the old refresh token stops working with this answer.
  const pair = newPair();
  const updated = await db
    .update(personalAccessTokens)
    .set({ token_hash: hashToken(pair.access), refresh_hash: sha256(pair.refresh), access_expires_at: pair.accessExpiresAt })
    .where(and(eq(personalAccessTokens.id, grant.id), eq(personalAccessTokens.refresh_hash, grant.refresh_hash!)))
    .returning({ id: personalAccessTokens.id });
  if (!updated.length) throw new OAuthError("invalid_grant", "the refresh token is unknown or revoked");
  return tokenResponse(pair, grant.scopes ?? []);
}

export async function handleTokenRequest(req: TokenRequest): Promise<TokenResponse> {
  const client = await authenticateClient(req);
  if (req.grant_type === "authorization_code") return exchangeCode(client, req);
  if (req.grant_type === "refresh_token") return refresh(client, req);
  throw new OAuthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
}

// ── Housekeeping ──────────────────────────────────────────────────────────

/** Clients nobody allowed within a day, and codes past their time. */
export async function sweepOAuth(): Promise<{ clients: number; codes: number }> {
  const clientCutoff = new Date(Date.now() - UNCONSENTED_CLIENT_TTL_MS).toISOString();
  const clients = await db
    .delete(oauthClients)
    .where(and(isNull(oauthClients.consented_at), lt(oauthClients.created_at, clientCutoff)))
    .returning({ id: oauthClients.id });
  const codes = await db
    .delete(oauthCodes)
    .where(lt(oauthCodes.expires_at, new Date().toISOString()))
    .returning({ code_hash: oauthCodes.code_hash });
  return { clients: clients.length, codes: codes.length };
}
