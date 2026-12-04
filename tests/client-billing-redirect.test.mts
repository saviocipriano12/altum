import test from "node:test";
import assert from "node:assert/strict";
import { billingDashboardHref, getClientBillingRedirect } from "../lib/client-billing-redirect.ts";
test("expired subscription keeps tenant context for renewal", () => { const href = getClientBillingRedirect({code:"trial_expired",tenantId:"tenant-b"},402); assert.equal(href,"/cliente/assinatura?reason=trial_expired&tenantId=tenant-b"); });
test("billing block directs to subscription but member block never does", () => { assert.ok(getClientBillingRedirect({code:"tenant_billing_blocked"},403)); assert.equal(getClientBillingRedirect({code:"blocked_portal_user"},403),null); assert.equal(getClientBillingRedirect({code:"invalid_token"},401),null); });

test("billing recovery returns to the original dashboard route within the same tenant", () => {
  const result = getClientBillingRedirect({ code: "billing_grace_expired", tenantId: "tenant-a" }, 402,
    "/cliente/painel/inbox?queue=unassigned#message");
  const url = new URL(result!, "https://example.test");
  assert.equal(url.searchParams.get("next"), "/cliente/painel/inbox?queue=unassigned&tenantId=tenant-a#message");
  const afterLogin = new URL(getClientBillingRedirect({ code: "billing_grace_expired", tenantId: "tenant-a" }, 402,
    result + "&checkout=success")!, "https://example.test");
  assert.equal(afterLogin.searchParams.get("next"), url.searchParams.get("next"));
  assert.equal(afterLogin.searchParams.get("checkout"), "success");
  assert.equal(billingDashboardHref("/cliente/painel/../../home", "tenant-a"), "/cliente/painel?tenantId=tenant-a");
  assert.equal(billingDashboardHref("//external.example/cliente/painel"), "/cliente/painel");
});
