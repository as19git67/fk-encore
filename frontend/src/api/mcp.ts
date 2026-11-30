import { apiFetch } from './client'

// Profil › Verbindungen: personal access tokens for AI clients over MCP
// (Haus › Anlagen, stage 6; documentation/plans/haus-anlagen.md).

export type McpScope = 'home:read' | 'home:write' | 'meters:read' | 'meters:read_entry' | 'meters:manage'

export interface McpToken {
  id: number
  name: string
  scopes: McpScope[]
  createdAt: string
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  /** Made by a client through OAuth (a custom connector), not by hand. */
  viaOAuth: boolean
}

export interface McpCreatedToken extends McpToken {
  /** Shown once. */
  token: string
}

export interface McpScopeChoice {
  scope: McpScope
  label: string
  available: boolean
}

export interface McpConnections {
  tokens: McpToken[]
  scopes: McpScopeChoice[]
  endpointPath: string
}

export interface McpChange {
  id: number
  tokenId: number | null
  clientName: string
  tool: string
  targetKind: 'note' | 'reading' | 'part' | 'guide' | 'system'
  targetId: number
  summary: string
  createdAt: string
  undoneAt: string | null
  route: string | null
}

export function getMcpConnections() {
  return apiFetch<McpConnections>('/mcp/tokens')
}

export function createMcpToken(body: { name: string; scopes: McpScope[]; expiresInDays?: number | null }) {
  return apiFetch<McpCreatedToken>('/mcp/tokens', { method: 'POST', body: JSON.stringify(body) })
}

export function revokeMcpToken(id: number) {
  return apiFetch<{ revoked: boolean }>(`/mcp/tokens/${id}/revoke`, { method: 'POST' })
}

export function deleteMcpToken(id: number) {
  return apiFetch<{ deleted: boolean }>(`/mcp/tokens/${id}`, { method: 'DELETE' })
}

export async function listMcpChanges(limit = 30) {
  return (await apiFetch<{ changes: McpChange[] }>(`/mcp/changes?limit=${limit}`)).changes
}

export function undoMcpChange(id: number) {
  return apiFetch<{ undone: boolean }>(`/mcp/changes/${id}/undo`, { method: 'POST' })
}

/** The address a client calls: the app's own, on /mcp. */
export function mcpEndpointUrl(path: string): string {
  return `${window.location.origin}${path}`
}

// OAuth consent (stage 7): the page /verbindung-erlauben answers a client's
// authorization request with the user's session.

/** The authorization request, as the client put it into the URL. */
export type OAuthRequest = Partial<Record<
  'response_type' | 'client_id' | 'redirect_uri' | 'code_challenge' | 'code_challenge_method' | 'scope' | 'state' | 'resource',
  string
>>

export interface OAuthConsentInfo {
  clientName: string
  redirectHost: string
  scopes: McpScopeChoice[]
}

export function getOAuthConsentInfo(req: OAuthRequest) {
  return apiFetch<OAuthConsentInfo>('/oauth/consent/info', { method: 'POST', body: JSON.stringify(req) })
}

export function answerOAuthConsent(req: OAuthRequest, allow: boolean, scopes?: McpScope[]) {
  return apiFetch<{ redirectTo: string }>('/oauth/consent', {
    method: 'POST',
    body: JSON.stringify({ ...req, allow, ...(scopes ? { scopes } : {}) }),
  })
}
