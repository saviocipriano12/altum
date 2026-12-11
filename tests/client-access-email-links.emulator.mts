import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readClientEmailContinuation } from "../lib/client-access.ts";

const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
assert.match(emulatorHost || "", /^127\.0\.0\.1:\d+$/);
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, process.env.FIREBASE_PROJECT_ID);
assert.ok(!process.env.FIREBASE_SERVICE_ACCOUNT_KEY && !process.env.FIREBASE_PRIVATE_KEY);
const site = "https://cyprian.invalid";
const from = "Cyprian <conta@transactional.qa.invalid>";
process.env.NEXT_PUBLIC_SITE_URL = site;
process.env.AUTH_EMAIL_PROVIDER = "resend";
process.env.AUTH_EMAIL_FROM = from;
process.env.RESEND_API_KEY = "test-no-delivery";
process.env.RESEND_BASE_URL = "https://api.resend.com";

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST: verification } = await import("../app/api/auth/email/verification/route.ts");
const { POST: passwordReset } = await import("../app/api/auth/email/password-reset/route.ts");

test("the generated verification and reset emails carry the same safe destination", async () => {
  const uid = `access-link-${randomUUID()}`;
  const email = `${uid}@qa.invalid`;
  const password = "Local-link-test-07!";
  const next = "/cliente/painel/inbox?chatId=first&messageId=note";
  const tenantId = "tenant-qa";
  const originalFetch = globalThis.fetch;
  const apiKey = process.env.RESEND_API_KEY;
  const attempts: { text: string; html: string; to: string | string[]; from: string; key: string | null }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.resend.com") return originalFetch(input, init);
    attempts.push({ ...JSON.parse(String(init?.body)), key: new Headers(init?.headers).get("Idempotency-Key") });
    if (attempts.length === 2) {
      return Response.json({ name: "internal_server_error", statusCode: 503, message: "Simulated interruption" }, { status: 503 });
    }
    return Response.json({ id: "emulated-delivery" });
  };

  try {
    await adminAuth.createUser({ uid, email, password, displayName: "Ana & Luz", emailVerified: false });
    const session = await originalFetch(`http://${emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(session.status, 200);
    const { idToken } = await session.json() as { idToken: string };
    function request(path: string, body: object, origin = site) {
      return new Request(`http://internal.invalid:3000/api/auth/email/${path}`, {
        method: "POST", headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json",
          Origin: origin, "X-Forwarded-Host": "another.invalid" },
        body: JSON.stringify(body),
      });
    }
    assert.equal((await verification(request("verification", { next, tenantId }, "https://another.invalid"))).status, 403);
    assert.equal((await passwordReset(request("password-reset", { email, next, tenantId }, "http://cyprian.invalid"))).status, 403);
    assert.equal((await passwordReset(request("password-reset", { email, next, tenantId }, "null"))).status, 403);
    assert.equal(attempts.length, 0);
    assert.equal((await verification(request("verification", { next, tenantId }))).status, 200);
    assert.equal((await passwordReset(request("password-reset", { email, next, tenantId }))).status, 202);
    assert.equal(attempts.length, 3);
    assert.deepEqual(attempts[2], attempts[1], "retry sends the same link with the same idempotency key");
    assert.match(attempts[1].key ?? "", /^cyprian-auth-[a-f0-9]{64}$/);
    for (const [index, delivery] of attempts.slice(0, 2).entries()) {
      assert.deepEqual([delivery.to].flat(), [email]);
      assert.equal(delivery.from, from);
      assert.match(delivery.text, /Olá, Ana & Luz!/);
      assert.match(delivery.html, /Olá, Ana &amp; Luz!/);
      const match = delivery.text.match(/https:\/\/cyprian\.invalid\/cliente\/acao-email\?\S+/);
      assert.ok(match);
      const link = new URL(match[0]);
      assert.equal(link.searchParams.get("mode"), index === 0 ? "verifyEmail" : "resetPassword");
      const route = readClientEmailContinuation(link.searchParams.get("continueUrl") || "");
      assert.deepEqual(route, { next: "/cliente/painel/inbox?chatId=first&messageId=note&tenantId=tenant-qa", tenantId });
    }

    async function assertUnavailable(origin = site) {
      const existing = await passwordReset(request("password-reset", { email }, origin));
      const missing = await passwordReset(request("password-reset", { email: "nobody@qa.invalid" }, origin));
      assert.equal(existing.status, 503);
      assert.equal(missing.status, 503);
      const outage = await existing.json();
      assert.equal(outage.code, "auth_email_unavailable");
      assert.deepEqual(outage, await missing.json(), "an outage does not reveal whether an account exists");
      const resend = await verification(request("verification", { next, tenantId }, origin));
      assert.equal(resend.status, 503);
      assert.equal((await resend.json()).code, "auth_email_unavailable");
      assert.equal(attempts.length, 3);
    }

    delete process.env.AUTH_EMAIL_FROM;
    await assertUnavailable();
    process.env.AUTH_EMAIL_FROM = "Cyprian <not-a-sender>";
    await assertUnavailable();
    process.env.AUTH_EMAIL_FROM = from;
    process.env.NEXT_PUBLIC_SITE_URL = "not-a-public-url";
    await assertUnavailable("http://internal.invalid:3000");
    process.env.NEXT_PUBLIC_SITE_URL = site;
    delete process.env.RESEND_API_KEY;
    await assertUnavailable();
  } finally {
    process.env.AUTH_EMAIL_FROM = from;
    process.env.NEXT_PUBLIC_SITE_URL = site;
    globalThis.fetch = originalFetch;
    if (apiKey) process.env.RESEND_API_KEY = apiKey;
    await adminAuth.deleteUser(uid).catch(() => undefined);
    await adminDb.terminate();
  }
});
