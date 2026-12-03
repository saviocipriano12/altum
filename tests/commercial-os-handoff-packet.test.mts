import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCommercialHandoffPacket } from "../lib/server/commercial-os/handoff-packet.ts";
import type { CommercialCaseContext } from "../lib/server/commercial-os/case-context.ts";

const owner = { kind: "agent" as const, id: "reception" };
const human = { kind: "human" as const, id: "seller" };
const message = (messageId: string, text: string) => ({ messageId, text, type: "text", mediaName: null,
  deliveryStatus: null, evidenceLevel: "legacy_message_record" as const });
const context: CommercialCaseContext = { tenantId: "tenant-a", caseId: "case-a", version: 7,
  owner, active: true, hasEarlierEvents: true, catalogSelections: [], catalogVariantSelections: [],
  events: [
    { version: 1, kind: "customer_message", sourceId: "customer-1", referenceId: "m1",
      message: message("m1", "Quero uma camisa do Galo") },
    { version: 3, kind: "assistant_message", sourceId: "reply-1", referenceId: "m2",
      message: message("m2", "Qual tamanho você procura?") },
    { version: 5, kind: "customer_message", sourceId: "customer-2", referenceId: "m3",
      message: message("m3", "Tamanho G. Posso falar com vendedor?") },
    { version: 7, kind: "specialist_result", sourceId: "task-result:t1", referenceId: "t1",
      message: null, specialistRoleId: "knowledge",
      specialistResult: { source: "knowledge_blocked", status: "needs_attention",
        reasonCode: "source_unconfigured" } },
  ],
  facts: [{ tenantId: "tenant-a", caseId: "case-a", key: "shirt_size", value: "G", mode: "stated",
    revisionId: "revision-1", revision: 1, evidenceSourceId: "customer-2",
    evidenceEventVersion: 5, caseVersion: 6, updatedAt: null }],
  commitments: [{ tenantId: "tenant-a", caseId: "case-a", commitmentId: "promise-1",
    title: "Confirmar prazo", dueAtMs: 1795300000000, createdBy: owner, assignedTo: owner,
    promiseSourceId: "reply-1", status: "open", caseVersion: 4, createdAt: null, updatedAt: null }],
};

test("handoff carries exact request, source-linked facts, promises and tool failure", () => {
  const packet = buildCommercialHandoffPacket({ context, transferId: "transfer-1",
    triggerSourceId: "task-result:t1", to: human, reason: "Cliente pediu uma pessoa" });
  assert.equal(packet.latestCustomerRequest?.text, "Tamanho G. Posso falar com vendedor?");
  assert.deepEqual(packet.recentMessages.map((item) => item.text), ["Quero uma camisa do Galo",
    "Qual tamanho você procura?", "Tamanho G. Posso falar com vendedor?"]);
  assert.deepEqual(packet.facts[0], { key: "shirt_size", value: "G", mode: "stated",
    evidenceSourceId: "customer-2" });
  assert.equal(packet.openCommitments[0].promiseSourceId, "reply-1");
  assert.deepEqual(packet.specialistChecks[0], { roleId: "knowledge", taskId: "t1",
    source: "knowledge_blocked", status: "needs_attention" });
  assert.equal(packet.contextTruncated, true);
  assert.equal(packet.reasonIsInterpretation, true);
});

test("handoff cannot be built from another source or a human-owned case", () => {
  const input = { context, transferId: "transfer-1", triggerSourceId: "unknown", to: human,
    reason: "Ajuda necessária" };
  assert.throws(() => buildCommercialHandoffPacket(input), /handoff_packet_context_invalid/);
  assert.throws(() => buildCommercialHandoffPacket({ ...input, triggerSourceId: "customer-2",
    context: { ...context, owner: human } }), /handoff_packet_context_invalid/);
});
