/**
 * Profil › Verbindungen (Haus › Anlagen, stage 6): the user's personal
 * access tokens for /mcp and what was written through them, with undo.
 * Only with a full session: a token in a URL (`?token=`) cannot make or
 * see tokens.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { createToken, deleteToken, listTokens, revokeToken, type CreatedToken, type TokenDto } from "./tokens.service";
import { listChanges, undoChange, type ChangeDto } from "./changes.service";
import { MCP_SCOPES, scopeUsable, type McpScope } from "./scopes";

function caller(): { userId: number; permissions: string[] } {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  if (auth.scope === "media") throw APIError.permissionDenied("not available to a URL-borne token");
  return { userId: parseInt(auth.userID, 10), permissions: auth.permissions };
}

export interface ScopeChoice {
  scope: McpScope;
  label: string;
  /** The user has the permissions the scope needs. */
  available: boolean;
}

interface ConnectionsResponse {
  tokens: TokenDto[];
  scopes: ScopeChoice[];
  /** The path clients call, relative to the app's address. */
  endpointPath: string;
}

export const listMcpConnections = api(
  { expose: true, method: "GET", path: "/mcp/tokens", auth: true },
  async (): Promise<ConnectionsResponse> => {
    const { userId, permissions } = caller();
    return {
      tokens: await listTokens(userId),
      scopes: MCP_SCOPES.map((s) => ({ scope: s.scope, label: s.label, available: scopeUsable(s.scope, permissions) })),
      endpointPath: "/mcp",
    };
  },
);

interface CreateTokenRequest {
  name: string;
  scopes: string[];
  expiresInDays?: number | null;
}

export const createMcpToken = api(
  { expose: true, method: "POST", path: "/mcp/tokens", auth: true },
  async (req: CreateTokenRequest): Promise<CreatedToken> => {
    const { userId } = caller();
    return await createToken(userId, req);
  },
);

export const revokeMcpToken = api(
  { expose: true, method: "POST", path: "/mcp/tokens/:id/revoke", auth: true },
  async ({ id }: { id: number }): Promise<{ revoked: boolean }> => {
    await revokeToken(caller().userId, id);
    return { revoked: true };
  },
);

export const deleteMcpToken = api(
  { expose: true, method: "DELETE", path: "/mcp/tokens/:id", auth: true },
  async ({ id }: { id: number }): Promise<{ deleted: boolean }> => {
    await deleteToken(caller().userId, id);
    return { deleted: true };
  },
);

export const listMcpChanges = api(
  { expose: true, method: "GET", path: "/mcp/changes", auth: true },
  async ({ limit }: { limit?: Query<number> }): Promise<{ changes: ChangeDto[] }> => {
    return { changes: await listChanges(caller().userId, limit ?? 50) };
  },
);

export const undoMcpChange = api(
  { expose: true, method: "POST", path: "/mcp/changes/:id/undo", auth: true },
  async ({ id }: { id: number }): Promise<{ undone: boolean }> => {
    const { userId, permissions } = caller();
    await undoChange(userId, permissions, id);
    return { undone: true };
  },
);
