import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after } from "node:test";
import type { TenantMembership } from "../lib/server/tenant.ts";
import type { CommercialAction } from "../lib/server/commercial-os/action-store.ts";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { getApprovalSource, getCommercialOperationInbox } = await import("../lib/server/commercial-os/operation-inbox.ts");
const suffix = randomUUID().slice(0, 8), tenantId = `operation-${suffix}`;
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const caseId = `case-${suffix}`, chatId = `chat-${suffix}`;
const caseRef = adminDb.collection("commercial_cases_v1").doc(digest(tenantId, caseId));

after(async () => {
  await adminDb.recursiveDelete(caseRef);
  for (const name of ["commercial_os_case_work_v1", "commercial_os_observation_jobs_v1"]) {
    for (const row of (await adminDb.collection(name).where("tenantId", "==", tenantId).get()).docs) {
      await row.ref.delete();
    }
  }
  for (const name of ["commercial_os_fulfillment_reviews_v1", "commercial_os_fulfillment_notice_jobs_v1",
    "commercial_os_proposal_delivery_jobs_v1", "commercial_os_proposal_responses_v1",
    "commercial_os_proposal_outcome_reviews_v1", "commercial_os_proposal_negotiation_reviews_v1"]) {
    for (const row of (await adminDb.collection(name).where("tenantId", "==", tenantId).get()).docs) {
      await row.ref.delete();
    }
  }
  await adminDb.recursiveDelete(adminDb.collection("commercial_os_repairs_v1").doc(tenantId));
  await adminDb.terminate();
});

test("one operational inbox prioritizes approval, delivery, repair, observation, work and overdue promises", async () => {
  const now = Date.now();
  await caseRef.set({ tenantId, caseId, primaryChatId: chatId, version: 1, routeActive: true });
  await Promise.all([
    caseRef.collection("actions").doc("approval").set({ commercialActionSchema: 1, tenantId, caseId,
      actionId: "approve-action", chatId, kind: "send_text", authority: "propose", status: "proposed",
      text: "Tenho duas opções para você.\nQual funciona melhor?",
      createdAt: new Date(now - 1_000), updatedAt: new Date(now - 1_000) }),
    caseRef.collection("actions").doc("uncertain").set({ commercialActionSchema: 1, tenantId, caseId,
      actionId: "uncertain-action", chatId, kind: "send_text", authority: "execute", status: "uncertain",
      createdAt: new Date(now - 4_000), updatedAt: new Date(now - 4_000) }),
    adminDb.collection("commercial_os_fulfillment_reviews_v1").doc(`review-${suffix}`).set({
      commercialFulfillmentReviewSchema: 1, tenantId, caseId, taskId: "proposal-task", chatId,
      leadId: "lead-1", fulfillmentKind: "proposal", offerName: "Gestão de tráfego",
      evidence: { draft: { priceFrom: 1500, priceTo: 1500, serviceScope: "Gestão mensal.", deliverables: "Relatório semanal." } },
      status: "pending",
      createdAt: new Date(now - 1_500), updatedAt: new Date(now - 1_500) }),
    adminDb.collection("commercial_os_fulfillment_notice_jobs_v1").doc(`notice-${suffix}`).set({
      commercialFulfillmentNoticeJobSchema: 1, tenantId, caseId, taskId: "notice-task", chatId,
      actionId: "notice-action", fulfillmentKind: "proposal", status: "needs_attention",
      proof: { offerName: "Gestão de tráfego" },
      createdAt: new Date(now - 1_700), updatedAt: new Date(now - 1_700) }),
    adminDb.collection("commercial_os_proposal_delivery_jobs_v1").doc(`delivery-${suffix}`).set({
      commercialProposalDeliveryJobSchema: 1, tenantId, caseId, taskId: "delivery-task", chatId,
      proposalId: "proposal-1", actionId: "proposal-delivery-action", status: "projection_pending",
      proof: { content: { title: "Proposta - Gestão de tráfego" } },
      createdAt: new Date(now - 1_800), updatedAt: new Date(now - 1_800) }),
    adminDb.collection("commercial_os_proposal_responses_v1").doc(`response-${suffix}`).set({
      commercialProposalResponseSchema: 1, tenantId, caseId, chatId,
      responseId: `response-${suffix}`, proposalId: "proposal-1", classification: "negotiate",
      customerMessage: "Consegue melhorar o valor?", customerMessageId: "original-message",
      isInterpretation: true, status: "needs_review",
      createdAt: new Date(now - 1_900), updatedAt: new Date(now - 1_900) }),
    adminDb.collection("commercial_os_proposal_outcome_reviews_v1").doc(`outcome-${suffix}`).set({
      commercialProposalOutcomeReviewSchema: 1, tenantId, caseId,
      outcomeReviewId: `outcome-${suffix}`, proposalId: "proposal-2", responseId: "response-2",
      outcome: "accepted", status: "pending",
      createdAt: new Date(now - 1_950), updatedAt: new Date(now - 1_950) }),
    adminDb.collection("commercial_os_proposal_negotiation_reviews_v1").doc(`negotiation-${suffix}`).set({
      commercialProposalNegotiationReviewSchema: 1, tenantId, caseId,
      negotiationReviewId: `negotiation-${suffix}`, proposalId: "proposal-3", responseId: "response-3",
      customerMessage: "Consegue fazer por R$ 1.400?", status: "pending",
      content: { title: "Proposta - Gestão de tráfego", summary: "Gestão mensal.",
        totalValue: 1500, validUntil: "2026-12-31" },
      createdAt: new Date(now - 1_975), updatedAt: new Date(now - 1_975) }),
    adminDb.collection("commercial_os_case_work_v1").doc(`work-${suffix}`).set({ tenantId, caseId,
      status: "needs_attention", updatedAt: new Date(now - 3_000) }),
    adminDb.collection("commercial_os_observation_jobs_v1").doc(`observation-${suffix}`).set({ tenantId,
      chatId, messageId: `message-${suffix}`, status: "needs_attention", updatedAt: new Date(now - 5_000) }),
    adminDb.collection("commercial_os_repairs_v1").doc(tenantId).collection("items").doc("repair").set({
      tenantId, caseId, actionId: "repair-action", kind: "text_projection", status: "needs_attention",
      updatedAt: new Date(now - 2_000) }),
    adminDb.collection("commercial_os_repairs_v1").doc(tenantId).collection("items").doc("handoff").set({
      tenantId, caseId, actionId: "handoff-action", kind: "deferred_handoff", status: "needs_attention",
      updatedAt: new Date(now - 2_500) }),
    caseRef.collection("commitments").doc("overdue").set({ commercialCommitmentSchema: 1, tenantId, caseId,
      commitmentId: "promise-1", title: "Enviar a proposta combinada", status: "open", dueAtMs: now - 60_000,
      createdAt: new Date(now - 120_000), updatedAt: new Date(now - 60_000) }),
    caseRef.collection("commitments").doc("future").set({ commercialCommitmentSchema: 1, tenantId, caseId,
      commitmentId: "promise-2", title: "Retornar amanhã", status: "open", dueAtMs: now + 60_000,
      createdAt: new Date(now), updatedAt: new Date(now) }),
  ]);
  const inbox = await getCommercialOperationInbox({ tenantId, nowMs: now });
  assert.equal(inbox.coverageComplete, true);
  assert.equal(inbox.counts.total, 13);
  assert.equal(inbox.counts.critical, 3);
  assert.equal(inbox.counts.approvals, 1);
  assert.equal(inbox.counts.fulfillments, 6);
  assert.equal(inbox.counts.overdue, 1);
  assert.deepEqual(new Set(inbox.items.map((item) => item.kind)),
    new Set(["approval", "fulfillment", "fulfillment_notice", "proposal_delivery", "proposal_response", "proposal_outcome", "proposal_negotiation", "delivery",
      "case_work", "observation", "repair", "commitment"]));
  assert.equal(inbox.items[0].severity, "critical");
  assert.equal(inbox.items.every((item) => item.chatId === chatId && item.href?.includes(chatId)), true);
  const pendingApproval = inbox.items.find((item) => item.kind === "approval");
  assert.equal(pendingApproval?.proposedAnswer, "Tenho duas opções para você.\nQual funciona melhor?");
  assert.match(pendingApproval?.reviewRevision ?? "", /^\d+:\d+$/);
  const deferredHandoff = inbox.items.find((item) => item.actionId === "handoff-action");
  assert.equal(deferredHandoff?.title, "Passagem para a equipe está pendente");
  assert.match(deferredHandoff?.detail ?? "", /confira também o status do aviso ao cliente/i);
  assert.match(deferredHandoff?.recommendedAction ?? "", /pessoa está ativa/i);
  assert.equal(inbox.items.some((item) => item.commitmentId === "promise-2"), false);
  const fulfillment = inbox.items.find((item) => item.kind === "fulfillment");
  assert.equal(fulfillment?.taskId, "proposal-task");
  assert.equal(fulfillment?.suggestedValue, 1500);
  assert.equal(fulfillment?.proposalSummary, "Gestão mensal.\n\nRelatório semanal.");
  assert.match(fulfillment?.reviewRevision || "", /^\d+:\d+$/);
  const fulfillmentNotice = inbox.items.find((item) => item.kind === "fulfillment_notice");
  assert.equal(fulfillmentNotice?.actionId, "notice-action");
  assert.match(fulfillmentNotice?.title || "", /não concluída/i);
  assert.match(fulfillmentNotice?.recommendedAction || "", /não.*reenvi/i);
  const proposalDelivery = inbox.items.find((item) => item.kind === "proposal_delivery");
  assert.equal(proposalDelivery?.actionId, "proposal-delivery-action");
  assert.match(proposalDelivery?.title || "", /aceita pelo canal/i);
  assert.match(proposalDelivery?.recommendedAction || "", /não envie.*outra vez/i);
  const proposalResponse = inbox.items.find((item) => item.kind === "proposal_response");
  assert.equal(proposalResponse?.title, "Pedido de negociação");
  assert.equal(proposalResponse?.sourceText, "Consegue melhorar o valor?");
  assert.equal(proposalResponse?.sourceMessageId, "original-message");
  assert.match(proposalResponse?.detail || "", /melhorar o valor/i);
  assert.match(proposalResponse?.recommendedAction || "", /mensagem original/i);
  const proposalOutcome = inbox.items.find((item) => item.kind === "proposal_outcome");
  assert.equal(proposalOutcome?.title, "Confirmar aceite comercial");
  assert.equal(proposalOutcome?.proposalOutcome, "accepted");
  assert.match(proposalOutcome?.reviewRevision || "", /^\d+:\d+$/);
  assert.match(proposalOutcome?.recommendedAction || "", /confirme separadamente/i);
  const proposalNegotiation = inbox.items.find((item) => item.kind === "proposal_negotiation");
  assert.equal(proposalNegotiation?.title, "Preparar contraproposta");
  assert.equal(proposalNegotiation?.suggestedValue, 1500);
  assert.equal(proposalNegotiation?.proposalValidUntil, "2026-12-31");
  assert.match(proposalNegotiation?.detail || "", /1\.400/);
});

test("the operation inbox never mixes another tenant with equal case and action IDs", async () => {
  const other = `other-${suffix}`;
  const otherCase = adminDb.collection("commercial_cases_v1").doc(digest(other, caseId));
  await otherCase.set({ tenantId: other, caseId, primaryChatId: "other-chat", version: 1 });
  await otherCase.collection("actions").doc("approval").set({ commercialActionSchema: 1, tenantId: other,
    caseId, actionId: "approve-action", chatId: "other-chat", kind: "send_text", authority: "propose",
    status: "proposed", updatedAt: new Date() });
  try {
    const inbox = await getCommercialOperationInbox({ tenantId });
    assert.equal(inbox.items.some((item) => item.chatId === "other-chat"), false);
  } finally { await adminDb.recursiveDelete(otherCase); }
});

test("a supervised reply quotes only the customer message linked to its action", async () => {
  const messageId = `source-${suffix}`, sourceId = `message:${messageId}`;
  const proof = caseRef.collection("events").doc(digest(sourceId));
  const message = adminDb.collection("messages").doc(messageId);
  const action = { tenantId, caseId, chatId, actionId: `decision-${digest(sourceId)}`, caseVersion: 3 } as CommercialAction;
  try {
    await proof.set({ tenantId, caseId, sourceId, kind: "customer_message", version: 2, referenceId: messageId });
    await message.set({ tenantId, chatId, sender: "client", text: "Quais são os horários disponíveis?" });
    await adminDb.collection("messages").doc(`unrelated-${suffix}`).set({ tenantId, chatId, sender: "client", text: "Outra mensagem." });
    const source = await getApprovalSource(action);
    assert.equal(source?.sourceText, "Quais são os horários disponíveis?");
    assert.match(source?.href ?? "", new RegExp(`[&]messageId=${messageId}$`));
    await message.update({ chatId: "another-chat" });
    assert.equal(await getApprovalSource(action), undefined);
  } finally {
    await Promise.all([proof.delete(), message.delete(), adminDb.collection("messages").doc(`unrelated-${suffix}`).delete()]);
  }
});

test("a seller cannot read another person's operational inbox through a stale chat assignment", async () => {
  const viewer: TenantMembership = { id: "viewer", tenantId, userId: "seller", status: "active",
    role: "client", isDefault: false, capabilities: ["respond_inbox"] };
  const chat = adminDb.collection("chats").doc(chatId);
  const channel = adminDb.collection("tenant_channels").doc(`personal-${suffix}`);
  await chat.set({ tenantId, channelId: channel.id, assignedTo: viewer.userId });
  await channel.set({ tenantId, channelScope: "personal", ownerUserId: "other-seller" });
  try {
    assert.equal((await getCommercialOperationInbox({ tenantId, viewer })).counts.total, 0);
    await channel.update({ ownerUserId: viewer.userId });
    assert.ok((await getCommercialOperationInbox({ tenantId, viewer })).counts.total > 0);
  } finally {
    await Promise.all([chat.delete(), channel.delete()]);
  }
});
