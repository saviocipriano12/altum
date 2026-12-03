import assert from "node:assert/strict";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { extractCurrentIntakeMemory } = await import("../lib/server/commercial-os/intake-memory.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-memory-${suffix}`, chatId = `chat-memory-${suffix}`;
const messages: string[] = [];

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1",
    "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  await Promise.all([adminDb.collection("chats").doc(chatId).delete(),
    ...messages.map((messageId) => adminDb.collection("messages").doc(messageId).delete())]);
  await adminDb.terminate();
});

async function customer(name: string, text: string) {
  const messageId = `${name}-${suffix}`;
  messages.push(messageId);
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, sender: "client", text });
  await recordRoutedCommercialEvent({ tenantId, chatId, sourceId: `message:${messageId}`,
    kind: "customer_message", referenceId: messageId });
}

test("plan fields become cited memory and a retry replays the stored extraction", async () => {
  await adminDb.collection("chats").doc(chatId).set({ tenantId });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Shop", businessType: "retail",
    roles: [{ roleId: "sdr", assignees: [{ kind: "agent", id: "sdr" }],
      actions: { send_text: "execute", send_media: "deny" } }],
    intakeFields: [
      { fieldId: "size", label: "Tamanho", question: "Qual tamanho você usa?", required: true },
      { fieldId: "city", label: "Cidade", question: "De qual cidade você fala?", required: false },
    ] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await customer("first", "Eu uso tamanho G e sou de Belo Horizonte");
  let calls = 0;
  const first = await extractCurrentIntakeMemory({ tenantId, caseId: chatId }, async () => {
    calls++;
    return { model: "test", candidates: [{ fieldId: "size", quote: "G" },
      { fieldId: "city", quote: "Belo Horizonte" }] };
  });
  assert.deepEqual(first, { status: "completed", count: 2 });
  assert.equal(calls, 1);
  const context = await getCommercialCaseContext({ tenantId, caseId: chatId });
  assert.deepEqual(context.facts.map((fact) => [fact.key, fact.value, fact.evidenceSourceId]).sort(), [
    ["city", "Belo Horizonte", `message:first-${suffix}`],
    ["size", "G", `message:first-${suffix}`],
  ]);
  assert.deepEqual(await extractCurrentIntakeMemory({ tenantId, caseId: chatId }, async () => {
    throw new Error("model_must_not_run_twice");
  }), { status: "completed", count: 0 });
  await customer("correction", "Na verdade tamanho M");
  assert.deepEqual(await extractCurrentIntakeMemory({ tenantId, caseId: chatId }, async () => ({
    model: "test", candidates: [{ fieldId: "size", quote: "M" }],
  })), { status: "completed", count: 1 });
  const revised = await getCommercialCaseContext({ tenantId, caseId: chatId });
  assert.equal(revised.facts.find((fact) => fact.key === "size")?.value, "M");
  assert.equal(revised.facts.find((fact) => fact.key === "city")?.value, "Belo Horizonte");
  await customer("invalid", "Prefiro azul");
  await assert.rejects(() => extractCurrentIntakeMemory({ tenantId, caseId: chatId }, async () => ({
    model: "test", candidates: [{ fieldId: "size", quote: "XXL" }],
  })), /invalid_memory_extraction/);
  assert.equal((await getCommercialCaseContext({ tenantId, caseId: chatId })).facts
    .find((fact) => fact.key === "size")?.value, "M");
  await customer("partial-word", "Quero camisa do Galo");
  await assert.rejects(() => extractCurrentIntakeMemory({ tenantId, caseId: chatId }, async () => ({
    model: "test", candidates: [{ fieldId: "size", quote: "G" }],
  })), /invalid_memory_extraction/);
  await customer("stale-source", "Agora quero tamanho P");
  assert.deepEqual(await extractCurrentIntakeMemory({ tenantId, caseId: chatId }, async () => {
    await customer("newer-source", "Mudei para tamanho GG");
    return { model: "test", candidates: [{ fieldId: "size", quote: "P" }] };
  }), { status: "stale", count: 0 });
  assert.equal((await getCommercialCaseContext({ tenantId, caseId: chatId })).facts
    .find((fact) => fact.key === "size")?.value, "M");
});
