import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
process.env.COMMERCE_SYNC_TOKEN = "fictitious-l32-scheduler";
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { enqueueConversationCommercialObservation, processConversationCommercialObservationJobs } = await import("../lib/server/crm/conversation-observation-queue");
const { GET } = await import("../app/api/internal/jobs/commerce/sync/route");
const { allTenantModules } = await import("../lib/tenant-entitlements");

test("CRM reaches a due observation beyond four bounded pages without processing future work", async () => {
  const id = "l32_" + randomUUID(), tenantId = id + "_tenant", leadId = id + "_lead", chatId = id + "_chat", messageId = id + "_message";
  const lead = adminDb.collection("leads").doc(leadId);
  await Promise.all([
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId }),
    lead.set({ tenantId, nome: "Fictitious Lead", status: "novo", stage: "captado", pipelineStage: "captado", createdAt: new Date() }),
    adminDb.collection("chats").doc(chatId).set({ tenantId, leadId, channel: "whatsapp", createdAt: new Date() }),
    adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, leadId, sender: "client", text: "Quero uma proposta para minha empresa em Recife", createdAt: new Date() }),
  ]);
  const { jobId } = await enqueueConversationCommercialObservation({ tenantId, chatId, messageId, source: "inbound_message" });
  const jobs = adminDb.collection("crm_observation_jobs"), batch = adminDb.batch();
  for (let index = 0; index < 405; index++) {
    batch.set(jobs.doc(`a_${id}_${String(index).padStart(3, "0")}`), {
      tenantId, chatId, messageId, status: "ready", dueAt: new Date(Date.now() + 3_600_000),
    });
  }
  await batch.commit();
  const first = await processConversationCommercialObservationJobs({ limit: 1 });
  assert.equal(first.processed, 0);
  assert.equal((await jobs.doc(jobId).get()).get("status"), "ready");
  const second = await processConversationCommercialObservationJobs({ limit: 1 });
  assert.equal(second.results[0]?.jobId, jobId);
  assert.equal(second.results[0]?.status, "completed");
  assert.equal((await lead.get()).get("aiLastConversationMessageId"), messageId);
  const future = (await jobs.where("tenantId", "==", tenantId).get()).docs.filter(doc => doc.id !== jobId);
  assert.equal(future.length, 405);
  assert(future.every(doc => doc.get("status") === "ready" && doc.get("attempts") === undefined));
});

test("Commerce reaches due active connections and keeps the next unconsumed candidate", async () => {
  const id = "l32_" + randomUUID(), tenantId = id + "_tenant";
  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ status: "active", billingStatus: "active" }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: allTenantModules(true), limits: {} }),
  ]);
  const connections = adminDb.collection("ecommerce_connections"), batch = adminDb.batch();
  for (let index = 0; index < 170; index++) {
    batch.set(connections.doc(`a_${id}_${String(index).padStart(3, "0")}`), {
      tenantId, provider: "shopify", status: "disabled",
    });
  }
  const firstId = "z_" + id + "_one", secondId = "z_" + id + "_two";
  const domains = new Map([[firstId, "l32-" + randomUUID() + ".myshopify.com"], [secondId, "l32-" + randomUUID() + ".myshopify.com"]]);
  for (const [connectionId, domain] of domains) {
    batch.set(connections.doc(connectionId), { tenantId, provider: "shopify", status: "active",
      storeId: domain, storeUrl: "https://" + domain, apiCredentials: { accessToken: "fictitious-only" }, lastSyncAt: new Date(0) });
  }
  await batch.commit();
  const originalFetch = globalThis.fetch, originalLookup = dns.lookup;
  const hosts = new Set(domains.values()), calls: string[] = [];
  dns.lookup = (async (host: string, options: { all?: boolean }) => hosts.has(host)
    ? options?.all ? [{ address: "203.0.113.24", family: 4 }] : { address: "203.0.113.24", family: 4 }
    : Reflect.apply(originalLookup, dns, [host, options])) as typeof dns.lookup;
  syncBuiltinESMExports();
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return originalFetch(input, init);
    assert(hosts.has(url.hostname));
    assert.equal(init?.method, "POST");
    calls.push(url.hostname);
    const { query } = JSON.parse(String(init?.body));
    if (String(query).includes("AltumCommerceSync")) return Response.json({ data: { products: { nodes: [] }, orders: { nodes: [] } } });
    assert(String(query).includes("AltumAbandonedCheckouts"));
    return Response.json({ data: { abandonedCheckouts: { nodes: [] } } });
  };
  const tick = () => GET(new Request("http://127.0.0.1/api/internal/jobs/commerce/sync?connectionLimit=1", {
    headers: { authorization: "Bearer fictitious-l32-scheduler" },
  }));
  try {
    for (const [connectionId, domain] of domains) {
      const response = await tick(), payload = await response.json();
      assert.equal(response.status, 200);
      assert.equal(payload.summary.completed, 1);
      assert.equal(payload.results[0].connectionId, connectionId);
      assert(calls.includes(domain));
      assert((await connections.doc(connectionId).get()).get("lastSyncAt").toMillis() > 0);
    }
    assert.equal(new Set(calls).size, 2);
  } finally {
    globalThis.fetch = originalFetch;
    dns.lookup = originalLookup;
    syncBuiltinESMExports();
  }
});

after(async () => { await adminDb.terminate(); });
