import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function source(path: string) {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("tenant settings accepts partial saves without blanking company data", async () => {
  const route = await source("app/api/tenant/[tenantId]/settings/route.ts");
  assert.match(route, /hasOwn\(rawBody, "businessProfileId"\)/);
  assert.match(route, /copyStringField\("name", 180\)/);
  assert.doesNotMatch(route, /name:\s*clean\(body\.name/);
  assert.doesNotMatch(route, /responsibleEmail:\s*clean\(body\.responsibleEmail/);
});

test("client user updates stay tenant-scoped and keep at least one admin", async () => {
  const route = await source("app/api/tenant/[tenantId]/users/[userId]/route.ts");
  assert.match(route, /Nao e permitido alterar o proprio acesso critico/);
  assert.match(route, /A conta precisa manter ao menos um admin ativo/);
  assert.match(route, /assertTenantLimitAvailable/);
  assert.match(route, /defaultCapabilitiesForRole/);
  assert.doesNotMatch(route, /collection\("users"\)\.doc\(userId\)\.set\(patch/);
  assert.doesNotMatch(route, /collection\("client_portal_users"\)\.doc\(userId\)\.set\(patch/);
});

test("client invitations do not reset existing accounts and report email delivery", async () => {
  const route = await source("app/api/tenant/[tenantId]/users/route.ts");
  assert.match(route, /createdAuthUser/);
  assert.match(route, /usuario_existente_sem_reset/);
  assert.match(route, /sendPasswordResetEmail/);
  assert.match(route, /emailDelivery/);
});

test("inbound routing honors configured teams and writes nested inbox rules", async () => {
  const routing = await source("lib/server/tenant-routing.ts");
  const chatDistribution = await source("app/api/tenant/[tenantId]/chats/distribute/route.ts");
  const leadDistribution = await source("app/api/tenant/[tenantId]/leads/distribute/route.ts");
  assert.match(routing, /defaultTeam/);
  const policy = await source("lib/inbox-routing-policy.ts");
  assert.match(routing, /filterEligibleOperators/);
  assert.match(policy, /teamMatched/);
  assert.match(routing, /businessHoursOnly/);
  assert.match(routing, /rules:\s*\{\s*inbox:/s);
  assert.doesNotMatch(routing, /"rules\.inbox\.lastAssignedUserId"/);
  assert.doesNotMatch(chatDistribution, /"rules\.inbox\.lastAssignedUserId"/);
  assert.doesNotMatch(leadDistribution, /"rules\.inbox\.lastAssignedUserId"/);
});

test("client MCP settings expose supervised and autonomous policies with an audit history", async () => {
  const page = await source("app/cliente/painel/configuracoes/mcp/page.tsx");
  const connections = await source("app/cliente/painel/configuracoes/mcp/connection-workspace.tsx");
  const apps = await source("app/cliente/painel/configuracoes/mcp/connection-model.ts");
  const statusRoute = await source("app/api/tenant/[tenantId]/mcp/status/route.ts");
  const revokeRoute = await source("app/api/tenant/[tenantId]/mcp/connections/[connectionId]/route.ts");
  const draftsRoute = await source("app/api/tenant/[tenantId]/mcp/drafts/route.ts");
  const draftReviewRoute = await source("app/api/tenant/[tenantId]/mcp/drafts/[draftId]/route.ts");
  const draftApplyRoute = await source("app/api/tenant/[tenantId]/mcp/drafts/[draftId]/apply/route.ts");
  const settingsDraft = await source("lib/server/mcp/settings-draft.ts");
  const settingsPage = await source("app/cliente/painel/configuracoes/page.tsx");
  const sidebar = await source("app/cliente/painel/components/cliente-sidebar.tsx");

  assert.match(connections, /encodeURIComponent\(tenantId\) \+ "\/mcp"/);
  assert.match(connections, /endpoint \+ "\/status"/);
  assert.match(connections, /approval_required/);
  assert.match(connections, /autonomous/);
  assert.match(statusRoute, /autonomous/);
  assert.match(apps, /name: "ChatGPT"/);
  assert.match(connections, /Detalhes técnicos/);
  assert.match(connections, /Autorizações da empresa/);
  assert.match(page, /Aprovações e histórico de ações/);
  assert.match(page, /applyDraft/);
  assert.match(statusRoute, /assertTenantCapability\(membership, "manage_settings"\)/);
  assert.match(statusRoute, /MCP_CONTEXT_SECRET/);
  assert.match(statusRoute, /ready_for_oauth_clients/);
  assert.match(statusRoute, /MCP_REMOTE_PATH/);
  assert.match(statusRoute, /listMcpConnections/);
  assert.match(revokeRoute, /revokeMcpConnection/);
  assert.match(revokeRoute, /assertTenantCapability\(membership, "manage_settings"\)/);
  assert.match(draftsRoute, /mcp_action_drafts/);
  assert.match(draftReviewRoute, /approved_pending_apply/);
  assert.match(draftApplyRoute, /tenant_settings/);
  assert.match(draftApplyRoute, /assertTenantCapability\(membership, "manage_ai"\)/);
  assert.match(draftApplyRoute, /await applyApprovedSettingsDraft/);
  assert.match(settingsDraft, /mcp_action_draft_applied/);
  assert.match(draftApplyRoute, /mcp_autonomous_action_approved/);
  assert.doesNotMatch(statusRoute, /contextSecret:\s*process\.env\.MCP_CONTEXT_SECRET/);
  assert.match(settingsPage, /\/cliente\/painel\/configuracoes\/mcp/);
  assert.match(sidebar, /href=\{clientSettingsHref\(tenant\?\.tenantId\)\}/);
});
