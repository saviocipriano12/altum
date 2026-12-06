import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { PATCH: updateProfile } = await import("../app/api/client-portal/profile/route");
const { GET: listChats } = await import("../app/api/tenant/[tenantId]/chats/route");
const { GET: readChat } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/route");
const { GET: listAppointments } = await import("../app/api/tenant/[tenantId]/appointments/route");
const { allTenantModules } = await import("../lib/tenant-entitlements");

test("a name change updates existing chat and appointment labels for the team and preserves ownership", async () => {
  const tenantId = "qa_assignee_names_" + randomUUID().replaceAll("-", "");
  const seller = tenantId + "_seller";
  const manager = tenantId + "_manager";
  const outsider = tenantId + "_outsider";
  const oldName = "Clara Reis";
  const currentName = "Clara Nogueira";
  const refs: FirebaseFirestore.DocumentReference[] = [];
  const record = (collection: string, id: string) => {
    const ref = adminDb.collection(collection).doc(id);
    refs.push(ref);
    return ref;
  };
  const tenant = record("tenants", tenantId);
  const entitlement = record("tenant_entitlements", tenantId);
  const profile = record("client_personal_profiles", seller);
  const chat = record("chats", tenantId + "_chat");
  const legacy = record("chats", tenantId + "_legacy");
  const queued = record("chats", tenantId + "_queued");
  const former = record("chats", tenantId + "_former");
  const lead = record("leads", tenantId + "_lead");
  const appointment = record("appointments", tenantId + "_appointment");
  const context = { params: Promise.resolve({ tenantId }) };

  async function signIn(uid: string, name: string, role: "client_agent" | "client_owner") {
    const email = uid + "@demo.invalid";
    const password = randomUUID() + "Aa!";
    await Promise.all([
      adminAuth.createUser({ uid, email, password, displayName: name, emailVerified: true }),
      record("users", uid).set({ tenantId, name, role, status: "active" }),
      record("tenant_users", uid === seller ? tenantId + "_legacy_membership" : tenantId + "_" + uid)
        .set({ tenantId, userId: uid, name, role, status: "active" }),
    ]);
    const result = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(result.status, 200);
    return (await result.json()).idToken as string;
  }

  try {
    const [sellerToken, managerToken] = await Promise.all([signIn(seller, oldName, "client_agent"), signIn(manager, "Gestora de teste", "client_owner")]);
    const now = new Date();
    const base = { tenantId, channel: "site_chat", status: "open", lastMessage: "Mensagem de teste", lastMessageTime: now };
    await Promise.all([
      tenant.set({ tenantId, status: "active", billingStatus: "active" }),
      entitlement.set({ tenantId, mode: "custom", modules: allTenantModules(true) }),
      record("tenant_users", tenantId + "_another_company").set({ tenantId: tenantId + "_foreign", userId: outsider, status: "active", name: "Nome em outra empresa" }),
      chat.set({ ...base, contactName: "Cliente A", assignedTo: seller, ownerId: seller, ownerName: oldName, assignedUserName: oldName, leadId: lead.id }),
      legacy.set({ ...base, contactName: "Cliente B", ownerId: seller, ownerName: oldName }),
      queued.set({ ...base, contactName: "Cliente C", assignedTo: null, ownerId: seller, ownerName: oldName, assignedUserName: oldName }),
      former.set({ ...base, contactName: "Cliente D", assignedTo: outsider, ownerName: "Responsável histórico" }),
      lead.set({ tenantId, nome: "Cliente A", ownerId: seller, owner: oldName }),
      appointment.set({ tenantId, title: "Reunião anterior", startAt: now.toISOString(), status: "scheduled", ownerUserId: seller, ownerName: oldName, version: 2 }),
    ]);

    const header = { Authorization: "Bearer " + managerToken };
    const request = (path: string) => new Request("http://127.0.0.1" + path, { headers: header });
    const read = async (response: Response) => {
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body;
    };
    const list = async (query = "") => (await read(await listChats(request("/chats?view=compact" + query), context))).items;
    const agenda = async () => (await read(await listAppointments(request("/appointments?appointmentId=" + appointment.id), context))).items[0];
    const revision = (await agenda()).expectedRevision;
    assert.equal((await list()).find((item: { id: string }) => item.id === chat.id).ownerName, oldName);

    const changes = new FormData();
    changes.set("name", currentName);
    changes.set("revision", "0");
    changes.set("photoOperation", "keep");
    await read(await updateProfile(new Request("http://127.0.0.1/api/client-portal/profile?tenantId=" + tenantId, {
      method: "PATCH", headers: { Authorization: "Bearer " + sellerToken }, body: changes,
    })));
    assert.equal((await profile.get()).get("name"), currentName);

    const listed = new Map((await list()).map((item: { id: string; assignedUserName?: string | null; ownerName?: string | null; ownerId: string | null }) => [item.id, item] as const));
    assert.equal(listed.get(chat.id)?.assignedUserName, currentName);
    assert.equal(listed.get(legacy.id)?.ownerName, currentName);
    assert.equal(listed.get(queued.id)?.ownerId, null);
    assert.equal(listed.get(queued.id)?.ownerName, null);
    assert.equal(listed.get(former.id)?.ownerName, "Responsável histórico");
    assert.deepEqual(new Set((await list("&q=Nogueira")).map((item: { id: string }) => item.id)), new Set([chat.id, legacy.id]));
    assert.equal((await list("&q=Outra%20empresa")).length, 0);

    const detail = await read(await readChat(request("/chats/" + chat.id), { params: Promise.resolve({ tenantId, chatId: chat.id }) }));
    assert.equal(detail.chat.ownerName, currentName);
    assert.equal(detail.lead.owner, currentName);
    const scheduled = await agenda();
    assert.equal(scheduled.ownerName, currentName);
    assert.equal(scheduled.ownerUserId, seller);
    assert.equal(scheduled.expectedRevision, revision);
    assert.equal((await chat.get()).get("ownerName"), oldName);
    assert.equal((await lead.get()).get("owner"), oldName);
    assert.equal((await appointment.get()).get("ownerName"), oldName);
  } finally {
    await Promise.allSettled([...refs.map(ref => ref.delete()), adminAuth.deleteUser(seller), adminAuth.deleteUser(manager)]);
    await adminDb.terminate();
  }
});
