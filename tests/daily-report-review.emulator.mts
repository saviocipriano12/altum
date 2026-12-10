import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { dailyReportDays, todayForDailyReport } from "../lib/client-daily-report.ts";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET, POST } = await import("../app/api/tenant/[tenantId]/daily-reports/route.ts");

test("actionable plans, scoped previews and reviewed report delivery share one snapshot", async () => {
  const tenantId = `qa_report_review_${randomUUID()}`;
  const dateKey = "2030-03-06";
  const scope = { params: Promise.resolve({ tenantId }) };
  const reportRef = adminDb.collection("tenant_daily_reports").doc(`${tenantId}_${dateKey}`);
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const company = adminDb.collection("tenants").doc(tenantId);
  const channel = adminDb.collection("tenant_channels").doc(`${tenantId}_channel`);
  const recipient = "5511987654321";
  const nextRecipient = "5511987654567";
  const fixtureRefs: FirebaseFirestore.DocumentReference[] = [reportRef, settings, channel, company];
  const accountIds: string[] = [];
  const originalFetch = globalThis.fetch;
  const outgoing: { number: string; text: string }[] = [];
  let releaseSend = () => {};
  let signalSend = () => {};
  const reachedProvider = new Promise<void>(resolve => { signalSend = resolve; });
  const resumeProvider = new Promise<void>(resolve => { releaseSend = resolve; });

  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return originalFetch(input, init);
    assert.equal(url.hostname, "report-fixture.invalid");
    assert.match(url.pathname, /^\/message\/sendText\//);
    outgoing.push(JSON.parse(String(init?.body)));
    signalSend();
    await resumeProvider;
    return Response.json({ key: { id: "private-provider-id" } });
  };

  const seed = (collection: string, suffix: string, data: Record<string, unknown>) => {
    const ref = adminDb.collection(collection).doc(`${tenantId}_${suffix}`);
    fixtureRefs.push(ref);
    return ref.set({ tenantId, ...data });
  };

  async function tokenFor(role: "client_owner" | "client_viewer", team = false) {
    const uid = `${tenantId}_${role}${team ? "_team" : ""}`;
    const email = `${uid}@qa.invalid`;
    const password = "DailyReportFixture-42!";
    const user = adminDb.collection("users").doc(uid);
    const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
    accountIds.push(uid);
    fixtureRefs.push(user, membership);
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    await Promise.all([
      user.set({ tenantId, email, role, status: "active" }),
      membership.set({ tenantId, userId: uid, role, status: "active", ...(role === "client_viewer"
        ? { capabilities: team ? ["view_metrics", "view_team_records"] : ["view_metrics"] } : {}) }),
    ]);
    const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).idToken as string;
  }

  const endpoint = `http://127.0.0.1/api/tenant/${tenantId}/daily-reports`;
  const headers = (token: string) => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
  const read = (token: string, day = dateKey) => GET(new Request(`${endpoint}?dateKey=${day}`, { headers: headers(token) }), scope);
  const write = (token: string, fields = {}) => POST(new Request(endpoint, {
    method: "POST", headers: headers(token), body: JSON.stringify({ dateKey, ...fields }),
  }), scope);

  try {
    const [owner, viewer, personal] = await Promise.all([tokenFor("client_owner"), tokenFor("client_viewer", true), tokenFor("client_viewer"),
      company.set({ name: "Empresa de teste", status: "active", billingStatus: "active" }),
      settings.set({ tenantId, timezone: "America/Manaus", dailyReport: { ownerName: "Camila Ramos", ownerPhone: recipient } }),
    ]);
    const today = todayForDailyReport(new Date(), "America/Manaus");
    const [, yesterday, earlier] = dailyReportDays(today, 3);
    const missing = await GET(new Request(`${endpoint}?dateKey=${today}&stored=1`, { headers: headers(owner) }), scope);
    assert.equal(missing.status, 200);
    assert.equal((await missing.json()).report, null);
    assert.equal((await adminDb.collection("tenant_daily_reports").doc(`${tenantId}_${today}`).get()).exists, false);
    const history = (token: string) => GET(new Request(`${endpoint}?view=history&rangeDays=7`, { headers: headers(token) }), scope);
    await Promise.all([
      seed("tenant_daily_reports", yesterday, { dateKey: yesterday, ownerPhone: recipient, metrics: [{ id: "won_deals", value: 0 }] }),
      seed("tenant_daily_reports", earlier, { dateKey: earlier }),
      seed("tenant_daily_reports", "2031-01-01", { dateKey: "2031-01-01" }),
    ]);
    const saved = await history(viewer);
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).entries, [
      { dateKey: yesterday, wonDeals: 0 }, { dateKey: earlier },
    ]);
    assert.equal((await history(personal)).status, 403);
    assert.equal((await read(personal)).status, 403);
    assert.equal((await write(personal)).status, 403);
    const invalid = await read(owner, "2030-02-30");
    assert.equal(invalid.status, 400);
    const first = await read(owner);
    assert.equal(first.status, 200);
    const initial = (await first.json()).report;
    assert.deepEqual(initial.tomorrowPlan, []);
    assert.match(initial.whatsappText, /Sem ações previstas para o próximo dia/);
    assert.equal(initial.ownerLastFour, "4321");
    assert.equal(initial.ownerPhone, undefined);
    const viewOnly = await read(viewer);
    assert.equal(viewOnly.status, 200);
    const visible = (await viewOnly.json()).report;
    assert.equal(visible.sendReview, undefined);
    assert.equal(visible.ownerName, undefined);
    assert.equal((await write(viewer, { send: true, expectedReview: initial.sendReview })).status, 403);

    const upcoming = new Date("2030-03-07T15:00:00Z");
    const waitTime = Date.now();
    await Promise.all([
      seed("lead_tasks", "return", { dueAt: upcoming, status: "pending" }),
      seed("leads", "hot", { heat: "quente", pipelineStage: "contato", createdAt: new Date("2030-03-06T17:00:00Z") }),
      seed("leads", "cold", { heat: "frio", priority: "high", pipelineStage: "contato" }),
      seed("leads", "closed", { heat: "quente", pipelineStage: "ganho", wonAt: new Date("2030-03-06T17:00:00Z") }),
      seed("chats", "waiting", { status: "open", queueStatus: "assigned_waiting", assignedTo: "agent",
        lastClientMessageAt: new Date(waitTime - 60_000), slaDueAt: new Date(waitTime + 60_000) }),
      seed("chats", "answered", { status: "open", queueStatus: "assigned_waiting", assignedTo: "agent",
        lastClientMessageAt: new Date(waitTime - 120_000), lastAgentMessageAt: new Date(waitTime - 60_000), slaDueAt: new Date(waitTime - 1) }),
    ]);
    const refreshed = (await (await write(owner)).json()).report;
    assert.equal(refreshed.metrics.find((metric: { id: string }) => metric.id === "won_deals")?.value, 1);
    assert.deepEqual(refreshed.tomorrowPlan.map((item: { id: string }) => item.id), ["reply_waiting", "hot_leads", "tomorrow_tasks"]);
    assert.match(refreshed.tomorrowPlan[0].description, /^1 conversa aguarda/);
    assert.match(refreshed.tomorrowPlan[1].href, /focus=hot/);
    assert.match(refreshed.tomorrowPlan[1].description, /^1 oportunidade quente/);
    assert.match(refreshed.tomorrowPlan[2].href, /taskId=/);
    assert.equal(refreshed.alerts.find((item: { id: string }) => item.id === "sla"), undefined);
    assert.notEqual(refreshed.sendReview, initial.sendReview);
    const stale = await write(owner, { send: true, expectedReview: initial.sendReview });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).result.reason, "daily_report_review_required");

    await settings.update({ "dailyReport.ownerPhone": nextRecipient });
    const changed = await write(owner, { send: true, expectedReview: refreshed.sendReview });
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).result.reason, "daily_report_destination_changed");
    const next = (await (await write(owner)).json()).report;
    const unavailable = await write(owner, { send: true, expectedReview: next.sendReview });
    assert.equal(unavailable.status, 422);
    const failure = (await unavailable.json()).result.report;
    assert.equal(failure.sendStatus, "failed");
    assert.equal(failure.sendError, "daily_report_channel_unavailable");
    const preview = (await (await write(owner)).json()).report;
    assert.deepEqual(preview.deliveryUpdatedAt, failure.deliveryUpdatedAt);
    assert.equal(preview.sendStatus, "failed");
    assert.equal(outgoing.length, 0);

    await channel.set({ tenantId, type: "whatsapp", provider: "evolution", status: "active", accessToken: "synthetic",
      metadata: { gatewayEndpoint: "https://report-fixture.invalid", sessionId: "report-qa" } });
    const send = write(owner, { send: true, expectedReview: preview.sendReview });
    try {
      const early = await Promise.race([reachedProvider.then(() => null), send]);
      if (early) assert.fail(`Provider was not called: ${early.status} ${await early.text()}`);
      const overlapping = await write(owner, { send: true, expectedReview: preview.sendReview });
      assert.equal(overlapping.status, 409);
      assert.equal((await overlapping.json()).result.reason, "daily_report_in_progress");
    } finally {
      releaseSend();
    }
    const delivered = await send;
    assert.equal(delivered.status, 200);
    const sent = (await delivered.json()).result.report;
    assert.equal(sent.sendStatus, "sent");
    assert.equal(sent.sentReportDataAt, preview.dataUpdatedAt);
    assert.equal(sent.sentRecipientLastFour, "4567");
    assert.equal(sent.whatsappPayload, undefined);
    assert.deepEqual(outgoing, [{ number: nextRecipient, text: preview.whatsappText }]);

    const updated = (await (await write(owner)).json()).report;
    assert.equal(updated.sendStatus, "sent");
    assert.equal(updated.sentReportDataAt, sent.sentReportDataAt);
    assert.notEqual(updated.dataUpdatedAt, sent.sentReportDataAt);
    assert.deepEqual(updated.sentAt, sent.sentAt);
  } finally {
    releaseSend();
    globalThis.fetch = originalFetch;
    await Promise.allSettled([...fixtureRefs.map(ref => ref.delete()), ...accountIds.map(uid => adminAuth.deleteUser(uid))]);
    await adminDb.terminate();
  }
});
