import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_EXECUTION_ENABLED: "1" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { createCommercialSpecialistTask } = await import("../lib/server/commercial-os/specialist-tasks.ts");
const { runPendingKnowledgeTask, renderKnowledgeReply } =
  await import("../lib/server/commercial-os/knowledge-specialist.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const { validateCommercialDecision } = await import("../lib/server/commercial-os/decision-contract.ts");
const { proposeCommercialAction, claimCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
const { runCommercialCaseCycle } = await import("../lib/server/commercial-os/case-cycle.ts");

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `knowledge-${suffix}`;
const foreignTenant = `foreign-${suffix}`;
const owner = { kind: "agent" as const, id: "reception" };
const phone = "5531999999999";
const faqId = `faq-${suffix}`, foreignFaqId = `foreign-faq-${suffix}`;
const content = "Atendemos de segunda a sexta, das 9h às 18h. Aos sábados, das 9h às 13h.";
const excerpt = "Atendemos de segunda a sexta, das 9h às 18h.";
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const chatIds: string[] = [];

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1",
    "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  for (const chatId of chatIds) {
    await adminDb.collection("chats").doc(chatId).delete();
    await adminDb.collection("messages").doc(`message-${chatId}`).delete();
  }
  await Promise.all([adminDb.collection("kb_docs").doc(faqId).delete(),
    adminDb.collection("kb_docs").doc(foreignFaqId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete()]);
  await adminDb.terminate();
});

async function setup(caseId: string) {
  const messageId = `message-${caseId}`, sourceId = `incoming-${caseId}`, taskId = `task-${caseId}`;
  chatIds.push(caseId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp",
    channelId: "channel-1", contactPhone: phone });
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
    sender: "client", text: "Qual é o horário de atendimento?" });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId, kind: "customer_message",
    referenceId: messageId });
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`,
    expectedVersion: 1, to: owner, reason: "Atendimento" });
  await createCommercialSpecialistTask({ tenantId, caseId, taskId, sourceId, roleId: "knowledge",
    request: "Verifique o horário oficial", requestedBy: owner, expectedVersion: 2,
    planVersionId: "v1", planRevision: 1 });
  return { tenantId, caseId, taskId };
}

test("imported knowledge yields a later exact excerpt and blocks a changed source before dispatch", async () => {
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Knowledge coverage",
    businessType: "services", knowledgeSources: [{ documentId: faqId, type: "faq" }], roles: [
      { roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
      { roleId: "knowledge", assignees: [{ kind: "agent", id: "knowledge-agent" }],
        actions: { send_text: "deny", send_media: "deny" } },
    ] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await seedCommercialOsExecutionCertificate(tenantId);
  const importedContent = "Orientações internas e regras gerais da empresa. ".repeat(32) + "\n\n" + content;
  await adminDb.collection("kb_docs").doc(faqId).set({ tenantId, type: "faq", content: importedContent, useInAi: true,
    knowledgeFile: { name: "Manual.pdf", format: "pdf", digest: "a".repeat(64) } });
  assert.ok(importedContent.indexOf(excerpt) > 1200);
  await adminDb.collection("kb_docs").doc(foreignFaqId).set({ tenantId: foreignTenant,
    type: "faq", content: "Nunca atendemos.", useInAi: true });
  const input = await setup(`success-${suffix}`);
  const first = await runPendingKnowledgeTask(input, { db: adminDb, select: async ({ documents, question }) => {
    assert.equal(question, "Qual é o horário de atendimento?");
    assert.deepEqual(documents.map((item) => item.id), [faqId]);
    return [{ documentId: faqId, excerpt }];
  } });
  assert.equal(first.status, "completed");
  assert.equal(first.evidence.source, "tenant_knowledge", JSON.stringify(first.evidence));
  if (first.evidence.source !== "tenant_knowledge") return;
  assert.deepEqual(first.evidence.matches.map((item) => item.documentId), [faqId]);
  const replay = await runPendingKnowledgeTask(input, { db: adminDb,
    select: async () => { throw new Error("must_not_repeat"); } });
  assert.equal(replay.status, "duplicate");
  const context = await getCommercialCaseContext({ tenantId, caseId: input.caseId }, adminDb);
  const plan = { tenantId, versionId: "v1", name: "Knowledge coverage", businessType: "services",
    createdAt: null, knowledgeSources: [{ documentId: faqId, type: "faq" as const }], roles: [
      { roleId: "reception", assignees: [owner], actions: { send_text: "execute" as const, send_media: "deny" as const } },
      { roleId: "knowledge", assignees: [{ kind: "agent" as const, id: "knowledge-agent" }],
        actions: { send_text: "deny" as const, send_media: "deny" as const } },
    ] };
  const decision = validateCommercialDecision({ candidate: { outcome: "present_knowledge", fieldId: faqId,
    roleId: "", request: "", reason: "" }, context, plan, roleId: "reception" });
  assert.equal(decision.outcome, "present_knowledge");
  if (decision.outcome !== "present_knowledge") return;
  assert.equal(decision.text, renderKnowledgeReply(excerpt));
  const actionId = `knowledge-reply-${suffix}`;
  await proposeCommercialAction({ tenantId, caseId: input.caseId, actionId,
    expectedVersion: context.version, kind: "send_text", targetId: phone, text: decision.text,
    requestedBy: owner, roleId: "reception", knowledgeProof: { taskId: decision.taskId,
      documentId: decision.documentId, excerpt: decision.excerpt, contentHash: decision.contentHash } }, adminDb);
  await adminDb.collection("kb_docs").doc(faqId).update({ content: "Agora atendemos em outro horário." });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId: input.caseId, actionId }, adminDb),
    /stale_knowledge_source/);
  await adminDb.collection("kb_docs").doc(faqId).update({ content: importedContent, availability: "paused" });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId: input.caseId, actionId }, adminDb),
    /stale_knowledge_source/);
  await adminDb.collection("kb_docs").doc(faqId).update({ availability: "active", type: "policy" });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId: input.caseId, actionId }, adminDb),
    /stale_knowledge_source/);
  await adminDb.collection("kb_docs").doc(faqId).update({ knowledgeFile: null });
});

test("a model excerpt absent from the document cannot become evidence", async () => {
  await adminDb.collection("kb_docs").doc(faqId).update({ content, availability: "active", type: "faq" });
  const input = await setup(`invalid-${suffix}`);
  const result = await runPendingKnowledgeTask(input, { db: adminDb,
    select: async () => [{ documentId: faqId, excerpt: "Atendemos 24 horas por dia." }] });
  assert.equal(result.evidence.source, "knowledge_blocked");
  if (result.evidence.source !== "knowledge_blocked") return;
  assert.equal(result.evidence.reasonCode, "invalid_model_output");
  const context = await getCommercialCaseContext({ tenantId, caseId: input.caseId }, adminDb);
  assert.equal(context.events.at(-1)?.specialistResult?.source, "knowledge_blocked");
  const task = (await adminDb.collection("commercial_cases_v1").doc(hash(tenantId, input.caseId))
    .collection("tasks").doc(hash(input.taskId)).get()).data();
  assert.equal(task?.status, "completed");
});

test("a price in a knowledge document requires a live business tool", async () => {
  const dynamicText = "A camisa custa R$ 99,00 hoje.";
  await adminDb.collection("kb_docs").doc(faqId).update({ content: dynamicText });
  const input = await setup(`dynamic-${suffix}`);
  const result = await runPendingKnowledgeTask(input, { db: adminDb,
    select: async () => [{ documentId: faqId, excerpt: dynamicText }] });
  assert.equal(result.evidence.source, "knowledge_blocked");
  if (result.evidence.source !== "knowledge_blocked") return;
  assert.equal(result.evidence.reasonCode, "dynamic_source_requires_tool");
});

test("a single case pass requests knowledge, verifies it, and prepares the customer reply", async () => {
  await adminDb.collection("kb_docs").doc(faqId).update({ content });
  const caseId = `cycle-${suffix}`, messageId = `message-${caseId}`, sourceId = `incoming-${caseId}`;
  chatIds.push(caseId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp",
    channelId: "channel-1", contactPhone: phone });
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
    sender: "client", text: "Qual é o horário de atendimento?" });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId, kind: "customer_message",
    referenceId: messageId });
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`,
    expectedVersion: 1, to: owner, reason: "Atendimento" });
  const decisions: string[] = [];
  const result = await runCommercialCaseCycle({ tenantId, caseId, roleId: "reception" }, {
    extractMemory: async () => ({ status: "skipped", count: 0 }),
    selectModel: async ({ context }) => {
      const latest = context.events.at(-1);
      const outcome = latest?.kind === "specialist_result" ? "present_knowledge" : "request_specialist";
      decisions.push(outcome);
      return { model: "fake", candidate: { outcome, fieldId: outcome === "present_knowledge" ? faqId : "",
        roleId: outcome === "request_specialist" ? "knowledge" : "",
        request: outcome === "request_specialist" ? "Consulte o horário oficial" : "", reason: "" } };
    },
    runKnowledgeTask: (target) => runPendingKnowledgeTask(target, { db: adminDb,
      select: async () => [{ documentId: faqId, excerpt }] }),
    sendText: async (target) => {
      const claimed = await claimCommercialAction(target, adminDb);
      assert.equal(claimed.text, renderKnowledgeReply(excerpt));
      return { status: "accepted", externalMessageId: "fake-provider-1", messageId: "fake-message-1" };
    },
  });
  assert.equal(result.status, "action_processed");
  assert.deepEqual(decisions, ["request_specialist", "present_knowledge"]);
  const taskRows = await adminDb.collection("commercial_cases_v1").doc(hash(tenantId, caseId))
    .collection("tasks").get();
  assert.equal(taskRows.size, 1);
  assert.equal(taskRows.docs[0].data().status, "completed");
});
