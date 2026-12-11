import assert from "node:assert/strict";
import test from "node:test";
import {
  onboardingRecoveryKey, onboardingRecoveryStatus, readOnboardingRecovery, writeOnboardingRecovery,
} from "../lib/client-onboarding-recovery.ts";
import { normalizeProductOnboarding } from "../lib/product-onboarding-state.ts";

const original = normalizeProductOnboarding({ company: { name: "Exemplo", segment: "Consultoria" }, currentStep: 1 });
const current = { ...original, company: { ...original.company, segment: " Projetos comerciais " } };
const recovery = { state: current, baseRevision: "rev-before", attemptedStep: 2 };

test("a lost save response is recovered only when the saved answers and target step match", () => {
  const persisted = normalizeProductOnboarding({ ...current, currentStep: 2 });
  assert.equal(onboardingRecoveryStatus(recovery, { revision: "rev-after", state: persisted }), "saved");
  assert.equal(onboardingRecoveryStatus(recovery, { revision: "rev-before", state: original }), "unsaved");
  assert.equal(onboardingRecoveryStatus(recovery, { revision: "rev-other", state: original }), "conflict");
  assert.equal(onboardingRecoveryStatus(recovery, { revision: "rev-after", state: { ...persisted, currentStep: 1 } }), "conflict");
  assert.equal(onboardingRecoveryStatus({ ...recovery, baseRevision: null }, { revision: null, state: persisted }), "unsaved");
});

test("the same tab restores local answers for the same actor and workspace and clears an acknowledged draft", () => {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
  const key = onboardingRecoveryKey("company-a", "owner-a")!;
  assert.equal(onboardingRecoveryKey("company-a"), null);
  assert.equal(writeOnboardingRecovery(key, recovery, storage), true);
  const restored = readOnboardingRecovery(key, storage)!;
  assert.equal(restored.state.company.segment, "Projetos comerciais");
  assert.equal(restored.state.currentStep, 1);
  assert.equal(restored.attemptedStep, 2);
  assert.equal(readOnboardingRecovery(onboardingRecoveryKey("company-b", "owner-a")!, storage), null);
  assert.equal(readOnboardingRecovery(onboardingRecoveryKey("company-a", "owner-b")!, storage), null);
  assert.equal(writeOnboardingRecovery(key, null, storage), true);
  assert.equal(readOnboardingRecovery(key, storage), null);
});

test("corrupt and unavailable tab storage do not block normal setup", () => {
  const unavailable = () => { throw new Error("session storage unavailable"); };
  const storage = { getItem: unavailable, setItem: unavailable, removeItem: unavailable };
  assert.equal(writeOnboardingRecovery("key", recovery, storage), false);
  assert.equal(readOnboardingRecovery("key", storage), null);
  for (const raw of ["{", "null", '{"state":[],"baseRevision":null,"attemptedStep":2}', '{"state":{},"baseRevision":null,"attemptedStep":7}']) {
    assert.equal(readOnboardingRecovery("key", { ...storage, getItem: () => raw }), null);
  }
});
