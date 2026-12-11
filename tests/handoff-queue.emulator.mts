import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { FieldValue } from "firebase-admin/firestore";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { GET, POST } = await import("../app/api/tenant/[tenantId]/handoffs/route");
const { GET: readHandoff } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/commercial-handoff/route");
const { getChatState } = await import("../lib/server/ai/agent");
const { getChatStateDocId } = await import("../lib/server/chat-state-identity");
const { commitHumanChatControl, HandoffClaimConflict } = await import("../lib/server/chat-state-store");
const { isAutomatedOutboundPaused } = await import("../lib/server/handoff-queue-state");

test("team queue survives expiration and admits exactly one scoped claimant", async () => {
  const tenantId = "qa_handoff_queue_" + randomUUID().replaceAll("-", "");
  const users: string[] = [];
  const collections = ["chat_state", "chats", "tenant_channels", "messages", "tenant_users", "users"];
  const scoped = (collection: string, id: string) => adminDb.collection(collection).doc(id);
  const member = async (name: string, role: "client_agent" | "client_owner" | "client_viewer") => {
    const uid = randomUUID(), email = uid + "@demo.invalid", password = randomUUID() + "Aa!";
    await adminAuth.createUser({ uid, email, password, displayName: name, emailVerified: true });
    users.push(uid);
    await Promise.all([
      scoped("users", uid).set({ tenantId, role, status: "active", name }),
      scoped("tenant_users", tenantId + "_" + uid).set({ tenantId, role, userId: uid, status: "active", name }),
    ]);
    const signedIn = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    assert.equal(signedIn.status, 200);
    return { uid, name, token: (await signedIn.json()).idToken as string };
  };
  const context = { params: Promise.resolve({ tenantId }) };
  const request = (token: string, body?: unknown) => new Request("http://127.0.0.1/queue", {
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  const now = Date.now();
  async function seed(label: string, minutes: number, priority: string, options: {
    pauseReason?: string; ownerId?: string; channelId?: string; status?: string; closed?: boolean; marker?: boolean;
  } = {}) {
    const id = tenantId + "_" + label;
    const ref = scoped("chats", id);
    const state = scoped("chat_state", getChatStateDocId(tenantId, id));
    const requestedAt = new Date(now - minutes * 60_000);
    await ref.set({ tenantId, contactName: label, channel: "site_chat", priority, assignedTo: options.ownerId || null,
      status: options.status || "open", ...(options.channelId ? { channelId: options.channelId, channelScope: "shared" } : {}),
      ...(options.closed ? { lastServiceClosedAt: new Date(now) } : {}),
    });
    await state.set({ tenantId, chatId: id, aiEnabled: false, humanOwnerUserId: options.ownerId || null,
      pauseReason: options.pauseReason || "handoff_requested", updatedAt: requestedAt,
      pausedUntil: new Date(requestedAt.getTime() + 30 * 60_000),
      ...(options.marker ? { handoffQueueActive: true, handoffRequestedAt: requestedAt } : {}),
    });
    return { id, ref, state };
  }
  const tenant = scoped("tenants", tenantId);

  try {
    await tenant.set({ name: "Equipe de teste", status: "active", billingStatus: "active" });
    const [first, second, manager, viewer] = await Promise.all([
      member("Ana", "client_agent"), member("Bia", "client_agent"), member("Cris", "client_owner"), member("Dani", "client_viewer"),
    ]);
    const privateChannelId = tenantId + "_private";
    await scoped("tenant_channels", privateChannelId).set({ tenantId, channelScope: "personal", ownerUserId: first.uid });
    const urgent = await seed("Urgente antigo", 120, "high");
    const urgentRecent = await seed("Urgente recente", 8, "high", { marker: true });
    const normal = await seed("Normal", 180, "medium", { marker: true });
    const privateChat = await seed("Privado", 8, "low", { channelId: privateChannelId, ownerId: first.uid });
    await seed("Manual", 12, "high", { pauseReason: "manual_pause", ownerId: first.uid });
    await seed("Encerrado", 12, "high", { status: "resolved", marker: true });
    const closed = await seed("Reaberto", 12, "high", { closed: true, marker: true });
    const temporary = await seed("Pausa temporária", 180, "low", { pauseReason: "manual_pause", ownerId: first.uid });
    await seed("Entrada direta", 12, "high", { pauseReason: "commercial_os_handoff", ownerId: first.uid });
    assert.equal((await getChatState(tenantId, urgent.id)).aiEnabled, false);
    assert.equal((await getChatState(tenantId, normal.id)).aiEnabled, false);
    const waiting = await urgent.ref.get();
    assert.equal(isAutomatedOutboundPaused(waiting.data()!, (await urgent.state.get()).data(), waiting.createTime), true);
    assert.equal((await getChatState(tenantId, closed.id)).aiEnabled, true);
    assert.equal((await closed.state.get()).get("handoffQueueActive"), false);
    assert.equal((await getChatState(tenantId, temporary.id)).aiEnabled, true);
    await normal.state.update({ aiEnabled: true, pauseReason: null, pausedUntil: null });
    assert.equal((await getChatState(tenantId, normal.id)).aiEnabled, false);
    assert.equal((await normal.state.get()).get("aiEnabled"), false);
    await urgent.state.update({ lastDecision: "handoff", lastDecisionReason: "lead_requested_human",
      lastMessageId: "original", handoffSourceMessageId: "original" });
    assert.equal((await GET(request(viewer.token), context)).status, 403);
    const response = await GET(request(second.token), context);
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.deepEqual(items.map((row: { chatId: string }) => row.chatId), [urgent.id, urgentRecent.id, normal.id]);
    assert.equal(items[0].aiPaused, true);
    assert.equal(items[0].contactName, "Novo pedido");
    assert.equal(items[0].canOpen, false);
    assert.equal(items[0].ownedByViewer, false);
    const managed = await GET(request(manager.token), context);
    const managerItems = (await managed.json()).items;
    assert.deepEqual(managerItems.map((row: { contactName: string }) => row.contactName),
      ["Urgente antigo", "Urgente recente", "Normal", "Privado"]);
    assert.equal(managerItems[0].reason, "Cliente pediu para falar com a equipe.");

    const { version } = items[0];
    const body = { chatId: urgent.id, version };
    const actors = [first, second];
    const results = await Promise.all(actors.map(actor => POST(request(actor.token, body), context)));
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const winnerIndex = results.findIndex(result => result.status === 200);
    const winner = actors[winnerIndex], loser = actors[1 - winnerIndex];
    assert.equal((await results[winnerIndex].json()).changed, true);
    assert.match((await results[1 - winnerIndex].json()).error, new RegExp(winner.name));
    assert.equal((await urgent.ref.get()).get("assignedTo"), winner.uid);
    assert.equal((await urgent.state.get()).get("pausedUntil"), null);
    assert.equal((await getChatState(tenantId, urgent.id)).humanOwnerUserId, winner.uid);
    const replay = await POST(request(winner.token, body), context);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).changed, false);
    const messages = await scoped("chats", urgent.id).firestore.collection("messages").where("chatId", "==", urgent.id).get();
    assert.equal(messages.size, 1);
    const own = await GET(request(winner.token), context);
    const winnerItem = (await own.json()).items[0];
    assert.equal(winnerItem.contactName, "Urgente antigo");
    assert.equal(winnerItem.ownedByViewer, true);
    assert.equal(winnerItem.version, version);
    const managerView = await GET(request(manager.token), context);
    assert.equal((await managerView.json()).items.find((row: { chatId: string }) => row.chatId === urgent.id).ownedByViewer, false);
    const other = await GET(request(loser.token), context);
    assert.equal((await other.json()).items.some((row: { chatId: string }) => row.chatId === urgent.id), false);

    const direct = await urgent.ref.get();
    await assert.rejects(commitHumanChatControl({ tenantId, chatId: urgent.id, expectedChatGeneration: direct.createTime!,
      action: "takeover", actor: { id: loser.uid, name: loser.name }, owner: { id: loser.uid, name: loser.name },
      pausedUntil: new Date(now + 60_000), protectAssignedOwner: true }), HandoffClaimConflict);
    const unauthorized = await POST(request(second.token, { chatId: privateChat.id, version }), context);
    assert.equal(unauthorized.status, 403);
    await commitHumanChatControl({ tenantId, chatId: urgent.id, expectedChatGeneration: direct.createTime!,
      action: "resume", actor: { id: winner.uid, name: winner.name }, owner: { id: winner.uid, name: winner.name }, pausedUntil: null });
    assert.equal((await urgent.state.get()).get("handoffQueueActive"), false);
    assert.equal(isAutomatedOutboundPaused(waiting.data()!, (await urgent.state.get()).data(), waiting.createTime), false);
    const afterReturn = await GET(request(winner.token), context);
    assert.equal((await afterReturn.json()).items.some((row: { chatId: string }) => row.chatId === urgent.id), false);

    const leadHandoff = await seed("pedido-de-vendas", 0, "high");
    const source = scoped("messages", leadHandoff.id + "_request");
    const sourceData = { tenantId, chatId: leadHandoff.id, sender: "client", type: "text",
      text: "Tenho R$ 2 mil por mês e quero falar com vendas antes de contratar.", createdAt: FieldValue.serverTimestamp() };
    await source.create(sourceData);
    await leadHandoff.state.update({ handoffQueueActive: true, handoffRequestedAt: FieldValue.serverTimestamp(),
      handoffSourceMessageId: source.id, handoffAckAuthorization: { sourceMessageId: source.id } });
    const leadContext = { params: Promise.resolve({ tenantId, chatId: leadHandoff.id }) };
    const requestTime = (await leadHandoff.state.get()).get("handoffRequestedAt");
    const pending = await readHandoff(request(manager.token), leadContext);
    assert.equal(pending.status, 200);
    const originalSnapshot = await source.get();
    const expectedHandoff = { text: sourceData.text, source: { messageId: source.id,
      generation: `${String(originalSnapshot.createTime!.seconds).padStart(12, "0")}:${String(originalSnapshot.createTime!.nanoseconds).padStart(9, "0")}`,
      revision: `${originalSnapshot.updateTime!.seconds}:${originalSnapshot.updateTime!.nanoseconds}` } };
    assert.deepEqual((await pending.json()).inboxHandoff, expectedHandoff);
    const queue = await GET(request(first.token), context);
    const queueItem = (await queue.json()).items.find((item: { chatId: string }) => item.chatId === leadHandoff.id);
    assert.equal((await POST(request(first.token, { chatId: leadHandoff.id, version: queueItem.version }), context)).status, 200);
    assert.equal(requestTime.toMillis(), (await leadHandoff.state.get()).get("handoffRequestedAt").toMillis());
    assert.deepEqual((await (await readHandoff(request(first.token), leadContext)).json()).inboxHandoff, expectedHandoff);
    assert.equal((await readHandoff(request(second.token), leadContext)).status, 403);
    await source.update({ deleted: true });
    assert.equal((await (await readHandoff(request(first.token), leadContext)).json()).inboxHandoff, null);
    await source.delete();
    await source.create(sourceData);
    assert.equal((await (await readHandoff(request(first.token), leadContext)).json()).inboxHandoff, null);
  } finally {
    await Promise.allSettled(users.map(uid => adminAuth.deleteUser(uid)));
    for (const collection of collections) {
      const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
      await Promise.all(rows.docs.map(row => row.ref.delete()));
    }
    await tenant.delete();
    await adminDb.terminate();
  }
});
