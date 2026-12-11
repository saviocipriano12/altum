import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import { campaignRunHref } from "../lib/campaign-run-results";
import { supportCampaignFromReturnHref, supportCampaignHelpHref } from "../lib/client-support";

const rateLimitSecret = "demo-cyprian-support-campaign";
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", PUBLIC_RATE_LIMIT_SECRET: rateLimitSecret,
});

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { POST } = await import("../app/api/client-portal/support/route");

test("disparo de ajuda mantém o destino exato e a empresa", () => {
  const run = { campaignId: "campanha a", runId: "envio b" };
  const href = new URL(supportCampaignHelpHref("empresa-a", run), "https://cyprian.invalid");
  const target = href.searchParams.get("voltar");
  assert.equal(target, campaignRunHref("empresa-a", run));
  assert.deepEqual(supportCampaignFromReturnHref(target, "empresa-a"), run);
  assert.equal(supportCampaignFromReturnHref(target, "empresa-b"), null);
  assert.equal(supportCampaignFromReturnHref(target + "&envio=outro", "empresa-a"), null);
});

test("support summarizes confirmed and pending delivery states only for authorized company members", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = `qa_support_campaign_${suffix}`;
  const ownerId = `owner_${suffix}`;
  const run = { campaignId: `campaign_${suffix}`, runId: `run_${suffix}` };
  const runRef = adminDb.collection("outbound_campaign_runs").doc(run.runId);
  const access = adminDb.collection("tenant_entitlements").doc(tenantId);
  const scope = "client-support-campaign";
  const rateKey = createHmac("sha256", rateLimitSecret).update(`${scope}|${ownerId}:${tenantId}|unknown`).digest("hex").slice(0, 56);
  const docs = [runRef, access, adminDb.collection("tenants").doc(tenantId), adminDb.collection("public_rate_limits").doc(`${scope}_${rateKey}`)];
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
    const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return (await response.json()).idToken as string;
  }
  const entitlement = { tenantId, mode: "custom", entitlementSource: "admin_fixture", modules: { marketing: true } };
  await Promise.all([
    docs[2].set({ name: "Empresa de teste", status: "active", billingStatus: "active" }),
    access.set(entitlement),
    runRef.set({ tenantId, campaignId: run.campaignId, campaignName: "Campanha sintética", status: "completed" }),
  ]);
  const receipts = adminDb.collection("outbound_campaign_deliveries");
  const pending = receipts.doc(`${run.runId}_pending`);
  async function receipt(ref: FirebaseFirestore.DocumentReference, status: string, company = tenantId) {
    docs.push(ref);
    await ref.set({
      tenantId: company, ...run, leadId: ref.id, leadName: "Nome reservado de teste", phone: "5531999990000",
      deliveryStatus: status, ...(status === "sent" || status === "delivered" ? { metaMessageId: "qa-receipt" } : {}),
    });
  }
  await Promise.all([
    receipt(pending, "pending_confirmation"),
    receipt(receipts.doc(`${run.runId}_sent`), "sent"),
    receipt(receipts.doc(`${run.runId}_failed`), "failed"),
    receipt(receipts.doc(`${run.runId}_queued`), "queued"),
    receipt(receipts.doc(`${run.runId}_foreign`), "delivered", "foreign_company"),
  ]);
  const owner = await login(ownerId, "client_owner");
  const viewer = await login(`viewer_${suffix}`, "client_viewer");
  async function ask(question: string, { token = owner, target = run, previousTopic }: {
    token?: string; target?: typeof run | null; previousTopic?: string;
  } = {}) {
    const response = await POST(new Request(`http://127.0.0.1/api/client-portal/support?tenantId=${tenantId}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ question, campaignRun: target, previousTopic }),
    }));
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
    return response.json();
  }
  const question = "Por que meu disparo está parado no WhatsApp?";
  const first = await ask(question);
  assert.equal(first.topic, "campaigns");
  assert.deepEqual(first.campaignRun, run);
  assert.match(first.text, /1 na fila.*1 aguardando confirmação.*1 enviado com entrega ainda sem confirmação.*1 com falha confirmada/);
  assert.match(first.text, /Atualizar.*antes de tentar outro disparo/);
  assert.doesNotMatch(JSON.stringify(first), /Nome reservado|5531999990000|entregue|qa-receipt/);
  assert.equal(first.action, undefined);

  await pending.update({ deliveryStatus: "delivered", metaMessageId: "qa-confirmed-receipt" });
  const refreshed = await ask("Confira de novo", { previousTopic: "campaigns" });
  assert.match(refreshed.text, /1 entregue/);
  assert.doesNotMatch(refreshed.text, /aguardando confirmação/);

  const guide = await ask(question, { target: null });
  assert.equal(guide.destination, "campaigns");
  assert.match(guide.text, /Pedir ajuda com este disparo/);
  assert.equal(guide.campaignRun, undefined);
  const missing = await ask(question, { target: { ...run, campaignId: "outro" } });
  assert.match(missing.text, /indisponível nesta empresa/);
  assert.equal(missing.campaignRun, undefined);

  const denied = await ask(question, { token: viewer });
  assert.equal(denied.destination, undefined);
  assert.equal(denied.campaignRun, undefined);
  assert.match(denied.text, /revisar seu acesso/);
  await access.set({ ...entitlement, modules: { marketing: false } });
  assert.deepEqual(await ask(question), denied);
});
