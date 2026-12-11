import test, {after, before} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {NextRequest} from "next/server";

Object.assign(process.env, {
  APP_URL: "http://127.0.0.1:3019",
  GOOGLE_CALENDAR_CLIENT_ID: "qa-calendar-client", GOOGLE_CALENDAR_CLIENT_SECRET: "qa-calendar-secret",
  SECRET_ENCRYPTION_KEY: "a1".repeat(32),
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});
const {adminAuth, adminDb} = await import("../app/lib/server/firebase-admin.ts");
const {GET, POST, DELETE} = await import("../app/api/tenant/[tenantId]/google-calendar/route.ts");
const {GET: callback} = await import("../app/api/integrations/google-calendar/callback/route.ts");
const {buildLeadSchedulingAdapter} = await import("../lib/server/crm/scheduling.ts");

const tenantId = "qa_google_calendar_" + Date.now();
const owner = tenantId + "_owner", agent = tenantId + "_agent", outsider = tenantId + "_outsider";
const otherTenant = tenantId + "_other";
const app = process.env.APP_URL!;
const path = "/api/tenant/" + tenantId + "/google-calendar";
const context = {params: Promise.resolve({tenantId})};
const connection = adminDb.collection("tenant_google_calendar_connections").doc(tenantId);
const start = "2027-02-16T13:00:00.000Z", end = "2027-02-16T14:00:00.000Z";
const shared = "comercial@calendar.test", personal = "pessoal@calendar.test";
const grantedScopes = "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.freebusy";
const tokens: Record<string, string> = {};
let providerCalls = 0, codeExchanges = 0;
let slowAvailability: {entered: () => void; release: Promise<void>} | null = null;
let calendarError = false;

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "oauth2.googleapis.com") {
    providerCalls++;
    const body = new URLSearchParams(String(init?.body));
    if (body.get("grant_type") === "authorization_code") {
      codeExchanges++;
      assert.equal(body.get("redirect_uri"), app + "/api/integrations/google-calendar/callback");
      const challenge = createHash("sha256").update(body.get("code_verifier")!).digest("base64url");
      assert.equal(body.get("code"), challenge);
      return Response.json({access_token: "calendar-access-test-only", refresh_token: "calendar-refresh-test-only", scope: grantedScopes});
    }
    assert.equal(body.get("refresh_token"), "calendar-refresh-test-only");
    return Response.json({access_token: "calendar-access-test-only"});
  }
  if (url.hostname === "www.googleapis.com") {
    providerCalls++;
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer calendar-access-test-only");
    if (url.pathname.endsWith("/calendarList")) {
      return url.searchParams.get("pageToken") === "p2"
        ? Response.json({items: [{id: personal, summary: "Pessoal", accessRole: "owner"}]})
        : Response.json({items: [{id: shared, summary: "Comercial", accessRole: "freeBusyReader"}], nextPageToken: "p2"});
    }
    if (url.pathname.endsWith("/calendarList/" + encodeURIComponent(shared))) {
      return Response.json({id: shared, summary: "Comercial", accessRole: "freeBusyReader"});
    }
    if (url.pathname.endsWith("/freeBusy")) {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(Object.keys(body).sort(), ["items", "timeMax", "timeMin"]);
      assert.deepEqual(body.items, [{id: shared}]);
      if (slowAvailability && body.timeMin === start) {
        slowAvailability.entered();
        await slowAvailability.release;
      }
      if (calendarError) return Response.json({calendars: {[shared]: {errors: [{reason: "notFound"}]}}});
      return Response.json({calendars: {[shared]: {busy: [
        {start: "2027-02-16T12:30:00Z", end: "2027-02-16T13:00:00Z"},
        {start: "2027-02-16T14:00:00Z", end: "2027-02-16T15:00:00Z"},
      ]}}});
    }
  }
  assert.equal(url.hostname, "127.0.0.1", "the test must never use a real provider");
  return originalFetch(input, init);
};

async function signIn(uid: string, company: string, role: string) {
  const email = uid + "@qa.invalid", password = "GoogleCalendarQa2026!";
  await adminAuth.createUser({uid, email, password});
  await adminDb.collection("users").doc(uid).set({tenantId: company, role, status: "active"});
  await adminDb.collection("tenant_users").doc(company + "_" + uid).set({tenantId: company, userId: uid, role, status: "active"});
  const res = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only",
    {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email, password, returnSecureToken: true})});
  assert.equal(res.status, 200);
  tokens[uid] = (await res.json()).idToken;
}

before(async () => {
  await Promise.all([signIn(owner, tenantId, "client_owner"), signIn(agent, tenantId, "client_agent"), signIn(outsider, otherTenant, "client_owner")]);
  await Promise.all([
    adminDb.collection("tenant_entitlements").doc(tenantId).set({tenantId, mode: "custom", modules: {crm: true}, limits: {}}),
    adminDb.collection("tenant_settings").doc(tenantId).set({tenantId, integrations: {googleCalendar: {calendarId: "unverified@calendar.test"}}}),
  ]);
});

after(async () => {
  globalThis.fetch = originalFetch;
  await Promise.all([connection.delete(), adminDb.collection("tenant_entitlements").doc(tenantId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete(),
    ...[[owner, tenantId], [agent, tenantId], [outsider, otherTenant]].map(async ([uid, company]) => {
      await Promise.all([adminAuth.deleteUser(uid), adminDb.collection("users").doc(uid).delete(),
        adminDb.collection("tenant_users").doc(company + "_" + uid).delete()]);
    })]);
  await adminDb.terminate();
});

function request(uid: string, method: string, body?: object) {
  return new Request(app + path, {method, headers: {"Authorization": "Bearer " + tokens[uid], "Content-Type": "application/json"},
    ...(body ? {body: JSON.stringify(body)} : {})});
}

const post = (uid: string, body: object) => POST(request(uid, "POST", body), context);

async function startConnection() {
  const res = await post(owner, {action: "connect"});
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie || "", /HttpOnly/i);
  assert.match(cookie || "", /SameSite=lax/i);
  const url = new URL((await res.json()).url);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("scope"), grantedScopes);
  const cb = new URL("/api/integrations/google-calendar/callback", app);
  cb.searchParams.set("state", url.searchParams.get("state")!);
  cb.searchParams.set("code", url.searchParams.get("code_challenge")!);
  return {cb, cookie: cookie!.split(";")[0]};
}

test("only the managing tenant can authorize a Google calendar and only the initiating browser can complete the latest attempt", async () => {
  assert.equal((await GET(request(outsider, "GET"), context)).status, 403);
  assert.equal((await post(agent, {action: "connect"})).status, 403);
  assert.equal((await post(agent, {action: "list"})).status, 403);
  const old = await startConnection();
  const current = await startConnection();
  const wrongBrowser = await callback(new NextRequest(current.cb));
  assert.match(wrongBrowser.headers.get("location") || "", /calendarResult=expired/);
  const superseded = await callback(new NextRequest(old.cb, {headers: {cookie: old.cookie}}));
  assert.match(superseded.headers.get("location") || "", /calendarResult=failed/);
  assert.equal(codeExchanges, 0);
  const success = await callback(new NextRequest(current.cb, {headers: {cookie: current.cookie}}));
  assert.match(success.headers.get("location") || "", /calendarResult=authorized/);
  const replay = await callback(new NextRequest(current.cb, {headers: {cookie: current.cookie}}));
  assert.match(replay.headers.get("location") || "", /calendarResult=failed/);
  assert.equal(codeExchanges, 1);
  assert.match((await connection.get()).get("refreshToken"), /^enc:v1:/);
  assert.deepEqual(await (await GET(request(agent, "GET"), context)).json(), {configured: true, authorized: true, calendar: null});
});

test("a seller can check a selected calendar without seeing event details or creating an external booking", async () => {
  assert.equal((await post(agent, {action: "select", calendarId: shared})).status, 403);
  const list = await (await post(owner, {action: "list"})).json();
  assert.deepEqual(list.calendars, [{id: shared, name: "Comercial"}]);
  const page = await (await post(owner, {action: "list", page: list.nextPage})).json();
  assert.deepEqual(page.calendars, [{id: personal, name: "Pessoal"}]);
  const selected = await post(owner, {action: "select", calendarId: shared});
  assert.equal(selected.status, 200);
  assert.deepEqual(await selected.json(), {configured: true, authorized: true, calendar: "Comercial"});
  assert.equal((await post(agent, {action: "check", startAt: end, endAt: start})).status, 400);
  const free = await post(agent, {action: "check", startAt: start, endAt: end});
  assert.deepEqual(await free.json(), {availability: "free", calendar: "Comercial"});
  const busy = await post(agent, {action: "check", startAt: start, endAt: "2027-02-16T14:30:00Z"});
  assert.deepEqual(await busy.json(), {availability: "busy", calendar: "Comercial"});
  calendarError = true;
  try {
    const unavailable = await post(agent, {action: "check", startAt: start, endAt: end});
    assert.equal(unavailable.status, 409);
    assert.equal((await unavailable.json()).code, "reconnect_required");
  } finally { calendarError = false; }
  assert.equal((await buildLeadSchedulingAdapter({tenantId, lead: {nome: "QA"}})).syncReady, false);
});

test("disconnect invalidates a pending availability response before it reaches the seller", async () => {
  assert.equal((await DELETE(request(agent, "DELETE"), context)).status, 403);
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => {enter = resolve;});
  slowAvailability = {entered: enter, release: new Promise<void>(resolve => {release = resolve;})};
  const pending = post(agent, {action: "check", startAt: start, endAt: end});
  try {
    await Promise.race([started, pending.then(reply => {throw new Error("Check completed before disconnect: " + reply.status);})]);
    const result = await DELETE(request(owner, "DELETE"), context);
    assert.deepEqual(await result.json(), {configured: true, authorized: false, calendar: null});
  } finally { release(); slowAvailability = null; }
  const outdated = await pending;
  assert.equal(outdated.status, 409);
  assert.equal((await outdated.json()).code, "connection_changed");
  const before = providerCalls;
  await post(agent, {action: "check", startAt: start, endAt: end});
  assert.equal(providerCalls, before);
});
