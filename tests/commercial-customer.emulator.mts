import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, beforeEach } from "node:test";
import { Timestamp } from "firebase-admin/firestore";

Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", GCLOUD_PROJECT: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { ensureCommercialAsaasCustomer } = await import("../lib/server/asaas-commercial-customer.ts");
const tenantId = "qa_payer_" + randomUUID(), transport = globalThis.fetch;
type Customer = { id: string; externalReference?: string; email: string; cpfCnpj?: string; deleted?: boolean };
const customers = new Map<string, Customer>();
let emailRows: Customer[] | null = null, referenceRows: Customer[] | null = null, mode = "confirmed", visible = true;
let creates = 0, lookups = 0, pauseCreate: (() => Promise<void>) | null = null;
const base = () => {
  const leadId = randomUUID();
  return { tenantId, leadId, generation: Timestamp.fromMillis(Date.now()), name: "Pagador fictício", email: `cliente+${leadId}@qa.invalid`,
    cpfCnpj: "52998224725", apiUrl: "https://payer-fixture.invalid/v3", apiKey: "synthetic-payer-key" };
};
const signal = () => AbortSignal.timeout(10_000);
const code = (expected: string) => (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === expected);
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === "127.0.0.1") return transport(input, init);
  assert.equal(url.hostname, "payer-fixture.invalid", "Only a simulated provider is allowed");
  if (init?.method === "POST") {
    creates += 1;
    await pauseCreate?.();
    if (mode === "rejected") return Response.json({ errors: [{ code: "invalid_customer" }] }, { status: 422 });
    if (mode === "access-denied") return Response.json({ errors: [{ code: "not_authorized" }] }, { status: 403 });
    const body = JSON.parse(String(init.body));
    const customer = { id: "cus_" + randomUUID().replaceAll("-", ""), externalReference: body.externalReference, email: body.email, cpfCnpj: body.cpfCnpj };
    customers.set(customer.id, customer);
    if (mode.startsWith("lost")) throw new Error("Synthetic registration acknowledgement lost");
    return Response.json(customer);
  }
  lookups += 1;
  if (url.pathname.startsWith("/v3/customers/")) {
    const found = customers.get(url.pathname.split("/").at(-1)!);
    return found ? Response.json(found) : Response.json({}, { status: 404 });
  }
  const rows = url.searchParams.has("externalReference")
    ? referenceRows ?? (visible ? [...customers.values()].filter(row => row.externalReference === url.searchParams.get("externalReference")) : [])
    : emailRows ?? [...customers.values()].filter(row => row.cpfCnpj === url.searchParams.get("cpfCnpj"));
  return Response.json({ data: rows, hasMore: false, totalCount: rows.length });
};
beforeEach(async () => {
  customers.clear(); emailRows = null; referenceRows = null; mode = "confirmed"; visible = true; creates = 0; lookups = 0; pauseCreate = null;
  const records = await adminDb.collection("commercial_payer_bindings").where("tenantId", "in", [tenantId, tenantId + "_other"]).get();
  await Promise.all(records.docs.map(row => row.ref.delete()));
});
after(async () => {
  globalThis.fetch = transport;
  const rows = await adminDb.collection("commercial_payer_bindings").where("tenantId", "in", [tenantId, tenantId + "_other"]).get();
  for (const row of rows.docs) await row.ref.delete();
  await adminDb.terminate();
});

test("a payer is created with its CRM reference and subsequent charges verify the saved provider customer", async () => {
  const input = base(), id = await ensureCommercialAsaasCustomer(input, signal());
  assert.equal(creates, 1); assert.match(customers.get(id!)!.externalReference!, /^cyprian:payer:v1:/);
  assert.equal(await ensureCommercialAsaasCustomer({ ...input, cpfCnpj: undefined }, signal()), id);
  assert.equal(creates, 1);
});
test("a lost registration response recovers the same customer without another creation", async () => {
  const input = base(); mode = "lost-visible";
  const id = await ensureCommercialAsaasCustomer(input, signal());
  assert.ok(id); assert.equal(creates, 1);
  assert.equal(await ensureCommercialAsaasCustomer(input, signal()), id); assert.equal(creates, 1);
});
test("an uncertain registration is only looked up until it becomes visible, never POSTed again", async () => {
  const input = base(); mode = "lost-hidden"; visible = false;
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_confirmation_pending"));
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_confirmation_pending"));
  assert.equal(creates, 1);
  visible = true;
  const id = await ensureCommercialAsaasCustomer(input, signal()); assert.equal(id, [...customers.keys()][0]); assert.equal(creates, 1);
});
test("concurrent charges for the same payer cannot both start registration", async () => {
  const input = base(); let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  pauseCreate = async () => { entered(); await gate; };
  const first = ensureCommercialAsaasCustomer(input, signal()); await started;
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_confirmation_pending"));
  await assert.rejects(ensureCommercialAsaasCustomer({ ...input, leadId: randomUUID() }, signal()), code("charge_customer_confirmation_pending"));
  assert.equal(creates, 1); release(); assert.ok(await first);
});
test("a single email match without a document is not proof of payer identity", async () => {
  emailRows = [{ id: "cus_legacy", email: "cliente@qa.invalid" }];
  await assert.rejects(ensureCommercialAsaasCustomer({ ...base(), cpfCnpj: undefined }, signal()), code("charge_customer_document_required"));
  assert.equal(creates, 0);
});
test("a unique legacy email and matching CPF can be bound without modifying that customer", async () => {
  const input = base(), legacy = { id: "cus_legacy", email: input.email, cpfCnpj: input.cpfCnpj };
  emailRows = [legacy]; customers.set(legacy.id, legacy);
  assert.equal(await ensureCommercialAsaasCustomer(input, signal()), legacy.id);
  assert.equal(await ensureCommercialAsaasCustomer({ ...input, cpfCnpj: undefined }, signal()), legacy.id);
  assert.equal(creates, 0);
});
test("duplicate document matches and a foreign application reference require review instead of picking the first", async () => {
  const input = base(), legacy = { id: "cus_legacy", email: input.email, cpfCnpj: input.cpfCnpj };
  emailRows = [legacy, { ...legacy, id: "cus_other" }];
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_ambiguous"));
  emailRows = [{ ...legacy, externalReference: "another_company_customer" }];
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_identity_conflict"));
  assert.equal(creates, 0);
});
test("a different CPF sharing the same billing email is not silently selected", async () => {
  const input = base(); customers.set("cus_someone_else", { id: "cus_someone_else", email: input.email, cpfCnpj: "11144477735" });
  const id = await ensureCommercialAsaasCustomer(input, signal());
  assert.notEqual(id, "cus_someone_else"); assert.equal(customers.get(id!)?.cpfCnpj, input.cpfCnpj);
});
test("a removed, reassigned or changed customer invalidates a stored binding", async () => {
  for (const [index, change] of (["deleted", "reference", "email", "document", "id"] as const).entries()) {
    customers.clear();
    const input = { ...base(), cpfCnpj: ["52998224725", "11144477735", "04252011000110", "12ABC34501DE35", "11222333000181"][index] }, id = (await ensureCommercialAsaasCustomer(input, signal()))!;
    const customer = customers.get(id)!;
    if (change === "deleted") customer.deleted = true;
    if (change === "reference") customer.externalReference = "foreign_reference";
    if (change === "email") customer.email = "outra-pessoa@qa.invalid";
    if (change === "document") customer.cpfCnpj = "11144477735";
    if (change === "id") customer.id = "cus_replaced";
    await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_identity_conflict"));
  }
});
test("an incorrect reference returned by the provider cannot establish identity", async () => {
  const input = base(); referenceRows = [{ id: "cus_wrong", externalReference: "unrelated", email: input.email, cpfCnpj: input.cpfCnpj }];
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_identity_conflict")); assert.equal(creates, 0);
});
test("a rejected creation can be retried, while a revoked preparation never starts it", async () => {
  const input = base(); mode = "rejected";
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_rejected"));
  mode = "confirmed"; assert.ok(await ensureCommercialAsaasCustomer(input, signal())); assert.equal(creates, 2);
  const other = { ...base(), cpfCnpj: "11144477735" };
  await assert.rejects(ensureCommercialAsaasCustomer({ ...other, beforeCreate: async () => { throw new Error("Authorization revoked"); } }, signal()), /Authorization revoked/);
  const before = creates; assert.ok(await ensureCommercialAsaasCustomer(other, signal())); assert.equal(creates, before + 1);
});
test("invalid documents fail before contacting the provider, and valid alphanumeric CNPJ is preserved", async () => {
  const input = base();
  await assert.rejects(ensureCommercialAsaasCustomer({ ...input, cpfCnpj: "52998224725X" }, signal()), code("charge_customer_document_invalid"));
  assert.equal(lookups, 0); assert.equal(creates, 0);
  const id = await ensureCommercialAsaasCustomer({ ...input, cpfCnpj: "12.ABC.345/01DE-35" }, signal());
  assert.equal(customers.get(id!)?.cpfCnpj, "12ABC34501DE35");
});

test("another company or another provider credential cannot inherit the saved customer ID", async () => {
  const input = base(); await ensureCommercialAsaasCustomer(input, signal());
  await assert.rejects(ensureCommercialAsaasCustomer({ ...input, tenantId: tenantId + "_other" }, signal()), code("charge_customer_identity_conflict"));
  customers.clear();
  await assert.rejects(ensureCommercialAsaasCustomer({ ...input, apiKey: "another-synthetic-account", cpfCnpj: undefined }, signal()), code("charge_customer_document_required"));
  assert.equal(creates, 1);
});

test("an incomplete or malformed customer lookup cannot authorize a fresh registration", async () => {
  referenceRows = [{ email: "cliente@qa.invalid" } as Customer];
  await assert.rejects(ensureCommercialAsaasCustomer(base(), signal()), code("charge_customer_lookup_unavailable"));
  assert.equal(creates, 0);
});

test("another opportunity of the same payer reuses the customer and saves its own verified alias", async () => {
  const input = base(), first = await ensureCommercialAsaasCustomer(input, signal());
  const second = { ...input, leadId: randomUUID() };
  assert.equal(await ensureCommercialAsaasCustomer(second, signal()), first);
  assert.equal(await ensureCommercialAsaasCustomer({ ...second, cpfCnpj: undefined }, signal()), first);
  assert.equal(creates, 1);
});

test("a changed provider document is detected even when a later emission omits the CPF", async () => {
  const input = base(), id = await ensureCommercialAsaasCustomer(input, signal());
  customers.get(id)!.cpfCnpj = "11144477735";
  await assert.rejects(ensureCommercialAsaasCustomer({ ...input, cpfCnpj: undefined }, signal()), code("charge_customer_identity_conflict"));
  assert.equal(creates, 1);
});

test("a definitive provider permission denial does not strand registration as an uncertain creation", async () => {
  const input = base(); mode = "access-denied";
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_access_denied"));
  mode = "confirmed";
  assert.ok(await ensureCommercialAsaasCustomer(input, signal())); assert.equal(creates, 2);
});

test("a recreated CRM record requires payer identification instead of inheriting the old alias", async () => {
  const input = base(), id = await ensureCommercialAsaasCustomer(input, signal());
  const recreated = { ...input, generation: Timestamp.fromMillis(input.generation.toMillis() + 1) };
  await assert.rejects(ensureCommercialAsaasCustomer({ ...recreated, cpfCnpj: undefined }, signal()), code("charge_customer_document_required"));
  assert.equal(await ensureCommercialAsaasCustomer(recreated, signal()), id);
  assert.equal(creates, 1);
});

test("a stored alias with another CRM generation cannot authorize payer reuse", async () => {
  const input = base(); await ensureCommercialAsaasCustomer(input, signal());
  const aliases = await adminDb.collection("commercial_payer_bindings").where("tenantId", "==", tenantId).where("kind", "==", "lead").get();
  assert.equal(aliases.size, 1);
  await aliases.docs[0].ref.update({ leadGeneration: Timestamp.fromMillis(1) });
  await assert.rejects(ensureCommercialAsaasCustomer(input, signal()), code("charge_customer_identity_conflict"));
  assert.equal(creates, 1);
});
