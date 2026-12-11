import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", META_APP_ID: "999123",
  PUBLIC_RATE_LIMIT_SECRET: randomUUID(),
});

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { POST } = await import("../app/api/client-portal/support/channel/route");
const { runTenantIntegrationHealthCheck } = await import("../lib/server/integrations/health");

test("support checks and repairs only the selected messaging connection for an authorized operator", async () => {
  const originalFetch = globalThis.fetch;
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = "support_channel_" + suffix;
  const foreignTenant = tenantId + "_foreign";
  const channel = adminDb.collection("tenant_channels");
  const race = channel.doc(suffix + "_race");
  const refs: FirebaseFirestore.DocumentReference[] = [];
  const users: string[] = [];
  const subscriptions = new Set(["103"]);
  const posts: string[] = [];
  let reads = 0;
  globalThis.fetch = async (input, init) => {
    const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (target.hostname !== "graph.facebook.com") {
      assert.ok(["127.0.0.1", "localhost"].includes(target.hostname), "the fixture may only contact the local emulators");
      return originalFetch(input, init);
    }
    reads++;
    const token = new Headers(init?.headers).get("Authorization")?.replace("Bearer fixture-", "");
    if (target.pathname.endsWith("/me")) {
      if (token === "109") await race.update({ connectionStatus: "ready" });
      return token === "expired" ? Response.json({ error: { code: 190, message: "secret-fixture-information" } }, { status: 400 })
        : Response.json({ id: token });
    }
    const [, , page, resource] = target.pathname.split("/");
    assert.equal(resource, "subscribed_apps");
    if (init?.method === "POST") {
      posts.push(page);
      assert.equal((init.body as URLSearchParams).get("access_token"), `fixture-${page}`);
      const fields = (init.body as URLSearchParams).get("subscribed_fields")?.split(",");
      assert.ok(fields?.includes("messages"));
      if (page === "101") assert.ok(fields?.includes("messaging_handovers"));
      if (page !== "104") subscriptions.add(page);
      return Response.json({ success: true });
    }
    assert.equal(token, page);
    const fields = subscriptions.has(page) ? ["messages"] : page === "101" ? ["messaging_handovers"] : [];
    return Response.json({ data: fields.length ? [{ id: "999123", subscribed_fields: fields }] : [] });
  };

  async function set(ref: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData) {
    refs.push(ref);
    await ref.set(data);
  }

  async function login(role: "client_owner" | "client_viewer", scope: string) {
    const uid = role + "_" + suffix;
    const email = uid + "@demo.invalid";
    const password = randomUUID() + "Aa!";
    users.push(uid);
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    await Promise.all([
      set(adminDb.collection("users").doc(uid), { role, status: "active" }),
      set(adminDb.collection("tenant_users").doc(scope + "_" + uid), { role, status: "active", userId: uid, tenantId: scope }),
    ]);
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(session.ok);
    return (await session.json()).idToken as string;
  }

  const sample = (pageId: string, overrides: Record<string, unknown> = {}) => ({
    tenantId, type: "instagram", pageId, accessToken: "fixture-" + pageId, status: "active",
    connectionStatus: "webhook_pending", metadata: { oauthManaged: "true" }, ...overrides,
  });

  try {
    await Promise.all([
      set(adminDb.collection("tenants").doc(tenantId), { name: "Empresa de teste", status: "active", billingStatus: "active" }),
      set(adminDb.collection("tenants").doc(foreignTenant), { name: "Outra empresa", status: "active", billingStatus: "active" }),
      ...Object.entries({
        target: sample("101"),
        sibling: sample("102"),
        stale: sample("103"),
        unconfirmed: sample("104"),
        paused: sample("105", { status: "inactive" }),
        expired: sample("106", { accessToken: "fixture-expired" }),
        foreign: sample("107", { tenantId: foreignTenant }),
        personal: sample("108", { type: "whatsapp", channelScope: "personal", ownerUserId: "other-user" }),
      }).map(([name, data]) => set(channel.doc(suffix + "_" + name), data)),
    ]);
    const [owner, viewer] = await Promise.all([login("client_owner", tenantId), login("client_viewer", tenantId)]);
    const call = (name: string, token = owner, action: "check" | "repair" = "check", repairRevision?: string) =>
      POST(new Request("http://127.0.0.1/api/client-portal/support/channel?tenantId=" + tenantId, {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: suffix + "_" + name, action, repairRevision }),
      }));
    assert.equal((await call("target", viewer, "repair")).status, 403);
    assert.equal((await call("foreign")).status, 404);
    assert.equal((await call("personal")).status, 404);
    assert.equal((await (await call("paused")).json()).state, "paused");
    assert.equal(reads, 0);

    const expired = await call("expired");
    assert.doesNotMatch(await expired.clone().text(), /secret-fixture|fixture-expired/);
    assert.equal((await expired.json()).state, "reconnect");
    const check = await call("target");
    assert.match(check.headers.get("Cache-Control") || "", /no-store/);
    const { repairRevision, ...details } = await check.json();
    assert.match(repairRevision, /^[a-f0-9]{64}$/);
    assert.deepEqual(details, { tenantId, channelId: suffix + "_target", channelName: "", state: "webhook_missing", canRepair: true });
    assert.equal((await channel.doc(suffix + "_target").get()).get("connectionStatus"), "webhook_pending");
    assert.deepEqual(posts, []);

    const readsBeforeStaleRepairs = reads;
    assert.equal((await call("target", owner, "repair")).status, 409);
    assert.equal((await call("sibling", owner, "repair", repairRevision)).status, 409);
    await channel.doc(suffix + "_target").update({ displayName: "Conta de teste atualizada" });
    const changed = await call("target", owner, "repair", repairRevision);
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).code, "channel_check_changed");
    assert.equal(reads, readsBeforeStaleRepairs);
    assert.deepEqual(posts, []);
    const refreshed = await (await call("target")).json();
    assert.equal(refreshed.channelName, "Conta de teste atualizada");
    assert.notEqual(refreshed.repairRevision, repairRevision);
    assert.equal((await (await call("target", owner, "repair", refreshed.repairRevision)).json()).state, "repaired");
    assert.equal((await channel.doc(suffix + "_target").get()).get("connectionStatus"), "ready");
    assert.equal((await channel.doc(suffix + "_sibling").get()).get("connectionStatus"), "webhook_pending");
    assert.deepEqual(posts, ["101"]);

    const stale = await (await call("stale")).json();
    assert.equal(stale.state, "status_outdated");
    assert.equal((await (await call("stale", owner, "repair", stale.repairRevision)).json()).state, "repaired");
    assert.deepEqual(posts, ["101"]);

    const unconfirmed = await (await call("unconfirmed")).json();
    assert.equal((await (await call("unconfirmed", owner, "repair", unconfirmed.repairRevision)).json()).state, "repair_unconfirmed");
    assert.equal((await channel.doc(suffix + "_unconfirmed").get()).get("connectionStatus"), "webhook_pending");
    assert.deepEqual(posts, ["101", "104"]);

    await set(race, sample("109", { tenantId: tenantId + "_race" }));
    const olderCheck = await runTenantIntegrationHealthCheck({ tenantId: tenantId + "_race" });
    assert.equal(olderCheck.items[0]?.ok, false);
    assert.match(olderCheck.items[0]?.reason || "", /mudou durante a consulta/);
    assert.equal((await race.get()).get("connectionStatus"), "ready");
  } finally {
    globalThis.fetch = originalFetch;
    await Promise.allSettled([...refs.map(ref => ref.delete()), ...users.map(uid => adminAuth.deleteUser(uid))]);
    await adminDb.terminate();
  }
});
