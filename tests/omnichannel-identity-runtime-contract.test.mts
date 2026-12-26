import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function source(path: string) {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("webhook Meta usa identidades transacionais para contato, lead e chat", async () => {
  const webhook = await source("app/api/webhooks/meta/route.ts");
  assert.match(webhook, /upsertContactProfile/);
  assert.match(webhook, /resolveCanonicalSocialLead/);
  assert.match(webhook, /resolveCanonicalSocialChat/);
});

test("sincronizacao historica do Messenger usa o mesmo contrato canonico", async () => {
  const sync = await source("lib/server/meta-conversation-sync.ts");
  assert.match(sync, /resolveCanonicalSocialLead/);
  assert.match(sync, /resolveCanonicalSocialChat/);
});

test("WhatsApp consulta o contato canonico antes de criar outro lead", async () => {
  const webhook = await source("app/api/webhooks/whatsapp/route.ts");
  const owner = webhook.slice(webhook.indexOf("async function resolveLeadOwner("), webhook.indexOf("async function claimWebhookEvent("));
  assert.match(owner, /findContactProfile\(\{\s*tenantId,\s*phone,\s*phoneIncludesCountryCode\s*\}\)/);
  assert.match(owner, /scopedSnap\.size > 1[\s\S]+?throw new IntakeIdentityConflict/);
  const paths = webhook.split("await resolveLeadOwner(from, tenantId");
  assert.equal(paths.length,3);
  for (const [index, path] of paths.slice(1).entries()) {
    const creation = path.indexOf("await recordInboundLead(");
    assert.ok(creation>0);
    const before = path.slice(0,creation);
    assert.ok(before.includes("await verifyInboundPhone(tenantId, from, "+(index===0?"false":"true")+", ownerFromLead.leadId);"));
    assert.match(before,/verifyInboundPhone\([^;]+;\s*let resolvedLeadId = ownerFromLead\.leadId;/);
    assert.match(before,/if \([^)]*!resolvedLeadId[^)]*!unlinked|if \([^)]*!unlinked[^)]*!resolvedLeadId/);
  }
  assert.match(webhook, /updateExistingInboundOpportunity\(opportunityScope, resolvedLeadId, \{ contactId,/);
});

test("Inbox esconde apenas aliases depois que as mensagens foram migradas", async () => {
  const [listing, identity] = await Promise.all([
    source("app/api/tenant/[tenantId]/chats/route.ts"),
    source("lib/server/social-chat-identity.ts"),
  ]);
  assert.match(listing, /mergedIntoChatId/);
  assert.match(identity, /previousChatId/);
  assert.match(identity, /social_chat_identity_merged/);
});

test("reconciliacao autenticada existe sem adicionar uma nova tela", async () => {
  const route = await source("app/api/tenant/[tenantId]/chats/identity-reconciliation/route.ts");
  assert.match(route, /assertTenantAccess/);
  assert.match(route, /assertTenantCapability/);
  assert.match(route, /reconcileTenantOmnichannelIdentities/);
});
