import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

const project = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
assert.match(project || "", /^demo-/);
assert.equal(process.env.FIREBASE_PROJECT_ID, project);
assert.match(emulatorHost || "", /^127\.0\.0\.1:\d+$/);
assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
assert.ok(!process.env.FIREBASE_SERVICE_ACCOUNT_KEY && !process.env.FIREBASE_PRIVATE_KEY);
const emulator = `http://${emulatorHost}`;
const site = "https://cyprian.fixture.invalid";
const password = "Synthetic-Auth-Mail-83!";
process.env.NEXT_PUBLIC_FIREBASE_API_KEY = "demo-only";
process.env.NEXT_PUBLIC_SITE_URL = site;
process.env.AUTH_EMAIL_PROVIDER = "firebase";
delete process.env.RESEND_API_KEY;

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { applyActionCode, confirmPasswordReset, connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut } = await import("firebase/auth");
const { deleteApp, initializeApp } = await import("firebase/app");
const { POST: requestReset } = await import("../app/api/auth/email/password-reset/route.ts");
const { POST: requestVerification } = await import("../app/api/auth/email/verification/route.ts");

after(() => adminDb.terminate());

function request(kind: "password-reset" | "verification", body: Record<string, string>, token?: string) {
  const headers = new Headers({ "Content-Type": "application/json", Origin: site });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return new Request(`${site}/api/auth/email/${kind}`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function codesFor(email: string) {
  const response = await fetch(`${emulator}/emulator/v1/projects/${project}/oobCodes`);
  assert.equal(response.status, 200);
  const { oobCodes } = await response.json() as { oobCodes: { email: string; requestType: string; oobCode: string; oobLink: string }[] };
  return oobCodes.filter(code => code.email === email);
}

test("a customer uses the Firebase reset code and returns to the selected Cyprian workspace", async t => {
  const email = `${randomUUID()}@qa.invalid`;
  const user = await adminAuth.createUser({ email, password, emailVerified: true });
  const app = initializeApp({ projectId: project, apiKey: "demo-only" }, user.uid);
  const auth = getAuth(app);
  connectAuthEmulator(auth, emulator, { disableWarnings: true });
  t.after(async () => {
    await deleteApp(app);
    await adminAuth.deleteUser(user.uid);
  });

  const response = await requestReset(request("password-reset", { email, next: "/cliente/painel/conversas", tenantId: "qa" }));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true });
  const codes = await codesFor(email);
  assert.equal(codes.length, 1);
  assert.equal(codes[0].requestType, "PASSWORD_RESET");
  const continuation = new URL(new URL(codes[0].oobLink).searchParams.get("continueUrl")!);
  assert.equal(continuation.origin, site);
  assert.equal(continuation.pathname, "/cliente/login");
  assert.equal(continuation.searchParams.get("next"), "/cliente/painel/conversas?tenantId=qa");
  assert.equal(continuation.searchParams.get("tenantId"), "qa");
  const recoveredPassword = randomUUID() + "Ab2!";
  await confirmPasswordReset(auth, codes[0].oobCode, recoveredPassword);
  await assert.rejects(signInWithEmailAndPassword(auth, email, password));
  assert.equal((await signInWithEmailAndPassword(auth, email, recoveredPassword)).user.uid, user.uid);
  assert.equal((await codesFor(email)).length, 0);
});

test("verification sends only to the signed-in account, preserves the return page and marks the address confirmed", async t => {
  const email = `${randomUUID()}@qa.invalid`;
  const otherAddress = `${randomUUID()}@qa.invalid`;
  const user = await adminAuth.createUser({ email, password });
  const app = initializeApp({ projectId: project, apiKey: "demo-only" }, user.uid);
  const auth = getAuth(app);
  connectAuthEmulator(auth, emulator, { disableWarnings: true });
  t.after(async () => {
    await deleteApp(app);
    await adminAuth.deleteUser(user.uid);
  });

  const body = { email: otherAddress, next: "/cliente/painel", tenantId: "qa" };
  assert.equal((await requestVerification(request("verification", body))).status, 401);
  assert.equal((await codesFor(email)).length, 0);
  const { user: signedIn } = await signInWithEmailAndPassword(auth, email, password);
  const token = await signedIn.getIdToken();
  assert.equal((await requestVerification(request("verification", body, token))).status, 200);
  const [code] = await codesFor(email);
  assert.equal(code.requestType, "VERIFY_EMAIL");
  assert.equal((await codesFor(otherAddress)).length, 0);
  const continuation = new URL(new URL(code.oobLink).searchParams.get("continueUrl")!);
  assert.equal(continuation.origin, site);
  assert.equal(continuation.pathname, "/cliente/verificar-email");
  assert.equal(continuation.searchParams.get("tenantId"), "qa");
  await applyActionCode(auth, code.oobCode);
  assert.equal((await adminAuth.getUser(user.uid)).emailVerified, true);
  await signOut(auth);
  const verified = await signInWithEmailAndPassword(auth, email, password);
  const repeated = await requestVerification(request("verification", body, await verified.user.getIdToken()));
  assert.deepEqual(await repeated.json(), { ok: true, alreadyVerified: true });
  assert.equal((await codesFor(email)).length, 0);
});

test("reset responses stay neutral after a provider failure or for unknown and disabled accounts", async t => {
  const email = `${randomUUID()}@qa.invalid`;
  const unknown = `${randomUUID()}@qa.invalid`;
  const disabled = `${randomUUID()}@qa.invalid`;
  const users = await Promise.all([adminAuth.createUser({ email, password }), adminAuth.createUser({ email: disabled, disabled: true })]);
  t.after(() => Promise.all(users.map(user => adminAuth.deleteUser(user.uid))));
  process.env.RESEND_API_KEY = "synthetic-not-for-use";
  t.after(() => { delete process.env.RESEND_API_KEY; });
  const realFetch = globalThis.fetch;
  const provider = t.mock.method(globalThis, "fetch", (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith("/accounts:sendOobCode")) {
      assert.equal(url.origin, emulator);
      return Promise.resolve(new Response(null, { status: 503 }));
    }
    return realFetch(input, init);
  });

  for (const address of [email, unknown, disabled]) {
    const result = await requestReset(request("password-reset", { email: address }));
    assert.equal(result.status, 202);
    assert.deepEqual(await result.json(), { ok: true });
  }
  const sends = provider.mock.calls.filter(call => String(call.arguments[0]).includes("accounts:sendOobCode"));
  assert.equal(sends.length, 1);
  assert.equal(provider.mock.calls.some(call => String(call.arguments[0]).includes("api.resend.com")), false);
  for (const address of [email, unknown, disabled]) assert.equal((await codesFor(address)).length, 0);
});
