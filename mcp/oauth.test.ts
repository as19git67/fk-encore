/**
 * OAuth for /mcp (Haus › Anlagen, stage 7): registration, consent, code with
 * PKCE, refresh with rotation, and that the grant is an ordinary connection
 * under Profil › Verbindungen. Every client name and address is invented.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PERMS = vi.hoisted(() => new Map<number, string[]>());
vi.mock("~encore/auth", () => ({ getAuthData: vi.fn() }));
vi.mock("../user/user.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../user/user.service")>()),
  getPermissionsForUser: async (id: number) => PERMS.get(id) ?? [],
}));

import { createHash, randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import db from "../db/database";
import { oauthClients, users } from "../db/schema";
import {
  answerConsent,
  authorizationServerMetadata,
  checkAuthorizeRequest,
  consentInfo,
  handleTokenRequest,
  OAuthError,
  protectedResourceMetadata,
  registerClient,
  sweepOAuth,
  UNCONSENTED_CLIENT_TTL_MS,
  UntrustedRedirectError,
  type RegisteredClient,
} from "./oauth.service";
import { listTokens, resolveToken, revokeToken } from "./tokens.service";

const HOME = ["module.home", "home.view", "home.manage"];
const REDIRECT = "https://client.beispiel.test/callback";
const userIds: number[] = [];
const clientIds: string[] = [];

async function user(permissions: string[]): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({ email: `oauth-${Date.now()}-${Math.random()}@beispiel.test`, name: "Tester OAuth", password_hash: "x" })
    .returning({ id: users.id });
  userIds.push(row!.id);
  PERMS.set(row!.id, permissions);
  return row!.id;
}

async function register(extra: Record<string, unknown> = {}): Promise<RegisteredClient> {
  const client = await registerClient({
    client_name: "Beispiel-Assistent",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
    ...extra,
  });
  clientIds.push(client.client_id);
  return client;
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function authorizeParams(clientId: string, challenge: string, scope?: string) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "abc",
    ...(scope ? { scope } : {}),
  };
}

/** Registration, consent and code exchange in one go. */
async function connect(userId: number, scope = "home:read home:write") {
  const client = await register();
  const { verifier, challenge } = pkce();
  const req = await checkAuthorizeRequest(authorizeParams(client.client_id, challenge, scope));
  const back = new URL(await answerConsent(userId, PERMS.get(userId)!, req, true, undefined));
  const tokens = await handleTokenRequest({
    grant_type: "authorization_code",
    code: back.searchParams.get("code")!,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    client_id: client.client_id,
  });
  return { client, tokens };
}

async function cleanup(): Promise<void> {
  if (clientIds.length) await db.delete(oauthClients).where(inArray(oauthClients.client_id, clientIds));
  clientIds.length = 0;
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  userIds.length = 0;
}

let owner = 0;
beforeEach(async () => {
  await cleanup();
  owner = await user(HOME);
});
afterAll(cleanup);

describe("discovery", () => {
  it("names the resource, the endpoints and PKCE with S256", () => {
    const resource = protectedResourceMetadata();
    const server = authorizationServerMetadata();
    expect(String(resource.resource)).toMatch(/\/mcp$/);
    expect(resource.authorization_servers).toEqual([server.issuer]);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    expect(String(server.registration_endpoint)).toMatch(/\/oauth\/register$/);
  });
});

describe("registration", () => {
  it("takes https and localhost redirects, refuses anything else", async () => {
    const ok = await register({ redirect_uris: [REDIRECT, "http://localhost:3000/cb"] });
    expect(ok.client_id).toMatch(/^f4mil_client_/);
    expect(ok.client_secret).toBeUndefined();
    for (const bad of ["http://client.beispiel.test/cb", "javascript:alert(1)", "https://x.beispiel.test/cb#frag"]) {
      await expect(registerClient({ redirect_uris: [bad] })).rejects.toBeInstanceOf(OAuthError);
    }
    await expect(registerClient({})).rejects.toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("gives a secret to a client that asks for client_secret_post and checks it", async () => {
    const client = await register({ token_endpoint_auth_method: "client_secret_post" });
    expect(client.client_secret).toMatch(/^f4mil_cs_/);
    const { verifier, challenge } = pkce();
    const req = await checkAuthorizeRequest(authorizeParams(client.client_id, challenge));
    const code = new URL(await answerConsent(owner, HOME, req, true, undefined)).searchParams.get("code")!;
    const base = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, client_id: client.client_id };
    await expect(handleTokenRequest({ ...base, client_secret: "falsch" })).rejects.toMatchObject({ error: "invalid_client" });
    const tokens = await handleTokenRequest({ ...base, client_secret: client.client_secret });
    expect(tokens.access_token).toMatch(/^f4mil_oat_/);
  });
});

describe("authorization", () => {
  it("never redirects to an address the client did not register", async () => {
    const client = await register();
    const { challenge } = pkce();
    await expect(
      checkAuthorizeRequest({ ...authorizeParams(client.client_id, challenge), redirect_uri: "https://fremd.beispiel.test/cb" }),
    ).rejects.toBeInstanceOf(UntrustedRedirectError);
    await expect(checkAuthorizeRequest(authorizeParams("f4mil_client_unbekannt", challenge))).rejects.toBeInstanceOf(
      UntrustedRedirectError,
    );
  });

  it("requires PKCE with S256", async () => {
    const client = await register();
    const { challenge } = pkce();
    await expect(
      checkAuthorizeRequest({ ...authorizeParams(client.client_id, challenge), code_challenge_method: "plain" }),
    ).rejects.toMatchObject({ error: "invalid_request" });
    await expect(
      checkAuthorizeRequest({ ...authorizeParams(client.client_id, challenge), code_challenge: undefined }),
    ).rejects.toMatchObject({ error: "invalid_request" });
  });

  it("offers every scope when none is asked and greys out what the user lacks", async () => {
    const client = await register();
    const req = await checkAuthorizeRequest(authorizeParams(client.client_id, pkce().challenge));
    const info = consentInfo(req, HOME);
    expect(info.clientName).toBe("Beispiel-Assistent");
    expect(info.redirectHost).toBe("client.beispiel.test");
    expect(info.scopes.find((s) => s.scope === "home:write")!.available).toBe(true);
    expect(info.scopes.find((s) => s.scope === "meters:read")!.available).toBe(false);
  });

  it("sends a decline back as access_denied with the state", async () => {
    const client = await register();
    const req = await checkAuthorizeRequest(authorizeParams(client.client_id, pkce().challenge));
    const back = new URL(await answerConsent(owner, HOME, req, false, undefined));
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("abc");
    expect(back.searchParams.get("code")).toBeNull();
  });
});

describe("tokens", () => {
  it("issues a connection with only the scopes the user picked and has", async () => {
    const client = await register();
    const { verifier, challenge } = pkce();
    const req = await checkAuthorizeRequest(authorizeParams(client.client_id, challenge, "home:read home:write meters:read"));
    const back = new URL(await answerConsent(owner, HOME, req, true, ["home:read", "meters:read"]));
    const tokens = await handleTokenRequest({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: client.client_id,
    });
    expect(tokens.scope).toBe("home:read");
    const caller = await resolveToken(tokens.access_token);
    expect(caller).toMatchObject({ userId: owner, clientName: "Beispiel-Assistent", scopes: ["home:read"] });
    const [listed] = await listTokens(owner);
    expect(listed).toMatchObject({ name: "Beispiel-Assistent", viaOAuth: true, expiresAt: null });
  });

  it("refuses a wrong verifier, a reused code and a wrong redirect", async () => {
    const client = await register();
    const { verifier, challenge } = pkce();
    const req = await checkAuthorizeRequest(authorizeParams(client.client_id, challenge));
    const code = new URL(await answerConsent(owner, HOME, req, true, undefined)).searchParams.get("code")!;
    const base = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id };
    await expect(handleTokenRequest({ ...base, code_verifier: pkce().verifier })).rejects.toMatchObject({ error: "invalid_grant" });
    await expect(
      handleTokenRequest({ ...base, code_verifier: verifier, redirect_uri: "https://client.beispiel.test/anders" }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
    await handleTokenRequest({ ...base, code_verifier: verifier });
    await expect(handleTokenRequest({ ...base, code_verifier: verifier })).rejects.toMatchObject({ error: "invalid_grant" });
  });

  it("rotates the refresh token and stops everything once the connection is revoked", async () => {
    const { client, tokens } = await connect(owner);
    const next = await handleTokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    expect(next.access_token).not.toBe(tokens.access_token);
    expect(await resolveToken(tokens.access_token)).toBeNull();
    expect(await resolveToken(next.access_token)).not.toBeNull();
    await expect(
      handleTokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id }),
    ).rejects.toMatchObject({ error: "invalid_grant" });

    const [grant] = await listTokens(owner);
    await revokeToken(owner, grant!.id);
    expect(await resolveToken(next.access_token)).toBeNull();
    await expect(
      handleTokenRequest({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: client.client_id }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
  });

  it("lets only the client the token was issued to refresh it", async () => {
    const { tokens } = await connect(owner);
    const other = await register();
    await expect(
      handleTokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: other.client_id }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
  });

  it("does not take an access token of the hand-made kind's prefix for a grant", async () => {
    const { tokens } = await connect(owner);
    const swapped = tokens.access_token.replace(/^f4mil_oat_/, "f4mil_pat_");
    expect(await resolveToken(swapped)).toBeNull();
  });
});

describe("housekeeping", () => {
  it("removes a client nobody allowed within a day and keeps one that was allowed", async () => {
    const idle = await register();
    const { client: used } = await connect(owner);
    const old = new Date(Date.now() - UNCONSENTED_CLIENT_TTL_MS - 60_000).toISOString();
    await db.execute(sql`UPDATE oauth_clients SET created_at = ${old} WHERE client_id IN (${idle.client_id}, ${used.client_id})`);
    await expect(checkAuthorizeRequest(authorizeParams(idle.client_id, pkce().challenge))).rejects.toBeInstanceOf(
      UntrustedRedirectError,
    );
    await sweepOAuth();
    const left = await db.select({ id: oauthClients.client_id }).from(oauthClients).where(inArray(oauthClients.client_id, [idle.client_id, used.client_id]));
    expect(left.map((r) => r.id)).toEqual([used.client_id]);
    expect((await db.select().from(oauthClients).where(eq(oauthClients.client_id, used.client_id)))[0]!.consented_at).not.toBeNull();
  });
});
