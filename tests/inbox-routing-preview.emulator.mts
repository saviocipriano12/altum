import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { RoutingDraft } from "../lib/inbox-routing-preview";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { POST: simulate } = await import("../app/api/tenant/[tenantId]/settings/inbox-preview/route");
const { POST: saveSettings } = await import("../app/api/tenant/[tenantId]/settings/route");
const { resolveInboundAssignment } = await import("../lib/server/tenant-routing");

test("routing simulation uses real availability and exact loads without moving conversations or advancing the cursor", async () => {
  const tenantId = "qa_routing_" + randomUUID().replaceAll("-", "");
  const users: string[] = [];
  const context = { params: Promise.resolve({ tenantId }) };
  const draft: RoutingDraft = {
    assignmentMode: "least_loaded", autoAssignOnInbound: true, businessHoursOnly: false,
    prioritizeHighPriority: true, preferOnlineAgents: true, strictChannelRouting: true,
    fallbackToAnyAgent: true, defaultTeam: "comercial",
  };
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const member = async (name: string, role: "client_owner" | "client_agent", maximum: number) => {
    const uid = randomUUID(), email = uid + "@demo.invalid", password = randomUUID() + "Aa!";
    await adminAuth.createUser({ uid, email, password, displayName: name, emailVerified: true });
    users.push(uid);
    await Promise.all([
      adminDb.collection("users").doc(uid).set({ tenantId, role, status: "active", name }),
      adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({
        tenantId, role, userId: uid, status: "active", name, team: "comercial", maxOpenChats: maximum, allowedChannels: ["site_chat"],
      }),
    ]);
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    assert.equal(session.status, 200);
    return { uid, token: (await session.json()).idToken as string };
  };
  const request = (token: string, body: unknown) => new Request("http://127.0.0.1/settings", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    await tenant.set({ name: "Empresa de teste", status: "active", billingStatus: "active" });
    const [ana, bia] = await Promise.all([member("Ana", "client_owner", 2), member("Bia", "client_agent", 3)]);
    await settings.set({ tenantId, rules: { inbox: { ...draft, lastAssignedUserId: bia.uid } } });
    const chats = adminDb.collection("chats");
    const linked = chats.doc(tenantId + "_z_last");
    const old = chats.doc(tenantId + "_z_legacy");
    for (let offset = 0; offset < 601; offset += 300) {
      const batch = adminDb.batch();
      for (let index = offset; index < Math.min(offset + 300, 601); index++) {
        batch.set(chats.doc(tenantId + "_a_" + String(index).padStart(3, "0")), { tenantId, status: "open" });
      }
      await batch.commit();
    }
    await Promise.all([
      linked.set({ tenantId, assignedTo: ana.uid, ownerId: ana.uid, status: "open" }),
      old.set({ tenantId, ownerId: ana.uid, status: "open" }),
      chats.doc(tenantId + "_z_closed").set({ tenantId, assignedTo: bia.uid, status: "resolved" }),
      chats.doc(tenantId + "_z_unassigned").set({ tenantId, assignedTo: null, ownerId: bia.uid, status: "open" }),
    ]);
    const before = await settings.get();
    const preview = async (scenario: string, patch: Partial<RoutingDraft> = {}, channel = "site_chat") => {
      const res = await simulate(request(ana.token, { channel, scenario, draft: { ...draft, ...patch } }), context);
      assert.equal(res.status, 200);
      return res.json();
    };
    const initial = await preview("current");
    assert.equal(initial.result.operator, "Bia");
    assert.deepEqual(initial.team.map((person: { open: number }) => person.open), [2, 0]);
    assert.equal((await preview("offline")).reason, "offline");
    assert.equal((await preview("at_capacity")).reason, "at_capacity");
    assert.equal((await preview("outside_hours", { businessHoursOnly: true })).reason, "outside_hours");
    assert.equal((await preview("current", { autoAssignOnInbound: false })).reason, "manual");
    assert.ok((await settings.get()).updateTime!.isEqual(before.updateTime!));
    assert.equal((await chats.where("tenantId", "==", tenantId).count().get()).data().count, 605);
    assert.equal((await simulate(request(bia.token, { channel: "site_chat", scenario: "current", draft }), context)).status, 403);
    assert.equal((await simulate(request(ana.token, { channel: "site_chat", scenario: "unknown", draft }), context)).status, 400);
    assert.equal((await resolveInboundAssignment(tenantId, { channel: "site_chat", requireChannelAccess: true }))?.userId, bia.uid);

    const manual = await saveSettings(request(ana.token, { rules: { inbox: {
      assignmentMode: "manual", autoAssignOnInbound: false, lastAssignedUserId: "stale_client_cursor",
    } } }), context);
    assert.equal(manual.status, 200);
    assert.equal((await settings.get()).get("rules.inbox.lastAssignedUserId"), bia.uid);
    assert.equal(await resolveInboundAssignment(tenantId, { channel: "site_chat" }), null);

    await Promise.all([linked.delete(), old.delete(), settings.update({ "rules.inbox.assignmentMode": "round_robin", "rules.inbox.autoAssignOnInbound": true })]);
    const assigned = await Promise.all([resolveInboundAssignment(tenantId, { channel: "site_chat" }),
      resolveInboundAssignment(tenantId, { channel: "site_chat" })]);
    assert.deepEqual(new Set(assigned.map(operator => operator?.name)), new Set(["Ana", "Bia"]));
  } finally {
    await Promise.allSettled(users.map(uid => adminAuth.deleteUser(uid)));
    for (const collection of ["chats", "tenant_users", "users"]) {
      const rows = (await adminDb.collection(collection).where("tenantId", "==", tenantId).get()).docs;
      for (let offset = 0; offset < rows.length; offset += 300) {
        const batch = adminDb.batch();
        rows.slice(offset, offset + 300).forEach(row => batch.delete(row.ref));
        await batch.commit();
      }
    }
    await Promise.all([settings.delete(), tenant.delete()]);
    await adminDb.terminate();
  }
});
