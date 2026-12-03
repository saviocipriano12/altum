import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { POST } from '../app/api/tenant/[tenantId]/settings/route';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099');
const projectId = 'demo-altum-qa-lab', tenant = 'l3_A', evidence = process.env.L01_EVIDENCE!;
const httpBase = process.env.L03_HTTP_BASE;
if (httpBase) assert.equal(httpBase, 'http://127.0.0.1:48233');
const evidenceName = httpBase ? 'l03-next-http' : 'l03-settings';
const admin = getFirestore(initializeApp({ projectId }, 'l03-fixtures')), auth = getAuth();
let environment: RulesTestEnvironment;
type Fixture = { role: string; capabilities?: unknown; allowed: boolean; blocked?: boolean; foreign?: boolean; noMembership?: boolean };
const cases: Record<string, Fixture> = {
  'owner-empty': { role: 'client_owner', capabilities: [], allowed: false },
  'admin-empty': { role: 'client_admin', capabilities: [], allowed: false },
  'owner-other': { role: 'client_owner', capabilities: ['manage_commercial'], allowed: false },
  'owner-null': { role: 'client_owner', capabilities: null, allowed: false },
  'owner-invalid': { role: 'client_owner', capabilities: 42, allowed: false },
  'owner-default': { role: 'client_owner', allowed: true },
  'admin-default': { role: 'client_admin', allowed: true },
  'owner-grant': { role: 'client_owner', capabilities: ['manage_settings'], allowed: true },
  'owner-normalized': { role: 'client_owner', capabilities: [' MANAGE_SETTINGS '], allowed: true },
  'owner-string': { role: 'client_owner', capabilities: 'view_metrics, MANAGE_SETTINGS ', allowed: true },
  'owner-comma-list': { role: 'client_owner', capabilities: ['view_metrics,manage_settings'], allowed: false },
  'agent-default': { role: 'client_agent', allowed: false },
  'viewer-default': { role: 'client_viewer', allowed: false },
  'viewer-grant': { role: 'client_viewer', capabilities: ['manage_settings'], allowed: true },
  'owner-blocked': { role: 'client_owner', blocked: true, allowed: false },
  'owner-foreign': { role: 'client_owner', foreign: true, allowed: false },
  'agency-default': { role: 'agency_admin', noMembership: true, allowed: true },
  'agency-empty': { role: 'agency_admin', capabilities: [], allowed: false },
  'agency-member': { role: 'agency_agent', allowed: true },
  'agency-without-membership': { role: 'agency_agent', noMembership: true, allowed: false },
  'agency-blocked': { role: 'agency_admin', blocked: true, allowed: false },
};
const uid = (key: string) => 'l3_' + key;
const tokens: Record<string, string> = {};
const state = async () => {
  const out: Record<string, unknown> = {};
  for (const collection of ['tenant_settings', 'tenants', 'jobs', 'messages', 'orcamentos']) {
    const s = await admin.collection(collection).get();
    out[collection] = s.docs.sort((a,b) => a.id.localeCompare(b.id)).map(d => ({ id: d.id, data: d.data() }));
  }
  return JSON.parse(JSON.stringify(out));
};
before(async () => {
  const deadline = Date.now() + 45000;
  let ready = false;
  while (Date.now() < deadline) {
    try { ready = (await fetch('http://127.0.0.1:9099/emulator/v1/projects/' + projectId + '/config')).status === 200; if (ready) break; } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  assert(ready, 'Auth Emulator not ready');
  if (httpBase) {
    const deadline = Date.now() + 90000;
    let protectedRouteReady = false, lastError = '';
    while (Date.now() < deadline) {
      try {
        const response = await fetch(httpBase + '/api/tenant/' + tenant + '/settings', { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
        assert.equal(response.status, 401, 'Protected route must reject unauthenticated requests');
        protectedRouteReady = true; break;
      } catch (error) {
        lastError = String(error);
        if ((error as { cause?: { code?: string } }).cause?.code !== 'ECONNREFUSED') throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert(protectedRouteReady, 'Real Next did not become ready: ' + lastError);
  }
  environment = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port: 8080, rules: await fs.readFile(process.env.L01_RULES_FILE!, 'utf8') } });
  for (const [key, fixture] of Object.entries(cases)) {
    const userId = uid(key), email = key + '@l03.invalid', password = 'Fictitious-L03-only';
    try { await auth.createUser({ uid: userId, email, password }); } catch (error) { assert.equal((error as { code?: string }).code, 'auth/uid-already-exists'); }
    const login = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    assert.equal(login.status, 200); tokens[key] = (await login.json()).idToken;
    await admin.collection('users').doc(userId).set({ role: fixture.role, status: 'active', name: 'Fictitious ' + key });
    if (!fixture.noMembership) {
      const tenantId = fixture.foreign ? 'l3_B' : tenant;
      await admin.collection('tenant_users').doc(tenantId + '_' + userId).set({ tenantId, userId, role: fixture.role, status: fixture.blocked ? 'blocked' : 'active', ...(Object.hasOwn(fixture, 'capabilities') ? { capabilities: fixture.capabilities } : {}) });
    }
  }
  for (const id of [tenant, 'l3_B']) await admin.collection('tenants').doc(id).set({ name: 'Fictitious tenant', status: 'active', billingStatus: 'active' });
});
after(async () => { await environment?.cleanup(); await admin.terminate(); });
for (const [key, fixture] of Object.entries(cases)) {
  for (const operation of ['settings-create', 'settings-update', 'tenant-update', 'api-update'] as const) {
    test(key + ' ' + operation, async () => {
      await admin.collection('tenant_settings').doc(tenant).set({ tenantId: tenant, name: 'Before' });
      if (operation === 'settings-create') await admin.collection('tenant_settings').doc(tenant).delete();
      const before = await state(); let allowed = true, error: string | null = null, response: unknown = null;
      try {
        const client = environment.authenticatedContext(uid(key)).firestore();
        if (operation === 'settings-create') await setDoc(doc(client, 'tenant_settings', tenant), { tenantId: tenant, name: 'After' });
        if (operation === 'settings-update') await updateDoc(doc(client, 'tenant_settings', tenant), { name: 'After' });
        if (operation === 'tenant-update') await updateDoc(doc(client, 'tenants', tenant), { name: 'After' });
        if (operation === 'api-update') {
          const request = new Request((httpBase || 'http://127.0.0.1') + '/api/tenant/' + tenant + '/settings', { method: 'POST', headers: { authorization: 'Bearer ' + tokens[key], 'content-type': 'application/json' }, body: JSON.stringify({ name: 'After' }) });
          const r = httpBase ? await fetch(request, { signal: AbortSignal.timeout(30000) }) : await POST(request, { params: Promise.resolve({ tenantId: tenant }) });
          response = { status: r.status, body: await r.json() }; allowed = r.status === 200;
          assert.equal(r.status, fixture.allowed ? 200 : 403);
        }
      } catch (caught) { allowed = false; error = String((caught as { code?: string }).code || caught); }
      const after = await state();
      const row = { key, operation, transport: httpBase ? 'real-next-http' : 'sdk-or-original-handler', expectedAllowed: fixture.allowed, allowed, error, response, before, after, pass: allowed === fixture.allowed && (fixture.allowed || JSON.stringify(before) === JSON.stringify(after)) };
      await fs.appendFile(evidence + '/lab/' + evidenceName + '.jsonl', JSON.stringify(row) + '\n');
      if (operation === 'api-update') assert.equal((response as { status?: number } | null)?.status, fixture.allowed ? 200 : 403, 'API must refuse for authorization, not crash');
      assert.equal(allowed, fixture.allowed, JSON.stringify({ key, operation, error, response }));
      if (!fixture.allowed && operation !== 'api-update') assert.equal(error, 'permission-denied');
      if (!fixture.allowed) assert.deepEqual(after, before, 'Denied operation left persistence');
      else {
        const target = operation === 'tenant-update' ? 'tenants' : 'tenant_settings';
        assert.equal((await admin.collection(target).doc(tenant).get()).get('name'), 'After');
      }
    });
  }
}
test('live revocation affects SDK and API without renewing token', async () => {
  const key = 'owner-grant', ref = admin.collection('tenant_users').doc(tenant + '_' + uid(key));
  await ref.update({ capabilities: [] });
  await admin.collection('tenant_settings').doc(tenant).set({ tenantId: tenant, name: 'Preserved' });
  const before = await state();
  await assert.rejects(updateDoc(doc(environment.authenticatedContext(uid(key)).firestore(), 'tenant_settings', tenant), { name: 'Forbidden' }), (e: unknown) => (e as { code?: string }).code === 'permission-denied');
  const r = await POST(new Request('http://127.0.0.1/api/tenant/' + tenant + '/settings', { method: 'POST', headers: { authorization: 'Bearer ' + tokens[key], 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Forbidden' }) }), { params: Promise.resolve({ tenantId: tenant }) });
  assert.equal(r.status, 403); assert.deepEqual(await state(), before);
  await fs.appendFile(evidence + '/lab/l03-live.jsonl', JSON.stringify({ before, after: await state(), apiStatus: r.status, pass: true }) + '\n');
});
test('reads remain available after explicit write revocation', async () => {
  assert((await getDoc(doc(environment.authenticatedContext(uid('owner-empty')).firestore(), 'tenant_settings', tenant))).exists());
});
test('agency deletion requires current settings authority', async () => {
  await assert.rejects(deleteDoc(doc(environment.authenticatedContext(uid('agency-empty')).firestore(), 'tenant_settings', tenant)), (e: unknown) => (e as { code?: string }).code === 'permission-denied');
  await deleteDoc(doc(environment.authenticatedContext(uid('agency-default')).firestore(), 'tenant_settings', tenant));
  assert.equal((await admin.collection('tenant_settings').doc(tenant).get()).exists, false);
});
for (const key of ['owner-empty', 'owner-default']) test('REST settings authority ' + key, async () => {
  await admin.collection('tenant_settings').doc(tenant).set({ tenantId: tenant, name: 'REST before' });
  const before = await state();
  const response = await fetch('http://127.0.0.1:8080/v1/projects/' + projectId + '/databases/(default)/documents/tenant_settings/' + tenant + '?updateMask.fieldPaths=name', { method: 'PATCH', headers: { authorization: 'Bearer ' + tokens[key], 'content-type': 'application/json' }, body: JSON.stringify({ fields: { name: { stringValue: 'REST after' } } }) });
  const status = response.status, body = await response.json(), after = await state();
  await fs.appendFile(evidence + '/lab/l03-rest.jsonl', JSON.stringify({ key, status, body, before, after }) + '\n');
  assert.equal(status, cases[key].allowed ? 200 : 403);
  if (!cases[key].allowed) assert.deepEqual(after, before);
  else assert.equal((await admin.collection('tenant_settings').doc(tenant).get()).get('name'), 'REST after');
});
