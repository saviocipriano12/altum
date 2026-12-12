import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { normalizeProposalCreation, proposalCreateFingerprintInput } from "../lib/proposal-create-attempt.ts";
import { clearSavedProposalDrafts, readProposalDraft, removeProposalDraft, retainProposalDraftsForUser, writeProposalDraft } from "../lib/proposal-create-draft.ts";

function storage() {
  const entries = new Map<string, string>();
  return {
    entries,
    get length() { return entries.size; },
    key(index: number) { return [...entries.keys()][index] ?? null; },
    getItem(key: string) { return entries.get(key) ?? null; },
    setItem(key: string, value: string) { entries.set(key, value); },
    removeItem(key: string) { entries.delete(key); },
  };
}

const scope = { userId: "seller-one", tenantId: "company-one", offerId: null };
const form = { leadId: "lead-one", titulo: "  Implantação  ", tipo: "Projeto unico", status: "Rascunho", valorTotal: "1299.90", validade: "2030-01-25", resumo: "Condições com acentos" };

test("partial proposal forms reopen only for the matching seller, company, lead and offer", () => {
  const store = storage();
  const other = { ...form, leadId: "lead-two", titulo: "Outra oportunidade" };
  writeProposalDraft(store, scope, form);
  writeProposalDraft(store, scope, other);
  assert.deepEqual(readProposalDraft(store, scope, form.leadId)?.form, form);
  assert.deepEqual(readProposalDraft(store, scope, other.leadId)?.form, other);
  assert.equal(readProposalDraft(store, scope, "lead-three"), null);
  assert.equal(readProposalDraft(store, { ...scope, userId: "seller-two" }), null);
  assert.equal(readProposalDraft(store, { ...scope, tenantId: "company-two" }), null);
  assert.equal(readProposalDraft(store, { ...scope, offerId: "offer-one" }), null);
  removeProposalDraft(store, scope, form.leadId);
  assert.deepEqual(readProposalDraft(store, scope)?.form, other);
});

test("the previous receipt protocol clears an exact submitted draft and preserves later or unrelated edits", async () => {
  const store = storage();
  const attemptId = "attempt-2026-a";
  const fingerprintInput = proposalCreateFingerprintInput(normalizeProposalCreation(form));
  assert.equal(fingerprintInput, JSON.stringify(["lead-one", "Implantação", "Projeto unico", "Rascunho", 1299.9, "2030-01-25", "Condições com acentos"]));
  const fingerprint = createHash("sha256").update(fingerprintInput).digest("hex");
  const differentOffer = { ...scope, offerId: "offer-one" };
  const otherSeller = { ...scope, userId: "seller-two" };
  writeProposalDraft(store, scope, form, attemptId);
  writeProposalDraft(store, differentOffer, { ...form, resumo: "Versão editada" }, attemptId);
  writeProposalDraft(store, scope, { ...form, leadId: "lead-two" }, attemptId);
  writeProposalDraft(store, otherSeller, form, attemptId);
  await clearSavedProposalDrafts(store, scope, { requestId: attemptId, leadId: form.leadId, fingerprint });
  assert.equal(readProposalDraft(store, scope, form.leadId), null);
  assert.equal(readProposalDraft(store, differentOffer, form.leadId)?.form.resumo, "Versão editada");
  assert.ok(readProposalDraft(store, scope, "lead-two"));
  assert.ok(readProposalDraft(store, otherSeller, form.leadId));
});

test("expired drafts, account switching and sign-out remove only proposal fields", () => {
  const store = storage();
  writeProposalDraft(store, scope, form);
  const firstKey = store.key(0)!;
  store.setItem(firstKey, JSON.stringify({ form, updatedAt: 1 }));
  assert.equal(readProposalDraft(store, scope, form.leadId), null);
  assert.equal(store.length, 0);
  writeProposalDraft(store, scope, form);
  const otherSeller = { ...scope, userId: "seller-two" };
  writeProposalDraft(store, otherSeller, form);
  store.setItem("opaque-attempt", "attempt-2026-a");
  retainProposalDraftsForUser(store, otherSeller.userId);
  assert.equal(readProposalDraft(store, scope), null);
  assert.deepEqual(readProposalDraft(store, otherSeller)?.form, form);
  retainProposalDraftsForUser(store);
  assert.deepEqual([...store.entries], [["opaque-attempt", "attempt-2026-a"]]);
});
