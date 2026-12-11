import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";

assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d{1,5}$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || "", /^127\.0\.0\.1:\d{1,5}$/);
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
const authOrigin = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { encryptSecret } = await import("../app/lib/server/secret-crypto");
const { POST } = await import("../app/api/client-portal/support/route");
const { requestRuntimeModel } = await import("../lib/server/agent-os/openclaw-model-gateway");

test("support finds scoped providers after earlier records, falls back safely, and cancels slow classification", { timeout: 65_000 }, async t => {
  const id = randomUUID().replaceAll("-", "");
  const tenantId = `qa_support_model_${id}`;
  const uid = `${tenantId}_owner`;
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const user = adminDb.collection("users").doc(uid);
  const member = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  const connections = adminDb.collection("tool_connections");
  const free = connections.doc(`${tenantId}_local`);
  const groq = connections.doc(`${tenantId}_compatible`);
  const openrouter = connections.doc(`${tenantId}_alternate`);
  const foreign = Array.from({ length: 201 }, (_, index) => connections.doc(`a_foreign_${id}_${index}`));
  const pending = Array.from({ length: 201 }, (_, index) => connections.doc(`b_pending_${id}_${index}`));
  const oldKey = process.env.SECRET_ENCRYPTION_KEY;
  process.env.SECRET_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  t.after(async () => {
    if (oldKey === undefined) delete process.env.SECRET_ENCRYPTION_KEY;
    else process.env.SECRET_ENCRYPTION_KEY = oldKey;
    const cleanup = adminDb.batch();
    for (const ref of [tenant, user, member, free, groq, openrouter, ...foreign, ...pending]) cleanup.delete(ref);
    await Promise.allSettled([cleanup.commit(), adminAuth.deleteUser(uid)]);
    await adminDb.terminate();
  });

  const attempts: Array<{ provider: string; budget: number; prompt: string; model: string; reasoningEffort?: string }> = [];
  let outcome: "classified" | "alternate" | "unrecognized" | "delayed" = "classified";
  let cancelled = false;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === authOrigin) return realFetch(input, init);
    const provider = {
      "http://127.0.0.1:31415/v1/chat/completions": "free",
      "https://api.groq.com/openai/v1/chat/completions": "groq",
      "https://openrouter.ai/api/v1/chat/completions": "openrouter",
    }[url.href];
    assert.ok(provider, "Unexpected provider request in the local rehearsal");
    const body = JSON.parse(String(init?.body));
    attempts.push({ provider, budget: body.max_tokens, prompt: body.messages.at(-1).content, model: body.model, reasoningEffort: body.reasoning_effort });
    if (provider === "free") return Response.json({}, { status: 503 });
    if (outcome === "delayed") {
      const signal = init?.signal;
      assert.ok(signal);
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(Response.json({ choices: [{ message: { content: "access" } }] })), 12_000);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          cancelled = true;
          reject(signal.reason);
        }, { once: true });
      });
    }
    const classified = outcome === "classified" || (outcome === "alternate" && provider === "openrouter");
    return Response.json({ choices: [{ message: { content: classified ? "access" : "Use a configuração sugerida" } }], model: body.model });
  });

  const email = `${uid}@qa.invalid`;
  const password = `${randomUUID()}Aa!`;
  const connection = { tenantId, scope: "tenant", status: "healthy", credential: encryptSecret("credential-for-simulated-provider"), capabilities: ["GENERATE_TEXT"] };
  const earlierConnections = adminDb.batch();
  for (const ref of foreign) earlierConnections.set(ref, { ...connection, tenantId: `${tenantId}_foreign`, providerId: "groq", chatModel: "qa-foreign" });
  for (const ref of pending) earlierConnections.set(ref, { tenantId, scope: "tenant", status: "pending_config" });
  await Promise.all([
    earlierConnections.commit(),
    tenant.set({ name: "Empresa fictícia", status: "active", billingStatus: "active" }),
    user.set({ role: "client_owner", status: "active" }),
    member.set({ role: "client_owner", status: "active", tenantId, userId: uid }),
    free.set({ ...connection, providerId: "freellmapi", baseUrl: "http://127.0.0.1:31415" }),
    groq.set({ ...connection, id: foreign[0].id, providerId: "groq", modelCatalog: ["canopylabs/orpheus-v1-english",
      "meta-llama/llama-prompt-guard-2-86m", "openai/gpt-oss-safeguard-20b", "whisper-large-v3", "qwen/qwen3.8-27b"] }),
    openrouter.set({ ...connection, scope: "platform", providerId: "openrouter", modelCatalog: ["qa/other-chat-model"] }),
    adminAuth.createUser({ uid, email, password, emailVerified: true }),
  ]);
  const previousLookup = await connections.limit(200).get();
  assert.equal(previousLookup.size, 200);
  assert.ok(previousLookup.docs.every(doc => doc.get("tenantId") === `${tenantId}_foreign`));
  const login = await fetch(`${authOrigin}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  const { idToken } = await login.json();

  async function ask(question: string) {
    const reply = await POST(new Request(`http://127.0.0.1/api/client-portal/support?tenantId=${tenantId}`, {
      method: "POST", headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    }));
    assert.equal(reply.status, 200);
    return reply.json();
  }

  const classified = await ask("A tela fica voltando para o começo. Contato: pessoa@qa.invalid.");
  assert.equal(classified.destination, "access");
  assert.deepEqual(attempts.map(({ provider, budget }) => [provider, budget]), [["free", 32], ["groq", 32]]);
  assert.ok(attempts.every(attempt => attempt.prompt.includes("[e-mail]") && !attempt.prompt.includes("pessoa@")));
  assert.equal(attempts[1].model, "qwen/qwen3.8-27b");
  assert.equal(attempts[1].reasoningEffort, "none");
  const routed = await requestRuntimeModel({ tenantId, providerId: "groq", model: "altum-agent", maxTokens: 1_500,
    messages: [{ role: "user", content: "Pedido simulado do runtime." }] });
  assert.equal(routed.provider, "groq");
  assert.equal(attempts.at(-1)?.budget, 1_500);
  assert.equal(attempts.at(-1)?.reasoningEffort, undefined);
  assert.ok((await groq.get()).get("lastRuntimeAt"));
  assert.equal((await foreign[0].get()).get("lastRuntimeAt"), undefined);
  const attemptsBeforeDisallowedRoutes = attempts.length;
  const runtimeRequest = { model: "altum-agent", maxTokens: 32, messages: [{ role: "user" as const, content: "Teste isolado" }] };
  await assert.rejects(requestRuntimeModel({ ...runtimeRequest, tenantId, connectionId: foreign[0].id }), /runtime_requested_route_unavailable/);
  await assert.rejects(requestRuntimeModel({ ...runtimeRequest, connectionId: groq.id }), /runtime_requested_route_unavailable/);
  await assert.rejects(requestRuntimeModel({ ...runtimeRequest, tenantId, connectionId: groq.id, providerId: "openrouter" }), /runtime_requested_route_unavailable/);
  assert.equal(attempts.length, attemptsBeforeDisallowedRoutes);
  assert.equal((await requestRuntimeModel({ ...runtimeRequest, tenantId, connectionId: groq.id })).provider, "groq");

  outcome = "alternate";
  const alternate = await ask("Fica na mesma tela, tem alguma coisa que eu possa fazer?");
  assert.equal(alternate.destination, "access");
  assert.deepEqual(attempts.slice(-2).map(({ provider }) => provider), ["groq", "openrouter"]);

  outcome = "unrecognized";
  const unknown = await ask("Só fica nessa mesma tela, o que eu faço?");
  assert.equal(unknown.topic, "unknown");
  assert.equal(unknown.offerHandoff, true);

  outcome = "delayed";
  const slow = await ask("A tela voltou sozinha para o começo, como posso seguir?");
  assert.equal(slow.topic, "unknown");
  assert.equal(slow.offerHandoff, true);
  assert.equal(cancelled, true);
  assert.equal((await groq.get()).get("status"), "healthy");
  assert.equal(attempts.length, 9);
});
