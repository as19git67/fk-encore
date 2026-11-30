/**
 * Personal access tokens for /mcp (Haus › Anlagen, stage 6). A token is made
 * on Profil › Verbindungen, shown once, and only its SHA-256 is stored, as
 * for the meters' ingest keys. It is good for /mcp and nothing else: the
 * app's own endpoints never accept it (user/auth-handler.ts knows nothing of
 * it).
 */

import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { APIError } from "encore.dev/api";
import db from "../db/database";
import { dbAll, dbFirst } from "../db/adapter";
import { personalAccessTokens } from "../db/schema";
import { getPermissionsForUser } from "../user/user.service";
import { isScope, scopeUsable, type McpScope } from "./scopes";

/** Recognisable in a leaked log or a secret scanner. */
export const TOKEN_PREFIX = "f4mil_pat_";
/** Access and refresh tokens of a grant made through OAuth (stage 7, oauth.service.ts). */
export const ACCESS_PREFIX = "f4mil_oat_";
export const REFRESH_PREFIX = "f4mil_ort_";
export const MAX_TOKENS_PER_USER = 20;
/** Longest lifetime one can pick; "no expiry" stays possible. */
export const MAX_TOKEN_DAYS = 3650;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface TokenDto {
  id: number;
  name: string;
  scopes: McpScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** Made by a client through OAuth, not by hand. */
  viaOAuth: boolean;
}

export interface CreatedToken extends TokenDto {
  /** Shown once. */
  token: string;
}

type TokenRow = typeof personalAccessTokens.$inferSelect;

function toDto(r: TokenRow): TokenDto {
  return {
    id: r.id,
    name: r.name,
    scopes: r.scopes ?? [],
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
    viaOAuth: r.oauth_client_id !== null,
  };
}

export interface CreateTokenInput {
  name: string;
  scopes: string[];
  /** Days until it stops working; omitted or null: no expiry. */
  expiresInDays?: number | null;
}

export async function createToken(userId: number, input: CreateTokenInput): Promise<CreatedToken> {
  const name = (input.name ?? "").trim();
  if (!name) throw APIError.invalidArgument("name must not be empty");
  if (name.length > 100) throw APIError.invalidArgument("name is too long");
  const scopes = [...new Set(input.scopes ?? [])];
  if (scopes.length === 0) throw APIError.invalidArgument("choose at least one scope");
  const unknown = scopes.filter((s) => !isScope(s));
  if (unknown.length) throw APIError.invalidArgument(`unknown scope: ${unknown.join(", ")}`);
  const permissions = await getPermissionsForUser(userId);
  const unusable = (scopes as McpScope[]).filter((s) => !scopeUsable(s, permissions));
  if (unusable.length) {
    throw APIError.permissionDenied(`you lack the permissions for: ${unusable.join(", ")}`);
  }
  let expiresAt: string | null = null;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    const days = input.expiresInDays;
    if (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_DAYS) {
      throw APIError.invalidArgument(`expiresInDays must be a whole number from 1 to ${MAX_TOKEN_DAYS}`);
    }
    expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  }
  const active = await dbAll<{ id: number }>(
    db
      .select({ id: personalAccessTokens.id })
      .from(personalAccessTokens)
      .where(eq(personalAccessTokens.user_id, userId)),
  );
  if (active.length >= MAX_TOKENS_PER_USER) {
    throw APIError.resourceExhausted(`at most ${MAX_TOKENS_PER_USER} tokens; delete an old one first`);
  }

  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(personalAccessTokens)
    .values({
      user_id: userId,
      name,
      token_hash: hashToken(token),
      scopes: scopes as McpScope[],
      expires_at: expiresAt,
    })
    .returning();
  return { ...toDto(row!), token };
}

export async function listTokens(userId: number): Promise<TokenDto[]> {
  const rows = await dbAll<TokenRow>(
    db
      .select()
      .from(personalAccessTokens)
      .where(eq(personalAccessTokens.user_id, userId))
      .orderBy(desc(personalAccessTokens.created_at), desc(personalAccessTokens.id)),
  );
  return rows.map(toDto);
}

async function ownToken(userId: number, tokenId: number): Promise<TokenRow> {
  const row = await dbFirst<TokenRow>(
    db
      .select()
      .from(personalAccessTokens)
      .where(and(eq(personalAccessTokens.id, tokenId), eq(personalAccessTokens.user_id, userId))),
  );
  if (!row) throw APIError.notFound("token not found");
  return row;
}

/** Stops the token at once; the row stays so its changes keep their client name. */
export async function revokeToken(userId: number, tokenId: number): Promise<void> {
  const row = await ownToken(userId, tokenId);
  if (row.revoked_at) return;
  await db
    .update(personalAccessTokens)
    .set({ revoked_at: new Date().toISOString(), refresh_hash: null })
    .where(eq(personalAccessTokens.id, row.id));
}

/** Removes a revoked or expired token from the list. */
export async function deleteToken(userId: number, tokenId: number): Promise<void> {
  const row = await ownToken(userId, tokenId);
  const expired = row.expires_at !== null && Date.parse(row.expires_at) <= Date.now();
  if (!row.revoked_at && !expired) throw APIError.failedPrecondition("revoke the token first");
  await db.delete(personalAccessTokens).where(eq(personalAccessTokens.id, row.id));
}

/** Who a token speaks for, with the user's permissions of this moment. */
export interface McpCaller {
  userId: number;
  tokenId: number;
  /** The token's name, shown as "via <name>" on what it wrote. */
  clientName: string;
  scopes: McpScope[];
  permissions: string[];
}

/** The caller behind a bearer token, or null for anything not a live token. */
export async function resolveToken(token: string): Promise<McpCaller | null> {
  if (!token.startsWith(TOKEN_PREFIX) && !token.startsWith(ACCESS_PREFIX)) return null;
  const row = await dbFirst<TokenRow>(
    db.select().from(personalAccessTokens).where(eq(personalAccessTokens.token_hash, hashToken(token))),
  );
  if (!row || row.revoked_at) return null;
  if (row.expires_at !== null && Date.parse(row.expires_at) <= Date.now()) return null;
  // An OAuth access token runs out after an hour; the client refreshes it.
  if (row.oauth_client_id !== null && (!row.access_expires_at || Date.parse(row.access_expires_at) <= Date.now())) return null;
  // A hand-made token never has the OAuth prefix and the other way round.
  if (token.startsWith(ACCESS_PREFIX) !== (row.oauth_client_id !== null)) return null;
  // At most once a minute, so a busy client does not write on every call.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) {
    await db
      .update(personalAccessTokens)
      .set({ last_used_at: new Date().toISOString() })
      .where(eq(personalAccessTokens.id, row.id));
  }
  return {
    userId: row.user_id,
    tokenId: row.id,
    clientName: row.name,
    scopes: row.scopes ?? [],
    permissions: await getPermissionsForUser(row.user_id),
  };
}
