import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import { CLIENT_GUIDES, availableClientGuides, clientGuideHref, guideForClientPath } from "../lib/client-guides.ts";
import { resolveActiveFamily } from "../app/cliente/painel/components/cliente-navigation.ts";
import { workspaceReturnHref } from "../lib/client-workspaces.ts";

test("guide actions lead to existing client pages and keep the current company", async () => {
  assert.equal(new Set(CLIENT_GUIDES.map(guide => guide.id)).size, CLIENT_GUIDES.length);
  for (const guide of CLIENT_GUIDES) {
    const href = workspaceReturnHref(guide.path, "company & test");
    assert.ok(href, guide.id);
    const url = new URL(href, "https://cyprian.local");
    assert.equal(url.searchParams.get("tenantId"), "company & test");
    assert.equal(url.origin, "https://cyprian.local");
    await access(new URL(`../app${url.pathname}/page.tsx`, import.meta.url));
  }
});

test("context resolves the specific guide across aliases and commercial tabs", () => {
  for (const guide of CLIENT_GUIDES) {
    assert.equal(guideForClientPath(guide.path)?.id, guide.id, guide.path);
    for (const alias of guide.aliases || []) assert.equal(guideForClientPath(alias)?.id, guide.id, alias);
  }
  assert.equal(guideForClientPath("/cliente/painel/comercial?tenantId=qa&tab=finance")?.id, "cobrancas");
  assert.equal(guideForClientPath("/cliente/painel/suporte/solicitacoes/abc")?.id, "suporte");
  assert.equal(guideForClientPath("/cliente/painel/configuracoes/integracoes/agenda")?.id, "integracoes");
  assert.equal(guideForClientPath("/cliente/painel/inbox-outra"), null);
});

test("an attendant sees their daily work without configuration or billing guides", () => {
  const capabilities = new Set(["respond_inbox", "edit_leads"]);
  const modules = new Set(["inbox", "crm"]);
  const ids = availableClientGuides({ hasCapability: value => capabilities.has(value), hasModule: value => modules.has(value), billing: false }).map(guide => guide.id);
  for (const id of ["inicio", "conversas", "clientes", "agenda", "retornos", "conta", "suporte"]) assert.ok(ids.includes(id), id);
  for (const id of ["automacoes", "disparos", "instagram", "conhecimento", "assistente", "propostas", "cobrancas", "equipe", "canais", "empresa", "implantacao", "faturamento"]) assert.ok(!ids.includes(id), id);
});

test("administration rights do not expose disabled modules or substitute for subscription access", () => {
  const ids = availableClientGuides({ hasCapability: () => true, hasModule: () => false, billing: false }).map(guide => guide.id);
  for (const id of ["conversas", "clientes", "assistente", "automacoes", "disparos", "instagram", "meu-whatsapp", "faturamento"]) assert.ok(!ids.includes(id), id);
  assert.ok(ids.includes("conta"));
  assert.equal(availableClientGuides({ hasCapability: () => true, hasModule: () => true, billing: true }).length, CLIENT_GUIDES.length);
});

test("Instagram can be configured by either allowed role and remains module gated", () => {
  for (const capability of ["manage_channels", "manage_automations"]) {
    assert.ok(availableClientGuides({ hasCapability: value => value === capability, hasModule: value => value === "social_automation", billing: false }).some(guide => guide.id === "instagram"));
  }
});

test("guide links encode the company and unknown requests do not turn into destinations", () => {
  const url = new URL(clientGuideHref("tenant & other=1", "disparos"), "https://cyprian.local");
  assert.equal(url.searchParams.get("tenantId"), "tenant & other=1");
  assert.equal(url.searchParams.get("guia"), "disparos");
  assert.equal(new URL(clientGuideHref("qa", "https://other.test"), url).searchParams.has("guia"), false);
  assert.equal(resolveActiveFamily(url.pathname).label, "Guias de uso");
});
