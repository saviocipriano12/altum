import assert from "node:assert/strict";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });

const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { recordCaseFact, getCaseFacts } = await import("../lib/server/commercial-os/case-facts.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-facts-${suffix}`, chatId = `chat-facts-${suffix}`;
const messageIds = ["first", "correction", "operator", "assistant", "new-customer"].map((name) => `${name}-${suffix}`);

after(async () => {
  const cases = await adminDb.collection("commercial_cases_v1").where("tenantId", "==", tenantId).get();
  for (const row of cases.docs) await adminDb.recursiveDelete(row.ref);
  const claims = await adminDb.collection("commercial_source_claims_v1").where("tenantId", "==", tenantId).get();
  for (const row of claims.docs) await row.ref.delete();
  const routes = await adminDb.collection("commercial_conversation_routes_v1").where("tenantId", "==", tenantId).get();
  for (const row of routes.docs) await adminDb.recursiveDelete(row.ref);
  await Promise.all([adminDb.collection("chats").doc(chatId).delete(),
    ...messageIds.map((messageId) => adminDb.collection("messages").doc(messageId).delete())]);
  await adminDb.terminate();
});

async function message(index: number, sender: "client" | "agent", text: string, aiGenerated = false) {
  const messageId = messageIds[index];
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, sender, text, aiGenerated });
  return recordRoutedCommercialEvent({ tenantId, chatId, sourceId: `message:${messageId}`,
    kind: sender === "client" ? "customer_message" : aiGenerated ? "assistant_message" : "human_message",
    referenceId: messageId });
}

test("facts keep evidence and corrections without rewriting history", async () => {
  await adminDb.collection("chats").doc(chatId).set({ tenantId });
  await message(0, "client", "Quero uma camisa do Galo");
  const inferred = { tenantId, caseId: chatId, key: "product.team", value: "Atlético Mineiro", mode: "inferred" as const,
    revisionId: "r1", evidenceSourceId: `message:${messageIds[0]}`, expectedCaseVersion: 1 };
  assert.equal((await recordCaseFact(inferred)).status, "recorded");
  assert.equal((await recordCaseFact(inferred)).status, "duplicate");
  await message(1, "client", "Na verdade é a do Flamengo");
  const stated = { ...inferred, value: "Flamengo", mode: "stated" as const, revisionId: "r2",
    evidenceSourceId: `message:${messageIds[1]}`, expectedCaseVersion: 3 };
  await recordCaseFact(stated);
  await assert.rejects(() => recordCaseFact({ ...stated, value: "Cruzeiro" }), /fact_revision_conflict/);
  await message(2, "agent", "Confirmei com o cliente: Flamengo");
  const human = { ...stated, mode: "human_correction" as const, revisionId: "r3",
    evidenceSourceId: `message:${messageIds[2]}`, expectedCaseVersion: 5 };
  await recordCaseFact(human);
  const facts = await getCaseFacts({ tenantId, caseId: chatId });
  assert.equal(facts.length, 1);
  assert.equal(facts[0].value, "Flamengo");
  assert.equal(facts[0].mode, "human_correction");
  const context = await getCommercialCaseContext({ tenantId, caseId: chatId });
  assert.equal(context.facts[0].value, "Flamengo");
  assert.equal(context.events.length, 3);
  const revisions = await adminDb.collectionGroup("revisions").where("tenantId", "==", tenantId).get();
  assert.equal(revisions.size, 3);
  await assert.rejects(() => recordCaseFact({ ...inferred, revisionId: "late", expectedCaseVersion: 6 }), /stale_fact_evidence/);
  await assert.rejects(() => recordCaseFact({ ...human, revisionId: "other-tenant", tenantId: `other-${tenantId}` }), /case_not_found/);
});

test("assistant output is not accepted as source evidence for a customer fact", async () => {
  await message(3, "agent", "Talvez você queira a camisa do Galo", true);
  await assert.rejects(() => recordCaseFact({ tenantId, caseId: chatId, key: "product.team", value: "Galo",
    mode: "inferred", revisionId: "from-ai", evidenceSourceId: `message:${messageIds[3]}`, expectedCaseVersion: 7 }),
  /invalid_fact_evidence_kind/);
  assert.equal((await getCaseFacts({ tenantId, caseId: chatId }))[0].value, "Flamengo");
});

test("a later automatic extraction cannot overwrite a human correction", async () => {
  await message(4, "client", "Quero ver outra camisa");
  await assert.rejects(() => recordCaseFact({ tenantId, caseId: chatId, key: "product.team",
    value: "Cruzeiro", mode: "stated", revisionId: "automatic-after-human",
    evidenceSourceId: `message:${messageIds[4]}`, expectedCaseVersion: 8 }),
  /fact_requires_human_correction/);
  assert.equal((await getCaseFacts({ tenantId, caseId: chatId }))[0].value, "Flamengo");
});
