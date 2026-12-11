import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";

const rateLimitSecret = "demo-cyprian-support-implementation";
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", PUBLIC_RATE_LIMIT_SECRET: rateLimitSecret,
});

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { POST } = await import("../app/api/client-portal/support/route");

test("support follows the current implementation of the authorized company", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = `support_setup_${suffix}`;
  const foreignId = `${tenantId}_foreign`;
  const ownerId = `owner_${suffix}`;
  const viewerId = `viewer_${suffix}`;
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const channel = adminDb.collection("tenant_channels").doc(`${tenantId}_channel`);
  const knowledge = ["offer", "policy", "faq"].map(id => adminDb.collection("kb_docs").doc(`${tenantId}_${id}`));
  const subject = `${ownerId}:${tenantId}`;
  const scope = "client-support-implementation";
  const limitKey = createHmac("sha256", rateLimitSecret).update(`${scope}|${subject}|unknown`).digest("hex").slice(0, 56);
  const docs = [
    settings, channel, ...knowledge, adminDb.collection("tenants").doc(tenantId),
    adminDb.collection("tenants").doc(foreignId), adminDb.collection("tenant_entitlements").doc(tenantId),
    adminDb.collection("public_rate_limits").doc(`${scope}_${limitKey}`),
  ];
  const users: string[] = [];
  t.after(async () => {
    await Promise.all(docs.map(ref => ref.delete()));
    await Promise.all(users.map(uid => adminAuth.deleteUser(uid)));
    await adminDb.terminate();
  });

  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.hostname, "127.0.0.1");
    return localFetch(input, init);
  });

  async function login(uid: string, role: "client_owner" | "client_viewer") {
    const email = `${uid}@demo.invalid`;
    const password = `${randomUUID()}Aa!`;
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    users.push(uid);
    const user = adminDb.collection("users").doc(uid);
    const member = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
    docs.push(user, member);
    await Promise.all([
      user.set({ status: "active", role }),
      member.set({ tenantId, userId: uid, status: "active", role }),
    ]);
    const auth = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(auth.ok);
    return (await auth.json()).idToken as string;
  }
  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ name: "Empresa de teste", status: "active", billingStatus: "active" }),
    adminDb.collection("tenants").doc(foreignId).set({ name: "Outra empresa", status: "active", billingStatus: "active" }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({
      tenantId, mode: "custom", entitlementSource: "admin_fixture", modules: { inbox: true, ai: true, whatsapp: true },
    }),
  ]);
  const owner = await login(ownerId, "client_owner");
  const viewer = await login(viewerId, "client_viewer");
  const ask = (question: string, { token = owner, company = tenantId, previousTopic }: {
    token?: string; company?: string; previousTopic?: string;
  } = {}) => POST(new Request(`http://127.0.0.1/api/client-portal/support?tenantId=${company}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ question, previousTopic }),
  }));
  const recheck = async (question = "Conferir implantação novamente") => {
    const response = await ask(question, { previousTopic: "implementation" });
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
    const reply = await response.json();
    assert.equal(reply.topic, "implementation");
    assert.equal(reply.destination, "implementation");
    assert.equal(reply.action, undefined);
    return reply;
  };

  assert.match((await recheck("O que falta para começar a atender?")).text, /Preparar empresa/);
  await settings.set({ tenantId, onboarding: { product: { state: { currentStep: 2 } } } });
  assert.match((await recheck("E agora?")).text, /Continuar preparação/);

  await settings.set({ onboarding: { product: { status: "ready" } } }, { merge: true });
  await channel.set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active",
    connectionStatus: "connected", phoneNumberId: "888888", accessToken: "fixture-token-hidden", distributionEnabled: true });
  const blocked = await recheck();
  assert.equal(blocked.readinessItem, "channel_connected");
  assert.match(blocked.text, /Confira a entrada/);
  assert.doesNotMatch(JSON.stringify(blocked), /888888|fixture-token-hidden/);
  await channel.set({ verifyToken: "fixture-verify", appSecret: "fixture-secret" }, { merge: true });
  const changed = await recheck("Já conectei o WhatsApp, e agora?");
  assert.equal(changed.readinessItem, "knowledge_minimum");

  await settings.set({
    responsibleName: "Responsável de teste", rules: { inbox: { defaultTeam: "vendas" } },
    ai: { enabled: true, responsiblePhone: "5500000000000", operatingProfile: { monthlyBudgetUsd: 10, monthlyUsageCap: 20 } },
  }, { merge: true });
  await Promise.all(knowledge.map(ref => ref.set({ tenantId, type: "playbook", content: "Informação fictícia." })));
  assert.match((await recheck()).text, /Testar número conectado/);
  await channel.set({ type: "instagram", provider: "meta_instagram", pageId: "2222" }, { merge: true });
  assert.match((await recheck()).text, /Registrar verificação/);
  await settings.set({ goLive: { status: "approved" } }, { merge: true });
  assert.match((await recheck()).text, /verificação da Implantação foi aprovada/);
  assert.equal((await recheck("Não funcionou.")).offerHandoff, true);

  const restricted = await (await ask("E agora?", { token: viewer, previousTopic: "implementation" })).json();
  assert.equal(restricted.destination, undefined);
  assert.match(restricted.text, /Quem administra/);
  assert.doesNotMatch(restricted.text, /aprovada|entrada/);
  assert.equal((await ask("Verifique a implantação.", { company: foreignId })).status, 403);
  const access = await (await ask("Como trocar minha senha?", { previousTopic: "implementation" })).json();
  assert.equal(access.topic, "access");
});
