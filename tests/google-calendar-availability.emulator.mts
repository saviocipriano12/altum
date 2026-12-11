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
const {GET: readMeeting, POST: publishMeeting} = await import("../app/api/tenant/[tenantId]/appointments/[appointmentId]/google-calendar/route.ts");
const {POST: createMeeting} = await import("../app/api/tenant/[tenantId]/appointments/route.ts");
const {PATCH: saveAppointment} = await import("../app/api/tenant/[tenantId]/appointments/[appointmentId]/route.ts");
const {runAutomaticGoogleCalendarPass} = await import("../lib/server/crm/google-calendar-appointment.ts");
const {GET: callback} = await import("../app/api/integrations/google-calendar/callback/route.ts");
const {buildLeadSchedulingAdapter} = await import("../lib/server/crm/scheduling.ts");
const {POST: askSupport} = await import("../app/api/client-portal/support/route.ts");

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
let calendarError = false, writeGrant = false, dropInsertResponse = false;
let remoteEvent: {id: string; etag: string; start: {dateTime: string}; attendees?: unknown[]} | null = null;
let slowEventRead: {entered: () => void; release: Promise<void>} | null = null;
let failPatchBeforeWrite = false;
let slowPatch: {entered: () => void; release: Promise<void>} | null = null;
const remoteWrites: string[] = [];
const scopesFor = (publish: boolean) => publish ? grantedScopes + " https://www.googleapis.com/auth/calendar.events" : grantedScopes;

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
      return Response.json({access_token: "calendar-access-test-only", refresh_token: "calendar-refresh-test-only", scope: scopesFor(writeGrant)});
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
        : Response.json({items: [{id: shared, summary: "Comercial", accessRole: writeGrant ? "writer" : "freeBusyReader"}], nextPageToken: "p2"});
    }
    if (url.pathname.endsWith("/calendarList/" + encodeURIComponent(shared))) {
      return Response.json({id: shared, summary: "Comercial", accessRole: writeGrant ? "writer" : "freeBusyReader"});
    }
    if (url.pathname.startsWith("/calendar/v3/calendars/")) {
      assert.match(url.pathname, new RegExp("^/calendar/v3/calendars/" + encodeURIComponent(shared) + "/events"));
      const method = init?.method || "GET";
      const id = url.pathname.split("/")[6];
      if (method === "GET") {
        if (slowEventRead) {
          slowEventRead.entered();
          await slowEventRead.release;
        }
        return remoteEvent?.id === id ? Response.json(remoteEvent) : new Response(null, {status: 404});
      }
      assert.equal(url.searchParams.get("sendUpdates"), "none");
      if (method === "PATCH" && failPatchBeforeWrite) {
        failPatchBeforeWrite = false;
        return new Response(null, {status: 503});
      }
      remoteWrites.push(method);
      if (method === "POST") {
        const payload = JSON.parse(String(init?.body));
        assert.deepEqual(Object.keys(payload).sort(), ["end", "extendedProperties", "id", "start", "summary"]);
        assert.match(payload.id, /^[a-f0-9]{64}$/);
        remoteEvent = {...payload, etag: '"v1"'};
        if (dropInsertResponse) { dropInsertResponse = false; throw new Error("Simulated network loss after Google saved the event"); }
        return Response.json(remoteEvent);
      }
      assert.equal(remoteEvent?.id, id);
      assert.equal(new Headers(init?.headers).get("if-match"), remoteEvent?.etag);
      if (method === "PATCH") {
        if (slowPatch) {
          slowPatch.entered();
          await slowPatch.release;
        }
        remoteEvent = {...remoteEvent!, ...JSON.parse(String(init?.body)), etag: '"v2"'};
        return Response.json(remoteEvent);
      }
      assert.equal(method, "DELETE");
      remoteEvent = null;
      return new Response(null, {status: 204});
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

async function startConnection(publishEvents = false) {
  const res = await post(owner, {action: "connect", publishEvents});
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie || "", /HttpOnly/i);
  assert.match(cookie || "", /SameSite=lax/i);
  const url = new URL((await res.json()).url);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("scope"), scopesFor(publishEvents));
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

test("publishing, retrying, moving and removing a Cyprian meeting use one event on its original calendar", async () => {
  writeGrant = true;
  const connect = await startConnection(true);
  const success = await callback(new NextRequest(connect.cb, {headers: {cookie: connect.cookie}}));
  assert.match(success.headers.get("location") || "", /calendarResult=authorized/);
  assert.equal((await post(owner, {action: "select", calendarId: shared})).status, 200);
  assert.equal((await (await GET(request(owner, "GET"), context)).json()).calendarWritable, true);

  const record = adminDb.collection("appointments").doc(tenantId + "_meeting");
  await record.set({tenantId, ownerUserId: owner, status: "scheduled", startAt: start, endAt: end,
    title: "Demonstração de teste", notes: "Private CRM notes", leadEmail: "buyer@qa.invalid"});
  const appt = {params: Promise.resolve({tenantId, appointmentId: record.id})};
  const read = async () => {
    const response = await readMeeting(request(owner, "GET"), appt);
    assert.equal(response.status, 200);
    return response.json();
  };
  const sync = (proof: string) => publishMeeting(request(owner, "POST", {proof}), appt);
  async function diagnose(uid: string, appointmentId = record.id) {
    const response = await askSupport(new Request(app + "/api/client-portal/support?tenantId=" + tenantId, {
      method: "POST", headers: {"Authorization": "Bearer " + tokens[uid], "Content-Type": "application/json"},
      body: JSON.stringify({question: "Minha reunião não apareceu no Google Calendar", appointmentId}),
    }));
    assert.match(response.headers.get("cache-control") || "", /no-store/);
    const reply = await response.json();
    assert.doesNotMatch(JSON.stringify(reply), /Private CRM notes|buyer@qa|calendar-refresh-test-only|"proof":/);
    return {status: response.status, ...reply};
  }
  try {
    assert.equal((await readMeeting(request(outsider, "GET"), appt)).status, 403);
    assert.equal((await readMeeting(request(agent, "GET"), appt)).status, 403);
    const beforeSupport = providerCalls;
    const support = await diagnose(owner);
    assert.equal(support.appointmentId, record.id);
    assert.equal(support.action?.kind, "review_calendar_sync");
    assert.match(support.text, /ainda pode ser publicada/);
    assert.equal((await diagnose(agent)).appointmentId, undefined);
    assert.equal((await diagnose(owner, "not-this-meeting")).action, undefined);
    assert.equal((await diagnose(outsider)).status, 403);
    assert.equal(providerCalls, beforeSupport, "Consulting support cannot contact or write to the provider");
    const earlier = await read();
    let enter!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => {enter = resolve;});
    slowEventRead = {entered: enter, release: new Promise<void>(resolve => {release = resolve;})};
    const pending = sync(earlier.proof);
    try {
      await Promise.race([waiting, pending.then(response => {throw new Error("Unexpected early synchronization: " + response.status);})]);
      await record.update({title: "Demonstração atualizada"});
      assert.equal((await read()).status, "working");
    } finally { release(); slowEventRead = null; }
    assert.equal((await pending).status, 409);
    assert.deepEqual(remoteWrites, []);
    const initial = await read();
    assert.equal(initial.status, "publish");

    // A calendar write can succeed even when its response is lost.
    dropInsertResponse = true;
    const unclear = await sync(initial.proof);
    assert.equal(unclear.status, 502);
    assert.equal(remoteWrites.filter(write => write === "POST").length, 1);
    assert.equal((await read()).status, "publish");
    assert.equal((await (await sync(initial.proof)).json()).status, "synced");
    assert.equal(remoteWrites.filter(write => write === "POST").length, 1);
    const synchronized = await diagnose(owner);
    assert.match(synchronized.text, /última sincronização consta como concluída/);
    assert.equal(synchronized.action, undefined);

    await record.update({startAt: "2027-02-16T15:00:00.000Z", endAt: "2027-02-16T16:00:00.000Z"});
    const moved = await read();
    assert.equal(moved.status, "update");
    assert.equal((await sync(initial.proof)).status, 409);
    // The default can change without moving an existing event to another calendar.
    await connection.update({calendar: {id: personal, name: "Pessoal", writable: true}, revision: "another-default"});
    assert.equal((await sync(moved.proof)).status, 409);
    const pinned = await read();
    assert.equal(pinned.calendar, "Comercial");
    assert.equal((await (await sync(pinned.proof)).json()).status, "synced");
    assert.equal(remoteEvent?.start.dateTime, "2027-02-16T15:00:00.000Z");

    await record.update({status: "canceled"});
    const canceled = await read();
    assert.equal(canceled.status, "remove");
    remoteEvent!.attendees = [{email: "buyer@qa.invalid"}];
    assert.equal((await (await sync(canceled.proof)).json()).code, "google_event_has_guests");
    delete remoteEvent!.attendees;
    assert.equal((await (await sync(canceled.proof)).json()).status, "removed");
    assert.deepEqual(remoteWrites, ["POST", "PATCH", "DELETE"]);
    assert.equal(remoteEvent, null);
  } finally {
    const snapshot = await record.get();
    const eventId = createHash("sha256").update(JSON.stringify([tenantId, record.id, snapshot.createTime!.seconds, snapshot.createTime!.nanoseconds])).digest("hex");
    await Promise.all([record.delete(), adminDb.collection("appointment_google_calendar_events").doc(eventId).delete()]);
  }
});

test("opt-in jobs synchronize the latest saved change, recover failures, and honor shutdown before work begins", async () => {
  writeGrant = true;
  const connect = await startConnection(true);
  await callback(new NextRequest(connect.cb, {headers: {cookie: connect.cookie}}));
  assert.equal((await post(owner, {action: "select", calendarId: shared})).status, 200);
  assert.equal((await post(agent, {action: "auto-sync", enabled: true})).status, 403);
  assert.equal((await (await post(owner, {action: "auto-sync", enabled: true})).json()).autoSync, true);

  const meeting = adminDb.collection("appointments").doc(tenantId + "_automatic");
  await meeting.set({tenantId, ownerUserId: owner, status: "confirmed", title: "Reunião automática de teste", startAt: start, endAt: end});
  const appt = {params: Promise.resolve({tenantId, appointmentId: meeting.id})};
  const created = (await meeting.get()).createTime!;
  const eventId = createHash("sha256").update(JSON.stringify([tenantId, meeting.id, created.seconds, created.nanoseconds])).digest("hex");
  const job = adminDb.collection("appointment_google_calendar_events").doc(eventId);
  const read = async () => (await readMeeting(request(owner, "GET"), appt)).json();
  const sync = (proof: string) => publishMeeting(request(owner, "POST", {proof}), appt);
  const save = async (body: object) => {
    const response = await saveAppointment(request(owner, "PATCH", body), appt);
    assert.equal(response.status, 200, await response.clone().text());
  };
  const pass = () => runAutomaticGoogleCalendarPass(request(owner, "GET"), 3);
  const startHour = (hour: number) => "2027-02-16T" + String(hour).padStart(2, "0") + ":00:00.000Z";
  const reschedule = (hour: number) => save({startAt: startHour(hour), endAt: startHour(hour + 1)});
  const remoteStart = () => remoteEvent?.start.dateTime;
  const writesBefore = remoteWrites.length;

  try {
    await reschedule(14);
    assert.equal((await job.get()).exists, false);
    assert.equal((await (await sync((await read()).proof)).json()).status, "synced");
    await reschedule(15);
    await reschedule(16);
    assert.equal((await read()).automatic?.state, "queued");
    assert.equal(remoteStart(), startHour(14));

    failPatchBeforeWrite = true;
    assert.equal((await pass()).retry, 1);
    assert.equal((await job.get()).get("autoSync.attempts"), 1);
    assert.equal((await pass()).checked, 0);
    assert.equal(remoteStart(), startHour(14));
    await job.update({autoSyncAtMs: Date.now() - 1000});
    assert.equal((await pass()).synced, 1);
    assert.equal(remoteStart(), startHour(16));

    // Change the meeting back while the first change is already on the wire.
    await reschedule(17);
    let enter!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => {enter = resolve;});
    slowPatch = {entered: enter, release: new Promise<void>(resolve => {release = resolve;})};
    const inFlight = pass();
    try {
      await Promise.race([waiting, inFlight.then(() => {throw new Error("Expected an in-flight calendar write");})]);
      await reschedule(16);
    } finally { release(); slowPatch = null; }
    await inFlight;
    assert.equal(remoteStart(), startHour(17));
    assert.equal((await read()).automatic?.state, "queued");
    assert.equal((await pass()).synced, 1);
    assert.equal(remoteStart(), startHour(16));

    await save({status: "canceled"});
    assert.equal((await read()).automatic?.state, "queued");
    assert.equal((await post(owner, {action: "auto-sync", enabled: false})).status, 200);
    assert.equal((await read()).automatic?.state, "paused");
    assert.equal((await pass()).attention, 1);
    assert.equal((await job.get()).get("autoSync.reason"), "automatic_sync_paused");
    assert.equal((await post(owner, {action: "auto-sync", enabled: true})).status, 200);
    assert.equal((await pass()).checked, 0);
    assert.equal(remoteStart(), startHour(16));
    assert.equal((await (await sync((await read()).proof)).json()).status, "removed");
    assert.deepEqual(remoteWrites.slice(writesBefore), ["POST", "PATCH", "PATCH", "PATCH", "DELETE"]);
  } finally {
    await Promise.all([meeting.delete(), job.delete()]);
  }
});

test("automatic first publication respects confirmation, busy hours, idempotency and cancellation", async () => {
  writeGrant = true;
  const connect = await startConnection(true);
  await callback(new NextRequest(connect.cb, {headers: {cookie: connect.cookie}}));
  assert.equal((await post(owner, {action: "select", calendarId: shared})).status, 200);
  assert.equal((await post(agent, {action: "auto-publish", enabled: true})).status, 403);
  const automation = await (await post(owner, {action: "auto-publish", enabled: true})).json();
  assert.equal(automation.autoPublish, true);
  assert.equal(automation.autoSync, undefined);

  const startHour = (hour: number) => "2027-02-16T" + String(hour).padStart(2, "0") + ":00:00.000Z";
  const slot = (hour: number) => ({startAt: startHour(hour), endAt: startHour(hour + 1)});
  const make = (requestId: string, status: string, hour: number) =>
    createMeeting(request(owner, "POST", {requestId, title: "Publicação de teste", status, ...slot(hour)}), context);
  const savedIds = new Set<string>();
  const saved = async (requestId: string, status: string, hour: number) => {
    const res = await make(requestId, status, hour);
    assert.equal(res.status, 200, await res.clone().text());
    const {id, deduped} = await res.json();
    savedIds.add(id);
    return {id: id as string, deduped};
  };
  const parameters = (appointmentId: string) => ({params: Promise.resolve({tenantId, appointmentId})});
  const read = async (id: string) => (await readMeeting(request(owner, "GET"), parameters(id))).json();
  const save = async (id: string, data: object) => {
    const res = await saveAppointment(request(owner, "PATCH", data), parameters(id));
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  const pass = () => runAutomaticGoogleCalendarPass(request(owner, "GET"), 3);
  const writesBefore = remoteWrites.length;

  async function eventFor(id: string) {
    const snap = await adminDb.collection("appointments").doc(id).get();
    const created = snap.createTime!;
    const eventId = snap.get("googleCalendarEventId") || createHash("sha256")
      .update(JSON.stringify([tenantId, id, created.seconds, created.nanoseconds])).digest("hex");
    return adminDb.collection("appointment_google_calendar_events").doc(eventId);
  }

  try {
    const scheduled = await saved("first-before-confirmation", "scheduled", 14);
    assert.equal((await eventFor(scheduled.id).then(ref => ref.get())).exists, false);
    assert.equal((await pass()).checked, 0);
    assert.equal((await save(scheduled.id, {status: "confirmed"})).googleCalendarPublicationQueued, true);
    assert.equal((await read(scheduled.id)).automatic?.kind, "first_publish");
    assert.equal((await pass()).attention, 1);
    const blocked = await read(scheduled.id);
    assert.equal(blocked.automatic.reason, "calendar_slot_occupied");
    assert.equal(remoteWrites.length, writesBefore);

    await save(scheduled.id, slot(16));
    assert.equal((await pass()).synced, 1);
    const first = await read(scheduled.id);
    assert.equal(first.status, "synced");
    const getRemoteStart = () => remoteEvent?.start.dateTime;
    assert.equal(getRemoteStart(), startHour(16));
    await save(scheduled.id, {status: "canceled"});
    assert.equal((await pass()).checked, 0);
    assert.equal((await read(scheduled.id)).status, "remove");
    const remove = await publishMeeting(request(owner, "POST", {proof: (await read(scheduled.id)).proof}), parameters(scheduled.id));
    assert.equal((await remove.json()).status, "removed");

    const direct = await saved("direct-confirmed-cancel", "confirmed", 17);
    const replay = await saved("direct-confirmed-cancel", "confirmed", 17);
    assert.equal(replay.id, direct.id);
    assert.equal(replay.deduped, true);
    const eventRef = await eventFor(direct.id);
    assert.equal((await eventRef.get()).get("autoSync.kind"), "first_publish");
    await save(direct.id, {status: "canceled"});
    assert.equal((await eventRef.get()).exists, false);
    assert.equal((await read(direct.id)).status, "unpublished");
    assert.equal((await pass()).checked, 0);

    const uncertain = await saved("cancel-when-publication-response-is-lost", "confirmed", 18);
    dropInsertResponse = true;
    assert.equal((await pass()).retry, 1);
    assert.equal(getRemoteStart(), startHour(18));
    await save(uncertain.id, {status: "canceled"});
    assert.equal((await read(uncertain.id)).automatic?.kind, "publication_cleanup");
    assert.equal((await pass()).synced, 1);
    assert.equal((await read(uncertain.id)).status, "removed");
    assert.deepEqual(remoteWrites.slice(writesBefore), ["POST", "DELETE", "POST", "DELETE"]);
  } finally {
    await Promise.all([...savedIds].map(async id => {
      await (await eventFor(id)).delete();
      await Promise.all([adminDb.collection("appointments").doc(id).delete(),
        adminDb.collection("audit_logs").doc("appointment_created_" + id).delete()]);
    }));
  }
});
