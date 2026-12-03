import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { recordCommercialEvent, transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } = await import("../lib/server/commercial-os/operating-plan.ts");
const { createCommercialSpecialistTask } = await import("../lib/server/commercial-os/specialist-tasks.ts");
const { runCatalogSpecialistTask } = await import("../lib/server/commercial-os/catalog-specialist.ts");
const { runPendingCatalogTask } = await import("../lib/server/commercial-os/catalog-worker.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `catalog-task-${suffix}`;
const owner = { kind: "agent" as const, id: "reception" };
const connectionId = `shop-${suffix}`;
const secondConnectionId = `shop-2-${suffix}`;
const messageIds: string[] = [];

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1", "commercial_operating_plan_heads_v1"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  await adminDb.collection("ecommerce_connections").doc(connectionId).delete();
  await adminDb.collection("ecommerce_connections").doc(secondConnectionId).delete();
  await Promise.all(messageIds.map((id) => adminDb.collection("messages").doc(id).delete()));
  await adminDb.terminate();
});

async function setup(caseId: string) {
  const sourceId = `message-${caseId}`;
  messageIds.push(sourceId);
  await adminDb.collection("messages").doc(sourceId).set({ tenantId, sender: "client", text: "Quero camisa do Galo" });
  await recordCommercialEvent({ tenantId, caseId, sourceId, kind: "customer_message", referenceId: sourceId });
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`, expectedVersion: 1,
    to: owner, reason: "Atendimento ativo" });
  await createCommercialSpecialistTask({ tenantId, caseId, taskId: `task-${caseId}`, sourceId,
    roleId: "catalog", request: "Consultar camisa do Galo", requestedBy: owner, expectedVersion: 2,
    planVersionId: "v1", planRevision: 1 });
  return { tenantId, caseId, taskId: `task-${caseId}`, connectionId, searchQuery: "Atlético Mineiro" };
}

test("catalog specialist persists scoped live evidence once and rejects a changed search", async () => {
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Store", businessType: "retail",
    roles: [{ roleId: "catalog", assignees: [{ kind: "agent", id: "catalog" }],
      actions: { send_text: "deny", send_media: "deny" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await adminDb.collection("ecommerce_connections").doc(connectionId).set({ tenantId, provider: "shopify", status: "active",
    storeId: "fictitious-catalog.myshopify.com" });
  const input = await setup(`happy-${suffix}`);
  let calls = 0;
  const lookup = async ({ connectionId: selected, query }: { connectionId: string; tenantId: string; query: string }) => {
    calls++;
    assert.equal(selected, connectionId);
    assert.equal(query, "Atlético Mineiro");
    return { source: "shopify_live" as const, connectionId, checkedAt: new Date().toISOString(), currency: "BRL",
      productsComplete: true, products: [] };
  };
  const first = await runCatalogSpecialistTask(input, adminDb, lookup);
  assert.equal(first.status, "completed");
  assert.equal(first.evidence.searchState, "no_results");
  const second = await runCatalogSpecialistTask(input, adminDb, lookup);
  assert.equal(second.status, "duplicate");
  assert.equal(calls, 1);
  await assert.rejects(() => runCatalogSpecialistTask({ ...input, searchQuery: "Flamengo" }, adminDb, lookup),
    /catalog_task_result_conflict/);
});

test("new customer activity invalidates a pending specialist result", async () => {
  const input = await setup(`stale-${suffix}`);
  await recordCommercialEvent({ tenantId, caseId: input.caseId, sourceId: `new-${input.caseId}`,
    kind: "customer_message", referenceId: `new-${input.caseId}` });
  await assert.rejects(() => runCatalogSpecialistTask(input, adminDb, async () => ({
    source: "shopify_live", connectionId, checkedAt: new Date().toISOString(), currency: "BRL",
    productsComplete: true, products: [],
  })), /stale_catalog_task/);
  const task = (await adminDb.collection("commercial_cases_v1").doc(hash(tenantId, input.caseId))
    .collection("tasks").doc(hash(input.taskId)).get()).data();
  assert.equal(task?.status, "pending");
  assert.equal(task?.result, undefined);
});

test("a connection from another tenant is never queried", async () => {
  const input = await setup(`scope-${suffix}`);
  let called = false;
  await adminDb.collection("ecommerce_connections").doc(connectionId).update({ tenantId: "other-tenant" });
  await assert.rejects(() => runCatalogSpecialistTask(input, adminDb, async () => {
    called = true;
    throw new Error("should_not_call");
  }), /catalog_connection_unavailable/);
  assert.equal(called, false);
  await adminDb.collection("ecommerce_connections").doc(connectionId).update({ tenantId });
});

test("catalog search discards results from a shop changed while the lookup is running", async () => {
  const input = await setup(`changed-shop-${suffix}`);
  const connection = adminDb.collection("ecommerce_connections").doc(connectionId);
  try {
    await assert.rejects(() => runCatalogSpecialistTask(input, adminDb, async () => {
      await connection.update({ storeId: "fictitious-replacement.myshopify.com" });
      return { source: "shopify_live", connectionId, checkedAt: new Date().toISOString(),
        currency: "BRL", productsComplete: true, products: [] };
    }), /catalog_connection_changed/);
    const context = await getCommercialCaseContext({ tenantId, caseId: input.caseId }, adminDb);
    assert.equal(context.events.some((event) => event.kind === "specialist_result"), false);
  } finally {
    await connection.update({ storeId: "fictitious-catalog.myshopify.com" });
  }
});

test("catalog worker chooses the only active tenant store and interprets the customer request", async () => {
  const input = await setup(`worker-${suffix}`);
  const result = await runPendingCatalogTask({ tenantId, caseId: input.caseId, taskId: input.taskId }, {
    db: adminDb,
    interpret: async ({ customerText, specialistRequest }) => {
      assert.equal(customerText, "Quero camisa do Galo");
      assert.equal(specialistRequest, "Consultar camisa do Galo");
      return "Atlético Mineiro";
    },
    lookup: async ({ connectionId: selected, query }) => {
      assert.equal(selected, connectionId);
      assert.equal(query, "Atlético Mineiro");
      return { source: "shopify_live", connectionId, checkedAt: new Date().toISOString(),
        currency: "BRL", productsComplete: true, products: [] };
    },
  });
  assert.equal(result.status, "completed");
  assert.equal(result.evidence.searchQuery, "Atlético Mineiro");
});

test("multiple active tenant stores stop the specialist before interpretation or lookup", async () => {
  const input = await setup(`multiple-${suffix}`);
  await adminDb.collection("ecommerce_connections").doc(secondConnectionId)
    .set({ tenantId, provider: "shopify", status: "active" });
  let called = false;
  const outcome = await runPendingCatalogTask({ tenantId, caseId: input.caseId, taskId: input.taskId }, {
    db: adminDb, interpret: async () => { called = true; return "Galo"; },
  });
  assert.equal(called, false);
  assert.equal(outcome.evidence.source, "catalog_blocked");
  assert.equal(outcome.evidence.reasonCode, "connection_ambiguous");
  const context = await getCommercialCaseContext({ tenantId, caseId: input.caseId }, adminDb);
  assert.equal(context.events.at(-1)?.kind, "specialist_result");
  assert.equal(context.events.at(-1)?.specialistResult?.source, "catalog_blocked");
  await adminDb.collection("ecommerce_connections").doc(secondConnectionId).delete();
});

test("an unsearchable request becomes an explicit clarification result", async () => {
  const input = await setup(`clarify-${suffix}`);
  const outcome = await runPendingCatalogTask({ tenantId, caseId: input.caseId, taskId: input.taskId }, {
    db: adminDb, interpret: async () => "",
  });
  assert.equal(outcome.evidence.source, "catalog_blocked");
  assert.equal(outcome.evidence.status, "needs_clarification");
  assert.equal(outcome.evidence.reasonCode, "missing_search_query");
  const again = await runPendingCatalogTask({ tenantId, caseId: input.caseId, taskId: input.taskId }, {
    db: adminDb, interpret: async () => { throw new Error("should_not_run_again"); },
  });
  assert.equal(again.status, "duplicate");
});
