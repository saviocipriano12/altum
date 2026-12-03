import assert from "node:assert/strict";
import { test } from "node:test";
import { selectCommercialDecision } from "../lib/server/commercial-os/decision-model.ts";
import type { CommercialCaseContext } from "../lib/server/commercial-os/case-context.ts";
import type { OperatingPlanVersion } from "../lib/server/commercial-os/operating-plan.ts";

test("model receives bounded source context and returns only a structured choice", async () => {
  const previousKey = process.env.OPENAI_API_KEY, previousFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "fake-test-key";
  let body: Record<string, unknown> | null = null;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ output_text: JSON.stringify({ outcome: "ask_field", fieldId: "size",
      roleId: "", request: "", reason: "" }) }), { status: 200 });
  };
  try {
    const plan: OperatingPlanVersion = { tenantId: "tenant-1", versionId: "v1", name: "Store",
      businessType: "retail", roles: [], intakeFields: [{ fieldId: "size", label: "Size",
        question: "Qual tamanho você procura?", required: true }],
      clarificationPrompts: [{ promptId: "intent", label: "Intenção",
        question: "Você pode explicar melhor o que procura?" }],
      confirmationPrompts: [{ promptId: "size", label: "Confirmar tamanho",
        template: "Você procura o tamanho {{fact:size}}, certo?", factIds: ["size"] }], createdAt: null };
    const customerMessage = (version: number, text: string, requiresHumanReview?: true) => ({
      version, kind: "customer_message" as const, sourceId: `message:${version}`, referenceId: String(version),
      message: { messageId: String(version), text, type: "text", mediaName: null, deliveryStatus: null,
        evidenceLevel: "legacy_message_record" as const }, requiresHumanReview,
    });
    const context: CommercialCaseContext = { tenantId: "tenant-1", caseId: "case-1", version: 4,
      agentReturnVersion: 2, owner: { kind: "agent", id: "reception" }, active: true,
      events: [customerMessage(1, "Eu queria olhar amanhã."), customerMessage(3, "Consigo buscar hoje?"),
        customerMessage(4, "Talvez eu passe amanhã.", true)],
      facts: [{ tenantId: "tenant-1", caseId: "case-1", key: "size", value: "", mode: "human_correction",
        revisionId: "revision-2", revision: 2, evidenceSourceId: "crm-field:1", evidenceEventVersion: 2,
        caseVersion: 2, actorId: "internal-operator", updatedAt: null,
        crmField: { label: "Tamanho", segment: "retail", planVersionId: "v1", planRevision: 1 } }],
      commitments: [], catalogSelections: [],
      catalogVariantSelections: [],
      hasEarlierEvents: true, recoveredHistory: { triggerSourceId: "message:3", incomplete: false,
        entries: [{ sourceId: "message:old-shipping", messageId: "old-shipping", version: 1,
          quote: "A retirada foi combinada para a entrada principal." }] } };
    const result = await selectCommercialDecision({ context, plan, roleId: "reception" });
    assert.equal(result.candidate.fieldId, "size");
    assert.equal(body?.store, false);
    const request = body?.input as Array<{ content: Array<{ text: string }> }>;
    assert.equal(JSON.parse(request[0].content[0].text).intakeFields[0].fieldId, "size");
    assert.equal(JSON.parse(request[0].content[0].text).clarificationPrompts[0].promptId, "intent");
    assert.equal(JSON.parse(request[0].content[0].text).confirmationPrompts[0].promptId, "size");
    const source = JSON.parse(request[0].content[0].text);
    assert.equal(source.currentEventSourceId, "message:3");
    assert.deepEqual(source.historicalEvidence, context.recoveredHistory);
    assert.ok(source.events.every((event: { sourceId: string }) => event.sourceId !== "message:old-shipping"));
    assert.deepEqual(source.facts, [{ key: "size", label: "Tamanho", value: '\"\"', mode: "human_correction",
      withdrawn: true, evidenceSourceId: "crm-field:1" }]);
    assert.deepEqual(source.events.map((event: { historyOnly: boolean }) => event.historyOnly), [true, false, true]);
    assert.equal((body?.text as { format: { strict: boolean } }).format.strict, true);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});
