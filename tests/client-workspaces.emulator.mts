import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET: listWorkspaces } = await import("../app/api/client-portal/workspaces/route.ts");
const { GET: getPortalUser } = await import("../app/api/client-portal/me/route.ts");
const { GET: getPush, DELETE: deletePush } = await import("../app/api/client-portal/push/subscription/route.ts");
const { upsertPortalPushSubscription } = await import("../app/lib/server/client-portal-push.ts");

test("company selection follows membership, recovers billing, and scopes push to the selected company", async t => {
  const suffix = randomUUID();
  const uid = `workspace_user_${suffix}`;
  const email = `${uid}@qa.invalid`;
  const password = "Workspace-emulator-only-42!";
  const activeId = `active_${suffix}`;
  const dueId = `due_${suffix}`;
  const agentId = `agent_${suffix}`;
  const revokedId = `revoked_${suffix}`;
  const unrelatedId = `unrelated_${suffix}`;
  const user = adminDb.collection("users").doc(uid);
  const legacy = adminDb.collection("client_portal_users").doc(uid);
  const renamed = adminDb.collection("tenant_settings").doc(activeId);
  const companies = adminDb.collection("tenants");
  const memberships = adminDb.collection("tenant_users");
  const seededWorkspaces = [
    { id: activeId, name: "Nome anterior", role: "client_owner", status: "active", isDefault: true },
    { id: dueId, name: "Oficina leste", role: "client_owner", status: "active", isDefault: false },
    { id: agentId, name: "Escritório central", role: "client_agent", status: "active", isDefault: false },
    { id: revokedId, name: "Vínculo revogado", role: "client_owner", status: "blocked", isDefault: false },
  ];
  const workspaceRefs = seededWorkspaces.map(({ id }) => companies.doc(id));
  const membershipRefs = seededWorkspaces.map(({ id }) => memberships.doc(`${id}_${uid}`));
  const unrelated = companies.doc(unrelatedId);
  const endpoint = "https://example.invalid/emulator-only";
  const cleanup = [user, legacy, renamed, unrelated, ...workspaceRefs, ...membershipRefs];

  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    await Promise.all([
      ...seededWorkspaces.flatMap(({ id, name, role, status, isDefault }, index) => [
        workspaceRefs[index].set(id === dueId
          ? { name, billingStatus: "past_due", billingBlockAt: new Date(Date.now() - 86_400_000) }
          : { name, billingStatus: "active" }),
        membershipRefs[index].set({ tenantId: id, userId: uid, role, status, isDefault }),
      ]),
      user.set({ status: "active" }),
      legacy.set({ tenantId: revokedId, uid, role: "client_owner", status: "active" }),
      renamed.set({ name: "Estúdio horizonte" }),
      unrelated.set({ name: "Empresa sem vínculo" }),
    ]);
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(session.status, 200);
    const { idToken } = await session.json() as { idToken: string };
    function request(path: string, init?: RequestInit) {
      return new Request(`http://qa.invalid/api/client-portal/${path}`, {
        ...init, headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
      });
    }
    const list = () => listWorkspaces(request("workspaces"));

    await t.test("lists only active relationships with names, permissions, and access state", async () => {
      const response = await list();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.deepEqual(await response.json(), { workspaces: [
        { id: activeId, name: "Estúdio horizonte", role: "client_owner", default: true, access: "available", billingReason: null, canManageBilling: true },
        { id: agentId, name: "Escritório central", role: "client_agent", default: false, access: "available", billingReason: null, canManageBilling: false },
        { id: dueId, name: "Oficina leste", role: "client_owner", default: false, access: "billing", billingReason: "billing_grace_expired", canManageBilling: true },
      ] });
      const unsigned = await listWorkspaces(new Request("http://qa.invalid/api/client-portal/workspaces"));
      assert.equal(unsigned.status, 401);
    });

    await t.test("returns a recoverable billing denial for the requested company only", async () => {
      const blocked = await getPortalUser(request(`me?tenantId=${dueId}`));
      assert.equal(blocked.status, 402);
      const rejection = await blocked.json();
      assert.equal(rejection.tenantId, dueId);
      assert.equal(rejection.code, "billing_grace_expired");
      const active = await getPortalUser(request(`me?tenantId=${activeId}`));
      assert.equal(active.status, 200);
      assert.equal((await active.json()).portalUser.tenantId, activeId);
      const unrelatedCompany = await getPortalUser(request(`me?tenantId=${unrelatedId}`));
      assert.equal(unrelatedCompany.status, 403);
      assert.equal((await unrelatedCompany.json()).tenantId, undefined);
    });

    await t.test("reads the company once per session check and picks up billing changes on the next request", async t => {
      const owner = companies.doc(activeId);
      const agent = companies.doc(agentId);
      const reads: string[] = [];
      const documentReference = Object.getPrototypeOf(owner) as FirebaseFirestore.DocumentReference;
      const originalGet = documentReference.get;
      t.mock.method(documentReference, "get", function (this: FirebaseFirestore.DocumentReference) {
        if (this.parent.id === "tenants") reads.push(this.id);
        return originalGet.call(this);
      });

      await Promise.all([owner.update({ billingProvider: "asaas", platformPlan: "essencial" }),
        agent.update({ billingProvider: "asaas", platformPlan: "essencial" })]);
      try {
        const [ownerResponse, agentResponse] = await Promise.all([
          getPortalUser(request(`me?tenantId=${activeId}`)), getPortalUser(request(`me?tenantId=${agentId}`)),
        ]);
        assert.equal(ownerResponse.status, 200);
        assert.equal(agentResponse.status, 200);
        assert.deepEqual(reads.splice(0).sort(), [activeId, agentId].sort());
        assert.equal((await ownerResponse.json()).billing.provider, "asaas");
        assert.equal((await agentResponse.json()).billing.provider, undefined);

        const defaultResponse = await getPortalUser(request("me"));
        assert.equal(defaultResponse.status, 200);
        assert.equal((await defaultResponse.json()).portalUser.tenantId, activeId);
        assert.deepEqual(reads.splice(0), [activeId]);

        await owner.update({ billingStatus: "past_due", billingBlockAt: new Date(Date.now() - 86_400_000) });
        const overdue = await getPortalUser(request(`me?tenantId=${activeId}`));
        assert.equal(overdue.status, 402);
        assert.equal((await overdue.json()).code, "billing_grace_expired");
        assert.deepEqual(reads.splice(0), [activeId]);
      } finally {
        await owner.update({ billingStatus: "active" });
      }
    });

    await t.test("reads and removes an endpoint independently for each company", async () => {
      const ids = await Promise.all([activeId, agentId].map(tenantId => upsertPortalPushSubscription({
        tenantId, uid, subscription: { endpoint, expirationTime: null, keys: { auth: "test", p256dh: "test" } },
      })));
      cleanup.push(...ids.map(({ id }) => adminDb.collection("client_portal_push_subscriptions").doc(id)));
      const read = (id: string) => getPush(request(`push/subscription?tenantId=${id}`));
      const scoped = await read(agentId);
      assert.equal(scoped.status, 200);
      const scopedPayload = await scoped.json();
      assert.equal(scopedPayload.tenantId, agentId);
      assert.equal(scopedPayload.ownSubscriptionCount, 1);
      const removed = await deletePush(request(`push/subscription?tenantId=${agentId}`, {
        method: "DELETE", body: JSON.stringify({ endpoint }),
      }));
      assert.equal(removed.status, 200);
      assert.equal((await removed.json()).removed, true);
      assert.equal((await (await read(agentId)).json()).ownSubscriptionCount, 0);
      assert.equal((await (await read(activeId)).json()).ownSubscriptionCount, 1);
      assert.equal((await read(unrelatedId)).status, 403);
    });

    await t.test("revocation overrides the legacy portal, even with no default company", async () => {
      const explicit = await getPortalUser(request(`me?tenantId=${revokedId}`));
      assert.equal(explicit.status, 403);
      assert.equal((await explicit.json()).code, "workspace_membership_blocked");
      await Promise.all(membershipRefs.slice(0, 3).map(ref => ref.delete()));
      const viaDefault = await getPortalUser(request("me"));
      assert.equal(viaDefault.status, 403);
      assert.equal((await viaDefault.json()).code, "workspace_membership_blocked");
      assert.deepEqual(await (await list()).json(), { workspaces: [] });
      await user.update({ status: "blocked" });
      assert.equal((await list()).status, 403);
    });
  } finally {
    await Promise.allSettled([adminAuth.deleteUser(uid), ...cleanup.map(ref => ref.delete())]);
    await adminDb.terminate();
  }
});
