import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";

// The pass reads the global worker queue. Keep it separate from suites that seed pending work.
const projectId = "demo-altum-commercial-os-case-work";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_EXECUTION_ENABLED: "1" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { observePersistedInboundMessage } = await import("../lib/server/commercial-os/shadow-ingest.ts");
const { persistCommercialInboundMessage, runCommercialObservationRepairPass, commercialObservationJobRef } =
  await import("../lib/server/commercial-os/observation-job.ts");
const { getCommercialOperationInbox } = await import("../lib/server/commercial-os/operation-inbox.ts");
const { GET: scheduledCommercialPass } = await import("../app/api/internal/jobs/commercial-os/process/route.ts");
const { mergeInboundChatPreservingLead } = await import("../lib/server/messaging/inbound-chat-lead.ts");
const { CANONICAL_INBOUND_EVENT_VERSION } = await import("../lib/server/messaging/inbound-event.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { commercialCaseWorkRef, claimCommercialCaseWork, finishCommercialCaseWork,
  runQueuedCommercialCaseWork, runCommercialCaseWorkPass } = await import("../lib/server/commercial-os/case-work-queue.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-work-${suffix}`, caseId = `case-work-${suffix}`;
const owner = { kind: "agent" as const, id: "reception" };
const messages: string[] = [];

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1",
    "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1",
    "commercial_os_case_work_v1"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  await Promise.all([adminDb.collection("chats").doc(caseId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete(),
    ...messages.map((id) => adminDb.collection("messages").doc(id).delete())]);
  await adminDb.terminate();
});

async function inbound(name: string) {
  const messageId = `${name}-${suffix}`;
  messages.push(messageId);
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
    sender: "client", text: name });
  return recordRoutedCommercialEvent({ tenantId, chatId: caseId,
    sourceId: `message:${messageId}`, kind: "customer_message", referenceId: messageId,
    queueWork: true });
}

test("competing inbound cursor updates keep the newest request before either message reaches case routing", async () => {
  const chatId = `ordering-${suffix}`;
  const chat = adminDb.collection("chats").doc(chatId);
  const now = Date.now();
  const latest = { id: `latest-${suffix}`, occurredAtMs: now, text: "Pedido mais recente" };
  const older = { id: `older-${suffix}`, occurredAtMs: now - 120_000, text: "Pedido anterior" };
  messages.push(older.id, latest.id);
  try {
    await chat.create({ tenantId, lastInboundOccurredAtMs: now - 240_000 });
    await Promise.all([latest, older].map(({ occurredAtMs, text }) => mergeInboundChatPreservingLead({
      chatRef: chat, tenantId, patch: {}, observedLeadId: null, discoveredLeadId: null,
      orderedUpdate: { occurredAtMs, patch: { lastMessage: text } },
    })));
    assert.equal((await chat.get()).get("lastInboundOccurredAtMs"), latest.occurredAtMs);
    assert.equal((await chat.get()).get("lastMessage"), latest.text);

    for (const message of [older, latest]) {
      await adminDb.collection("messages").doc(message.id).create({ tenantId, chatId, text: message.text, sender: "client",
        inboundCanonicalVersion: CANONICAL_INBOUND_EVENT_VERSION, createdAt: Timestamp.fromMillis(message.occurredAtMs) });
      const event = await recordRoutedCommercialEvent({ tenantId, chatId, kind: "customer_message",
        sourceId: `message:${message.id}`, referenceId: message.id });
      assert.equal(event.requiresHumanReview, message.id === older.id ? true : undefined);
    }
    const cases = await adminDb.collection("commercial_cases_v1").where("tenantId", "==", tenantId).get();
    const recorded = cases.docs.find((row) => row.get("caseId") === chatId);
    assert.ok(recorded);
    const [active, archived] = await Promise.all([recorded.ref.collection("events").get(), recorded.ref.collection("historical_events").get()]);
    assert.deepEqual(active.docs.map((row) => row.get("referenceId")), [latest.id]);
    assert.deepEqual(archived.docs.map((row) => row.get("referenceId")), [older.id]);
  } finally {
    await chat.delete();
  }
});

test("inbound journal recovers without sharing case authority across activations or message generations", async () => {
  const company = `${tenantId}-journal`, chatId = `${caseId}-journal`;
  const chat = adminDb.collection("chats").doc(chatId);
  const message = adminDb.collection("messages").doc(`${chatId}-first`);
  const replaced = adminDb.collection("messages").doc(`${chatId}-replaced`);
  const orphaned = adminDb.collection("messages").doc(`${chatId}-orphaned`);
  const data = { tenantId: company, chatId, sender: "client", text: "Preciso de ajuda com meu pedido.", inboundEventKey: "qa-case-inbound" };
  const previousToken = process.env.COMMERCIAL_OS_JOBS_TOKEN;
  const fixtureToken = "qa-observation-worker-only";
  try {
    await chat.create({ tenantId: company, channel: "whatsapp", channelId: "channel-1" });
    await createOperatingPlanVersion({ tenantId: company, versionId: "v1", name: "Entry", businessType: "retail",
      roles: [{ roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } }] });
    await activateOperatingPlanVersion({ tenantId: company, versionId: "v1", expectedRevision: 0, activationId: "initial" });
    await seedCommercialOsExecutionCertificate(company);
    // A message may already be in the Inbox from an older deployment when the webhook's claim is retried.
    await message.create(data);
    const original = await persistCommercialInboundMessage(message, data);
    const replayed = await persistCommercialInboundMessage(message, data);
    assert.ok(original.writeTime.isEqual(replayed.writeTime));
    assert.equal(original.observationRef?.id, replayed.observationRef?.id);
    assert.equal((await original.observationRef!.get()).get("attempts"), 0);

    await seedCommercialOsExecutionCertificate(company);
    process.env.COMMERCIAL_OS_JOBS_TOKEN = fixtureToken;
    const jobUrl = "http://127.0.0.1/api/internal/jobs/commercial-os/process";
    assert.equal((await scheduledCommercialPass(new Request(jobUrl))).status, 401);
    const scheduled = await scheduledCommercialPass(new Request(jobUrl, { headers: { Authorization: `Bearer ${fixtureToken}` } }));
    assert.equal(scheduled.status, 200);
    assert.equal((await scheduled.json()).humanObservations.resolved, 1);
    const work = await commercialCaseWorkRef({ tenantId: company, caseId: chatId }).get();
    assert.equal(work.get("status"), "needs_attention");
    assert.equal(work.get("requiresHumanReview"), true);

    const second = { ...data, inboundEventKey: "qa-case-replaced" };
    await persistCommercialInboundMessage(replaced, second);
    await replaced.delete();
    await replaced.create(second);
    assert.equal((await runCommercialObservationRepairPass({ limit: 10 })).attention, 1);
    const rejected = await commercialObservationJobRef({ tenantId: company, messageId: replaced.id }).get();
    assert.equal(rejected.get("status"), "needs_attention");
    assert.equal(rejected.get("lastErrorCode"), "observation_message_scope_conflict");
    assert.equal((await work.ref.get()).get("revision"), 1);
    const operation = await getCommercialOperationInbox({ tenantId: company });
    assert.equal(operation.items.find((item) => item.kind === "observation")?.title, "Mensagem recebida precisa de atendimento");
    assert.equal(operation.items.find((item) => item.kind === "observation")?.chatId, chatId);
    assert.equal((await getCommercialOperationInbox({ tenantId })).items.some((item) => item.chatId === chatId), false);

    await persistCommercialInboundMessage(orphaned, { ...data, inboundEventKey: "qa-case-old-conversation" });
    await chat.delete();
    await chat.create({ tenantId: company, channel: "whatsapp", channelId: "channel-1" });
    assert.equal((await runCommercialObservationRepairPass({ limit: 10 })).attention, 1);
    const orphanedJob = await commercialObservationJobRef({ tenantId: company, messageId: orphaned.id }).get();
    assert.equal(orphanedJob.get("lastErrorCode"), "invalid_routed_message_scope");
    assert.equal((await work.ref.get()).get("revision"), 1);
  } finally {
    if (previousToken === undefined) delete process.env.COMMERCIAL_OS_JOBS_TOKEN;
    else process.env.COMMERCIAL_OS_JOBS_TOKEN = previousToken;
    for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1", "commercial_operating_plan_heads_v1",
      "commercial_conversation_routes_v1", "commercial_os_case_work_v1", "commercial_os_activation_heads_v1", "commercial_os_observation_jobs_v1"]) {
      const rows = await adminDb.collection(collection).where("tenantId", "==", company).get();
      await Promise.all(rows.docs.map((doc) => adminDb.recursiveDelete(doc.ref)));
    }
    await Promise.all([chat.delete(), message.delete(), replaced.delete(), orphaned.delete(), adminDb.collection("tenant_settings").doc(company).delete()]);
  }
});

test("inbound event and work item are atomic; a newer message survives an old lease", async () => {
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Entry",
    businessType: "retail", roles: [{ roleId: "reception", assignees: [owner],
      actions: { send_text: "execute", send_media: "deny" } }],
    entryAssignment: { roleId: "reception", assignee: owner } });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await seedCommercialOsExecutionCertificate(tenantId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp",
    channelId: "channel-1", contactPhone: "5531999999999" });
  const first = await inbound("first");
  assert.equal(first.status, "created");
  const ref = commercialCaseWorkRef({ tenantId, caseId });
  assert.equal((await ref.get()).data()?.status, "pending");
  assert.equal((await ref.get()).data()?.revision, 1);
  assert.equal((await recordRoutedCommercialEvent({ tenantId, chatId: caseId,
    sourceId: first.event.sourceId, kind: "customer_message", referenceId: first.event.referenceId,
    queueWork: true })).status, "duplicate");
  assert.equal((await ref.get()).data()?.revision, 1);
  const claimed = await claimCommercialCaseWork({ tenantId, caseId });
  await assert.rejects(() => claimCommercialCaseWork({ tenantId, caseId }), /case_work_not_claimable/);
  const second = await inbound("second");
  assert.equal(second.status, "created");
  assert.equal((await ref.get()).data()?.status, "processing");
  assert.equal((await ref.get()).data()?.revision, 2);
  assert.equal((await finishCommercialCaseWork({ tenantId, caseId, token: claimed.token,
    revision: claimed.revision, outcome: "completed", reason: "old_pass" })).status, "pending");
  let runs = 0;
  const result = await runQueuedCommercialCaseWork({ tenantId, caseId }, {
    runCycle: async ({ roleId }) => {
      runs++;
      assert.equal(roleId, "reception");
      return { status: "idle" };
    },
  });
  assert.deepEqual(result, { status: "completed", caseStatus: "idle" });
  assert.equal(runs, 1);
  assert.equal((await ref.get()).data()?.revision, 2);
  assert.equal((await ref.get()).data()?.status, "completed");
  await assert.rejects(() => claimCommercialCaseWork({ tenantId, caseId }), /case_work_not_claimable/);
  const thirdId = `third-${suffix}`;
  messages.push(thirdId);
  await adminDb.collection("messages").doc(thirdId).set({ tenantId, chatId: caseId,
    sender: "client", text: "third" });
  assert.deepEqual(await observePersistedInboundMessage({ tenantId, chatId: caseId, messageId: thirdId }),
    { status: "queued", caseId });
  assert.equal((await ref.get()).data()?.status, "pending");
  assert.equal((await ref.get()).data()?.revision, 3);
  let picked = 0;
  const pass = await runCommercialCaseWorkPass({ limit: 1 }, {
    runItem: async (target) => {
      picked++;
      assert.deepEqual(target, { tenantId, caseId });
      return { status: "completed", caseStatus: "idle" };
    },
  });
  assert.equal(pass.status, "processed");
  assert.equal(pass.attempted, 1);
  assert.equal(picked, 1);
  const expired = await claimCommercialCaseWork({ tenantId, caseId, leaseMs: 30_000,
    nowMs: Date.now() - 60_000 });
  const recovered = await runCommercialCaseWorkPass({ limit: 1 }, {
    runItem: async (target) => {
      assert.deepEqual(target, { tenantId, caseId });
      return { status: "completed", caseStatus: "idle" };
    },
  });
  assert.equal(recovered.attempted, 1);
  assert.equal(recovered.results[0]?.status, "completed");
  await finishCommercialCaseWork({ tenantId, caseId, token: expired.token,
    revision: expired.revision, outcome: "completed", reason: "recovered" });
  await inbound("fourth");
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (attempt > 1) await ref.update({ nextAttemptAtMs: Date.now() - 1 });
    const failed = await runQueuedCommercialCaseWork({ tenantId, caseId }, {
      runCycle: async () => { throw new Error("commercial_decision_model_http_503: provider detail"); },
    });
    assert.equal(failed.errorCode, "commercial_decision_model_http_503");
    assert.equal(failed.status, attempt < 4 ? "retry" : "needs_attention");
    assert.equal((await ref.get()).data()?.attempts, attempt);
    if (attempt === 1) {
      await assert.rejects(() => claimCommercialCaseWork({ tenantId, caseId }), /case_work_not_claimable/);
      const dueAt = Number((await ref.get()).data()?.nextAttemptAtMs);
      assert.equal((await runCommercialCaseWorkPass({ limit: 1, nowMs: dueAt - 1 })).attempted, 0);
      assert.equal((await runCommercialCaseWorkPass({ limit: 1, nowMs: dueAt + 1 }, {
        runItem: async () => ({ status: "completed", caseStatus: "idle" }),
      })).attempted, 1);
    }
  }
  await inbound("fifth");
  assert.equal((await ref.get()).data()?.status, "pending");
  assert.equal((await ref.get()).data()?.attempts, 0);
  const permanent = await runQueuedCommercialCaseWork({ tenantId, caseId }, {
    runCycle: async () => { throw new Error("entry_assignment_unconfigured"); },
  });
  assert.equal(permanent.status, "needs_attention");
  assert.equal(permanent.errorCode, "entry_assignment_unconfigured");
  await inbound("sixth");
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { executionEnabled: false } },
    { merge: true });
  const disabled = await runCommercialCaseWorkPass({ limit: 1 });
  assert.equal(disabled.results[0]?.status, "needs_attention");
  assert.equal((await ref.get()).data()?.lastOutcome, "commercial_os_not_exclusive_executor");
});
