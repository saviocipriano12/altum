import assert from "node:assert/strict";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: projectId,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId,
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { getCommercialCase, recordCommercialEvent, transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-${suffix}`;
const caseId = `case-${suffix}`;

after(async () => {
  const cases = await adminDb.collection("commercial_cases_v1").where("tenantId", "==", tenantId).get();
  for (const row of cases.docs) await adminDb.recursiveDelete(row.ref);
  const claims = await adminDb.collection("commercial_source_claims_v1").where("tenantId", "==", tenantId).get();
  for (const row of claims.docs) await row.ref.delete();
  await adminDb.terminate();
});

test("same inbound event is recorded once under concurrency", async () => {
  const input = { tenantId, caseId, sourceId: "wa:message-1", kind: "customer_message" as const, referenceId: "message-1" };
  const results = await Promise.all(Array.from({ length: 8 }, () => recordCommercialEvent(input)));
  assert.equal(results.filter((result) => result.status === "created").length, 1);
  assert.equal(results.filter((result) => result.status === "duplicate").length, 7);
  const current = await getCommercialCase({ tenantId, caseId });
  assert.equal(current?.version, 1);
  assert.equal(current?.owner, null);
  await assert.rejects(() => recordCommercialEvent({ ...input, referenceId: "other-message" }), /source_event_conflict/);
  await assert.rejects(() => recordCommercialEvent({ ...input, caseId: `other-${caseId}` }), /source_case_conflict/);
});

test("concurrent transfers produce exactly one owner", async () => {
  const commands = ["seller-a", "seller-b"].map((id) => transferCommercialCase({
    tenantId, caseId, transferId: `transfer-${id}`, expectedVersion: 1,
    to: { kind: "human", id }, reason: "Customer requested a seller",
  }));
  const results = await Promise.allSettled(commands);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected" && /stale_case_version/.test(String(result.reason))).length, 1);
  const current = await getCommercialCase({ tenantId, caseId });
  assert.equal(current?.version, 2);
  assert.ok(["seller-a", "seller-b"].includes(current?.owner?.id ?? ""));
  const winner = results.find((result): result is PromiseFulfilledResult<Awaited<typeof commands[number]>> => result.status === "fulfilled");
  assert.ok(winner);
  const replay = await transferCommercialCase({ tenantId, caseId, transferId: `transfer-${winner.value.owner.id}`,
    expectedVersion: 1, to: winner.value.owner, reason: "Customer requested a seller" });
  assert.equal(replay.status, "duplicate");
  assert.equal((await getCommercialCase({ tenantId, caseId }))?.version, 2);
});

test("tenant and case boundaries reject invalid identifiers and do not leak state", async () => {
  assert.equal(await getCommercialCase({ tenantId: `other-${tenantId}`, caseId }), null);
  assert.equal(await getCommercialCase({ tenantId, caseId: `other-${caseId}` }), null);
  await assert.rejects(() => recordCommercialEvent({ tenantId: "../other", caseId, sourceId: "x", kind: "system_event", referenceId: "x" }), /invalid_tenant_id/);
  await assert.rejects(() => transferCommercialCase({ tenantId, caseId: "missing", transferId: "x", expectedVersion: 1,
    to: { kind: "agent", id: "sdr" }, reason: "handoff" }), /case_not_found/);
});
