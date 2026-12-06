import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { GET } = await import("../app/api/tenant/[tenantId]/channels/route");

test("the Inbox view reads publication state within the authorized company and leaves channel management analytics intact", async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = "qa_site_channel_" + suffix;
  const strangerTenantId = "qa_other_" + suffix;
  const userId = "qa_site_user_" + suffix;
  const channelId = "external_" + suffix;
  const email = userId + "@demo.invalid";
  const password = randomUUID() + "Aa!";
  const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
  const form = adminDb.collection("capture_forms").doc(tenantId);
  const fixtures = [
    [adminDb.collection("tenants").doc(tenantId), { status: "active", billingStatus: "active" }],
    [adminDb.collection("tenants").doc(strangerTenantId), { status: "active", billingStatus: "active" }],
    [adminDb.collection("users").doc(userId), { tenantId, role: "client_viewer", status: "active" }],
    [adminDb.collection("tenant_users").doc(tenantId + "_" + userId), { tenantId, userId, role: "client_viewer", status: "active" }],
    [entitlements, { tenantId, mode: "custom", modules: { inbox: true, marketing: false } }],
    [form, { tenantId, status: "draft", name: "Private sample form" }],
    [adminDb.collection("capture_forms").doc(strangerTenantId), { tenantId: strangerTenantId, status: "active" }],
    [adminDb.collection("tenant_channels").doc(channelId), { tenantId, type: "instagram", status: "active", connectionStatus: "webhook_pending" }],
    [adminDb.collection("chats").doc(channelId), { tenantId, channelId, status: "open", channel: "instagram" }],
    [adminDb.collection("campaign_snapshots").doc(channelId), { tenantId, channelId, dateRef: "2026-01-01" }],
  ] as const;

  try {
    await adminAuth.createUser({ uid: userId, email, password, emailVerified: true });
    await Promise.all(fixtures.map(([ref, value]) => ref.set(value)));
    const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(login.status, 200);
    const { idToken } = await login.json();
    const read = (id: string, view = "?view=inbox") => GET(new Request("http://127.0.0.1/channels" + view, {
      headers: { Authorization: "Bearer " + idToken },
    }), { params: Promise.resolve({ tenantId: id }) });

    const initial = await read(tenantId);
    assert.equal(initial.status, 200);
    assert.equal((await initial.json()).siteChatPublished, false);
    await form.update({ status: "active" });
    const live = await read(tenantId);
    assert.equal(live.status, 200);
    const operational = await live.json();
    assert.equal(operational.siteChatPublished, true);
    assert.equal(operational.items.find((channel: { id: string }) => channel.id === channelId).connectionStatus, "webhook_pending");
    assert.ok(!JSON.stringify(operational).includes("Private sample form"));
    assert.equal((await read(strangerTenantId)).status, 403);
    await form.update({ status: "inactive" });
    assert.equal((await (await read(tenantId)).json()).siteChatPublished, false);

    const settings = await read(tenantId, "");
    assert.equal(settings.status, 200);
    const general = await settings.json();
    assert.ok(!("siteChatPublished" in general));
    const channel = general.items.find((item: { id: string }) => item.id === channelId);
    assert.equal(channel.chatCount, 1);
    assert.equal(channel.campaignSnapshotCount, 1);
    await entitlements.update({ "modules.inbox": false });
    assert.equal((await read(tenantId)).status, 403);
  } finally {
    await Promise.allSettled([...fixtures.map(([ref]) => ref.delete()), adminAuth.deleteUser(userId)]);
    await adminDb.terminate();
  }
});
