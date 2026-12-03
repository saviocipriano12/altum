import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createHash, randomUUID } from "node:crypto";

const projectId = process.env.FIREBASE_AUTH_EMULATOR_HOST ? process.env.FIREBASE_PROJECT_ID || "demo-altum-qa-lab" : "demo-altum-relationship-history";
assert.match(projectId, /^demo-/);
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { POST: postHistoryLink } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/history-link/route.ts");
const { upsertContactProfile } = await import("../lib/server/contact-profile.ts");
const { recordRoutedCommercialEvent, switchActiveCommercialCase } =
  await import("../lib/server/commercial-os/case-routing.ts");
const { recordCaseFact } = await import("../lib/server/commercial-os/case-facts.ts");
const { getRelationshipHistory } = await import("../lib/server/commercial-os/relationship-history.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { selectNextCommercialWork, coordinateCommercialCase } = await import("../lib/server/commercial-os/coordinator.ts");
const { claimCommercialAction, getCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { executeCommercialTextAction } = await import("../lib/server/commercial-os/text-executor.ts");
const { persistWhatsappStatusEvents } = await import("../lib/server/whatsapp-delivery-status.ts");

const tenantId = `relationship-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const otherTenantId = `${tenantId}-other`;
const createdChats: string[] = [];
const createdMessages: string[] = [];

async function chat(id: string, tenant: string, phone: string, contactId: string | null) {
  createdChats.push(id);
  await adminDb.collection("chats").doc(id).set({ tenantId: tenant, channel: "whatsapp",
    channelId: "channel-1", contactPhone: phone, contactId });
  const messageId = `message-${id}`;
  createdMessages.push(messageId);
  await adminDb.collection("messages").doc(messageId).set({ tenantId: tenant, chatId: id,
    sender: "client", text: `Pedido em ${id}` });
  await recordRoutedCommercialEvent({ tenantId: tenant, chatId: id, sourceId: messageId,
    kind: "customer_message", referenceId: messageId });
}

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1",
    "commercial_conversation_routes_v1", "commercial_operating_plan_heads_v1",
    "contacts", "contact_identity_aliases"]) {
    for (const tenant of [tenantId, otherTenantId]) {
      const rows = await adminDb.collection(collection).where("tenantId", "==", tenant).get();
      for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
    }
  }
  await Promise.all([...createdChats.map((id) => adminDb.collection("chats").doc(id).delete()),
    ...createdMessages.map((id) => adminDb.collection("messages").doc(id).delete())]);
  await adminDb.terminate();
});

test("history crosses verified chats but rejects a forged contact, another tenant and old preferences as current facts", async () => {
  const phone = "5531999999999";
  const person = await upsertContactProfile({ tenantId, phone, channel: "whatsapp", name: "Cliente" });
  assert.ok(person);
  const oldChat = `old-${tenantId}`, newChat = `new-${tenantId}`;
  const forgedChat = `forged-${tenantId}`, foreignChat = `foreign-${tenantId}`;
  await chat(oldChat, tenantId, phone, person);
  await recordCaseFact({ tenantId, caseId: oldChat, key: "team", value: "Atletico",
    mode: "stated", revisionId: "team-old", evidenceSourceId: `message-${oldChat}`,
    expectedCaseVersion: 1 });
  await chat(newChat, tenantId, phone, person);
  await chat(forgedChat, tenantId, "5531888888888", person);
  await chat(foreignChat, otherTenantId, phone, person);
  const result = await getRelationshipHistory({ tenantId, caseId: newChat, chatId: newChat });
  assert.equal(result.canonicalContactId, person);
  assert.deepEqual(result.relatedCases.map((item) => item.caseId), [oldChat]);
  assert.equal(result.relatedCases[0].identityBasis, "verified_contact_alias");
  assert.equal(result.relatedCases[0].facts[0].value, "Atletico");
  assert.equal(result.relatedCases[0].facts[0].caseId, oldChat);
  assert.equal(result.incomplete, false);

  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Operation", businessType: "retail",
    roles: [{ roleId: "reception", assignees: [{ kind: "agent", id: "reception" }],
      actions: { send_text: "execute", send_media: "deny" } }], intakeFields: [] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0,
    activationId: "activate" });
  await transferCommercialCase({ tenantId, caseId: newChat, transferId: "assign", expectedVersion: 1,
    to: { kind: "agent", id: "reception" }, reason: "Assigned" });
  let modelSawHistory = false;
  await selectNextCommercialWork({ tenantId, caseId: newChat, roleId: "reception" }, async (input) => {
    modelSawHistory = input.relationshipHistory?.relatedCases.some((item) =>
      item.caseId === oldChat && item.facts[0]?.value === "Atletico") === true;
    return { model: "fake", candidate: { outcome: "wait", fieldId: "", roleId: "", request: "",
      reason: "Review old preference before acting" } };
  });
  assert.equal(modelSawHistory, true);

  const noProof = await getRelationshipHistory({ tenantId, caseId: forgedChat, chatId: forgedChat });
  assert.equal(noProof.canonicalContactId, null);
  assert.deepEqual(noProof.relatedCases, []);
});

test("a new case in the same chat can see its earlier case without claiming a person identity", async () => {
  const id = `unlinked-${tenantId}`;
  await chat(id, tenantId, "5531777777777", null);
  await switchActiveCommercialCase({ tenantId, chatId: id, switchId: `switch-${id}`,
    expectedRouteVersion: 1, toCaseId: `${id}-second`, reason: "New opportunity" });
  const history = await getRelationshipHistory({ tenantId, caseId: `${id}-second`, chatId: id });
  assert.equal(history.canonicalContactId, null);
  assert.deepEqual(history.relatedCases.map((item) => item.caseId), [id]);
  assert.equal(history.relatedCases[0].identityBasis, "same_chat");
});

test("merging contacts does not authorize history between different phone numbers", async () => {
  const firstPhone = "5531666666666", secondPhone = "5531555555555";
  const first = await upsertContactProfile({ tenantId, phone: firstPhone, channel: "whatsapp" });
  const second = await upsertContactProfile({ tenantId, phone: secondPhone,
    email: "merge-example@example.com", channel: "whatsapp" });
  assert.ok(first && second && first !== second);
  const firstChat = `merge-first-${tenantId}`, secondChat = `merge-second-${tenantId}`;
  await chat(firstChat, tenantId, firstPhone, first);
  await chat(secondChat, tenantId, secondPhone, second);
  const merged = await upsertContactProfile({ tenantId, phone: firstPhone,
    email: "merge-example@example.com", channel: "whatsapp" });
  assert.ok(merged);
  const history = await getRelationshipHistory({ tenantId, caseId: secondChat, chatId: secondChat });
  assert.equal(history.canonicalContactId, merged);
  assert.deepEqual(history.relatedCases, []);
  assert.equal(history.incomplete, false);
});

test("staff can authorize Instagram history in WhatsApp, and revocation invalidates a pending answer", {
  skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST,
}, async () => {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST!;
  assert.match(authHost, /^127\.0\.0\.1:\d+$/);
  const manager = `manager-${tenantId}`, member = adminDb.collection("tenant_users").doc(`${tenantId}_${manager}`);
  const email = `${manager}@qa.invalid`, password = "HistoryQALocal2026!";
  const user = adminDb.collection("users").doc(manager), entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
  const wa = `wa-${tenantId}`, ig = `ig-${tenantId}`;
  const igChannel = adminDb.collection("tenant_channels").doc(`instagram-${tenantId}`);
  const waChannel = adminDb.collection("tenant_channels").doc(`whatsapp-${tenantId}`);
  const gate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  const tenantHash = createHash("sha256").update(JSON.stringify([tenantId])).digest("hex");
  const links = adminDb.collection("commercial_history_chat_links_v1").doc(tenantHash);
  try {
    await Promise.all([adminAuth.createUser({ uid: manager, email, password }),
      user.set({ uid: manager, name: "Gestora QA", role: "client_admin", status: "active" }),
      member.set({ tenantId, userId: manager, role: "client_admin", status: "active" }),
      entitlements.set({ tenantId, mode: "custom", modules: { inbox: true, crm: true } }),
      igChannel.set({ tenantId, provider: "instagram", type: "instagram", status: "active", pageId: "page-one" }),
      waChannel.set({ tenantId, provider: "evolution", type: "whatsapp", status: "active", phoneNumberId: "wa-one" })]);
    const login = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    assert.equal(login.status, 200);
    const headers = { "Content-Type": "application/json", authorization: `Bearer ${(await login.json()).idToken}` };
    const post = (body: unknown, tenant = tenantId, chatId = wa) => postHistoryLink(new Request("http://localhost/history-link", {
      method: "POST", headers, body: JSON.stringify(body),
    }), { params: Promise.resolve({ tenantId: tenant, chatId }) });
    const senderId = "verified-ig-123", phone = "5531444499911";
    const [igContact, waContact] = await Promise.all([
      upsertContactProfile({ tenantId, externalProfileId: senderId, channel: "instagram" }),
      upsertContactProfile({ tenantId, phone, channel: "whatsapp" }),
    ]);
    assert.ok(igContact && waContact && igContact !== waContact);
    await chat(ig, tenantId, "", igContact);
    await chat(wa, tenantId, phone, waContact);
    await Promise.all([
      adminDb.collection("chats").doc(ig).update({ channel: "instagram", channelId: igChannel.id, contactExternalId: senderId }),
      adminDb.collection("chats").doc(wa).update({ channelId: waChannel.id }),
    ]);
    const quote = "A visita ao apartamento ficou para sexta às dez horas.";
    const sourceRef = adminDb.collection("messages").doc();
    createdMessages.push(sourceRef.id);
    await sourceRef.set({ tenantId, chatId: ig, sender: "agent", type: "text", deliveryStatus: "delivered", text: quote });
    const sourceId = `message:${sourceRef.id}`;
    await recordRoutedCommercialEvent({ tenantId, chatId: ig, sourceId, kind: "human_message", referenceId: sourceRef.id });
    const target = { tenantId, caseId: wa, roleId: "reception" };
    const show = () => getRelationshipHistory({ tenantId, caseId: wa, chatId: wa });
    assert.deepEqual((await show()).relatedCases, []);
    const link = { otherChatId: ig, operation: "verify", confirmed: true, requestId: randomUUID(),
      reason: "Cliente confirmou os dois atendimentos durante a visita de teste." };
    assert.equal((await post({ ...link, confirmed: false })).status, 400);
    assert.equal((await post(link, otherTenantId)).status, 403);
    await member.update({ role: "client_agent" });
    assert.equal((await post(link)).status, 403);
    await member.update({ role: "client_admin" });
    assert.equal((await post(link)).status, 200);
    assert.equal((await post(link)).status, 200);
    assert.equal((await show()).relatedCases[0]?.identityBasis, "team_confirmed");
    await transferCommercialCase({ tenantId, caseId: wa, transferId: "entry-related", expectedVersion: 1,
      to: { kind: "agent", id: "reception" }, reason: "Agente de entrada" });
    await seedCommercialOsExecutionCertificate(tenantId);
    process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
    const ask = async () => {
      const ref = adminDb.collection("messages").doc();
      createdMessages.push(ref.id);
      await ref.set({ tenantId, chatId: wa, sender: "client", text: "Quando ficou a visita ao apartamento que combinamos no Instagram?" });
      await recordRoutedCommercialEvent({ tenantId, chatId: wa, sourceId: `message:${ref.id}`, kind: "customer_message", referenceId: ref.id });
    };
    const select: Parameters<typeof coordinateCommercialCase>[1] = async ({ context }) => {
      const evidence = context.recoveredHistory?.entries;
      assert.equal(evidence?.length, 1);
      assert.equal(evidence?.[0].quote, quote);
      assert.equal(evidence?.[0].related?.chatId, ig);
      assert.ok(context.events.every((row) => row.sourceId !== sourceId));
      return { model: "fixture", candidate: { outcome: "present_case_history", fieldId: sourceId, roleId: "", request: "", reason: "" } };
    };
    await ask();
    const decision = await coordinateCommercialCase(target, select);
    const action = { ...target, actionId: decision.application.resultId };
    assert.equal((await getCommercialAction(action))?.caseHistoryProof?.related?.channel, "instagram");
    await igChannel.update({ pageId: "page-two" });
    assert.deepEqual((await show()).relatedCases, []);
    await assert.rejects(() => claimCommercialAction(action), /stale_case_history_reply/);
    await igChannel.update({ pageId: "page-one" });
    assert.equal((await post({ otherChatId: wa, operation: "revoke", requestId: randomUUID() }, tenantId, ig)).status, 200);
    assert.deepEqual((await show()).relatedCases, []);
    assert.equal((await post(link)).status, 409);
    assert.equal((await post({ ...link, requestId: randomUUID() })).status, 200);
    await assert.rejects(() => claimCommercialAction(action), /stale_case_history_reply/);
    await ask();
    const fresh = await coordinateCommercialCase(target, select);
    const freshAction = { ...target, actionId: fresh.application.resultId };
    const channel = { id: waChannel.id, tenantId, provider: "evolution", phoneNumberId: "wa-one",
      source: "tenant_channel", channelScope: "shared", accessToken: "fixture", gatewayEndpoint: "https://example.invalid",
      sessionId: "fixture" } as import("../app/lib/server/whatsapp-channel.ts").WhatsAppChannelConfig;
    let attempts = 0;
    const externalMessageId = `history-delivered-${tenantId}`;
    const sent = await executeCommercialTextAction(freshAction, { resolveChannel: async () => channel,
      sendText: async (verifiedChannel, message) => {
        attempts++;
        assert.equal(verifiedChannel.id, waChannel.id);
        assert.equal(message.to, phone);
        assert.match(message.text, /em outro atendimento/);
        assert.match(message.text, /sexta às dez horas/);
        assert.match(message.text, /condição continua valendo/);
        return { provider: "evolution", externalMessageId, payload: {} };
      } });
    assert.equal(attempts, 1);
    assert.equal(sent.status, "accepted");
    if (sent.status !== "accepted") assert.fail("Expected WhatsApp provider acceptance");
    createdMessages.push(sent.messageId);
    await persistWhatsappStatusEvents({ tenantId, phoneNumberId: channel.phoneNumberId,
      events: [{ messageId: externalMessageId, timestampMs: Date.now(), recipientId: phone,
        status: "delivered", errorCode: "", errorMessage: "" }] });
    assert.equal((await getCommercialAction(freshAction))?.status, "delivered");
    assert.equal((await adminDb.collection("messages").doc(sent.messageId).get()).get("chatId"), wa);
    assert.equal((await sourceRef.get()).get("chatId"), ig);
  } finally {
    if (gate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = gate;
    await Promise.all([adminDb.recursiveDelete(links), member.delete(), user.delete(), entitlements.delete(), igChannel.delete(),
      waChannel.delete(), adminAuth.deleteUser(manager)]);
  }
});
