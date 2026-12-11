import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { CAMPAIGN_RANGES, campaignRangeDates } from "../lib/client-campaign-coverage.ts";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { GET: metrics } = await import("../app/api/tenant/[tenantId]/metrics-summary/route");
const { GET: tracking } = await import("../app/api/tenant/[tenantId]/growth/revenue-graph/route");
const { GET: readMeta, POST: syncMeta } = await import("../app/api/tenant/[tenantId]/growth/meta-ads/operator/route");
const { GET: readGoogle, POST: syncGoogle } = await import("../app/api/tenant/[tenantId]/growth/google-ads/operator/route");

const { OPERATOR_REPORT_WINDOWS, operatorReportWindowId } = await import("../lib/server/growth/operator-storage");
const { runTenantCampaignSync } = await import("../lib/server/campaigns/tenant-sync");

test("campaign and CRM requests use calendar days and keep ad reports across syncs", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = `campaign_period_${suffix}`;
  const uid = `owner_${suffix}`;
  const email = `${uid}@demo.invalid`;
  const password = `${randomUUID()}Aa!`;
  const now = new Date();
  const dates = campaignRangeDates(90, now);
  const initial90 = new Date(`${dates.from}T00:00:00.000Z`);
  const initial14 = new Date(`${campaignRangeDates(14, now).from}T00:00:00.000Z`);
  const metaId = `meta_${suffix}`;
  const googleId = `google_${suffix}`;
  const operators = [
    { provider: "meta-ads", collection: "meta_ads_operator_reports", channelId: metaId, accountId: "act_12345", read: readMeta, sync: syncMeta },
    { provider: "google-ads", collection: "google_ads_operator_reports", channelId: googleId, accountId: "1234567890", read: readGoogle, sync: syncGoogle },
  ] as const;
  const fixtures = [
    adminDb.collection("tenants").doc(tenantId),
    adminDb.collection("tenant_entitlements").doc(tenantId),
    adminDb.collection("users").doc(uid),
    adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`),
    adminDb.collection("tenant_channels").doc(metaId),
    adminDb.collection("tenant_channels").doc(googleId),
    adminDb.collection("leads").doc(`${tenantId}_boundary90`),
    adminDb.collection("leads").doc(`${tenantId}_boundary14`),
    adminDb.collection("leads").doc(`${tenantId}_before`),
    ...operators.map(({ collection, channelId }) => adminDb.collection(collection).doc(`${tenantId}_${channelId}`)),
    ...operators.flatMap(({ collection, channelId }) => CAMPAIGN_RANGES.map(days =>
      adminDb.collection(OPERATOR_REPORT_WINDOWS).doc(operatorReportWindowId(collection, tenantId, channelId, days)))),
  ];
  const [tenant, entitlements, user, membership, meta, google, oldLead, recentLead, outsideLead] = fixtures;
  const googleEnv = ["GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET", "GOOGLE_ADS_DEVELOPER_TOKEN"] as const;
  const previousEnv = googleEnv.map(key => process.env[key]);
  process.env.GOOGLE_ADS_CLIENT_ID = "fixture-client";
  process.env.GOOGLE_ADS_CLIENT_SECRET = "fixture-secret";
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "fixture-developer";
  t.after(async () => {
    for (const [index, key] of googleEnv.entries()) {
      if (previousEnv[index] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[index];
    }
    const generated = await Promise.all(["campaign_sync_logs", "campaign_snapshots", "ad_creative_snapshots", "ai_internal_notifications"]
      .map(name => adminDb.collection(name).where("tenantId", "==", tenantId).get()));
    await Promise.all([...fixtures, ...generated.flatMap(snap => snap.docs.map(doc => doc.ref))].map(ref => ref.delete()));
    await adminAuth.deleteUser(uid);
    await adminDb.terminate();
  });

  const actualFetch = globalThis.fetch;
  const metaWindows: unknown[] = [];
  const googleQueries: string[] = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "graph.facebook.com") {
      if (url.pathname.endsWith("/insights")) metaWindows.push(JSON.parse(url.searchParams.get("time_range") || "{}"));
      return Response.json({ data: [] });
    }
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "fixture-access", expires_in: 3600 });
    if (url.hostname === "googleads.googleapis.com") {
      googleQueries.push(JSON.parse(String(init?.body || "{}")).query);
      return Response.json({ results: [] });
    }
    assert.equal(url.hostname, "127.0.0.1");
    return actualFetch(input, init);
  });

  await Promise.all([
    adminAuth.createUser({ uid, email, password, emailVerified: true }),
    tenant.set({ name: "Empresa fictícia", status: "active", billingStatus: "active" }),
    entitlements.set({ tenantId, mode: "custom", entitlementSource: "admin_fixture", modules: { crm: true, marketing: true } }),
    user.set({ tenantId, role: "client_owner", status: "active" }),
    membership.set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
    meta.set({ tenantId, status: "active", type: "meta_ads", accessToken: "fixture-meta", externalAccountId: "act_12345" }),
    google.set({ tenantId, status: "active", type: "google_ads", refreshToken: "fixture-google", externalAccountId: "1234567890" }),
    oldLead.set({ tenantId, createdAt: initial90 }),
    recentLead.set({ tenantId, createdAt: initial14 }),
    outsideLead.set({ tenantId, createdAt: new Date(initial90.getTime() - 1) }),
  ]);
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.ok(login.ok);
  const { idToken } = await login.json();
  const headers = { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" };
  const context = { params: Promise.resolve({ tenantId }) };
  const request = (path: string, body?: Record<string, unknown>) => new Request(
    `http://127.0.0.1/api/tenant/${tenantId}${path}`, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) },
  );

  for (const [rangeDays, count] of [[90, 2], [14, 1]] as const) {
    const [summary, graph] = await Promise.all([
      metrics(request(`/metrics-summary?rangeDays=${rangeDays}`), context),
      tracking(request(`/growth/revenue-graph?rangeDays=${rangeDays}`), context),
    ]);
    assert.equal(summary.status, 200, await summary.clone().text());
    assert.equal(graph.status, 200, await graph.clone().text());
    const [results, attribution] = await Promise.all([summary.json(), graph.json()]);
    assert.equal(results.rangeDays, rangeDays);
    assert.equal(attribution.rangeDays, rangeDays);
    assert.equal(attribution.cohort.from, `${results.windows.current.start}T00:00:00.000Z`);
    assert.equal(results.metrics.totalLeads, count);
    assert.equal(attribution.coverage.leadsInCohort, count);
  }

  // Preserve a report saved before the new storage existed.
  await Promise.all(operators.map(({ collection, channelId, accountId }) => adminDb.collection(collection).doc(`${tenantId}_${channelId}`).set({
    tenantId, channelId, accountId, generatedAt: now,
    report: { ...campaignRangeDates(14, now), accountId, currency: "BRL", totals: { spend: 203, impressions: 900 }, campaigns: [{ id: "legacy" }] },
  })));

  const [metaReport, googleReport] = await Promise.all([
    syncMeta(request("/growth/meta-ads/operator", { channelId: metaId, rangeDays: 90 }), context),
    syncGoogle(request("/growth/google-ads/operator", { channelId: googleId, rangeDays: 90 }), context),
  ]);
  for (const response of [metaReport, googleReport]) {
    assert.equal(response.status, 200, await response.clone().text());
    const { report } = await response.json();
    assert.deepEqual({ from: report.from, to: report.to }, dates);
  }
  assert.deepEqual(metaWindows, Array.from({ length: 3 }, () => ({ since: dates.from, until: dates.to })));
  assert.equal(googleQueries.length, 4);
  assert.ok(googleQueries.every(query => query.includes(`segments.date BETWEEN '${dates.from}' AND '${dates.to}'`)));

  for (const { provider, channelId, sync, read } of operators) {
    const path = `/growth/${provider}/operator`;
    const refreshed = await sync(request(path, { channelId, rangeDays: 30 }), context);
    assert.equal(refreshed.status, 200, await refreshed.clone().text());
    const response = await read(request(`${path}?rangeDays=30`), context);
    assert.equal(response.status, 200, await response.clone().text());
    const { reports } = await response.json();
    assert.equal(reports[0].isLatest, true);
  }

  const job = await runTenantCampaignSync({ tenantId, days: 1, maxRetriesPerDate: 0 });
  assert.equal(job.synced, 2, JSON.stringify(job));
  for (const { provider, read, accountId, channelId } of operators) {
    const path = `/growth/${provider}/operator`;
    const latest = await read(request(path), context);
    assert.equal(latest.status, 200, await latest.clone().text());
    const { reports: latestReports } = await latest.json();
    assert.equal(latestReports[0].report.from, dates.to);
    assert.equal(latestReports[0].report.to, dates.to);

    for (const rangeDays of [14, 30, 90] as const) {
      const selected = await read(request(`${path}?rangeDays=${rangeDays}`), context);
      assert.equal(selected.status, 200, await selected.clone().text());
      const payload = await selected.json();
      const expected = campaignRangeDates(rangeDays, now);
      assert.equal(payload.rangeDays, rangeDays);
      assert.equal(payload.reports.length, 1);
      assert.equal(payload.reports[0].channelId, channelId);
      assert.equal(payload.reports[0].isLatest, false);
      assert.equal(payload.reports[0].report.accountId, accountId);
      assert.equal(payload.reports[0].report.from, expected.from);
      assert.equal(payload.reports[0].report.to, expected.to);
    }

    const coverage = await read(request(`${path}?rangeDays=14&view=coverage`), context);
    assert.equal(coverage.status, 200, await coverage.clone().text());
    const { reports } = await coverage.json();
    assert.deepEqual(reports[0].report, { ...campaignRangeDates(14, now), accountId, currency: "BRL", totals: { spend: 203 } });
  }

  await google.update({ externalAccountId: "0000000010" });
  const changed = await readGoogle(request("/growth/google-ads/operator?rangeDays=90"), context);
  assert.equal(changed.status, 200, await changed.clone().text());
  assert.deepEqual((await changed.json()).reports, []);
});
