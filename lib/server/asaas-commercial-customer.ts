import "server-only";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isValidBrazilianDocument, normalizeBrazilianDocument } from "@/lib/brazilian-document";

export class CommercialCustomerError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
type Customer = { id?: unknown; externalReference?: unknown; cpfCnpj?: unknown; email?: unknown; deleted?: unknown };
type Input = { tenantId: string; leadId: string; generation: FirebaseFirestore.Timestamp; name: string; email: string; cpfCnpj?: string; phone?: string;
  apiUrl: string; apiKey: string; beforeCreate?: () => Promise<void> };
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const email = (value: unknown) => text(value).toLowerCase();
const fail = (code: string, message: string, status = 409): never => { throw new CommercialCustomerError(status, code, message); };
const pending = (): never => fail("charge_customer_confirmation_pending", "O cadastro do pagador ainda está em verificação. Confira esta mesma emissão antes de tentar outro cadastro.", 502);
const identityConflict = (): never => fail("charge_customer_identity_conflict", "Os dados do pagador no Asaas divergem desta cobrança. Confira o CPF/CNPJ e o e-mail antes de emitir.");

/** A server-only registration binding. An email match alone is never payer identity. */
export async function ensureCommercialAsaasCustomer(input: Input, signal: AbortSignal): Promise<string> {
  const document = normalizeBrazilianDocument(input.cpfCnpj);
  if (document && !isValidBrazilianDocument(document)) fail("charge_customer_document_invalid", "Informe um CPF ou CNPJ válido para o pagador.", 422);
  const generation = [input.generation.seconds, input.generation.nanoseconds];
  const companyPrefix = "cyprian:payer:v1:" + createHash("sha256").update(input.tenantId).digest("hex").slice(0, 24) + ":";
  const externalReference = companyPrefix + createHash("sha256").update(JSON.stringify([input.leadId, generation])).digest("hex");
  // Until the receiving-account connection supplies a durable account identity,
  // keep registrations made with different server credentials strictly separate.
  const providerScope = createHmac("sha256", input.apiKey).update(input.apiUrl).digest("hex");
  const bindings = adminDb.collection("commercial_payer_bindings");
  const aliasRef = bindings.doc(createHash("sha256").update(JSON.stringify([providerScope, externalReference])).digest("hex"));
  // Registration belongs to the payer, even if two opportunities are being
  // charged at once. The per-lead alias only remembers the verified association.
  const ref = document ? bindings.doc(createHmac("sha256", providerScope).update(JSON.stringify([input.tenantId, document])).digest("hex")) : aliasRef;
  const ownsReference = (value: string) => value.startsWith(companyPrefix) && /^[a-f0-9]{64}$/.test(value.slice(companyPrefix.length));
  const alias = await aliasRef.get();
  if (alias.exists && (alias.get("leadId") !== input.leadId || alias.get("externalReference") !== externalReference ||
    typeof alias.get("leadGeneration")?.isEqual !== "function" || !alias.get("leadGeneration").isEqual(input.generation))) identityConflict();
  const binding = ref.id === aliasRef.id ? alias : await ref.get();
  for (const snapshot of [alias, binding]) {
    if (snapshot.exists && (snapshot.get("tenantId") !== input.tenantId || snapshot.get("providerScope") !== providerScope || !ownsReference(text(snapshot.get("externalReference"))))) identityConflict();
  }
  const registrationReference = text(binding.get("externalReference")) || externalReference;
  const headers = { "Content-Type": "application/json", access_token: input.apiKey };
  const idOf = (customer: Customer) => /^[A-Za-z0-9_-]{1,180}$/.test(text(customer?.id)) ? text(customer?.id) : "";
  function verify(customer: Customer, legacy = false, expectedReference = registrationReference) {
    if (!idOf(customer) || customer.deleted === true ||
      (text(customer.externalReference) !== expectedReference && !(legacy && !text(customer.externalReference))) ||
      (text(customer.externalReference) && !ownsReference(text(customer.externalReference))) ||
      email(customer.email) !== email(input.email) || (document && normalizeBrazilianDocument(customer.cpfCnpj) !== document)) identityConflict();
    return idOf(customer);
  }
  async function list(filters: Record<string, string>, requestSignal = signal) {
    const response = await fetch(`${input.apiUrl}/customers?${new URLSearchParams({ ...filters, limit: "2" })}`, { headers, signal: requestSignal, cache: "no-store" });
    if (!response.ok) fail("charge_customer_lookup_unavailable", "Não foi possível conferir o cadastro do pagador. Tente conferir esta emissão novamente.", 502);
    const result = await response.json() as { data?: Customer[]; hasMore?: boolean; totalCount?: number };
    if (!result || !Array.isArray(result.data) || result.data.some(row => !row || typeof row !== "object" || !idOf(row)) ||
      result.totalCount != null && Number(result.totalCount) !== result.data.length && Number(result.totalCount) <= 1) {
      fail("charge_customer_lookup_unavailable", "Não foi possível conferir o cadastro do pagador. Confira esta emissão novamente.", 502);
    }
    if (result.hasMore === true || Number(result.totalCount) > 1 || result.data!.length > 1) {
      fail("charge_customer_ambiguous", "Há mais de um cadastro para este pagador no Asaas. Revise os cadastros antes de emitir; nenhum foi escolhido automaticamente.");
    }
    return result.data!;
  }
  async function link(customer: Customer, legacy = false, expectedReference = registrationReference) {
    const id = verify(customer, legacy, expectedReference);
    const providerDocument = normalizeBrazilianDocument(customer.cpfCnpj);
    const documentFingerprint = providerDocument && isValidBrazilianDocument(providerDocument)
      ? createHmac("sha256", providerScope).update(providerDocument).digest("hex") : null;
    await adminDb.runTransaction(async tx => {
      const refs = ref.id === aliasRef.id ? [ref] : [ref, aliasRef];
      const current = await tx.getAll(...refs);
      for (const row of current) if (row.exists && (row.get("tenantId") !== input.tenantId || !ownsReference(text(row.get("externalReference"))) ||
        row.get("providerScope") !== providerScope || row.get("customerId") && row.get("customerId") !== id ||
        row.get("documentFingerprint") && row.get("documentFingerprint") !== documentFingerprint)) identityConflict();
      const data = { tenantId: input.tenantId, leadId: input.leadId, leadGeneration: input.generation, providerScope,
        customerId: id, documentFingerprint, registeredReference: text(customer.externalReference), legacyDocumentMatch: legacy, state: "linked", updatedAt: FieldValue.serverTimestamp() };
      tx.set(ref, { ...data, kind: ref.id === aliasRef.id ? "lead" : "payer", externalReference: registrationReference }, { merge: true });
      if (ref.id !== aliasRef.id) tx.set(aliasRef, { ...data, kind: "lead", externalReference }, { merge: true });
    });
    return id;
  }
  const linked = alias.get("state") === "linked" ? alias : binding;
  if (linked.get("state") === "linked") {
    const customerId = text(linked.get("customerId"));
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(customerId)) identityConflict();
    const response = await fetch(`${input.apiUrl}/customers/${encodeURIComponent(customerId)}`, { headers, signal, cache: "no-store" });
    if ([404, 410].includes(response.status)) identityConflict();
    if (!response.ok) fail("charge_customer_lookup_unavailable", "Não foi possível conferir o cadastro do pagador. Confira esta emissão novamente.", 502);
    const customer = await response.json() as Customer;
    if (idOf(customer) !== customerId) identityConflict();
    const expected = text(linked.get("registeredReference")) || text(linked.get("externalReference"));
    verify(customer, linked.get("legacyDocumentMatch") === true, expected);
    return link(customer, linked.get("legacyDocumentMatch") === true, expected);
  }
  const registered = await list({ externalReference: registrationReference });
  if (registered.length) return link(registered[0]);
  if (["creating", "uncertain"].includes(binding.get("state"))) pending();
  if (!document) fail("charge_customer_document_required", "Informe o CPF/CNPJ do pagador para cadastrar esta cobrança no Asaas.", 422);
  const candidates = await list({ cpfCnpj: document });
  const candidate = candidates[0];
  if (candidate) {
    if (email(candidate.email) !== email(input.email) || normalizeBrazilianDocument(candidate.cpfCnpj) !== document) identityConflict();
    if (text(candidate.externalReference) && !ownsReference(text(candidate.externalReference))) identityConflict();
    return link(candidate, !text(candidate.externalReference), text(candidate.externalReference) || registrationReference);
  }
  const owner = randomUUID();
  await adminDb.runTransaction(async tx => {
    const current = await tx.get(ref);
    if (["linked", "creating", "uncertain"].includes(current.get("state"))) pending();
    if (current.get("state") === "preparing" && Number(current.get("leaseUntil")) > Date.now()) {
      fail("charge_customer_in_progress", "O cadastro deste pagador já está sendo preparado. Confira a mesma emissão em instantes.");
    }
    tx.set(ref, { tenantId: input.tenantId, leadId: input.leadId, leadGeneration: input.generation, providerScope, externalReference: registrationReference,
      state: "preparing", owner, leaseUntil: Date.now() + 30_000, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
  try {
    await input.beforeCreate?.();
    signal.throwIfAborted();
  } catch (error) {
    await adminDb.runTransaction(async tx => {
      const current = await tx.get(ref);
      if (current.get("owner") === owner && current.get("state") === "preparing") tx.update(ref, { state: "rejected", updatedAt: FieldValue.serverTimestamp() });
    });
    throw error;
  }
  await adminDb.runTransaction(async tx => {
    const current = await tx.get(ref);
    if (current.get("owner") !== owner || current.get("state") !== "preparing") pending();
    tx.update(ref, { state: "creating", updatedAt: FieldValue.serverTimestamp() });
  });
  try {
    const response = await fetch(`${input.apiUrl}/customers`, { method: "POST", headers, signal,
      body: JSON.stringify({ name: input.name, email: input.email, cpfCnpj: document, mobilePhone: input.phone, externalReference: registrationReference }) });
    const customer = await response.json() as Customer & { errors?: unknown[] };
    if ([400, 401, 403, 422].includes(response.status) && Array.isArray(customer.errors) && customer.errors.length && !customer.id) {
      await adminDb.runTransaction(async tx => {
        const current = await tx.get(ref);
        if (current.get("owner") === owner && current.get("state") === "creating") tx.update(ref, { state: "rejected", updatedAt: FieldValue.serverTimestamp() });
      });
      if ([401, 403].includes(response.status)) fail("charge_customer_access_denied", "O Asaas não autorizou o cadastro do pagador. Confira as permissões da conexão de recebimentos antes de tentar novamente.", 503);
      fail("charge_customer_rejected", "O Asaas recusou os dados do pagador. Confira CPF/CNPJ, nome e e-mail antes de tentar novamente.", 422);
    }
    if (!response.ok) pending();
    return await link(customer);
  } catch (error) {
    if (error instanceof CommercialCustomerError && ["charge_customer_rejected", "charge_customer_access_denied"].includes(error.code)) throw error;
    // Registration may have succeeded even though its response was lost. Never
    // issue a second POST on that uncertainty; only the same reference can recover it.
    await adminDb.runTransaction(async tx => {
      const current = await tx.get(ref);
      if (current.get("owner") === owner && current.get("state") === "creating") tx.update(ref, { state: "uncertain", updatedAt: FieldValue.serverTimestamp() });
    });
    const recovered = await list({ externalReference: registrationReference }, AbortSignal.timeout(4_000)).catch(() => []);
    if (recovered.length) return link(recovered[0]);
    return pending();
  }
}
