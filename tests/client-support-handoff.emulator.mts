import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  AUTH_EMAIL_FROM: "Cyprian <suporte@qa.invalid>", RESEND_API_KEY: "",
});
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET, POST } = await import("../app/api/client-portal/support/handoff/route.ts");
const { POST: askSupport } = await import("../app/api/client-portal/support/route.ts");

test("reviewed support requests are delivered once and can be recovered within the same account", async () => {
  const run = randomUUID().replaceAll("-", "");
  const tenantId = `qa_support_${run}`;
  const ownerId = `qa_owner_${run}`;
  const colleagueId = `qa_colleague_${run}`;
  const email = ownerId + "@qa.invalid";
  const password = randomUUID() + "Aa!";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const docs = [tenant];
  const actualFetch = globalThis.fetch;
  const sent: { key: string | null; body: string }[] = [];
  const accepted = new Map<string, string>();
  let lostResponse = true;
  let rejectDelivery = false;
  let started: () => void = () => {};
  let unblock: () => void = () => {};
  const firstSend = new Promise<void>(resolve => { started = resolve; });
  const continueSend = new Promise<void>(resolve => { unblock = resolve; });

  globalThis.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, options);
    assert.equal(url.href, "https://api.resend.com/emails");
    assert.equal(options?.method, "POST");
    const key = new Headers(options?.headers).get("Idempotency-Key");
    assert.match(key || "", /^cyprian-support\/[a-f0-9]{64}$/);
    sent.push({ key, body: String(options?.body) });
    if (rejectDelivery) return Response.json({ message: "Simulated provider failure" }, { status: 503 });
    const existing = accepted.get(key!);
    if (existing) return Response.json({ id: existing });
    accepted.set(key!, "email-fixture-" + accepted.size);
    if (lostResponse) {
      lostResponse = false;
      started();
      await continueSend;
      throw new Error("Simulated response loss");
    }
    return Response.json({ id: accepted.get(key!) });
  };

  async function account(uid: string, role: string) {
    const address = uid + "@qa.invalid";
    await adminAuth.createUser({ uid, email: address, password, emailVerified: true });
    const profile = adminDb.collection("users").doc(uid);
    const member = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
    docs.push(profile, member);
    await Promise.all([
      profile.set({ uid, email: address, role, status: "active" }),
      member.set({ tenantId, userId: uid, role, status: "active" }),
    ]);
    return login(address);
  }

  async function login(address: string) {
    const response = await actualFetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: address, password, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).idToken as string;
  }

  function request(token: string, company: string, body?: Record<string, unknown>) {
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    return new Request("http://localhost/support?tenantId=" + company,
      body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers });
  }

  try {
    await tenant.set({ name: "Horizonte Comercial", status: "active", billingStatus: "active" });
    let owner = await account(ownerId, "client_owner");
    const colleague = await account(colleagueId, "client_agent");
    const summary = "O recebimento parou no Instagram. Código: 654321. Contato privado outro@qa.invalid.";
    const submit = (text: string) => POST(request(owner, tenantId, { summary: text, action: "submit" }));
    const list = (token = owner, company = tenantId) => GET(request(token, company));

    for (const question of ["Quero falar com uma pessoa.", "Tentei reconectar o WhatsApp e não funcionou."]) {
      const reply = await askSupport(request(owner, tenantId, { question, previousTopic: "channels" }));
      assert.equal(reply.status, 200);
      const guidance = await reply.json();
      assert.equal(guidance.topic, "channels");
      assert.equal(guidance.offerHandoff, true);
      assert.equal(guidance.action, undefined);
    }
    const otherTopic = await askSupport(request(owner, tenantId, {
      question: "Tentei trocar a senha e não consegui.", previousTopic: "channels",
    }));
    assert.equal(otherTopic.status, 200);
    assert.equal((await otherTopic.json()).destination, "access");
    assert.equal((await adminDb.collection("client_support_requests").where("tenantId", "==", tenantId).get()).size, 0);

    const prepared = await POST(request(owner, tenantId, { summary }));
    assert.equal(prepared.status, 200);
    const receipt = await prepared.json();
    assert.match(receipt.reference, /^CY-[A-F0-9]{12}$/);
    assert.doesNotMatch(receipt.message, /654321|outro@qa\.invalid/);
    assert.deepEqual((await (await list()).json()).requests, []);
    assert.equal((await submit(summary)).status, 503);
    assert.equal(sent.length, 0);
    process.env.RESEND_API_KEY = "re_fake_support_delivery";
    assert.equal((await list(owner, tenantId + "_unrelated")).status, 403);
    assert.equal((await POST(request(owner, tenantId + "_unrelated", { summary, action: "submit" }))).status, 403);

    const submission = submit(summary);
    await Promise.race([firstSend, submission.then(res => assert.fail(`Early status ${res.status}`))]);
    try {
      const concurrent = await submit(summary);
      assert.equal(concurrent.status, 200);
      const waiting = await concurrent.json();
      assert.equal(waiting.delivery, "pending");
      assert.equal(waiting.reference, receipt.reference);
      assert.equal(sent.length, 1);
      const history = await (await list()).json();
      assert.equal(history.requests[0].delivery, "pending");
      assert.equal(history.requests[0].reference, receipt.reference);
      assert.deepEqual((await (await list(colleague)).json()).requests, []);
    } finally {
      unblock();
    }
    assert.equal((await (await submission).json()).delivery, "pending");

    await tenant.update({ name: "Horizonte Atendimento" });
    const updated = "updated_" + email;
    await adminAuth.updateUser(ownerId, { email: updated, emailVerified: true });
    owner = await login(updated);
    const repeated = await submit(summary);
    assert.equal(repeated.status, 200, await repeated.clone().text());
    const retried = await repeated.json();
    assert.equal(retried.delivery, "sent");
    assert.equal(retried.reference, receipt.reference);
    assert.equal(accepted.size, 1);
    assert.deepEqual(sent[0], sent[1]);
    assert.equal(JSON.parse(sent[0].body).reply_to, email);
    assert.doesNotMatch(sent[0].body, /654321|outro@qa\.invalid/);
    assert.equal((await (await submit(summary)).json()).delivery, "sent");
    assert.equal(sent.length, 2);

    const history = await (await list()).json();
    assert.equal(history.requests[0].delivery, "sent");
    assert.doesNotMatch(JSON.stringify(history), /reply_to|email-fixture|deliveryLease/);
    const collection = adminDb.collection("client_support_requests");
    const saved = await collection.where("tenantId", "==", tenantId).where("reference", "==", receipt.reference).get();
    assert.equal(saved.size, 1);
    assert.equal(saved.docs[0].get("envelope"), undefined);

    rejectDelivery = true;
    const anotherIssue = "O catálogo não abre depois de voltar ao painel.";
    const unresolved = await (await submit(anotherIssue)).json();
    assert.equal(unresolved.delivery, "pending");
    const another = await collection.where("tenantId", "==", tenantId).where("reference", "==", unresolved.reference).get();
    await another.docs[0].ref.update({ deliveryStartedAt: Date.now() - 86_400_000 });
    const expired = await (await submit(anotherIssue)).json();
    assert.equal(expired.delivery, "review");
    assert.equal(sent.length, 3);
  } finally {
    unblock();
    globalThis.fetch = actualFetch;
    const requests = await adminDb.collection("client_support_requests").where("tenantId", "==", tenantId).get();
    await Promise.all([...docs.map(ref => ref.delete()), ...requests.docs.map(doc => doc.ref.delete()),
      ...[ownerId, colleagueId].map(uid => adminAuth.deleteUser(uid).catch(() => undefined))]);
    await adminDb.terminate();
  }
});
