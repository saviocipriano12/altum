import { tools } from "@/lib/mcp/contracts";
import { CommandError } from "@/lib/server/command-center/security";

/** The producer contract is mandatory; persisted metadata may only add scopes. */
export function assertMcpDraftScopes(granted: readonly string[], draft: Record<string, unknown>) {
  const type = typeof draft.type === "string" ? draft.type : "";
  const direct = Object.prototype.hasOwnProperty.call(tools, type) ? type : `draft_${type}`;
  const definition = tools[direct as keyof typeof tools];
  if (!definition || definition.risk !== "DRAFT") throw new CommandError("FORBIDDEN", 403);
  const stored = draft.requiredScopes;
  if (stored !== undefined && (!Array.isArray(stored) || stored.some(scope => typeof scope !== "string"))) {
    throw new CommandError("FORBIDDEN", 403);
  }
  const required = [...definition.requiredScopes, ...(Array.isArray(stored) ? stored : [])];
  if (required.some(scope => !granted.includes(scope))) throw new CommandError("FORBIDDEN", 403);
}
