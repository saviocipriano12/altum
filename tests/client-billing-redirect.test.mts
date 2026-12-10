import test from "node:test";
import assert from "node:assert/strict";
import { billingDashboardHref, billingEntryHref, billingTaskHref, getClientBillingRedirect } from "../lib/client-billing-redirect.ts";
import { awaitingCheckoutConfirmation, canStartSubscriptionCheckout } from "../lib/client-subscription-checkout.ts";
import { workspaceAccessRecoveryHref, workspaceChooserHref, workspaceNotificationTarget, workspaceReturnHref } from "../lib/client-workspaces.ts";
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

test("the workspace picker returns to the original task within the current company", () => {
  const renewal = new URLSearchParams({
    tenantId: "tenant-a",
    reason: "billing_grace_expired",
    checkout: "success",
    next: "/cliente/painel/inbox?queue=unassigned#reply",
  });
  const chooser = new URL(workspaceChooserHref("tenant-a", `/cliente/assinatura?${renewal}`), "https://example.test");
  assert.equal(chooser.pathname, "/cliente/empresas");
  assert.equal(chooser.searchParams.get("atual"), "tenant-a");
  const back = new URL(chooser.searchParams.get("voltar")!, "https://example.test");
  assert.equal(back.searchParams.get("tenantId"), "tenant-a");
  assert.equal(back.searchParams.get("reason"), "billing_grace_expired");
  assert.equal(back.searchParams.get("checkout"), "success");
  assert.equal(back.searchParams.get("next"), "/cliente/painel/inbox?queue=unassigned&tenantId=tenant-a#reply");
  assert.equal(workspaceReturnHref("//other.example/cliente/painel", "tenant-a"), null);
  assert.equal(workspaceReturnHref("/cliente/assinatura?next=https://other.example/", "tenant-a"),
    "/cliente/assinatura?tenantId=tenant-a");
});

test("all billing entry points keep the same checkout result, task, and selected company", () => {
  const paths = ["/cliente/assinatura", "/cliente/painel/assinatura", "/cliente/painel/configuracoes/faturamento"];
  const task = "/cliente/painel/inbox?queue=team&tenantId=tenant-a#message";
  for (const path of paths) {
    for (const checkout of ["success", "cancelled", "expired"]) {
      const query = new URLSearchParams({ tenantId: "tenant-a", next: task, checkout });
      const source = `${path}?${query}#cobrancas-assinatura`;
      const entry = new URL(billingEntryHref(source, "tenant-a")!, "https://example.test");
      assert.equal(entry.pathname, path);
      assert.equal(entry.searchParams.get("checkout"), checkout);
      const blocked = getClientBillingRedirect({ code: "billing_grace_expired", tenantId: "tenant-a" }, 402, source)!;
      const destination = new URL(blocked, "https://example.test");
      assert.equal(destination.pathname, "/cliente/assinatura");
      assert.equal(destination.searchParams.get("tenantId"), "tenant-a");
      assert.equal(destination.searchParams.get("next"), task);
      assert.equal(destination.searchParams.get("checkout"), checkout);
      assert.equal(destination.hash, "#cobrancas-assinatura");
      assert.equal(getClientBillingRedirect({ code: "billing_grace_expired", tenantId: "tenant-a" }, 402, blocked), blocked);
    }
    assert.equal(billingTaskHref(path, "tenant-a"), null);
    assert.equal(billingTaskHref(`${path}/`, "tenant-a"), null);
  }
});

test("switching companies drops an old checkout result and excludes a task in the other company", () => {
  const query = new URLSearchParams({
    tenantId: "tenant-a", reason: "billing_grace_expired", checkout: "success",
    next: "/cliente/painel/inbox?tenantId=tenant-a#message",
  });
  const source = `/cliente/painel/assinatura?${query}#cobrancas-assinatura`;
  assert.equal(workspaceReturnHref(source, "tenant-b"), "/cliente/painel/assinatura?tenantId=tenant-b");
  assert.equal(billingTaskHref(query.get("next"), "tenant-b"), null);
  assert.equal(getClientBillingRedirect({ code: "trial_expired", tenantId: "tenant-b" }, 402, source),
    "/cliente/assinatura?reason=trial_expired&tenantId=tenant-b");
});

test("billing entered through settings returns to its search when there is no explicit task", () => {
  const source = "/cliente/painel/configuracoes/faturamento?tenantId=tenant-a&settingsSearch=fatura#cobrancas-assinatura";
  const blocked = getClientBillingRedirect({ code: "billing_grace_expired", tenantId: "tenant-a" }, 402, source)!;
  assert.equal(new URL(blocked, "https://example.test").searchParams.get("next"),
    "/cliente/painel/configuracoes?tenantId=tenant-a&q=fatura#busca-ajustes");
});

test("checkout availability uses the refreshed state before creating another checkout", () => {
  const trial = { status: "trial", subscriptionId: null, operationPending: false, canManage: true };
  assert.equal(canStartSubscriptionCheckout(trial, null), true);
  assert.equal(canStartSubscriptionCheckout({ ...trial, status: "pending", checkoutStatus: "open" }, null), false);
  assert.equal(canStartSubscriptionCheckout({ ...trial, status: "active", subscriptionId: "already-paid" }, "success"), false);
  assert.equal(canStartSubscriptionCheckout({ ...trial, status: "pending", checkoutStatus: "closed" }, "success"), true);
  assert.equal(canStartSubscriptionCheckout({ ...trial, operationPending: true }, null), false);
  assert.equal(canStartSubscriptionCheckout({ ...trial, checkoutOpening: true }, null), false);
  assert.equal(canStartSubscriptionCheckout({ ...trial, accessDenial: { code: "tenant_billing_blocked" } }, null), false);
  assert.equal(awaitingCheckoutConfirmation(trial, "success"), true);
  assert.equal(awaitingCheckoutConfirmation({ ...trial, status: "paid" }, "success"), false);
});

test("a denied company directs signed-in users to the workspace picker", () => {
  const picker = "/cliente/empresas?acesso=indisponivel";
  assert.equal(workspaceAccessRecoveryHref(403, "workspace_membership_blocked"), picker);
  assert.equal(workspaceAccessRecoveryHref(403, "portal_user_not_found", "tenant-a"), picker);
  assert.equal(workspaceAccessRecoveryHref(403, "portal_user_not_found"), null);
  assert.equal(workspaceAccessRecoveryHref(403, "blocked_portal_user", "tenant-a"), null);
  assert.equal(workspaceAccessRecoveryHref(402, "billing_grace_expired", "tenant-a"), null);
});

test("alerts distinguish companies and keep the filter when opened", () => {
  const path = "/cliente/painel/inbox?queue=sla_breached&tenantId=old-company";
  const first = workspaceNotificationTarget("company-a", "sla_breached", path);
  const second = workspaceNotificationTarget("company-b", "sla_breached", path);
  assert.notEqual(first.tag, second.tag);
  assert.equal(first.url, "/cliente/painel/inbox?queue=sla_breached&tenantId=company-a");
  assert.equal(second.url, "/cliente/painel/inbox?queue=sla_breached&tenantId=company-b");
});
