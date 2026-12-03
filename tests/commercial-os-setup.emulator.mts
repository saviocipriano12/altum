import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";
import { GET, POST } from "@/app/api/tenant/[tenantId]/commercial-operations/setup/route";
import type { CommercialSetup } from "@/lib/commercial-operating-plan";
import { getActiveOperatingPlan, getOperatingPlanReturnAgent, operatingPlanRefs } from "@/lib/server/commercial-os/operating-plan";
import { commercialOsActivationRefs, hasCertifiedCommercialOsExecution } from "@/lib/server/commercial-os/activation-readiness";
import { recordRoutedCommercialEvent } from "@/lib/server/commercial-os/case-routing";
import { runCommercialCaseCycle } from "@/lib/server/commercial-os/case-cycle";
import { getCommercialCase } from "@/lib/server/commercial-os/case-store";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";

test("a gestor can draft, review and activate the exact plan with atomic cutover and tenant permissions", {
  skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST!;
  assert.match(authHost, /^(127\.0\.0\.1|localhost):\d+$/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST!, /^(127\.0\.0\.1|localhost):\d+$/);
  assert.match(process.env.FIREBASE_PROJECT_ID || "", /^demo-/);
  const id = randomUUID().slice(0, 12), tenantId = `setup-${id}`, otherTenant = `other-${id}`;
  const manager = `manager-${id}`, seller = `seller-${id}`;
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const channel = adminDb.collection("tenant_channels").doc(`channel-${id}`);
  const faq = adminDb.collection("kb_docs").doc(`faq-${id}`);
  const offer = adminDb.collection("kb_docs").doc(`offer-${id}`);
  const otherSource = adminDb.collection("kb_docs").doc(`other-source-${id}`);
  const shop = adminDb.collection("ecommerce_connections").doc(`shop-${id}`);
  const access = adminDb.collection("tenant_entitlements").doc(tenantId);
  const chat = adminDb.collection("chats").doc(`chat-${id}`);
  const message = adminDb.collection("messages").doc(`message-${id}`);
  const chatState = adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chat.id));
  const { headRef, draftRef, versionRef } = operatingPlanRefs(adminDb, tenantId);
  const { headRef: activation } = commercialOsActivationRefs(adminDb, tenantId);
  const password = "Local-Commercial-Setup-493!";
  async function signIn(uid: string, role: string) {
    const email = `${uid}@qa.invalid`;
    await Promise.all([adminAuth.createUser({ uid, email, password }),
      adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid, name: uid, role, status: "active" }),
      adminDb.collection("users").doc(uid).set({ tenantId, name: uid, role, status: "active" })]);
    const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.error?.message);
    return result.idToken as string;
  }
  const previous = { flag: process.env.COMMERCIAL_OS_EXECUTION_ENABLED, key: process.env.OPENAI_API_KEY };
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  process.env.OPENAI_API_KEY = "test-only-no-model-calls";
  try {
    const [managerToken, sellerToken] = await Promise.all([signIn(manager, "client_admin"), signIn(seller, "client_agent")]);
    await Promise.all([
      settings.set({ tenantId, ai: { enabled: true } }), access.set({ mode: "custom", modules: { ai: true } }),
      channel.set({ tenantId, type: "whatsapp", status: "active", connectionStatus: "ready" }),
      faq.set({ tenantId, title: "Trocas", type: "faq", content: "Há troca com etiqueta." }),
      offer.set({ tenantId, title: "Visita à casa", productName: "Casa Centro", type: "catalog",
        offerKind: "real_estate", content: "Casa Centro, visitas com horário marcado." }),
      otherSource.set({ tenantId: otherTenant, title: "Fonte privada", type: "faq", content: "Outro cadastro" }),
      shop.set({ tenantId, provider: "shopify", status: "active" }),
    ]);
    const client = (token: string, body?: unknown, company = tenantId) => {
      const request = new Request("http://localhost/setup", { method: body ? "POST" : "GET",
        headers: token ? { authorization: `Bearer ${token}` } : undefined,
        ...(body ? { body: JSON.stringify(body) } : {}) });
      const context = { params: Promise.resolve({ tenantId: company }) };
      return body ? POST(request, context) : GET(request, context);
    };
    assert.equal((await client("")).status, 401);
    assert.equal((await client(sellerToken)).status, 403);
    assert.equal((await client(managerToken, undefined, otherTenant)).status, 403);
    const initial = await (await client(managerToken)).json();
    assert.equal(initial.activePlan, null);
    assert.equal(initial.draft, null);
    assert.deepEqual(new Set(initial.sources.map((item: { id: string }) => item.id)), new Set([faq.id, offer.id]));
    const form: CommercialSetup = { name: "Operação de visitas", segment: "real_estate", entry: "human", handoffUserId: seller,
      responseMode: "review", shopify: true, knowledge: [{ documentId: faq.id, type: "faq" }],
      offers: [{ documentId: offer.id, allowedNextSteps: ["appointment", "proposal", "human_handoff"] }],
      intake: [{ label: "Bairro", question: "Em qual bairro você procura?" }], clarification: "Qual imóvel você gostaria de visitar?" };
    const save = { action: "save", versionId: "plan-a", draftRevision: 0, form };
    const foreign = await client(managerToken, { ...save, form: { ...form, knowledge: [{ documentId: otherSource.id, type: "faq" }] } });
    assert.equal(foreign.status, 422);
    const saved = await client(managerToken, save);
    assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()));
    assert.equal((await draftRef.get()).get("savedBy"), manager);
    assert.equal((await headRef.get()).exists, false);
    assert.equal((await settings.get()).get("ai.enabled"), true);
    assert.equal((await client(managerToken, { ...save, versionId: "other-edit" })).status, 409);
    assert.equal((await versionRef("other-edit").get()).exists, false);
    const loaded = await (await client(managerToken)).json();
    assert.deepEqual(loaded.draft.form, form);
    assert.equal(loaded.review.ready, true, JSON.stringify(loaded.review));
    assert.deepEqual(new Set(loaded.draft.plan.roles), new Set(["sales", "handoff", "knowledge", "catalog", "offers", "scheduling", "proposal"]));

    const publish = { action: "activate", activationId: "first-click", versionId: "plan-a", activeRevision: 0, draftRevision: 1, acknowledge: true };
    assert.equal((await client(managerToken, { ...publish, acknowledge: false })).status, 400);
    assert.equal((await client(managerToken, { ...publish, draftRevision: 2 })).status, 409);
    assert.equal((await client(managerToken, { ...publish, activeRevision: 1 })).status, 409);
    await channel.update({ connectionStatus: "offline" });
    const blocked = await client(managerToken, publish);
    assert.equal(blocked.status, 422);
    assert.equal((await blocked.json()).review.blockers[0].code, "channel_not_operational");
    assert.equal((await headRef.get()).exists, false);
    assert.equal((await activation.get()).exists, false);
    assert.equal((await settings.get()).get("ai.enabled"), true);
    await channel.update({ connectionStatus: "ready" });
    await access.set({ mode: "custom", modules: { ai: false } });
    assert.equal((await client(managerToken, publish)).status, 403);
    await access.set({ mode: "custom", modules: { ai: true } });
    const results = await Promise.all([client(managerToken, publish), client(managerToken, { ...publish, activationId: "another-click" })]);
    assert.deepEqual(results.map((res) => res.status).sort(), [200, 409]);
    const [winner] = results.map((res, index) => ({ status: res.status, request: index === 0 ? publish : { ...publish, activationId: "another-click" } }))
      .filter((res) => res.status === 200);
    assert.equal((await client(managerToken, winner.request)).status, 200);
    const activePlan = await getActiveOperatingPlan({ tenantId });
    assert.equal(activePlan?.revision, 1);
    assert.equal(activePlan?.plan.versionId, "plan-a");
    assert.deepEqual(activePlan?.plan.entryAssignment?.assignee, { kind: "human", id: seller });
    assert.deepEqual(getOperatingPlanReturnAgent(activePlan!.plan), { kind: "agent", id: "atendimento" });
    assert.equal((await settings.get()).get("ai.enabled"), false);
    assert.equal((await activation.get()).get("requestedBy"), manager);
    assert.equal((await activation.get()).get("requiresActionCertificate"), true);
    assert.equal(await hasCertifiedCommercialOsExecution(tenantId), true);
    assert.equal((await (await client(managerToken)).json()).execution, "active");

    await Promise.all([chat.set({ tenantId, channelId: channel.id, status: "open", assignedTo: null }),
      message.set({ tenantId, chatId: chat.id, sender: "client", text: "Quero marcar uma visita." })]);
    await recordRoutedCommercialEvent({ tenantId, chatId: chat.id, sourceId: `message:${message.id}`,
      referenceId: message.id, kind: "customer_message" });
    const result = await runCommercialCaseCycle({ tenantId, caseId: chat.id, roleId: "sales" }, {
      selectModel: async () => assert.fail("O primeiro atendimento pertence à pessoa selecionada."),
    });
    assert.equal(result.status, "awaiting_human");
    assert.equal((await chat.get()).get("assignedTo"), seller);
    assert.equal((await chatState.get()).get("humanOwnerUserId"), seller);
    assert.deepEqual((await getCommercialCase({ tenantId, caseId: chat.id }))?.owner, { kind: "human", id: seller });
  } finally {
    await Promise.all(["commercial_cases_v1", "commercial_conversation_routes_v1", "commercial_source_claims_v1"]
      .map(async (collection) => {
        const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
        await Promise.all(rows.docs.map(({ ref }) => adminDb.recursiveDelete(ref)));
      }));
    await Promise.all([settings, channel, faq, offer, otherSource, shop, access, chat, message, chatState,
      ...[manager, seller].flatMap((uid) => [adminDb.collection("users").doc(uid),
        adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`)])].map((ref) => ref.delete()));
    await Promise.all([adminDb.recursiveDelete(headRef), adminDb.recursiveDelete(activation),
      adminAuth.deleteUser(manager), adminAuth.deleteUser(seller)]);
    if (previous.flag === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previous.flag;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous.key;
    await adminDb.terminate();
  }
});
