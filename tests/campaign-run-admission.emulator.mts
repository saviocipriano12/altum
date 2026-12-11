import test, { after, mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const firestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
assert.match(firestoreEmulator, /^127\.0\.0\.1:\d+$/);
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: firestoreEmulator, FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { admitCampaignRun, CampaignRecoveryError, CampaignReviewChangedError, CampaignRunCancellationError, cancelScheduledCampaignRun } = await import("../lib/server/campaign-run-admission.ts");
const { normalizeOutboundCampaign, enqueueOutboundCampaign, previewOutboundCampaign, prepareCampaignRecovery, dispatchOutboundCampaign, processOutboundCampaignJobs } = await import("../lib/server/outbound-campaigns.ts");
const { campaignDeliveryId } = await import("../lib/server/campaign-recipient-contract.ts");
const { getCampaignRunResults, listScheduledCampaignRuns } = await import("../lib/server/campaign-run-results.ts");
const tenantId = `qa_campaign_admission_${Date.now()}`;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
  assert.ok(["127.0.0.1", "localhost"].includes(target.hostname), "campaign admission must not invoke any provider");
  return originalFetch(url, options);
};
async function fixture(name: string, count = 2, immediate = false) {
  const campaignId = `${tenantId}_${name}`, ref = adminDb.collection("outbound_campaigns").doc(campaignId);
  await ref.set({ tenantId, name: "Campanha QA", channelId: "qa-channel", deliveryMode: "text", messageTemplate: "Mensagem QA", status: "draft", executionStatus: "idle", sendRatePerMinute: 1, maxRecipients: count });
  const snapshot = await ref.get(), campaign = normalizeOutboundCampaign({ id: campaignId, data: snapshot.data()! });
  const scheduledAt = new Date(Date.now() + (immediate ? -600000 : 3600000)).toISOString();
  const plan = { campaign, campaignVersion: snapshot.updateTime!, queued: count, scheduledAt,
    summary: { sent: 0, skipped: 0, failed: 0, totalMatched: count, selectedByLimit: count },
    jobs: Array.from({ length: count }, (_, index) => ({ leadIds: [`qa-lead-${index}`], dueAt: new Date(new Date(scheduledAt).getTime() + index * 60000).toISOString() })) };
  return { input: { tenantId, campaignId, actor: { id: "qa-manager", name: "Gestor QA" }, clientRequestId: `request-${name}-0001`, scheduledAt: new Date(scheduledAt), plan: async () => plan }, plan, ref };
}
async function jobsFor(runId: string) { return adminDb.collection("outbound_campaign_jobs").where("runId", "==", runId).get(); }
const confirmedPermission = (phone: string) => ({ allowed: true, phone: phone.replace(/\D/g, "") });
after(async () => {
  globalThis.fetch = originalFetch; mock.restoreAll();
  for (const collection of ["outbound_campaigns", "outbound_campaign_runs", "outbound_campaign_jobs", "outbound_campaign_deliveries", "leads", "chats"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    await Promise.all(rows.docs.map(row => row.ref.delete()));
  }
  await adminDb.terminate();
});

test("imported audiences refine the selected file and retain duplicate-number protections across the CRM", async t => {
  const company = tenantId + "_import";
  const foreignCompany = company + "_other";
  const campaign = adminDb.collection("outbound_campaigns").doc(company + "_campaign");
  const batchTag = "imp_1234567890ab", extraTag = "renovacao";
  const key = (suffix: string) => company + "_lead_" + suffix;
  const leads = ["eligible", "other_tag", "outside", "blocked", "duplicate_opt_out", "foreign"].map(suffix =>
    adminDb.collection("leads").doc(key(suffix)));
  const [eligible, otherTag, outside, blocked, duplicateOptOut, foreign] = leads;
  t.after(async () => { await Promise.all([campaign, ...leads].map(ref => ref.delete())); });
  const member = (phone: string, tags: string[]) => ({
    tenantId: company, nome: "Contato fictício", telefone: phone, tags, whatsappCampaignConsent: confirmedPermission(phone),
  });
  await Promise.all([
    campaign.set({ tenantId: company, name: "Lista QA", maxRecipients: 20, filters: { tags: [batchTag, extraTag] } }),
    eligible.set(member("5511999000001", [batchTag, extraTag])),
    otherTag.set(member("5511999000002", [batchTag])),
    outside.set(member("5511999000003", [extraTag])),
    blocked.set(member("5511999000004", [batchTag, extraTag])),
    duplicateOptOut.set({ ...member("5511999000004", []), whatsappCampaignConsent: { allowed: false, phone: "5511999000004" } }),
    foreign.set({ ...member("5511999000005", [batchTag, extraTag]), tenantId: foreignCompany }),
  ]);
  const preview = () => previewOutboundCampaign({ tenantId: company, campaignId: campaign.id });
  const legacy = await preview();
  assert.equal(legacy.summary.matchedFilters, 2);
  assert.equal(legacy.summary.estimatedSend, 1);
  assert.equal(legacy.summary.blockedByConsent, 1);
  assert.deepEqual(legacy.sample.map(item => item.leadId).sort(), [eligible.id, blocked.id].sort());
  assert.deepEqual(legacy.campaign.filters.tags, [extraTag]);

  await campaign.update({ filters: { importedAudience: { batchTag, label: "renovacoes.csv" }, tags: [extraTag] } });
  const pinned = await preview();
  assert.equal(pinned.summary.estimatedSend, 1);
  assert.equal(pinned.campaign.filters.importedAudience?.label, "renovacoes.csv");
  await campaign.update({ filters: { importedAudience: null, tags: [extraTag] } });
  const crm = await preview();
  assert.equal(crm.summary.estimatedSend, 2);
  assert.ok(crm.sample.some(item => item.leadId === outside.id));

  await campaign.update({ filters: { importedAudience: { batchTag: "inválido" }, tags: [extraTag] } });
  assert.equal((await preview()).summary.matchedFilters, 0);
});

test("concurrent identical requests reserve one run and one immutable set of jobs", async () => {
  const { input } = await fixture("concurrent");
  const results = await Promise.all(Array.from({ length: 5 }, () => admitCampaignRun(input)));
  assert.equal(new Set(results.map(item => item.runId)).size, 1);
  const jobs = await jobsFor(results[0].runId); assert.equal(jobs.size, 2);
  assert.ok(jobs.docs.every(job => job.data().status === "ready"));
});

test("different concurrent request keys cannot reserve two active campaign runs", async () => {
  const { input } = await fixture("two-requests");
  const results = await Promise.allSettled([admitCampaignRun(input), admitCampaignRun({ ...input, clientRequestId: "other-request-0001" })]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const runs = await adminDb.collection("outbound_campaign_runs").where("tenantId", "==", tenantId).where("campaignId", "==", input.campaignId).get();
  assert.equal(runs.size, 1);
});

test("cancelling a future campaign preserves its history, blocks the old attempt and returns the campaign to draft", async () => {
  const { input, ref } = await fixture("cancel-future");
  const { runId } = await admitCampaignRun(input);
  const scope = { ...input, runId };
  assert.ok((await getCampaignRunResults(scope))?.cancelScheduledAt);
  const outcomes = await Promise.all([cancelScheduledCampaignRun(scope), cancelScheduledCampaignRun(scope)]);
  assert.deepEqual(outcomes.map(result => result.status), ["cancelled", "cancelled"]);
  const campaign = (await ref.get()).data()!;
  assert.equal(campaign.activeRunId, null);
  assert.equal(campaign.scheduledAt, null);
  assert.equal(campaign.status, "draft");
  assert.equal(campaign.executionStatus, "idle");
  const result = await getCampaignRunResults(scope);
  assert.ok(result?.cancelled);
  assert.equal(result.cancelScheduledAt, null);
  assert.ok(result.recipients.every(recipient => recipient.status === "cancelled"));
  assert.equal(result.recovery, null);
  await assert.rejects(admitCampaignRun(input), CampaignRunCancellationError);
  const jobs = await jobsFor(runId);
  assert.ok(jobs.docs.every(job => job.get("status") === "cancelled"));
  // A writer using a stale pause snapshot cannot put a cancelled run back in service.
  const stale = jobs.docs[0];
  await stale.ref.update({ status: "ready", dueAt: new Date(Date.now() - 60_000) });
  await processOutboundCampaignJobs({ tenantId, runId, limit: 5 });
  const after = await stale.ref.get();
  assert.equal(after.get("status"), "cancelled");
  assert.equal(after.get("attempts"), 0);
});

test("cancellation refuses an attempted batch and a mismatched campaign scope", async () => {
  const { input, ref } = await fixture("cancel-started");
  const { runId } = await admitCampaignRun(input);
  const job = (await jobsFor(runId)).docs[0];
  await job.ref.update({ attempts: 1 });
  await assert.rejects(cancelScheduledCampaignRun({ ...input, runId, campaignId: "other" }),
    error => error instanceof CampaignRunCancellationError && error.status === 404);
  await assert.rejects(cancelScheduledCampaignRun({ ...input, runId }),
    error => error instanceof CampaignRunCancellationError && error.status === 409);
  assert.equal((await ref.get()).get("activeRunId"), runId);
  assert.equal((await job.ref.get()).get("status"), "ready");
});

test("the scheduling view finds an old active run outside the capped history and sorts the current company's schedule", async () => {
  const scheduleTenant = tenantId + "_schedule";
  const runs = adminDb.collection("outbound_campaign_runs");
  const due = new Date(Date.now() - 60_000);
  const future = new Date(Date.now() + 60_000);
  const records = [
    ...Array.from({ length: 125 }, (_, index) => ({
      id: `a_${scheduleTenant}_${String(index).padStart(3, "0")}`,
      data: { tenantId: scheduleTenant, campaignId: "completed", status: "completed", createdAt: new Date() },
    })),
    { id: `z_${scheduleTenant}_future`, data: { tenantId: scheduleTenant, campaignId: "original", campaignName: "Renovação anual", status: "scheduled", scheduledAt: future } },
    { id: `z_${scheduleTenant}_due`, data: { tenantId: scheduleTenant, campaignId: "first", status: "scheduled", scheduledAt: due } },
    { id: `z_${scheduleTenant}_cancelled`, data: { tenantId: scheduleTenant, campaignId: "cancelled", status: "cancelled", scheduledAt: future } },
    { id: `z_${scheduleTenant}_foreign`, data: { tenantId: scheduleTenant + "_foreign", campaignId: "foreign", status: "scheduled", scheduledAt: due } },
  ];
  const seed = adminDb.batch();
  records.forEach(({ id, data }) => seed.set(runs.doc(id), data));
  await seed.commit();
  try {
    const overview = await runs.where("tenantId", "==", scheduleTenant).limit(120).get();
    assert.ok(overview.docs.every(doc => doc.get("status") === "completed"));
    const schedules = await listScheduledCampaignRuns(scheduleTenant);
    assert.deepEqual(schedules.map(item => [item.campaignId, item.scheduledAt, item.due]),
      [["first", due.toISOString(), true], ["original", future.toISOString(), false]]);
    assert.equal(schedules[1].campaignName, "Renovação anual");
  } finally {
    const cleanup = adminDb.batch();
    records.forEach(({ id }) => cleanup.delete(runs.doc(id)));
    await cleanup.commit();
  }
});

test("replay retains accepted audience, timing and content even after campaign edits", async () => {
  const { input, ref } = await fixture("frozen"); const first = await admitCampaignRun(input);
  await ref.update({ messageTemplate: "Outro texto" });
  const replay = await admitCampaignRun({ ...input, plan: async () => { assert.fail("replay must not rebuild audience/content"); } });
  assert.equal(replay.runId, first.runId); assert.equal(replay.campaign.messageTemplate, "Mensagem QA");
  await assert.rejects(admitCampaignRun({ ...input, scheduledAt: new Date(Date.now() + 7200000) }), /outro conteudo/);
});

test("lost reservation commit acknowledgement resumes preparation using the persisted plan", async () => {
  const { input } = await fixture("reservation-ack");
  const original = adminDb.runTransaction.bind(adminDb); let lost = false;
  const hook = mock.method(adminDb, "runTransaction", (async (callback: (tx: FirebaseFirestore.Transaction) => Promise<unknown>) => {
    const result = await original(callback);
    if (!lost) { lost = true; throw Object.assign(new Error("lost reservation acknowledgement"), { code: 14 }); }
    return result;
  }) as typeof adminDb.runTransaction);
  try { await assert.rejects(admitCampaignRun(input), /lost reservation/); } finally { hook.mock.restore(); }
  const result = await admitCampaignRun({ ...input, plan: async () => { assert.fail("plan already accepted"); } });
  assert.equal((await jobsFor(result.runId)).size, 2); assert.equal(result.replayed, true);
});

test("partial activation replay never resets processing/completed jobs or their retry times", async () => {
  const { input } = await fixture("activation");
  const original = adminDb.runTransaction.bind(adminDb); let number = 0;
  const hook = mock.method(adminDb, "runTransaction", (async (callback: (tx: FirebaseFirestore.Transaction) => Promise<unknown>) => {
    if (++number === 2) throw new Error("activation interrupted");
    return original(callback);
  }) as typeof adminDb.runTransaction);
  try { await assert.rejects(admitCampaignRun(input), /activation interrupted/); } finally { hook.mock.restore(); }
  const run = await adminDb.collection("outbound_campaign_runs").where("tenantId", "==", tenantId).where("campaignId", "==", input.campaignId).get();
  const jobs = await jobsFor(run.docs[0].id), ready = jobs.docs.find(job => job.data().status === "ready")!;
  assert.ok(ready); const retryDate = new Date(Date.now() + 900000);
  await ready.ref.update({ status: "completed", attempts: 3, dueAt: retryDate });
  const replay = await admitCampaignRun(input); assert.equal(replay.runId, run.docs[0].id);
  const preserved = (await ready.ref.get()).data()!;
  assert.equal(preserved.status, "completed"); assert.equal(preserved.attempts, 3); assert.equal(preserved.dueAt.toMillis(), retryDate.getTime());
  assert.equal((await jobsFor(replay.runId)).docs.filter(job => job.data().status === "ready").length, 1);
});

test("pause during preparation cannot be undone by replay", async () => {
  const { input, ref } = await fixture("paused");
  const original = adminDb.runTransaction.bind(adminDb); let number = 0;
  const hook = mock.method(adminDb, "runTransaction", (async (callback: (tx: FirebaseFirestore.Transaction) => Promise<unknown>) => {
    if (++number === 2) { await ref.update({ status: "paused" }); throw new Error("paused preparation"); }
    return original(callback);
  }) as typeof adminDb.runTransaction);
  try { await assert.rejects(admitCampaignRun(input), /paused preparation/); } finally { hook.mock.restore(); }
  const result = await admitCampaignRun(input);
  assert.ok((await jobsFor(result.runId)).docs.every(job => job.data().status === "paused"));
  assert.equal((await ref.get()).data()?.status, "paused");
});

test("campaign edited before reservation rejects stale audience without reserving jobs", async () => {
  const { input, ref } = await fixture("stale"); await ref.update({ messageTemplate: "Nova campanha" });
  await assert.rejects(admitCampaignRun(input), /mudou/);
  const runs = await adminDb.collection("outbound_campaign_runs").where("tenantId", "==", tenantId).where("campaignId", "==", input.campaignId).get(); assert.equal(runs.size, 0);
});

test("foreign campaign cannot be reserved and malformed keys never call the planner", async () => {
  const { input } = await fixture("scope");
  await assert.rejects(admitCampaignRun({ ...input, tenantId: "qa-foreign" }), /invalido|fora do tenant/);
  await assert.rejects(admitCampaignRun({ ...input, clientRequestId: "bad/key", plan: async () => { assert.fail("invalid key reached planner"); } }), /invalido/);
});

test("500 rate-one batches can be admitted and cancelled without exceeding a Firestore batch limit", async () => {
  const { input } = await fixture("maximum", 500); const result = await admitCampaignRun(input);
  assert.equal(result.jobs, 500); assert.equal((await jobsFor(result.runId)).size, 500);
  const report = await getCampaignRunResults({ ...input, runId: result.runId });
  assert.equal(report?.recipients.length, 500);
  assert.ok(report?.recipients.every(recipient => recipient.status === "scheduled"));
  assert.equal((await cancelScheduledCampaignRun({ ...input, runId: result.runId })).status, "cancelled");
  assert.ok((await jobsFor(result.runId)).docs.every(job => job.get("status") === "cancelled"));
});

test("public enqueue uses the durable planner and a retry never needs a second audience scan", async () => {
  const { input, ref } = await fixture("integration", 1);
  await ref.update({ maxRecipients: 1 });
  await adminDb.collection("leads").doc(`${input.campaignId}_lead`).set({
    tenantId, telefone: "5511000000080", whatsappCampaignConsent: confirmedPermission("5511000000080"), nome: "QA", createdAt: new Date(),
  });
  const { reviewToken } = await previewOutboundCampaign(input);
  const first = await enqueueOutboundCampaign({ ...input, reviewToken });
  await ref.update({ messageTemplate: "Outra versão" });
  const second = await enqueueOutboundCampaign(input);
  assert.equal(second.runId, first.runId); assert.equal(second.replayed, true);
});

test("review protects recipients outside the preview sample and changes to the campaign", async () => {
  const { input, ref } = await fixture("review-full-audience", 14);
  await ref.update({ filters: { stageIds: ["review-full-audience"] } });
  const recipients = Array.from({ length: 14 }, (_, index) => adminDb.collection("leads").doc(`${input.campaignId}-${String(index).padStart(2, "0")}`));
  await Promise.all(recipients.map((lead, index) => lead.set({
    tenantId, telefone: `55110000001${String(index).padStart(2, "0")}`, pipelineStage: "review-full-audience",
    whatsappCampaignConsent: confirmedPermission(`55110000001${String(index).padStart(2, "0")}`),
  })));

  await assert.rejects(enqueueOutboundCampaign(input), CampaignReviewChangedError);
  const reviewed = await previewOutboundCampaign(input);
  assert.equal(reviewed.sample.length, 12);
  const outsideSample = recipients.find(lead => !reviewed.sample.some(item => item.leadId === lead.id));
  assert.ok(outsideSample);
  await outsideSample.update({ telefone: "5511000000199", whatsappCampaignConsent: confirmedPermission("5511000000199") });

  const updated = await previewOutboundCampaign(input);
  assert.deepEqual(updated.sample, reviewed.sample);
  assert.deepEqual(updated.summary, reviewed.summary);
  assert.notEqual(updated.reviewToken, reviewed.reviewToken);
  await assert.rejects(enqueueOutboundCampaign({ ...input, reviewToken: reviewed.reviewToken }), CampaignReviewChangedError);
  await ref.update({ messageTemplate: "Outra mensagem" });
  await assert.rejects(enqueueOutboundCampaign({ ...input, reviewToken: updated.reviewToken }), CampaignReviewChangedError);

  const runs = await adminDb.collection("outbound_campaign_runs").where("campaignId", "==", input.campaignId).get();
  const jobs = await adminDb.collection("outbound_campaign_jobs").where("campaignId", "==", input.campaignId).get();
  assert.equal(runs.size, 0);
  assert.equal(jobs.size, 0);
  const latest = await previewOutboundCampaign(input);
  const confirmed = await enqueueOutboundCampaign({ ...input, reviewToken: latest.reviewToken });
  assert.equal(confirmed.queued, 14);
});

test("review queues a number once and respects a refusal registered on an alias outside the filter", async () => {
  const stage = "review-duplicate-phone";
  const { input, ref } = await fixture(stage, 8);
  await ref.update({ filters: { stageIds: [stage] } });
  const records = [
    { telefone: "+55 (11) 95555-2001" },
    { telefone: "5511955552001" },
    { telefone: "5511955552002" },
    { telefone: "+55 (11) 95555-2002", pipelineStage: "other", lastOutboundCampaignAt: new Date() },
    { telefone: "5511955552003" },
    { telefone: "120363123456789@g.us" },
    { telefone: "5511955552004", customFields: { consent_whatsapp: true } },
    { telefone: "5511955552005", whatsappCampaignConsent: confirmedPermission("5511955552199") },
  ];
  const leads = records.map((data, index) => ({
    ref: adminDb.collection("leads").doc(`${input.campaignId}-${index}`),
    data: { tenantId, pipelineStage: stage, ...(index < 5 ? { whatsappCampaignConsent: confirmedPermission(data.telefone) } : {}), ...data },
  }));
  await Promise.all(leads.map(({ ref, data }) => ref.set(data)));
  await adminDb.collection("chats").doc(`${input.campaignId}-linked-chat`).set({
    tenantId, leadId: leads[1].ref.id, channel: "whatsapp", channelId: "qa-channel", contactPhone: "5511955552001",
  });
  const preview = await previewOutboundCampaign(input);
  assert.equal(preview.summary.estimatedSend, 2);
  assert.equal(preview.summary.duplicatePhone, 1);
  assert.equal(preview.summary.blockedByFrequency, 1);
  assert.equal(preview.summary.missingPhone, 1);
  assert.equal(preview.summary.missingConsent, 2);
  assert.equal(preview.sample.find(item => item.leadId === leads[0].ref.id)?.duplicatePhone, true);

  const alias = adminDb.collection("leads").doc(`${input.campaignId}-blocked-alias`);
  await alias.set({ tenantId, pipelineStage: "other", telefone: "+55 (11) 95555-2003", whatsappOptOut: true });
  await assert.rejects(enqueueOutboundCampaign({ ...input, reviewToken: preview.reviewToken }), CampaignReviewChangedError);

  const updated = await previewOutboundCampaign(input);
  assert.equal(updated.summary.estimatedSend, 1);
  assert.equal(updated.summary.blockedByConsent, 1);
  const run = await enqueueOutboundCampaign({ ...input, reviewToken: updated.reviewToken });
  assert.equal(run.queued, 1);
  assert.deepEqual((await jobsFor(run.runId)).docs.flatMap(job => job.get("leadIds")), [leads[1].ref.id]);

  // The run explains the decision made at review time even if the phone record later changes.
  await alias.update({ whatsappOptOut: false });
  const report = await getCampaignRunResults({ ...input, runId: run.runId });
  assert.equal(report?.preflightExcluded, 6);
  assert.deepEqual(report?.preflightExclusions, {
    blockedByConsent: 1,
    missingConsent: 2,
    blockedByFrequency: 1,
    missingPhone: 1,
    duplicatePhone: 1,
  });
});

test("a scheduled recipient whose number changes is skipped before a delivery is created", async () => {
  const { input, ref } = await fixture("review-phone-changed", 1);
  const lead = adminDb.collection("leads").doc(`${input.campaignId}_lead`);
  await ref.update({ filters: { stageIds: ["review-phone-changed"] } });
  await lead.set({ tenantId, telefone: "+55 (11) 00000-0180", pipelineStage: "review-phone-changed",
    whatsappCampaignConsent: confirmedPermission("5511000000180") });
  const reviewed = await previewOutboundCampaign(input);
  await lead.update({ telefone: "5511000000180" });
  const confirmed = await enqueueOutboundCampaign({ ...input, reviewToken: reviewed.reviewToken });
  const jobs = await jobsFor(confirmed.runId);
  const batch = jobs.docs[0];
  assert.deepEqual(batch.data().leadIds, [lead.id]);
  await lead.update({ telefone: "5511000000190" });

  const result = await dispatchOutboundCampaign({ ...input, runId: confirmed.runId, leadIds: [lead.id], batchJobId: batch.id });
  assert.equal(result.summary.skipped, 1);
  assert.equal(result.summary.sent, 0);
  assert.equal(result.summary.failed, 0);
  assert.match(result.errors[0].message, /telefone do contato mudou/);
  const delivery = adminDb.collection("outbound_campaign_deliveries").doc(campaignDeliveryId(tenantId, confirmed.runId, lead.id));
  assert.equal((await delivery.get()).exists, false);
  const report = await getCampaignRunResults({ tenantId, campaignId: input.campaignId, runId: confirmed.runId });
  assert.equal(report?.recipients[0].status, "skipped");
  assert.equal(report?.recipients[0].reason, "phone_changed");
});

test("per-recipient results follow the accepted audience and actual receipt evidence in a partial run", async (t) => {
  const { input, plan } = await fixture("recipient-report", 8);
  const ids = plan.jobs.map((_, index) => `${input.campaignId}-${index}`);
  plan.jobs.forEach((job, index) => { job.leadIds = [ids[index]]; });
  const { runId } = await admitCampaignRun(input);
  const futureBatch = adminDb.collection("outbound_campaign_jobs");
  const deliveries = adminDb.collection("outbound_campaign_deliveries");
  const foreignLead = adminDb.collection("leads").doc(ids[7]);
  const foreignReceipt = deliveries.doc(campaignDeliveryId(tenantId, runId, ids[7]));
  t.after(async () => { await Promise.all([foreignLead.delete(), foreignReceipt.delete()]); });
  const receipt = (index: number, status: string, accepted = false) => deliveries.doc(campaignDeliveryId(tenantId, runId, ids[index])).set({
    tenantId, runId, campaignId: input.campaignId, leadId: ids[index],
    leadName: `Contato ${index}`, status, ...(accepted ? { metaMessageId: "qa-provider-confirmation", sentAt: new Date() } : {}),
    phone: "5551234567", deliveryError: "Detalhe interno do provedor",
  });
  await Promise.all([
    receipt(0, "read", true), receipt(1, "sent", true), receipt(2, "failed"), receipt(3, "pending_confirmation"),
    futureBatch.doc(`${runId}_4`).update({ status: "completed" }),
    futureBatch.doc(`${runId}_5`).update({ status: "paused" }),
    adminDb.collection("leads").doc(ids[6]).set({ tenantId, nome: "Contato na agenda" }),
    foreignLead.set({ tenantId: "qa_foreign", nome: "Nome que pertence a outra empresa" }),
    foreignReceipt.set({ tenantId: "qa_foreign", runId, campaignId: input.campaignId, leadId: ids[7], status: "read", leadName: "Outra empresa" }),
  ]);

  const report = await getCampaignRunResults({ tenantId, campaignId: input.campaignId, runId });
  assert.equal(report?.preflightExclusions, null);
  assert.deepEqual(report?.recipients.map(item => item.status),
    ["read", "sent", "failed", "pending_confirmation", "unavailable", "paused", "scheduled", "scheduled"]);
  assert.equal(report?.recipients[6].name, "Contato na agenda");
  assert.equal(report?.recipients[7].name, "Contato sem nome");
  assert.doesNotMatch(JSON.stringify(report), /Detalhe interno|5551234567|Outra empresa/);
  assert.equal(await getCampaignRunResults({ tenantId: "qa_foreign", campaignId: input.campaignId, runId }), null);
  assert.equal(await getCampaignRunResults({ tenantId, campaignId: "outra-campanha", runId }), null);
});

test("recovery creates one draft and one execution limited to confirmed failures that still qualify", async () => {
  const { input, plan, ref } = await fixture("recovery", 8);
  const ids = plan.jobs.map((_, index) => `${input.campaignId}-${index}`);
  plan.jobs.forEach((job, index) => { job.leadIds = [ids[index]]; });
  const original = await admitCampaignRun(input);
  const scope = { tenantId, campaignId: input.campaignId, runId: original.runId };
  await assert.rejects(prepareCampaignRecovery({ ...scope, actor: input.actor }), CampaignRecoveryError);
  const statuses = ["failed", "failed", "pending_confirmation", "delivered", "failed", "failed", "failed", "failed"];
  const phone = (index: number) => `551100000020${index}`;
  const receipts = ids.map(id => adminDb.collection("outbound_campaign_deliveries").doc(campaignDeliveryId(tenantId, original.runId, id)));
  await Promise.all([
    ...ids.map((id, index) => adminDb.collection("leads").doc(id).set({
      tenantId, telefone: index === 4 ? phone(9) : phone(index), nome: `Contato ${index}`,
      whatsappCampaignConsent: confirmedPermission(phone(index)),
      ...(index === 5 ? { doNotContact: true } : index === 6 ? { lastOutboundCampaignAt: new Date() } : {}),
    })),
    ...receipts.map((receipt, index) => receipt.set({
      ...scope, leadId: ids[index], phone: phone(index), status: statuses[index],
      ...(index === 3 ? { metaMessageId: "already-delivered", sentAt: new Date() } : {}),
      ...(index === 7 ? { deliveryStatus: "read" } : {}),
    })),
    adminDb.collection("outbound_campaign_runs").doc(original.runId).update({ status: "completed" }),
    ref.update({ messageTemplate: "Texto editado depois do envio original" }),
  ]);
  assert.equal((await getCampaignRunResults(scope))?.recovery?.eligibleCount, 5);
  await assert.rejects(prepareCampaignRecovery({ ...scope, tenantId: "foreign", actor: input.actor }), { status: 404 });

  const drafts = await Promise.all(Array.from({ length: 3 }, () => prepareCampaignRecovery({ ...scope, actor: input.actor })));
  assert.equal(new Set(drafts.map(draft => draft.id)).size, 1);
  const [draft] = drafts;
  assert.equal(draft.messageTemplate, "Mensagem QA");
  assert.equal(draft.status, "draft");
  assert.equal(draft.scheduledAt, null);
  assert.equal((await adminDb.collection("outbound_campaign_runs").where("campaignId", "==", draft.id).get()).size, 0);

  const send = { tenantId, campaignId: draft.id, actor: input.actor, scheduledAt: new Date(Date.now() + 3_600_000), clientRequestId: "confirm-recovery-1" };
  const first = await previewOutboundCampaign(send);
  assert.equal(first.summary.estimatedSend, 2);
  assert.equal(first.summary.blockedByConsent, 1);
  assert.equal(first.summary.blockedByFrequency, 1);
  assert.deepEqual(first.sample.map(row => row.leadId), [ids[0], ids[1], ids[5], ids[6]]);
  await receipts[0].update({ status: "read", deliveryStatus: "read", metaMessageId: "late-delivery", sentAt: new Date() });
  await assert.rejects(enqueueOutboundCampaign({ ...send, reviewToken: first.reviewToken }), CampaignReviewChangedError);
  const fresh = await previewOutboundCampaign(send);
  const request = { ...send, reviewToken: fresh.reviewToken };
  const contenders = await Promise.allSettled([
    enqueueOutboundCampaign(request),
    enqueueOutboundCampaign({ ...request, clientRequestId: "confirm-recovery-2" }),
  ]);
  assert.equal(contenders.filter(candidate => candidate.status === "fulfilled").length, 1);
  const accepted = contenders.find(candidate => candidate.status === "fulfilled")?.value;
  assert.ok(accepted);
  const jobs = await jobsFor(accepted.runId);
  assert.deepEqual(jobs.docs.flatMap(job => job.data().leadIds), [ids[1]]);
  const winningRequest = contenders[0].status === "fulfilled" ? request : { ...request, clientRequestId: "confirm-recovery-2" };
  assert.equal((await enqueueOutboundCampaign(winningRequest)).runId, accepted.runId);
  assert.equal((await getCampaignRunResults(scope))?.recovery?.started, true);
  assert.equal((await cancelScheduledCampaignRun({ ...send, runId: accepted.runId })).status, "cancelled");
  assert.equal((await getCampaignRunResults(scope))?.recovery?.started, false);
  assert.equal((await prepareCampaignRecovery({ ...scope, actor: input.actor })).id, draft.id);
  const reviewedAgain = await previewOutboundCampaign(send);
  const replacement = await enqueueOutboundCampaign({ ...send, clientRequestId: "confirm-recovery-again", reviewToken: reviewedAgain.reviewToken });
  assert.notEqual(replacement.runId, accepted.runId);
  await adminDb.collection("outbound_campaigns").doc(draft.id).delete();
  await assert.rejects(prepareCampaignRecovery({ ...scope, actor: input.actor }), CampaignRecoveryError);
});

test("empty campaign job cannot expand into a broadcast to all leads", async () => {
  const { input } = await fixture("empty-job");
  const ref = adminDb.collection("outbound_campaign_jobs").doc(`${input.campaignId}_invalid`);
  await ref.set({ tenantId, campaignId: input.campaignId, runId: "qa-run", leadIds: [], status: "ready", dueAt: new Date(0) });
  await processOutboundCampaignJobs({ tenantId, limit: 5 });
  assert.equal((await ref.get()).data()?.error, "invalid_campaign_recipients");
});

test("API and existing screen preserve a request key and do not redispatch on replay", async () => {
  const api = await readFile("app/api/tenant/[tenantId]/outbound-campaigns/[campaignId]/dispatch/route.ts", "utf8");
  const screen = await readFile("app/cliente/painel/disparos/page.tsx", "utf8");
  assert.match(api, /clientRequestId: body.clientRequestId/); assert.match(api, /&& !result.replayed/);
  assert.match(api, /runId: result.runId/);
  assert.match(screen, /getCampaignDispatchAttempt\(window.localStorage/); assert.match(screen, /clientRequestId: attempt.id/);
  assert.match(api, /reviewToken: body.reviewToken/); assert.match(screen, /reviewToken: preview.reviewToken/);
});

for (const corruption of ["manifest", "inactive", "foreign"] as const) test(`campaign worker refuses ${corruption} run before dispatch`, async () => {
  const { input, ref } = await fixture(`worker-${corruption}`, 1, true), result = await admitCampaignRun(input);
  const runRef = adminDb.collection("outbound_campaign_runs").doc(result.runId), jobs = await jobsFor(result.runId);
  if (corruption === "manifest") await jobs.docs[0].ref.update({ leadIds: ["not-in-the-accepted-audience"] });
  if (corruption === "inactive") await ref.update({ activeRunId: "qa-different-run" });
  if (corruption === "foreign") await runRef.update({ tenantId: "qa-other-tenant" });
  try {
    await processOutboundCampaignJobs({ tenantId, limit: 5 });
    const job = (await jobs.docs[0].ref.get()).data()!;
    assert.equal(job.error, corruption === "manifest" ? "campaign_manifest_mismatch" : "campaign_run_scope_or_activity_changed");
  } finally { if (corruption === "foreign") await runRef.update({ tenantId }); }
});

test("editing a job due time cannot send before the accepted schedule", async () => {
  const { input } = await fixture("early-send", 1), result = await admitCampaignRun(input), jobs = await jobsFor(result.runId);
  await jobs.docs[0].ref.update({ dueAt: new Date(0) });
  await processOutboundCampaignJobs({ tenantId, limit: 5 });
  assert.equal((await jobs.docs[0].ref.get()).data()?.error, "campaign_manifest_mismatch");
});

test("processing one requested run never wakes another campaign", async () => {
  const { input } = await fixture("worker-scope");
  const other = adminDb.collection("outbound_campaign_jobs").doc(`${input.campaignId}_other`);
  await other.set({ tenantId, campaignId: input.campaignId, runId: "qa-other-run", leadIds: [], status: "ready", dueAt: new Date(0) });
  await processOutboundCampaignJobs({ tenantId, runId: "qa-requested-run", limit: 5 });
  assert.equal((await other.get()).data()?.status, "ready");
  await other.update({ status: "failed" });
});

for (const lostAck of [false, true]) test(`staging create ${lostAck ? "lost acknowledgement" : "failure"} cannot duplicate or overwrite jobs`, async () => {
  const { input } = await fixture(`staging-${lostAck}`);
  const prototype = Object.getPrototypeOf(adminDb.collection("outbound_campaign_jobs").doc("qa-fixture"));
  const original = prototype.create as FirebaseFirestore.DocumentReference["create"]; let intercepted = false;
  const hook = mock.method(prototype, "create", async function (this: FirebaseFirestore.DocumentReference, data: Record<string, unknown>) {
    if (this.path.startsWith("outbound_campaign_jobs/") && !intercepted) {
      intercepted = true;
      if (lostAck) await original.call(this, data);
      throw Object.assign(new Error("staging create interrupted"), { code: 14 });
    }
    return original.call(this, data);
  });
  try {
    if (lostAck) await admitCampaignRun(input);
    else await assert.rejects(admitCampaignRun(input), /staging create interrupted/);
  } finally { hook.mock.restore(); }
  assert.ok(intercepted);
  const result = await admitCampaignRun(input), jobs = await jobsFor(result.runId);
  assert.equal(jobs.size, 2); assert.ok(jobs.docs.every(job => job.data().status === "ready"));
});

test("run finalization waits for staging and paused batches before clearing the active run", async () => {
  const { input, ref } = await fixture("finalize", 3, true), result = await admitCampaignRun(input);
  const jobs = await jobsFor(result.runId), last = jobs.docs.find(job => job.id.endsWith("_2"))!;
  await last.ref.update({ status: "staging" });
  await processOutboundCampaignJobs({ tenantId, runId: result.runId, limit: 1 });
  const runRef = adminDb.collection("outbound_campaign_runs").doc(result.runId);
  assert.equal((await runRef.get()).data()?.status, "running");
  assert.equal((await ref.get()).data()?.activeRunId, result.runId);
  await last.ref.update({ status: "paused" });
  await processOutboundCampaignJobs({ tenantId, runId: result.runId, limit: 1 });
  assert.equal((await runRef.get()).data()?.status, "running");
  await last.ref.update({ status: "ready" });
  await processOutboundCampaignJobs({ tenantId, runId: result.runId, limit: 1 });
  assert.equal((await runRef.get()).data()?.status, "completed");
  assert.equal((await runRef.get()).data()?.completedJobs, 3);
  assert.equal((await ref.get()).data()?.activeRunId, null);
});
