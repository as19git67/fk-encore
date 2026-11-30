import { apiFetch } from './client'

// Profil › Verbindungen: personal access tokens for AI clients over MCP
// (Haus › Anlagen, stage 6; documentation/plans/haus-anlagen.md).

export type McpScope = 'home:read' | 'home:write' | 'meters:read' | 'meters:read_entry'

export interface McpToken {
  id: number
  name: string
  scopes: McpScope[]
  createdAt: string
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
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
