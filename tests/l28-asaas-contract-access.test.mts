import assert from "node:assert/strict";
import test from "node:test";
import { projectAsaasContractAccess } from "../lib/asaas-contract-access";

const now = Date.parse("2026-11-07T12:00:00Z");

test("a paid tenant projects active access to both contract fields", () => {
  assert.deepEqual(projectAsaasContractAccess({ status: "active", billingStatus: "active" }, now), {
    accessStatus: "active", platformAccessStatus: "active", billingStatus: "active",
  });
});

test("a blocked cancelled tenant retains cancellation and projects blocked access", () => {
  assert.deepEqual(projectAsaasContractAccess({ status: "blocked", billingStatus: "cancelled" }, now), {
    accessStatus: "blocked", platformAccessStatus: "blocked", billingStatus: "cancelled",
  });
});

test("scheduled cancellation keeps the existing access deadline", () => {
  const tenant = { status: "active", billingStatus: "cancel_scheduled", accessEndsAt: now + 1_000 };
  assert.equal(projectAsaasContractAccess(tenant, now).platformAccessStatus, "active");
  assert.equal(projectAsaasContractAccess(tenant, now + 1_000).platformAccessStatus, "blocked");
  assert.equal(projectAsaasContractAccess(tenant, now + 1_000).billingStatus, "cancel_scheduled");
});

test("a payment grace period and refund lifecycle stay distinct from access", () => {
  const grace = { status: "active", billingStatus: "past_due", billingBlockAt: now + 1_000 };
  assert.equal(projectAsaasContractAccess(grace, now).platformAccessStatus, "active");
  assert.equal(projectAsaasContractAccess(grace, now + 1_000).platformAccessStatus, "blocked");
  assert.deepEqual(projectAsaasContractAccess({ status: "active", billingStatus: "refund_pending" }, now), {
    accessStatus: "active", platformAccessStatus: "active", billingStatus: "refund_pending",
  });
});
