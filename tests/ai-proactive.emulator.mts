import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^(?:127\.0\.0\.1|localhost):\d+$/);
const projectId = `demo-proactive-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId, GCLOUD_PROJECT: projectId,
  FIREBASE_CONFIG: JSON.stringify({ projectId }), FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
});

const { generateAiProactiveRecommendation } = await import("../lib/ai-proactive-intelligence.ts");
const { persistAiProactiveRecommendation, reviewAiProactiveRecommendation } = await import("../lib/server/ai/proactive-store.ts");
const { evaluateAndPersistLeadProactivity, scanAiProactiveRecommendations } = await import("../lib/server/ai/proactive-processor.ts");
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const now = Date.UTC(2026, 9, 12, 12);

after(async () => {
  try {
    const collections = await adminDb.listCollections();
    const documents = (await Promise.all(collections.map(collection => collection.listDocuments()))).flat();
    const batch = adminDb.batch();
    documents.forEach(ref => batch.delete(ref));
    await batch.commit();
  } finally {
    await adminDb.terminate();
  }
});

test("recomendacao proativa e idempotente, isolada e sem texto de conversa", async () => {
  const item = generateAiProactiveRecommendation({ tenantId: "tenant-a", leadId: "lead-a", nowMs: now, score: 90, lastInteractionAtMs: now - 48 * 3_600_000 })!;
  const first = await persistAiProactiveRecommendation(item, "operator-a");
  const replay = await persistAiProactiveRecommendation(item, "operator-a");
  assert.equal(first.status, "created");
  assert.equal(replay.status, "duplicate");
  const stored = await adminDb.collection("ai_proactive_recommendations").doc(item.fingerprint).get();
  assert.equal(stored.data()?.tenantId, "tenant-a");
  assert.equal(stored.data()?.leadId, "lead-a");
  assert.equal(JSON.stringify(stored.data()).includes("messageText"), false);
  await assert.rejects(() => persistAiProactiveRecommendation({ ...item, tenantId: "tenant-b" }, "operator-b"), /scope_conflict/);
});

test("entrada invalida nao persiste", async () => {
  await assert.rejects(() => persistAiProactiveRecommendation({} as never, "operator"), /invalid_proactive/);
});

test("job varre tenant habilitado, pagina leads e registra recibo sem efeito externo", async () => {
  await adminDb.collection("tenant_settings").doc("tenant-job").set({ tenantId: "tenant-job", ai: { enabled: true, proactiveEnabled: true }, timezone: "America/Sao_Paulo" });
  await adminDb.collection("leads").doc("lead-job").set({ tenantId: "tenant-job", status: "open", score: 88, lastInteractionAt: new Date(now - 48 * 3_600_000) });
  const result = await scanAiProactiveRecommendations({ tenantLimit: 20, leadLimit: 20, nowMs: now });
  assert.equal(result.externalEffects, 0);
  assert.ok(result.tenantsEnabled >= 1);
  assert.ok(result.leadsScanned >= 1);
  assert.ok(result.created >= 1);
  const recommendations = await adminDb.collection("ai_proactive_recommendations").where("tenantId", "==", "tenant-job").get();
  assert.equal(recommendations.size, 1);
  const receipt = await adminDb.collection("ai_proactive_scan_runs").doc(result.runId).get();
  assert.equal(receipt.data()?.externalEffects, 0);
});

test("revisao e transacional, exige ordem valida e grava somente resultado fechado", async () => {
  const reviewTime = Date.now();
  await adminDb.collection("leads").doc("lead-review").set({ tenantId: "tenant-review" });
  const item = generateAiProactiveRecommendation({ tenantId: "tenant-review", leadId: "lead-review", nowMs: reviewTime, score: 91, lastInteractionAtMs: reviewTime - 48 * 3_600_000 })!;
  await persistAiProactiveRecommendation(item, "operator-a");
  await assert.rejects(() => reviewAiProactiveRecommendation({ tenantId: "tenant-review", recommendationId: item.fingerprint, action: "complete", outcome: "positive", reviewedBy: "operator-a" }), /invalid_proactive_transition/);
  const accepted = await reviewAiProactiveRecommendation({ tenantId: "tenant-review", recommendationId: item.fingerprint, action: "accept", reviewedBy: "operator-a" });
  assert.equal(accepted.status, "accepted");
  const completed = await reviewAiProactiveRecommendation({ tenantId: "tenant-review", recommendationId: item.fingerprint, action: "complete", outcome: "positive", reviewedBy: "operator-a" });
  assert.equal(completed.status, "completed");
  const stored = (await adminDb.collection("ai_proactive_recommendations").doc(item.fingerprint).get()).data();
  assert.equal(stored?.outcome, "positive");
  assert.equal("outcomeNote" in (stored || {}), false);
  await assert.rejects(() => reviewAiProactiveRecommendation({ tenantId: "tenant-other", recommendationId: item.fingerprint, action: "dismiss", reviewedBy: "operator-b" }), /scope_invalid/);
});

test("a buyer reply invalidates an earlier follow-up and a new silence can qualify later", async () => {
  const tenantId = "TenantFollowUp";
  const leadId = "LeadFollowUp";
  const reviewTime = Date.now();
  const hour = 3_600_000;
  await adminDb.collection("leads").doc(leadId).set({
    tenantId, score: 88, lastInteractionAt: new Date(reviewTime - 48 * hour),
  });
  const chat = adminDb.collection("chats").doc("proactive-follow-up-chat");
  await chat.set({ tenantId, leadId, lastMessageTime: new Date(reviewTime - 26 * hour) });
  const evaluate = (nowMs: number) => evaluateAndPersistLeadProactivity({ tenantId, leadId, createdBy: "job", nowMs });
  const first = await evaluate(reviewTime);
  assert.equal(first.recommendation?.status, "suggested");
  assert.equal(first.recommendation?.leadId, leadId);
  assert.equal(first.recommendation?.tenantId, tenantId);
  const recommendationId = first.recommendation!.id;
  const review = () => reviewAiProactiveRecommendation({ tenantId, recommendationId, action: "accept", reviewedBy: "operator" });
  await chat.update({ lastInboundOccurredAtMs: reviewTime + 1_000 });
  assert.equal((await evaluate(reviewTime + 2_000)).reason, "no_relevant_signal");
  await assert.rejects(review, /stale_proactive_recommendation/);
  const later = await evaluate(reviewTime + 25 * hour);
  assert.equal(later.recommendation?.status, "suggested");
  assert.notEqual(later.recommendation?.id, recommendationId);
});
