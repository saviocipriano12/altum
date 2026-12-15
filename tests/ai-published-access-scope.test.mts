import assert from "node:assert/strict";
import test from "node:test";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";
import { preservePublishedAccessScope } from "../lib/server/ai/published-access-scope.ts";

const source = { type: "faq", content: "O Plano Equipe tem notas internas que o cliente não recebe, etiquetas e histórico conforme as permissões de cada vendedor." };
test("a history answer preserves the published permission condition instead of promising access to every seller", () => {
  const reply = composeAiResponse({ inboundText: "O histórico fica visível para qualquer vendedor?", draftText: "O histórico fica visível para todos os vendedores da equipe.", knowledgeSources: [source] });
  assert.equal(reply.text, "A visibilidade do histórico respeita as permissões de cada vendedor.");
  assert.ok(reply.receipt.transformations.includes("published_access_scope_preserved"));
});

test("a restriction does not erase other useful parts of the reply or confuse the viewer with the records' owners", () => {
  const reply = preservePublishedAccessScope("O Plano Equipe custa R$ 490 mensais. O histórico é visível para todos os vendedores. Cada um tem seu próprio acesso.", [source]);
  assert.match(reply.text, /R\$ 490/); assert.match(reply.text, /permissões de cada vendedor/); assert.match(reply.text, /próprio acesso/);
  const manager = "O gestor pode ver o histórico de todos os vendedores.";
  assert.equal(preservePublishedAccessScope(manager, [source]).text, manager);
  const qualified = "O histórico respeita as permissões de cada vendedor.";
  assert.equal(preservePublishedAccessScope(qualified, [source]).text, qualified);
});

test("missing, unrelated or disabled rules cannot establish blanket access", () => {
  const draft = "O histórico é visível para todos os vendedores.";
  for (const docs of [[], [{ type: "faq", content: "Os relatórios seguem as permissões de cada vendedor." }], [{ ...source, useInAi: false }]]) {
    const result = preservePublishedAccessScope(draft, docs);
    assert.equal(result.unverified, true); assert.match(result.text, /não tenho a regra de acesso confirmada/);
  }
  const explicit = { type: "policy", content: "O histórico é visível para todos os vendedores da equipe." };
  assert.equal(preservePublishedAccessScope(draft, [explicit]).text, draft);
});
