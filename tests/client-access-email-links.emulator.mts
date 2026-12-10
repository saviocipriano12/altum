import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readClientEmailContinuation } from "../lib/client-access.ts";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
process.env.NEXT_PUBLIC_SITE_URL = "https://cyprian.invalid";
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
  const sent: { text: string; to: string | string[] }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.resend.com") return originalFetch(input, init);
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ id: "emulated-delivery" });
  };

  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: false });
    const session = await originalFetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(session.status, 200);
    const { idToken } = await session.json() as { idToken: string };
    function request(path: string, body: object, origin = "https://cyprian.invalid") {
      return new Request(`http://internal.invalid:3000/api/auth/email/${path}`, {
        method: "POST", headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json",
          Origin: origin, "X-Forwarded-Host": "another.invalid" },
        body: JSON.stringify(body),
      });
    }
    assert.equal((await verification(request("verification", { next, tenantId }, "https://another.invalid"))).status, 403);
    assert.equal((await passwordReset(request("password-reset", { email, next, tenantId }, "http://cyprian.invalid"))).status, 403);
    assert.equal((await passwordReset(request("password-reset", { email, next, tenantId }, "null"))).status, 403);
    assert.equal(sent.length, 0);
    assert.equal((await verification(request("verification", { next, tenantId }))).status, 200);
    assert.equal((await passwordReset(request("password-reset", { email, next, tenantId }))).status, 202);
    assert.equal(sent.length, 2);
    for (const [index, delivery] of sent.entries()) {
      assert.deepEqual([delivery.to].flat(), [email]);
      const match = delivery.text.match(/https:\/\/cyprian\.invalid\/cliente\/acao-email\?\S+/);
      assert.ok(match);
      const link = new URL(match[0]);
      assert.equal(link.searchParams.get("mode"), index === 0 ? "verifyEmail" : "resetPassword");
      const route = readClientEmailContinuation(link.searchParams.get("continueUrl") || "");
      assert.deepEqual(route, { next: "/cliente/painel/inbox?chatId=first&messageId=note&tenantId=tenant-qa", tenantId });
    }
  } finally {
    globalThis.fetch = originalFetch;
    await adminAuth.deleteUser(uid).catch(() => undefined);
    await adminDb.terminate();
  }
});
