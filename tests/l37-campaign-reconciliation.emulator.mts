import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { admitCampaignRun } = await import("../lib/server/campaign-run-admission");
const { campaignDeliveryId, campaignRecipientRequestId } = await import("../lib/server/campaign-recipient-contract");
const { createChatOutboundIdentity } = await import("../lib/server/chat-outbound-idempotency");
const { normalizeOutboundCampaign, processOutboundCampaignJobs } = await import("../lib/server/outbound-campaigns");

const originalFetch = globalThis.fetch;
let externalAttempts = 0;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === "127.0.0.1") return originalFetch(input, options);
  externalAttempts++;
  throw new Error("Reconciliation must never use a provider");
};

async function fixture(count: number, withTracking: boolean) {
  const tenantId = "l37_" + randomUUID(), campaignId = tenantId + "_campaign";
  const leadIds = Array.from({ length: count }, (_, i) => tenantId + "_lead_" + i);
  const campaign = adminDb.collection("outbound_campaigns").doc(campaignId);
  await campaign.create({ tenantId, name: "Fictitious campaign", status: "active", channelId: tenantId + "_channel" });
  const initial = await campaign.get();
  const due = new Date(Date.now() - 60_000).toISOString();
  const summary = { sent: 0, skipped: 0, failed: 0, pending: count, selectedByLimit: count, totalMatched: count };
  const { runId } = await admitCampaignRun({ tenantId, campaignId, clientRequestId: "l37-fictitious-" + tenantId,
    actor: { id: tenantId + "_operator", name: "Fictitious operator" }, plan: async () => ({
      campaign: normalizeOutboundCampaign({ id: campaignId, data: initial.data()! }), campaignVersion: initial.updateTime!,
      queued: count, scheduledAt: due, summary, jobs: [{ leadIds, dueAt: due }],
    }) });
  const run = adminDb.collection("outbound_campaign_runs").doc(runId);
  const batch = adminDb.collection("outbound_campaign_jobs").doc(runId + "_0");
  await Promise.all([
    campaign.update({ lastRunSummary: summary }),
    run.update({ status: "running", summary }),
    batch.update({ status: "delivery_pending", dispatchSummary: summary, ...(withTracking ? { pendingLeadIds: leadIds } : {}) }),
  ]);
  async function recovered(index: number, wrongJobReceipt = false) {
    const leadId = leadIds[index], chatId = leadId + "_chat", externalId = "wamid.fictitious." + leadId;
    const deliveryId = campaignDeliveryId(tenantId, runId, leadId);
    const identity = createChatOutboundIdentity({ tenantId, chatId, clientRequestId: campaignRecipientRequestId(tenantId, runId, leadId) });
    await Promise.all([
      adminDb.collection("outbound_campaign_deliveries").doc(deliveryId).set({ tenantId, campaignId, runId, leadId, chatId,
        outboundJobId: identity.jobId, localMessageId: identity.messageId, metaMessageId: externalId, sentAt: new Date(), status: "sent" }),
      adminDb.collection("chat_outbound_jobs").doc(identity.jobId).set({ tenantId, chatId, messageId: identity.messageId,
        externalMessageId: wrongJobReceipt ? "wamid.other" : externalId, campaignDeliveryId: deliveryId, status: "completed", kind: "campaign_delivery" }),
    ]);
  }
  return { run, batch, campaign, leadIds, runId, tenantId, recovered, due };
}

test("one recovered recipient closes its batch and run exactly once without dispatch", async () => {
  const f = await fixture(1, false);
  await f.recovered(0);
  const tick = () => processOutboundCampaignJobs({ tenantId: f.tenantId, runId: f.runId, limit: 1 });
  const results = await Promise.all([tick(), tick()]);
  assert.equal(results.reduce((total, result) => total + result.processed, 0), 1);
  const [batch, run, campaign] = await adminDb.getAll(f.batch, f.run, f.campaign);
  assert.equal(batch.get("status"), "completed");
  assert.equal(run.get("status"), "completed");
  assert.equal(run.get("summary.sent"), 1);
  assert.equal(run.get("summary.pending"), 0);
  assert.equal(run.get("completedJobs"), 1);
  assert.equal(campaign.get("lastRunSummary.sent"), 1);
  assert.equal(campaign.get("lastRunSummary.pending"), 0);
  assert.equal(campaign.get("activeRunId"), null);
  assert.equal((await tick()).processed, 0);
  assert.deepEqual((await f.run.get()).data(), run.data());
});

test("mixed receipts preserve the contradictory recipient until its own ID is confirmed", async () => {
  const f = await fixture(2, true);
  await Promise.all([f.recovered(0), f.recovered(1, true)]);
  const tick = () => processOutboundCampaignJobs({ tenantId: f.tenantId, runId: f.runId, limit: 1 });
  assert.equal((await tick()).results[0]?.status, "delivery_pending");
  const [partial, run] = await adminDb.getAll(f.batch, f.run);
  assert.deepEqual(partial.get("pendingLeadIds"), [f.leadIds[1]]);
  assert.equal(run.get("summary.sent"), 1);
  assert.equal(run.get("summary.pending"), 1);
  assert.equal(run.get("completedJobs"), 0);
  assert.equal((await tick()).processed, 0);
  await f.recovered(1);
  await f.batch.update({ dueAt: new Date(f.due) });
  assert.equal((await tick()).results[0]?.status, "completed");
  const completed = await f.run.get();
  assert.equal(completed.get("summary.sent"), 2);
  assert.equal(completed.get("summary.pending"), 0);
  assert.equal(completed.get("completedJobs"), 1);
});

after(async () => {
  globalThis.fetch = originalFetch;
  await adminDb.terminate();
  assert.equal(externalAttempts, 0);
});
