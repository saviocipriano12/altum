import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST } = await import("../app/api/auth/verification/route.ts");

test("synching a verified account from two tabs records one confirmation", async () => {
  const uid = `confirmation-${randomUUID()}`;
  const email = `${uid}@example.invalid`;
  const password = "A-Local-Testing-Password-64!";
  const user = adminDb.collection("users").doc(uid);
  const records = adminDb.collection("audit_logs").where("actorId", "==", uid);
  async function check() {
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(session.status, 200);
    const { idToken } = await session.json() as { idToken: string };
    return POST(new Request("http://qa.invalid/api/auth/verification", {
      method: "POST", headers: { Authorization: `Bearer ${idToken}` },
    }));
  }
  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: false });
    assert.equal((await check()).status, 409);
    assert.equal((await records.get()).size, 0);
    await adminAuth.updateUser(uid, { emailVerified: true });
    const results = await Promise.all([check(), check(), check()]);
    assert.deepEqual(results.map(result => result.status), [200, 200, 200]);
    assert.equal((await user.get()).get("emailVerified"), true);
    assert.equal((await records.get()).size, 1);
  } finally {
    const snapshot = await records.get();
    await Promise.allSettled([adminAuth.deleteUser(uid), user.delete(), ...snapshot.docs.map(doc => doc.ref.delete())]);
    await adminDb.terminate();
  }
});
