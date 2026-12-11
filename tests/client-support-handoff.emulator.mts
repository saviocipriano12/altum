import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { SUPPORT_SUBSCRIPTION_CARD_SUMMARY } from "../lib/client-support.ts";

const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
assert.match(emulatorHost, /^127\.0\.0\.1:\d+$/);
assert.match(firestoreHost, /^127\.0\.0\.1:\d+$/);

Object.assign(process.env, {
  FIREBASE_AUTH_EMULATOR_HOST: emulatorHost, FIRESTORE_EMULATOR_HOST: firestoreHost,
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  AUTH_EMAIL_FROM: "Cyprian <suporte@qa.invalid>", RESEND_API_KEY: "",
});
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET, POST } = await import("../app/api/client-portal/support/handoff/route.ts");
const { POST: askSupport } = await import("../app/api/client-portal/support/route.ts");
const { GET: readTeamCase, POST: publishTeamReply } = await import("../app/api/support/team/route.ts");
const { GET: notifications, POST: markRead } = await import("../app/api/tenant/[tenantId]/notifications/route.ts");

test("reviewed support requests are delivered once and can be recovered within the same account", async () => {
  const run = randomUUID().replaceAll("-", "");
  const tenantId = `qa_support_${run}`;
  const ownerId = `qa_owner_${run}`;
  const colleagueId = `qa_colleague_${run}`;
  const teamId = `qa_team_${run}`;
  const email = ownerId + "@qa.invalid";
  const password = randomUUID() + "Aa!";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const docs = [tenant];
  const actualFetch = globalThis.fetch;
  const sent: { key: string | null; body: string }[] = [];
  const accepted = new Map<string, string>();
  let rejectDelivery = false;
  let unblock: () => void = () => {};
  function pauseNextResponse() {
    let started: () => void = () => {};
    const entered = new Promise<void>(resolve => { started = resolve; });
    const released = new Promise<void>(resolve => { unblock = resolve; });
    return { entered, started, released };
  }
  let paused: ReturnType<typeof pauseNextResponse> | null = pauseNextResponse();
  const firstSend = paused.entered;

  globalThis.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, options);
    assert.equal(url.href, "https://api.resend.com/emails");
    assert.equal(options?.method, "POST");
    const key = new Headers(options?.headers).get("Idempotency-Key");
    assert.match(key || "", /^cyprian-support(?:-update)?\/[a-f0-9]{64}$/);
    sent.push({ key, body: String(options?.body) });
    if (rejectDelivery) return Response.json({ message: "Simulated provider failure" }, { status: 503 });
    const existing = accepted.get(key!);
    if (existing) return Response.json({ id: existing });
    accepted.set(key!, "email-fixture-" + accepted.size);
    if (paused) {
      const response = paused;
      paused = null;
      response.started();
      await response.released;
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
    const response = await actualFetch(`http://${emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: address, password, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).idToken as string;
  }

  function request(token: string, company: string, body?: Record<string, unknown>, reference?: string, cursor?: string) {
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const query = new URLSearchParams({ tenantId: company, ...(reference !== undefined ? { reference } : {}), ...(cursor !== undefined ? { cursor } : {}) });
    return new Request("http://localhost/support?" + query,
      body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers });
  }

  try {
    await tenant.set({ name: "Horizonte Comercial", status: "active", billingStatus: "active" });
    let owner = await account(ownerId, "client_owner");
    const colleague = await account(colleagueId, "client_agent");
    const finance = adminDb.collection("financeiro").doc(`${tenantId}_charge`);
    docs.push(finance);
    await finance.set({ tenantId, ownerId, tipo: "Receita", status: "pendente" });
    const charge = { kind: "finance", id: finance.id };
    const summary = "O recebimento parou no Instagram. Código: 654321. Contato privado outro@qa.invalid.";
    const submitCharge = () => POST(request(owner, tenantId, { summary, charge, action: "submit" }));
    const submit = (text: string) => POST(request(owner, tenantId, { summary: text, action: "submit" }));
    const list = (token = owner, company = tenantId, cursor?: string) => GET(request(token, company, undefined, undefined, cursor));
    const askCase = async (question: string, input: Record<string, unknown> = {}, token = owner) => {
      const response = await askSupport(request(token, tenantId, { question, ...input }));
      assert.equal(response.status, 200);
      const reply = await response.json();
      assert.equal(reply.topic, "support_case");
      assert.doesNotMatch(JSON.stringify(reply), /outro@qa\.invalid|deliveryLease|email-fixture|452279/);
      return reply;
    };
    const noCase = await askCase("Acompanhar meu último pedido de suporte");
    assert.equal(noCase.offerHandoff, true);
    assert.equal(noCase.supportCase, undefined);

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

    const prepared = await POST(request(owner, tenantId, { summary, charge }));
    assert.equal(prepared.status, 200);
    const receipt = await prepared.json();
    assert.match(receipt.reference, /^CY-[A-F0-9]{12}$/);
    assert.ok(receipt.message.includes(finance.id));
    const retry = (token = owner, reference = receipt.reference) => POST(request(token, tenantId, { action: "retry" }, reference));
    const listUpdates = (token = owner, reference = receipt.reference, company = tenantId) => GET(request(token, company, undefined, reference));
    const sendUpdate = (summary: string, token = owner, reference = receipt.reference) =>
      POST(request(token, tenantId, { summary, action: "submit" }, reference));
    assert.equal((await listUpdates(owner, "")).status, 404);
    assert.equal((await listUpdates()).status, 409);
    assert.equal((await sendUpdate("Ainda não foi encaminhado.")).status, 409);
    assert.equal((await retry()).status, 409);
    assert.equal((await askCase(receipt.reference)).supportCase, undefined);
    assert.doesNotMatch(receipt.message, /654321|outro@qa\.invalid/);
    assert.deepEqual((await (await list()).json()).requests, []);
    const submittedWithoutEmail = await submitCharge();
    assert.equal(submittedWithoutEmail.status, 200);
    assert.deepEqual(await submittedWithoutEmail.json(), { ...receipt, delivery: "pending" });
    const pendingCase = await askCase("Acompanhar meu último pedido de suporte");
    assert.deepEqual(pendingCase.supportCase, { reference: receipt.reference });
    assert.match(pendingCase.text, /registrado e aguarda a resposta/);
    assert.equal((await askCase(receipt.reference, {}, colleague)).supportCase, undefined);
    assert.equal((await listUpdates()).status, 200);
    assert.equal(sent.length, 0);
    process.env.RESEND_API_KEY = "re_fake_support_delivery";
    assert.equal((await list(owner, tenantId + "_unrelated")).status, 403);
    assert.equal((await POST(request(owner, tenantId + "_unrelated", { summary, action: "submit" }))).status, 403);

    const submission = submitCharge();
    await Promise.race([firstSend, submission.then(res => assert.fail(`Early status ${res.status}`))]);
    try {
      const concurrent = await retry();
      assert.equal(concurrent.status, 200);
      const waiting = await concurrent.json();
      assert.equal(waiting.delivery, "pending");
      assert.equal(waiting.reference, receipt.reference);
      assert.equal(sent.length, 1);
      const history = await (await list()).json();
      assert.equal(history.requests[0].delivery, "pending");
      assert.equal(history.requests[0].reference, receipt.reference);
      assert.deepEqual((await (await list(colleague)).json()).requests, []);
      assert.equal((await retry(colleague)).status, 404);
    } finally {
      unblock();
    }
    assert.equal((await (await submission).json()).delivery, "pending");

    await tenant.update({ name: "Horizonte Atendimento" });
    const updated = "updated_" + email;
    await adminAuth.updateUser(ownerId, { email: updated, emailVerified: true });
    owner = await login(updated);
    const repeated = await retry();
    assert.equal(repeated.status, 200, await repeated.clone().text());
    const retried = await repeated.json();
    assert.equal(retried.delivery, "sent");
    assert.equal(retried.reference, receipt.reference);
    assert.equal(accepted.size, 1);
    assert.deepEqual(sent[0], sent[1]);
    assert.equal(JSON.parse(sent[0].body).reply_to, email);
    assert.ok(JSON.parse(sent[1].body).text.includes(finance.id));
    assert.match(JSON.parse(sent[1].body).text, new RegExp(`/equipe/suporte\\?protocolo=${receipt.reference}`));
    assert.doesNotMatch(sent[0].body, /654321|outro@qa\.invalid/);
    assert.equal((await (await retry()).json()).delivery, "sent");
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

    const otherCompany = adminDb.collection("tenants").doc(tenantId + "_other");
    const membership = adminDb.collection("tenant_users").doc(`${otherCompany.id}_${ownerId}`);
    docs.push(otherCompany, membership);
    await otherCompany.set({ name: "Outra empresa", status: "active", billingStatus: "active" });
    await membership.set({ tenantId: otherCompany.id, userId: ownerId, role: "client_owner", status: "active" });
    assert.equal((await listUpdates(owner, receipt.reference, otherCompany.id)).status, 404);
    assert.equal((await listUpdates(colleague)).status, 404);
    assert.equal((await sendUpdate("Complemento de outro usuário", colleague)).status, 404);
    assert.equal((await sendUpdate("    ")).status, 400);
    assert.equal((await POST(request(owner, tenantId, { summary: "Sem confirmar" }, receipt.reference))).status, 400);
    assert.deepEqual((await (await listUpdates()).json()).updates, []);

    rejectDelivery = false;
    paused = pauseNextResponse();
    const entered = paused.entered;
    const newInfo = "O canal voltou às 16h, mas o áudio não abre. Código: 123456.";
    const sending = sendUpdate(newInfo);
    await Promise.race([entered, sending.then(res => assert.fail(`Early update status ${res.status}`))]);
    try {
      const { update } = await (await sendUpdate(newInfo)).json();
      assert.equal(update.delivery, "pending");
      assert.equal(sent.length, 4);
      assert.equal((await (await listUpdates()).json()).updates[0].id, update.id);
    } finally {
      unblock();
    }
    assert.equal((await (await sending).json()).update.delivery, "pending");
    const completed = await sendUpdate(newInfo);
    assert.equal(completed.status, 200, await completed.clone().text());
    const recovered = (await completed.json()).update;
    assert.equal(recovered.delivery, "sent");
    assert.equal(sent.length, 5);
    assert.deepEqual(sent[3], sent[4]);
    assert.match(sent[4].key || "", /^cyprian-support-update\//);
    assert.equal(JSON.parse(sent[4].body).reply_to, updated);
    assert.match(JSON.parse(sent[4].body).subject, new RegExp(receipt.reference));
    assert.doesNotMatch(sent[4].body, /123456/);
    assert.equal((await (await sendUpdate(newInfo)).json()).update.id, recovered.id);
    assert.equal(sent.length, 5);

    rejectDelivery = true;
    const secondInfo = "O mesmo problema aparece no computador.";
    const secondUpdate = (await (await sendUpdate(secondInfo)).json()).update;
    assert.equal(secondUpdate.delivery, "pending");
    await saved.docs[0].ref.collection("updates").doc(secondUpdate.id).update({ deliveryStartedAt: Date.now() - 86_400_000 });
    assert.equal((await (await sendUpdate(secondInfo)).json()).update.delivery, "review");
    assert.equal(sent.length, 6);
    const reopened = await listUpdates();
    assert.equal(reopened.headers.get("cache-control"), "private, no-store");
    const reopenedBody = await reopened.json();
    assert.deepEqual(reopenedBody.updates.map((item: { id: string; delivery: string }) => [item.id, item.delivery]),
      [[secondUpdate.id, "review"], [recovered.id, "sent"]]);
    assert.doesNotMatch(JSON.stringify(reopenedBody), /123456|deliveryLease|reply_to|email-fixture/);
    const unchanged = (await (await list()).json()).requests.find((entry: { reference: string }) => entry.reference === receipt.reference);
    assert.deepEqual(unchanged, history.requests[0]);

    const older = Array.from({ length: 21 }, (_, index) => {
      const reference = "CY-" + index.toString(16).toUpperCase().padStart(12, "0");
      return collection.doc(`${tenantId}_old_${index}`).set({ tenantId, userId: ownerId, reference,
        receipt: { reference, message: "Pedido fictício do histórico" }, summary: "Pedido anterior",
        delivery: "sent", requestedAt: new Date("2025-01-02T12:00:00Z") });
    });
    await Promise.all(older);
    const recent = await (await list()).json();
    assert.equal(recent.requests.length, 10);
    assert.equal(recent.nextCursor, recent.requests.at(-1).reference);
    const earlier = await (await list(owner, tenantId, recent.nextCursor)).json();
    assert.equal(earlier.requests.length, 10);
    const oldest = await (await list(owner, tenantId, earlier.nextCursor)).json();
    assert.equal(oldest.requests.length, 3);
    assert.equal(oldest.nextCursor, null);
    assert.equal(new Set([...recent.requests, ...earlier.requests, ...oldest.requests].map(row => row.reference)).size, 23);
    assert.equal((await list(colleague, tenantId, recent.nextCursor)).status, 404);

    const team = await account(teamId, "agency_admin");
    const teamRequest = (token: string, body?: Record<string, unknown>, reference = receipt.reference) =>
      new Request("http://localhost/api/support/team?" + new URLSearchParams({ protocolo: reference }), {
        method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token }, body: body ? JSON.stringify(body) : undefined,
      });
    const greeting = { replyId: randomUUID(), summary: "Confirmamos o recebimento da cobrança. Código: 452279." };
    assert.equal((await readTeamCase(new Request("http://localhost/api/support/team"))).status, 401);
    assert.equal((await readTeamCase(teamRequest(owner))).status, 403);
    assert.equal((await publishTeamReply(teamRequest(owner, greeting))).status, 403);
    assert.equal((await readTeamCase(teamRequest(team, undefined, "CY-0000000000FF"))).status, 404);
    const teamQueue = (token: string, cursor?: string) =>
      new Request("http://localhost/api/support/team" + (cursor ? "?" + new URLSearchParams({ cursor }) : ""), {
        headers: { Authorization: "Bearer " + token },
      });
    assert.equal((await readTeamCase(teamQueue(owner))).status, 403);
    const requests = await (await readTeamCase(teamQueue(team))).json();
    assert.ok(requests.requests.some((item: { reference: string }) => item.reference === expired.reference));
    assert.ok(requests.requests.some((item: { reference: string }) => item.reference === receipt.reference));
    assert.doesNotMatch(JSON.stringify(requests), /deliveryLease|reply_to|email-fixture/);
    assert.equal(requests.requests.length, 20);
    assert.equal(requests.nextCursor, requests.requests.at(-1).reference);
    const olderTeamCases = await (await readTeamCase(teamQueue(team, requests.nextCursor))).json();
    assert.equal(olderTeamCases.requests.length, 3);
    assert.equal(olderTeamCases.nextCursor, null);
    assert.equal(new Set([...requests.requests, ...olderTeamCases.requests].map(row => row.reference)).size, 23);

    const teamCase = await readTeamCase(teamRequest(team));
    assert.equal(teamCase.status, 200);
    const teamContext = await teamCase.json();
    assert.ok(teamContext.report.includes(finance.id));
    assert.deepEqual(teamContext.updates.map((item: { id: string }) => item.id), [secondUpdate.id, recovered.id]);
    const publications = await Promise.all([publishTeamReply(teamRequest(team, greeting)), publishTeamReply(teamRequest(team, greeting))]);
    assert.deepEqual(publications.map(response => response.status), [200, 200]);
    const published = await publications[0].json();
    assert.deepEqual((await publications[1].json()).reply, published.reply);
    assert.equal((await publishTeamReply(teamRequest(team, { ...greeting, summary: "Resposta diferente" }))).status, 409);
    assert.equal(published.reply.source, "team");
    assert.match(published.reply.summary, /Confirmamos o recebimento/);
    assert.doesNotMatch(JSON.stringify(published), new RegExp(teamId + "|452279"));
    const answeredCase = await askCase("Conferir protocolo " + receipt.reference.toLowerCase());
    assert.deepEqual(answeredCase.supportCase, { reference: receipt.reference, replyId: published.reply.id });
    assert.match(answeredCase.text, /A equipe já respondeu/);
    assert.doesNotMatch(JSON.stringify(answeredCase), /Confirmamos o recebimento/);
    assert.equal((await askCase("E agora?", { previousTopic: "support_case", previousSupportReference: receipt.reference }, colleague)).supportCase, undefined);
    assert.equal((await listUpdates(colleague)).status, 404);
    assert.equal((await listUpdates(owner, receipt.reference, otherCompany.id)).status, 404);

    const oldDate = new Date("2025-01-02T12:00:00Z");
    await Promise.all(Array.from({ length: 10 }, (_, index) =>
      saved.docs[0].ref.collection("updates").doc(randomUUID().replaceAll("-", "").repeat(2)).set({
        summary: "Complemento anterior " + index, delivery: "sent", requestedAt: oldDate,
      })));
    const conversation = await (await listUpdates()).json();
    assert.deepEqual(conversation.updates[0], published.reply);
    assert.equal(conversation.updates.length, 10);
    assert.equal(conversation.nextUpdateCursor, conversation.updates.at(-1).id);
    const olderConversation = await (await GET(request(owner, tenantId, undefined, receipt.reference + "&"))).json();
    assert.equal(typeof olderConversation.error, "string");
    const activityRequest = request(owner, tenantId, undefined, receipt.reference);
    const activityUrl = new URL(activityRequest.url);
    activityUrl.searchParams.set("updateCursor", conversation.nextUpdateCursor);
    const olderActivity = await GET(new Request(activityUrl, { headers: activityRequest.headers }));
    assert.equal(olderActivity.status, 200);
    const olderMessages = await olderActivity.json();
    assert.equal(olderMessages.updates.length, 3);
    assert.equal(olderMessages.nextUpdateCursor, null);
    assert.equal(new Set([...conversation.updates, ...olderMessages.updates].map(item => item.id)).size, 13);
    const originalEntry = (await (await list()).json()).requests.find((entry: { reference: string }) => entry.reference === receipt.reference);
    assert.equal(originalEntry.lastTeamReplyAt, published.reply.requestedAt);

    const noticeContext = (company = tenantId) => ({ params: Promise.resolve({ tenantId: company }) });
    async function supportNotices(token: string, company = tenantId) {
      const response = await notifications(request(token, company), noticeContext(company));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      const { items } = await response.json();
      return items.filter((item: { category: string }) => item.category === "support");
    }
    const firstNotice = await supportNotices(owner);
    assert.equal(firstNotice.length, 1);
    assert.equal(firstNotice[0].read, false);
    assert.doesNotMatch(JSON.stringify(firstNotice), /Confirmamos o recebimento|452279/);
    const link = new URL(firstNotice[0].href, "http://localhost");
    assert.equal(link.pathname, "/cliente/painel/suporte");
    assert.equal(link.searchParams.get("tenantId"), tenantId);
    assert.equal(link.searchParams.get("protocolo"), receipt.reference);
    assert.equal(link.searchParams.get("resposta"), published.reply.id);
    assert.deepEqual(await supportNotices(colleague), []);
    assert.deepEqual(await supportNotices(owner, otherCompany.id), []);

    const destination = new URL(request(owner, tenantId, undefined, receipt.reference).url);
    destination.searchParams.set("reply", link.searchParams.get("resposta")!);
    await saved.docs[0].ref.collection("updates").doc(published.reply.id).update({ requestedAt: new Date("2024-01-02T12:00:00Z") });
    const detail = await GET(new Request(destination, { headers: { Authorization: "Bearer " + owner } }));
    assert.equal(detail.status, 200);
    const direct = await detail.json();
    assert.equal(direct.highlightedReply.id, published.reply.id);
    assert.ok(direct.report.includes("O recebimento parou"));
    assert.ok(!direct.updates.some((item: { id: string }) => item.id === published.reply.id));
    assert.equal((await GET(new Request(destination, { headers: { Authorization: "Bearer " + colleague } }))).status, 404);

    assert.equal((await markRead(request(owner, tenantId, { notificationId: firstNotice[0].id }), noticeContext())).status, 200);
    assert.equal((await publishTeamReply(teamRequest(team, greeting))).status, 200);
    const read = await supportNotices(owner);
    assert.equal(read.length, 1);
    assert.equal(read[0].id, firstNotice[0].id);
    assert.equal(read[0].read, true);

    const secondReply = { replyId: randomUUID(), summary: "O comprovante está disponível na cobrança." };
    assert.equal((await publishTeamReply(teamRequest(team, secondReply))).status, 200);
    const newNotice = await supportNotices(owner);
    assert.equal(newNotice.length, 1);
    assert.notEqual(newNotice[0].id, read[0].id);
    assert.equal(newNotice[0].read, false);
    const continuedCase = await askCase("E agora?", { previousTopic: "support_case", previousSupportReference: receipt.reference });
    assert.deepEqual(continuedCase.supportCase, { reference: receipt.reference, replyId: "team_" + secondReply.replyId });
    await saved.docs[0].ref.update({ lastTeamReplyId: null });
    const olderCase = await askCase("O suporte já respondeu?", { previousTopic: "support_case", previousSupportReference: receipt.reference });
    assert.deepEqual(olderCase.supportCase, { reference: receipt.reference });
    assert.match(olderCase.text, /A equipe já respondeu/);

    const configuredSender = process.env.AUTH_EMAIL_FROM;
    delete process.env.AUTH_EMAIL_FROM;
    const card = await (await submit(SUPPORT_SUBSCRIPTION_CARD_SUMMARY)).json();
    assert.match(card.reference, /^CY-[A-F0-9]{12}$/);
    assert.equal(card.delivery, "pending");
    assert.equal((await readTeamCase(teamRequest(team, undefined, card.reference))).status, 200);
    assert.ok((await (await readTeamCase(teamQueue(team))).json()).requests.some((row: { reference: string }) => row.reference === card.reference));
    const cardAnswer = await publishTeamReply(teamRequest(team, { replyId: randomUUID(), summary: "Vamos orientar a atualização por este protocolo." }, card.reference));
    assert.equal(cardAnswer.status, 200, await cardAnswer.clone().text());
    assert.equal((await (await listUpdates(owner, card.reference)).json()).updates[0].source, "team");
    const detailWithoutEmail = await sendUpdate("Preciso trocar o cartão. CVV: 246.", owner, card.reference);
    assert.equal(detailWithoutEmail.status, 200);
    assert.equal((await detailWithoutEmail.json()).update.summary, "Preciso trocar o cartão. [código de segurança].");
    assert.equal(sent.length, 6);

    await adminDb.collection("users").doc(teamId).update({ status: "blocked" });
    assert.equal((await publishTeamReply(teamRequest(team, { replyId: randomUUID(), summary: "Sem acesso" }))).status, 403);

    process.env.AUTH_EMAIL_FROM = configuredSender;
    await adminAuth.updateUser(ownerId, { emailVerified: false });
    owner = await login(updated);
    const withoutConfirmedEmail = await sendUpdate("Uma nova informação após trocar o e-mail.");
    assert.equal(withoutConfirmedEmail.status, 200);
    assert.equal((await withoutConfirmedEmail.json()).update.delivery, "pending");
    assert.equal(sent.length, 6);
  } finally {
    unblock();
    globalThis.fetch = actualFetch;
    const requests = await adminDb.collection("client_support_requests").where("tenantId", "==", tenantId).get();
    const inboxKey = createHash("sha256").update(JSON.stringify([tenantId, ownerId])).digest("hex");
    await Promise.all([...docs.map(ref => ref.delete()), ...requests.docs.map(doc => adminDb.recursiveDelete(doc.ref)),
      adminDb.collection("client_support_notice_inboxes").doc(inboxKey).delete(),
      adminDb.collection("tenant_notification_state").doc(tenantId + "_" + ownerId).delete(),
      ...[ownerId, colleagueId, teamId].map(uid => adminAuth.deleteUser(uid).catch(() => undefined))]);
    await adminDb.terminate();
  }
});
