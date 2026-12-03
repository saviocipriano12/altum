import assert from "node:assert/strict";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "" });
process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";

const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { transferCommercialCase, getCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { createCaseCommitment, transitionCaseCommitment, getCaseCommitments } =
  await import("../lib/server/commercial-os/case-commitments.ts");
const { proposeCommercialAction, claimCommercialAction, recordCommercialActionReceipt } =
  await import("../lib/server/commercial-os/action-store.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-promise-${suffix}`, chatId = `chat-promise-${suffix}`;
const owner = { kind: "agent" as const, id: "sales-agent" };
const messages = ["request", "promise", "reported"].map((name) => `${name}-${suffix}`);
const phone = "5531988888888";

after(async () => {
  const cases = await adminDb.collection("commercial_cases_v1").where("tenantId", "==", tenantId).get();
  for (const row of cases.docs) await adminDb.recursiveDelete(row.ref);
  const claims = await adminDb.collection("commercial_source_claims_v1").where("tenantId", "==", tenantId).get();
  for (const row of claims.docs) await row.ref.delete();
  const routes = await adminDb.collection("commercial_conversation_routes_v1").where("tenantId", "==", tenantId).get();
  for (const row of routes.docs) await adminDb.recursiveDelete(row.ref);
  const planHeads = await adminDb.collection("commercial_operating_plan_heads_v1").where("tenantId", "==", tenantId).get();
  for (const row of planHeads.docs) await adminDb.recursiveDelete(row.ref);
  await Promise.all([adminDb.collection("chats").doc(chatId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete(),
    ...messages.map((messageId) => adminDb.collection("messages").doc(messageId).delete())]);
  await adminDb.terminate();
});

async function addMessage(index: number, sender: "client" | "agent", text: string, aiGenerated = false) {
  const messageId = messages[index];
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, sender, text, aiGenerated });
  await recordRoutedCommercialEvent({ tenantId, chatId, sourceId: `message:${messageId}`,
    kind: sender === "client" ? "customer_message" : aiGenerated ? "assistant_message" : "human_message",
    referenceId: messageId });
}

test("promise has owner and deadline; only its delivered action fulfills it", async () => {
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Retail sales", businessType: "retail",
    roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "execute", send_media: "execute" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "initial" });
  await seedCommercialOsExecutionCertificate(tenantId);
  await adminDb.collection("chats").doc(chatId).set({ tenantId, channel: "whatsapp",
    channelId: "channel-1", contactPhone: phone });
  await addMessage(0, "client", "Quero os detalhes da camisa do Galo");
  await transferCommercialCase({ tenantId, caseId: chatId, transferId: "assign-sales", expectedVersion: 1,
    to: owner, reason: "Sales is responsible" });
  await addMessage(1, "agent", "Vou mandar os detalhes da camisa até hoje à noite", true);
  const request = { tenantId, caseId: chatId, commitmentId: "send-details", title: "Enviar detalhes da camisa solicitada",
    dueAtMs: Date.now() + 60_000, createdBy: owner, assignedTo: owner,
    promiseSourceId: `message:${messages[1]}`, expectedCaseVersion: 3 };
  assert.equal((await createCaseCommitment(request)).status, "created");
  assert.equal((await createCaseCommitment(request)).status, "duplicate");
  assert.equal((await getCommercialCaseContext({ tenantId, caseId: chatId })).commitments[0].status, "open");
  await assert.rejects(() => createCaseCommitment({ ...request, commitmentId: "wrong-source",
    promiseSourceId: `message:${messages[0]}`, expectedCaseVersion: 4 }), /invalid_promise_evidence/);

  await addMessage(2, "agent", "Já preparei os detalhes");
  const report = { tenantId, caseId: chatId, commitmentId: request.commitmentId,
    transitionId: "reported", to: "reported_done" as const, expectedCaseVersion: 5,
    evidence: { kind: "message" as const, sourceId: `message:${messages[2]}` } };
  assert.equal((await transitionCaseCommitment(report)).commitmentStatus, "reported_done");
  assert.equal((await transitionCaseCommitment(report)).status, "duplicate");
  assert.equal((await getCaseCommitments({ tenantId, caseId: chatId }))[0].status, "reported_done");

  const unrelated = { tenantId, caseId: chatId, actionId: "unrelated-message", expectedVersion: 6,
    kind: "send_text" as const, targetId: phone, text: "Mensagem sem relação com os detalhes",
    requestedBy: owner, roleId: "sales" };
  await proposeCommercialAction(unrelated);
  await claimCommercialAction({ tenantId, caseId: chatId, actionId: unrelated.actionId });
  await recordCommercialActionReceipt({ tenantId, caseId: chatId, actionId: unrelated.actionId,
    receiptId: "unrelated-delivered", status: "delivered", provider: "meta", providerReference: "wamid-other" });
  const fulfilled = { tenantId, caseId: chatId, commitmentId: request.commitmentId,
    transitionId: "fulfilled", to: "fulfilled" as const, expectedCaseVersion: 7,
    evidence: { kind: "delivered_action" as const, actionId: unrelated.actionId, receiptId: "unrelated-delivered" } };
  await assert.rejects(() => transitionCaseCommitment(fulfilled), /invalid_commitment_evidence/);

  const actionId = "correct-details";
  await proposeCommercialAction({ ...unrelated, actionId, text: "Estes são os detalhes da camisa solicitada.",
    commitmentId: request.commitmentId, expectedVersion: 7 });
  await claimCommercialAction({ tenantId, caseId: chatId, actionId });
  await recordCommercialActionReceipt({ tenantId, caseId: chatId, actionId, receiptId: "accepted",
    status: "accepted", provider: "meta", providerReference: "wamid-details" });
  await assert.rejects(() => transitionCaseCommitment({ ...fulfilled, expectedCaseVersion: 8,
    evidence: { kind: "delivered_action", actionId, receiptId: "accepted" } }), /invalid_commitment_evidence/);
  await recordCommercialActionReceipt({ tenantId, caseId: chatId, actionId, receiptId: "delivered",
    status: "delivered", provider: "meta", providerReference: "wamid-details" });
  const completed = { ...fulfilled, expectedCaseVersion: 8,
    evidence: { kind: "delivered_action" as const, actionId, receiptId: "delivered" } };
  assert.equal((await transitionCaseCommitment(completed)).commitmentStatus, "fulfilled");
  assert.equal((await transitionCaseCommitment(completed)).status, "duplicate");
  assert.equal((await getCommercialCase({ tenantId, caseId: chatId }))?.version, 9);
  const context = await getCommercialCaseContext({ tenantId, caseId: chatId });
  assert.equal(context.commitments[0].status, "fulfilled");
  assert.equal(context.commitments[0].assignedTo.id, owner.id);
  assert.equal(context.commitments[0].dueAtMs, request.dueAtMs);
  assert.equal((await getCaseCommitments({ tenantId: `other-${tenantId}`, caseId: chatId })).length, 0);
});
