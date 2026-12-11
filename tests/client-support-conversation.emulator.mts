import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST } = await import("../app/api/client-portal/support/route.ts");
const { POST: reopen } = await import("../app/api/client-portal/support/conversation/route.ts");

test("support diagnoses the selected conversation without exposing unassigned or foreign records", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenant = adminDb.collection("tenants").doc(`support_reply_${suffix}`);
  const foreign = adminDb.collection("tenants").doc(`${tenant.id}_foreign`);
  const channel = adminDb.collection("tenant_channels").doc(`${tenant.id}_channel`);
  const foreignChannel = adminDb.collection("tenant_channels").doc(`${foreign.id}_channel`);
  const chat = adminDb.collection("chats").doc(`${tenant.id}_chat`);
  const foreignChat = adminDb.collection("chats").doc(`${foreign.id}_chat`);
  const legacy = adminDb.collection("chats").doc(`${tenant.id}_legacy`);
  const lead = adminDb.collection("leads").doc(`${tenant.id}_lead`);
  const docs = [tenant, foreign, channel, foreignChannel, chat, foreignChat, legacy, lead];
  const users: string[] = [];
  t.after(async () => {
    const messages = await adminDb.collection("messages").where("tenantId", "==", tenant.id).get();
    const events = await lead.collection("events").get();
    await Promise.allSettled([...docs.map(ref => ref.delete()), ...[...messages.docs, ...events.docs].map(doc => doc.ref.delete()),
      ...users.map(uid => adminAuth.deleteUser(uid))]);
    await adminDb.terminate();
  });

  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    assert.equal(url.hostname, "127.0.0.1");
    return localFetch(request, init);
  });

  async function login(role: "client_owner" | "client_agent" | "client_viewer") {
    const uid = `${role}_${suffix}`;
    const email = `${uid}@qa.invalid`;
    const password = `${randomUUID()}Aa!`;
    const user = adminDb.collection("users").doc(uid);
    const membership = adminDb.collection("tenant_users").doc(`${tenant.id}_${uid}`);
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    users.push(uid);
    docs.push(user, membership);
    await Promise.all([
      user.set({ role, status: "active" }),
      membership.set({ role, status: "active", tenantId: tenant.id, userId: uid }),
    ]);
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(session.status, 200);
    const { idToken } = await session.json();
    return { uid, idToken };
  }

  const oldInbound = new Date(Date.now() - 25 * 60 * 60 * 1_000);
  await Promise.all([
    tenant.set({ name: "Empresa de teste", status: "active", billingStatus: "active" }),
    foreign.set({ name: "Outra empresa", status: "active", billingStatus: "active" }),
    channel.set({ tenantId: tenant.id, type: "whatsapp", provider: "whatsapp_cloud", status: "active",
      connectionStatus: "offline", accessToken: "test-provider-secret-hidden" }),
    foreignChannel.set({ tenantId: foreign.id, type: "whatsapp", provider: "whatsapp_cloud", status: "active", connectionStatus: "ready" }),
    legacy.set({ tenantId: tenant.id, channel: "whatsapp", contactName: "Nome privado" }),
    foreignChat.set({ tenantId: foreign.id, channelId: foreignChannel.id, contactName: "Outra empresa não pode aparecer" }),
  ]);
  const [owner, agent, viewer] = await Promise.all([login("client_owner"), login("client_agent"), login("client_viewer")]);
  await chat.set({ tenantId: tenant.id, channelId: channel.id, assignedTo: viewer.uid, channel: "whatsapp",
    contactName: "Nome privado", lastClientMessageAt: oldInbound });

  async function ask(input: { token?: string; id?: string | null; company?: string; question?: string; previousTopic?: string } = {}) {
    const response = await POST(new Request(`http://127.0.0.1/api/client-portal/support?tenantId=${input.company || tenant.id}`, {
      method: "POST", headers: { Authorization: `Bearer ${input.token || owner.idToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ question: input.question || "Não consigo responder nesta conversa",
        previousTopic: input.previousTopic, conversationId: input.id === undefined ? chat.id : input.id }),
    }));
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const body = await response.json();
    assert.doesNotMatch(JSON.stringify(body), /Nome privado|Outra empresa não pode aparecer|test-provider-secret-hidden/);
    return { status: response.status, ...body };
  }

  const offline = await ask();
  assert.equal(offline.status, 200);
  assert.equal(offline.destination, "conversations");
  assert.equal(offline.conversationId, chat.id);
  assert.match(offline.text, /problema na conexão/);
  assert.equal(offline.action, undefined);
  const viewOnly = await ask({ token: viewer.idToken });
  assert.match(viewOnly.text, /permissão para responder/);
  assert.equal(viewOnly.conversationId, chat.id);
  const differentAssignee = await ask({ token: agent.idToken });
  const foreignId = await ask({ id: foreignChat.id });
  const missing = await ask({ id: `${tenant.id}_missing` });
  assert.deepEqual(differentAssignee, foreignId);
  assert.deepEqual(foreignId, missing);
  assert.equal(foreignId.conversationId, undefined);
  const foreignCompany = await ask({ company: foreign.id, id: foreignChat.id });
  assert.equal(foreignCompany.status, 403);
  const noContext = await ask({ id: null });
  assert.equal(noContext.conversationId, undefined);
  assert.match(noContext.text, /use Ajuda nessa tela/);
  assert.equal((await ask({ id: legacy.id })).offerHandoff, true);

  await channel.update({ status: "inactive" });
  assert.match((await ask()).text, /pausado/);
  await channel.update({ status: "active", connectionStatus: "connecting" });
  assert.match((await ask()).text, /ainda não registra/);
  await channel.update({ connectionStatus: "ready" });
  const needsTemplate = await ask({ question: "Continua sem enviar", previousTopic: "conversations" });
  assert.match(needsTemplate.text, /modelo aprovado/);
  assert.equal(needsTemplate.offerHandoff, true);
  await chat.update({ lastClientMessageAt: new Date() });
  const connected = await ask();
  assert.match(connected.text, /consta como conectado/);
  assert.equal(connected.offerHandoff, true);

  await chat.update({ assignedTo: agent.uid, channelScope: "personal", channelOwnerUserId: agent.uid });
  await channel.update({ channelScope: "personal", ownerUserId: viewer.uid });
  assert.deepEqual(await ask({ token: agent.idToken }), missing);
  await channel.update({ ownerUserId: agent.uid });
  assert.equal((await ask({ token: agent.idToken })).conversationId, chat.id);
  assert.equal((await channel.get()).get("connectionStatus"), "ready");
  assert.ok((await chat.get()).exists);

  await channel.update({ channelScope: "shared" });
  const closedAt = new Date(Date.now() - 60_000);
  await lead.set({ tenantId: tenant.id, nome: "Contato de teste" });
  await chat.update({ status: "resolved", lastServiceClosedAt: closedAt, lastClientMessageAt: oldInbound,
    assignedTo: agent.uid, leadId: lead.id, priority: "high", aiMode: "human" });

  async function confirm(revision: string, options: { token?: string; id?: string } = {}) {
    const result = await reopen(new Request(`http://127.0.0.1/api/client-portal/support/conversation?tenantId=${tenant.id}`, {
      method: "POST", headers: { Authorization: `Bearer ${options.token || owner.idToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: options.id || chat.id, revision }),
    }));
    assert.match(result.headers.get("cache-control") || "", /no-store/);
    return { status: result.status, ...(await result.json()) };
  }

  const suggested = await ask({ question: "Reabra este atendimento" });
  assert.match(suggested.text, /resolvido/);
  assert.match(suggested.text, /modelo aprovado/);
  assert.equal(suggested.action.kind, "reopen_conversation");
  assert.equal((await chat.get()).get("status"), "resolved");
  assert.equal((await confirm(suggested.action.revision, { token: viewer.idToken })).status, 403);
  assert.equal((await confirm(suggested.action.revision, { id: foreignChat.id })).status, 403);
  assert.equal((await confirm("invalid")).status, 400);

  await chat.update({ priority: "medium" });
  assert.equal((await confirm(suggested.action.revision)).status, 409);
  const refreshed = await ask({ token: agent.idToken });
  assert.equal(refreshed.action.kind, "reopen_conversation");
  const responses = await Promise.all([confirm(refreshed.action.revision), confirm(refreshed.action.revision, { token: agent.idToken })]);
  assert.deepEqual(responses.map(result => result.status), [200, 200]);
  assert.deepEqual(responses.map(result => result.result).sort(), ["already_active", "reopened"]);
  const reopened = await chat.get();
  assert.equal(reopened.get("status"), "pending");
  assert.ok(reopened.get("queueStatus"));
  assert.equal(reopened.get("assignedTo"), agent.uid);
  assert.equal(reopened.get("aiMode"), "human");
  assert.equal(reopened.get("priority"), "medium");
  assert.equal(reopened.get("lastServiceClosedAt").toMillis(), closedAt.getTime());
  const messages = await adminDb.collection("messages").where("tenantId", "==", tenant.id).get();
  assert.equal(messages.size, 1);
  assert.equal(messages.docs[0].get("sender"), "system");
  assert.equal((await lead.collection("events").get()).size, 1);

  await chat.update({ status: "archived" });
  const archived = await ask({ token: agent.idToken });
  assert.match(archived.text, /arquivado/);
  assert.equal((await confirm(refreshed.action.revision)).status, 409);
  await channel.update({ channelScope: "personal", ownerUserId: viewer.uid });
  assert.equal((await confirm(archived.action.revision, { token: agent.idToken })).status, 403);
  assert.equal((await chat.get()).get("status"), "archived");
});
