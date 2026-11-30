/**
 * What a personal access token for /mcp may do (Haus › Anlagen, stage 6;
 * documentation/plans/haus-anlagen.md). A scope is a ceiling, not a grant:
 * a call also needs the user's own permissions, checked on every call, so a
 * role taken away after the token was made takes the tool with it.
 */

import type { McpScope } from "../db/schema";

export type { McpScope };

export interface ScopeInfo {
  scope: McpScope;
  /** As the profile page and the consent show it. */
  label: string;
  /** The user's permissions without which the scope does nothing. */
  permissions: string[];
}

export const MCP_SCOPES: readonly ScopeInfo[] = [
  { scope: "home:read", label: "Anlagen und Ersatzteile lesen", permissions: ["module.home", "home.view"] },
  { scope: "home:write", label: "Notizen, Ersatzteile, Anleitungen und Anlagen schreiben", permissions: ["module.home", "home.view", "home.manage"] },
  { scope: "meters:read", label: "Messwerte und Zählerstände lesen", permissions: ["module.meters", "meters.view"] },
  { scope: "meters:read_entry", label: "Messwerte und Zählerstände erfassen", permissions: ["module.meters", "meters.view", "meters.read_entry"] },
  { scope: "meters:manage", label: "Neue Zähler und Messpunkte anlegen", permissions: ["module.meters", "meters.view", "meters.manage"] },
];

const BY_SCOPE = new Map(MCP_SCOPES.map((s) => [s.scope, s]));

export function isScope(value: unknown): value is McpScope {
  return typeof value === "string" && BY_SCOPE.has(value as McpScope);
}

/** The scope works for a user with these permissions. */
export function scopeUsable(scope: McpScope, permissions: readonly string[]): boolean {
  const info = BY_SCOPE.get(scope);
  return !!info && info.permissions.every((p) => permissions.includes(p));
}
