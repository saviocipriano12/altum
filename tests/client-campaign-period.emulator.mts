import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { campaignRangeDates } from "../lib/client-campaign-coverage.ts";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { GET: metrics } = await import("../app/api/tenant/[tenantId]/metrics-summary/route");
const { GET: tracking } = await import("../app/api/tenant/[tenantId]/growth/revenue-graph/route");
const { POST: syncMeta } = await import("../app/api/tenant/[tenantId]/growth/meta-ads/operator/route");
const { POST: syncGoogle } = await import("../app/api/tenant/[tenantId]/growth/google-ads/operator/route");

test("campaign, CRM and tracking requests use the selected calendar days", async t => {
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
    adminDb.collection("meta_ads_operator_reports").doc(`${tenantId}_${metaId}`),
    adminDb.collection("google_ads_operator_reports").doc(`${tenantId}_${googleId}`),
  ];
  const [tenant, entitlements, user, membership, meta, google, oldLead, recentLead, outsideLead] = fixtures;
  const previousEnv = [process.env.GOOGLE_ADS_CLIENT_ID, process.env.GOOGLE_ADS_CLIENT_SECRET];
  process.env.GOOGLE_ADS_CLIENT_ID = "fixture-client";
  process.env.GOOGLE_ADS_CLIENT_SECRET = "fixture-secret";
  t.after(async () => {
    for (const [index, key] of ["GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET"].entries()) {
      if (previousEnv[index] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[index];
    }
    await Promise.all(fixtures.map(ref => ref.delete()));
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
});
