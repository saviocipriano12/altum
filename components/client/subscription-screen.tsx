"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { onAuthStateChanged, signOut } from "firebase/auth";
import {
  ArrowLeft,
  Check,
  CreditCard,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { BILLING_TERMS_VERSION } from "@/lib/subscription-lifecycle";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { SubscriptionOverview, billingDate, type SubscriptionPayment, type SubscriptionInvoice, type SubscriptionActivity } from "@/components/client/subscription-overview";
import { auth } from "@/firebaseConfig";
import type { PlatformPlan, PlatformPlanId } from "@/lib/platform-plans";
import { isPlanUpgrade } from "@/lib/platform-subscription-policy";
import { billingDashboardHref } from "@/lib/client-billing-redirect";
import { workspaceChooserHref } from "@/lib/client-workspaces";
import styles from "./subscription.module.css";

type BillingState = {
  tenantId?: string;
  tenantName?: string | null;
  accessDenial?: { code: string; message: string } | null;
  status: string;
  planId: string;
  pendingPlanId: string | null;
  checkoutStatus?: string | null;
  checkoutUrl?: string | null;
  trialEndsAt: string | null;
  blockAt: string | null;
  accessEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  subscriptionId: string | null;
  nextDueDate: string | null;
  billingType: string | null;
  cardLastFour?: string | null;
  value: number | null;
  providerAvailable: boolean;
  canManage: boolean;
  operationPending: boolean;
  cancelProtocol: string | null;
  paidAccessEndsAt: string | null;
  refundEligible: boolean;
  fiscalStatus: string;
};

type UsageKey = "users" | "whatsappChannels" | "contacts" | "messagesPerMonth" | "aiRunsPerMonth" | "automationsPerMonth" | "storageMb";
type UsageState = Record<UsageKey, number> & { monthRef: string; measuredAt: string; messagesCapped: boolean };
type LimitState = Record<UsageKey, number>;

const usageLabels: Array<{ key: UsageKey; label: string }> = [
  { key: "users", label: "Usuarios" },
  { key: "whatsappChannels", label: "WhatsApps" },
  { key: "contacts", label: "Contatos" },
  { key: "messagesPerMonth", label: "Mensagens no mes" },
  { key: "aiRunsPerMonth", label: "Uso de IA no mes" },
  { key: "automationsPerMonth", label: "Automacoes no mes" },
  { key: "storageMb", label: "Armazenamento (MB)" },
];

function billingReturnKey(tenantId: string) {
  return `cyprian:billing-return:${tenantId}`;
}

function billingStatus(billing: BillingState) {
  const denial = billing.accessDenial?.code;
  if (billing.status === "refund_pending") return { label: "Estorno em andamento", tone: "warning",
    detail: "Acompanhe a confirmação do Asaas nas cobranças da assinatura." };
  if (billing.status === "pending") {
    if (billing.checkoutStatus === "closed") return { label: "Checkout encerrado", tone: "warning",
      detail: "O Asaas encerrou esta tentativa. Você pode escolher um plano para recomeçar." };
    if (billing.checkoutUrl) return { label: "Checkout disponível", tone: "",
      detail: "Você pode continuar pelo link da tentativa que já foi aberta." };
    return { label: "Pagamento em confirmação", tone: "warning",
      detail: "Se você já enviou o pagamento, consulte novamente para acompanhar o acesso." };
  }
  if (denial === "trial_expired") return { label: "Teste gratuito encerrado", tone: "warning", detail: "Escolha um plano para voltar ao painel." };
  if (denial === "subscription_ended") return { label: "Período contratado encerrado", tone: "warning", detail: "Escolha um plano para voltar ao painel." };
  if (denial === "tenant_billing_blocked" || billing.status === "blocked") return { label: "Acesso pausado", tone: "warning",
    detail: "Fale com o suporte para conferir o que falta para voltar ao painel." };
  if (billing.status === "past_due" || denial === "billing_grace_expired") {
    return { label: denial ? "Acesso pausado por atraso" : "Pagamento em atraso", tone: "warning",
      detail: denial ? "Confira a cobrança existente. Se você já pagou, consulte o status antes de tentar pagar novamente."
        : billing.blockAt ? `Prazo antes do bloqueio: ${billingDate(billing.blockAt)}.` : "Confira o vencimento e a situação da cobrança." };
  }
  if (billing.status === "active" || billing.status === "paid") return { label: "Assinatura ativa", tone: "success", detail: "" };
  if (billing.status === "cancel_scheduled") return { label: "Cancelamento agendado", tone: "", detail: "" };
  if (billing.status === "cancelled") return { label: "Assinatura cancelada", tone: "warning", detail: "" };
  return { label: billing.status === "trial" ? "Teste gratuito" : "Situação da assinatura", tone: "", detail: "" };
}

export default function SubscriptionScreen({ tenantId: suppliedTenantId }: { tenantId?: string } = {}) {
  const [queryTenantId, setQueryTenantId] = useState<string | undefined>();
  const [accessReason, setAccessReason] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [queryReady, setQueryReady] = useState(false);
  const tenantId = suppliedTenantId || queryTenantId;
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const checkoutResult = query.get("checkout");
    const company = suppliedTenantId || query.get("tenantId");
    let nextPath = query.get("next");
    if (!nextPath && checkoutResult && company) {
      try { nextPath = window.sessionStorage.getItem(billingReturnKey(company)); } catch { /* The dashboard remains the fallback. */ }
    }
    setQueryTenantId(company || undefined);
    setAccessReason(query.get("reason") || "");
    setNext(nextPath);
    setCheckout(checkoutResult);
    setQueryReady(true);
  }, [suppliedTenantId]);
  const [plans, setPlans] = useState<PlatformPlan[]>([]);
  const [billing, setBilling] = useState<BillingState | null>(null);
  const [invoices, setInvoices] = useState<SubscriptionInvoice[]>([]);
  const [activity, setActivity] = useState<SubscriptionActivity[]>([]);
  const [invoicesAvailable, setInvoicesAvailable] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [payments, setPayments] = useState<SubscriptionPayment[]>([]);
  const [paymentsAvailable, setPaymentsAvailable] = useState(false);
  const [nextPaymentOffset, setNextPaymentOffset] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [usage, setUsage] = useState<UsageState | null>(null);
  const [limits, setLimits] = useState<LimitState | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [checkout, setCheckout] = useState<string | null>(null);
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [checkoutPlanId, setCheckoutPlanId] = useState<string | null>(null);
  const billingRead = useRef<AbortController | null>(null);
  const checkoutDialog = useRef<HTMLDialogElement>(null);

  const loadBilling = useCallback(async () => {
    const user = auth.currentUser;
    billingRead.current?.abort();
    if (!user) {
      setBilling(null);
      return;
    }
    const request = new AbortController();
    billingRead.current = request;
    const token = await user.getIdToken();
    const subscriptionUrl = tenantId
      ? `/api/billing/asaas/subscription?tenantId=${encodeURIComponent(tenantId)}`
      : "/api/billing/asaas/subscription";
    const response = await fetch(subscriptionUrl, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(42_000)]),
    });
    const payload = (await response.json().catch(() => ({}))) as { billing?: BillingState; invoices?: SubscriptionInvoice[]; activity?: SubscriptionActivity[]; invoicesAvailable?: boolean; payments?: SubscriptionPayment[]; paymentsAvailable?: boolean; nextPaymentOffset?: number | null; usage?: UsageState; limits?: LimitState; error?: string };
    if (request.signal.aborted || auth.currentUser?.uid !== user.uid) return;
    if (!response.ok) throw new Error(payload.error || "Não foi possível carregar a assinatura.");
    setBilling(payload.billing || null);
    setInvoices(payload.invoices || []);
    setActivity(payload.activity || []);
    setInvoicesAvailable(Boolean(payload.invoicesAvailable));
    setPayments(payload.payments || []);
    setPaymentsAvailable(payload.paymentsAvailable ?? Boolean(payload.billing?.providerAvailable));
    setNextPaymentOffset(payload.nextPaymentOffset ?? null);
    setHistoryError("");
    setUsage(payload.usage || null);
    setLimits(payload.limits || null);
  }, [tenantId]);

  useEffect(() => {
    if (!queryReady) return;
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async user => {
      setSignedIn(Boolean(user));
      setBilling(null);
      setError("");
      if (!user) {
        billingRead.current?.abort();
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const getPlans = async () => {
          const response = await fetch("/api/public/platform-plans", { cache: "no-store", signal: AbortSignal.timeout(12_000) });
          const payload = (await response.json()) as { plans?: PlatformPlan[]; error?: string };
          if (!response.ok) throw new Error(payload.error || "Planos indisponíveis.");
          if (active && auth.currentUser?.uid === user.uid) setPlans(payload.plans || []);
        };
        const results = await Promise.allSettled([loadBilling(), getPlans()]);
        const failure = results.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      } catch (caught) {
        if (active && auth.currentUser?.uid === user.uid) setError(caught instanceof Error ? caught.message : "Não foi possível consultar a assinatura.");
      } finally {
        if (active && auth.currentUser?.uid === user.uid) setLoading(false);
      }
    });
    return () => { active = false; unsubscribe(); billingRead.current?.abort(); };
  }, [loadBilling, queryReady]);

  const activePlan = useMemo(
    () => plans.find((plan) => plan.id === billing?.planId) || null,
    [billing?.planId, plans]
  );
  const checkoutPlan = useMemo(
    () => plans.find((plan) => plan.id === checkoutPlanId) || null,
    [checkoutPlanId, plans]
  );
  const hasSubscription = Boolean(billing?.subscriptionId);
  const checkoutClosed = billing?.checkoutStatus === "closed";
  const checkoutPending = checkout === "success" && !checkoutClosed && !["active", "paid"].includes(billing?.status ?? "");
  const canSubscribe = Boolean(billing?.canManage && !checkoutPending && !billing.operationPending &&
    ((!hasSubscription && billing.status === "trial") ||
      billing.status === "cancelled" || billing.status === "pending" && checkoutClosed ||
      billing.accessDenial?.code === "subscription_ended"));
  const backHref = billingDashboardHref(next, billing?.tenantId || tenantId);
  const loginParams = new URLSearchParams();
  if (tenantId) loginParams.set("tenantId", tenantId);
  const returnQuery = new URLSearchParams(loginParams);
  if (accessReason) returnQuery.set("reason", accessReason);
  if (next) returnQuery.set("next", backHref);
  if (checkout) returnQuery.set("checkout", checkout);
  const billingPath = `/cliente/assinatura?${returnQuery}`;
  loginParams.set("next", billingPath);
  const loginHref = `/cliente/login?${loginParams}`;

  function rememberBillingReturn() {
    const company = billing?.tenantId || tenantId;
    if (!next || !company) return;
    // The hosted checkout does not need the URL of the customer's task.
    try { window.sessionStorage.setItem(billingReturnKey(company), backHref); } catch { /* The dashboard remains the fallback. */ }
  }

  function forgetBillingReturn() {
    const company = billing?.tenantId || tenantId;
    if (company) {
      try { window.sessionStorage.removeItem(billingReturnKey(company)); } catch { /* Navigation can still continue. */ }
    }
  }

  useEffect(() => {
    const dialog = checkoutDialog.current;
    if (checkoutPlanId && dialog && !dialog.open) dialog.showModal();
  }, [checkoutPlanId]);

  async function leaveAccount() {
    try {
      await signOut(auth);
      window.location.assign("/cliente/login");
    } catch { setError("Não foi possível sair. Tente novamente."); }
  }
  async function refreshBilling() {
    setRefreshing(true); setError("");
    try { await loadBilling(); } catch (caught) { setError(caught instanceof Error ? caught.message : "Falha ao atualizar assinatura."); }
    finally { setRefreshing(false); }
  }

  async function loadMorePayments() {
    const user = auth.currentUser;
    const read = billingRead.current;
    if (!user || !read || nextPaymentOffset === null || loadingMore || refreshing) return;
    setLoadingMore(true);
    setHistoryError("");
    try {
      const query = new URLSearchParams({ paymentOffset: String(nextPaymentOffset) });
      if (billing?.tenantId || tenantId) query.set("tenantId", billing?.tenantId || tenantId || "");
      const response = await fetch(`/api/billing/asaas/subscription?${query}`, {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
        cache: "no-store", signal: AbortSignal.any([read.signal, AbortSignal.timeout(30_000)]),
      });
      const payload = await response.json() as { payments?: SubscriptionPayment[]; nextPaymentOffset?: number | null };
      if (!response.ok || !payload.payments) throw new Error("Não foi possível consultar mais cobranças.");
      if (read.signal.aborted || auth.currentUser?.uid !== user.uid) return;
      const items = payload.payments;
      setPayments(current => [...new Map([...items, ...current].map(payment => [payment.id, payment])).values()]);
      setNextPaymentOffset(payload.nextPaymentOffset ?? null);
    } catch {
      if (!read.signal.aborted) setHistoryError("Não foi possível consultar mais cobranças. Tente novamente.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function downloadBilling() {
    const user = auth.currentUser; if (!user) return;
    setSubmitting("download"); setError("");
    try {
      const query = new URLSearchParams({ download: "1" }); if (tenantId) query.set("tenantId", tenantId);
      const response = await fetch(`/api/billing/asaas/subscription?${query}`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, cache: "no-store" });
      if (!response.ok) throw new Error("Nao foi possivel exportar os dados da assinatura.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a"); link.href = url; link.download = "cyprian-assinatura.json";
      document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Falha ao exportar."); }
    finally { setSubmitting(null); }
  }

  async function startCheckout(planId: string) {
    const user = auth.currentUser;
    if (!user) return window.location.assign(loginHref);
    setSubmitting(planId);
    setError("");
    setSuccess("");
    try {
      const token = await user.getIdToken(true);
      const response = await fetch("/api/billing/asaas/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ planId, tenantId: billing?.tenantId || tenantId, termsVersion: BILLING_TERMS_VERSION }),
      });
      const payload = (await response.json().catch(() => ({}))) as { checkoutUrl?: string; error?: string };
      if (!response.ok || !payload.checkoutUrl) throw new Error(payload.error || "Nao foi possivel abrir o checkout.");
      rememberBillingReturn();
      window.location.assign(payload.checkoutUrl);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Falha ao iniciar pagamento.");
      setSubmitting(null);
    }
  }

  function requestCheckout(planId: string) {
    setError("");
    setTermsAccepted(false);
    setCheckoutPlanId(planId);
  }

  async function manageSubscription(action: "upgrade" | "cancel", planId?: PlatformPlanId) {
    const user = auth.currentUser;
    if (!user) return window.location.assign(loginHref);
    setSubmitting(action === "upgrade" ? String(planId) : "cancel");
    setError("");
    setSuccess("");
    try {
      const token = await user.getIdToken(true);
      const response = await fetch("/api/billing/asaas/subscription", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action,
          planId,
          confirmation: action === "cancel" ? "CANCELAR" : undefined,
          reason: cancelReason,
          tenantId,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; action?: string; accessEndsAt?: string };
      if (!response.ok) throw new Error(payload.error || "Nao foi possivel alterar a assinatura.");
      if (payload.action === "upgrade") {
        setSuccess("Upgrade concluido. Os novos recursos ja foram liberados e o novo valor sera usado nas proximas cobrancas.");
      } else if (payload.action === "refund_pending") {
        setSuccess("Solicitacao recebida. O estorno esta em processamento e a recorrencia foi encerrada.");
      } else if (payload.action === "cancelled") {
        setSuccess("Assinatura cancelada e recorrencia encerrada.");
      } else {
        setSuccess(`Cancelamento agendado. Acesso até ${billingDate(payload.accessEndsAt)}.`);
      }
      setShowCancel(false);
      await loadBilling();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Nao foi possivel alterar a assinatura.");
    } finally {
      setSubmitting(null);
    }
  }

  const blocked = billing ? Boolean(billing.accessDenial || billing.status === "blocked") : Boolean(accessReason);
  const status = billing ? billingStatus(billing) : null;
  const needsPayment = (billing?.status === "past_due" || billing?.accessDenial?.code === "billing_grace_expired") &&
    billing?.accessDenial?.code !== "tenant_billing_blocked";
  const trial = billing?.status === "trial" && !hasSubscription;
  const planName = activePlan?.name || billing?.planId || "Plano não informado";
  const statusInline = status?.tone === "success" && !checkoutPending;

  return (
    <div className={styles.page} data-tour-key="subscription-content">
      {!suppliedTenantId || next ? <div className={styles.toolbar}>
        <div className={styles.rowActions}>
          {signedIn && billing && !blocked ? <Link href={backHref} onClick={forgetBillingReturn} className={styles.textButton}>
            <ArrowLeft size={16} aria-hidden="true" /> {next ? "Voltar à tarefa" : "Voltar ao painel"}
          </Link> : null}
          {signedIn && !suppliedTenantId ? <button type="button" onClick={() => void leaveAccount()} className={styles.textButton}>Sair da conta</button> : null}
          {signedIn && !suppliedTenantId ? <Link href={workspaceChooserHref(billing?.tenantId || tenantId, billingPath)} className={styles.textButton}>
            Trocar empresa
          </Link> : null}
        </div>
        {!suppliedTenantId ? <ClienteHelp /> : null}
      </div> : null}
      <header className={styles.header}>
        <h1>{blocked ? "Regularizar acesso" : "Plano e faturamento"}</h1>
        {billing?.tenantName || statusInline ? <div className={styles.rowActions}>
          {billing?.tenantName ? <p>{billing.tenantName}</p> : null}
          {statusInline && status ? <span className={styles.state} data-state="ACTIVE">{status.label}</span> : null}
        </div> : null}
      </header>

      {signedIn === false ? <section className={styles.panel}>
        <h2>Entre para consultar a assinatura</h2>
        <Link href={loginHref} className={styles.primary}>Entrar na Cyprian</Link>
      </section> : null}
      {loading && !billing ? <p role="status" className={styles.muted}>Consultando assinatura…</p> : null}
      {status && !statusInline && !checkoutPending ? <section className={styles.status} data-tone={status.tone} aria-label="Situação da assinatura">
        <h2>{status.label}</h2>
        {status.detail ? <p>{status.detail}</p> : null}
        {needsPayment ? <div className={styles.rowActions}>
          <button type="button" onClick={() => void refreshBilling()} disabled={refreshing} className={styles.primary}>{refreshing ? "Conferindo…" : "Conferir pagamento"}</button>
          {hasSubscription ? <a href="#cobrancas-assinatura" className={styles.textButton}>Ver cobranças</a> : null}
        </div> : null}
        {billing?.status === "pending" && !checkoutClosed ? <div className={styles.rowActions}>
          {billing.checkoutUrl ? <a className={styles.primary} href={billing.checkoutUrl} onClick={rememberBillingReturn}>Retomar checkout no Asaas</a> : null}
          <button type="button" className={styles.button} onClick={() => void refreshBilling()} disabled={refreshing}>
            {refreshing ? "Conferindo…" : "Conferir pagamento"}
          </button>
        </div> : null}
        {blocked && !needsPayment && (billing?.accessDenial?.code === "tenant_billing_blocked" || billing?.status === "blocked") ? <div className={styles.rowActions}>
          <ClienteHelp label="Falar com suporte" />
        </div> : null}
      </section> : null}
      {checkoutPending && signedIn ? <section className={styles.status} data-tone="warning" aria-label="Confirmação de pagamento">
        <h2>Aguardando confirmação do pagamento</h2>
        <p>Consulte o andamento antes de fazer outro pagamento.</p>
        <div className={styles.rowActions}>
          <button type="button" className={styles.primary} onClick={() => void refreshBilling()} disabled={refreshing}>{refreshing ? "Conferindo…" : "Conferir pagamento"}</button>
        </div>
      </section> : null}
      {(checkout === "cancelled" || checkout === "expired") && !checkoutClosed && !hasSubscription && signedIn ?
        <p role="status" className={styles.status} data-tone="warning">O checkout ficou incompleto. Confira a situação da assinatura antes de recomeçar.</p> : null}
      {success ? <p role="status" className={styles.status} data-tone="success">{success}</p> : null}
      {error && !checkoutPlanId ? <div className={styles.status} data-tone="error">
        <p role="alert">{error}</p>
        {signedIn && !billing ? <button type="button" className={styles.button} onClick={() => void refreshBilling()} disabled={refreshing}>Tentar novamente</button> : null}
        {signedIn && !billing ? <ClienteHelp label="Falar com suporte" /> : null}
      </div> : null}

        {billing ? <SubscriptionOverview planName={planName} value={billing.value} nextDueDate={billing.nextDueDate}
          trial={trial} trialEndsAt={billing.trialEndsAt} accessEndsAt={billing.accessEndsAt}
          cancelled={billing.cancelAtPeriodEnd || billing.status === "cancelled" || billing.status === "cancel_scheduled"}
          providerAvailable={billing.providerAvailable} operationPending={billing.operationPending}
          fiscalStatus={billing.fiscalStatus} billingType={billing.billingType} cardLastFour={billing.cardLastFour}
          payments={payments} paymentsAvailable={paymentsAvailable} historyError={historyError} loadingMore={loadingMore}
          onLoadMore={nextPaymentOffset !== null ? () => void loadMorePayments() : undefined}
          invoices={invoices} invoicesAvailable={invoicesAvailable} activity={activity}
          onRefresh={() => void refreshBilling()} refreshing={refreshing} hasSubscription={hasSubscription} /> : null}
        {hasSubscription ? <div className="mt-3"><button type="button" onClick={() => void downloadBilling()} disabled={Boolean(submitting)} className={styles.textButton}>Exportar dados da assinatura</button></div> : null}
        {billing && plans.length && !checkoutPending && (billing.status !== "pending" || checkoutClosed) ? <details className={styles.details} open={canSubscribe}>
          <summary>{hasSubscription && !canSubscribe ? "Comparar planos" : "Escolher seu plano"}</summary>
        {loading ? <Loader2 className="mx-auto mt-14 h-7 w-7 animate-spin text-blue-600" /> : (
          <section className="grid items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {plans.map((plan) => {
              const current = !canSubscribe && billing?.planId === plan.id && (billing.status === "active" || billing.status === "paid" || billing.status === "past_due" || billing.status === "cancel_scheduled");
              const upgrade = billing?.canManage && hasSubscription && (billing?.status === "active" || billing?.status === "paid") && isPlanUpgrade(billing?.planId, plan.id);
              return (
                <article key={plan.id} className={styles.panel}>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-base font-semibold">{plan.name}</h3>
                    {current ? <span className={styles.state}>Plano atual</span> : null}
                  </div>
                  <p className={styles.planName}>{plan.monthlyPrice ? plan.monthlyPrice.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "Sob consulta"}
                    {plan.monthlyPrice ? <span className={styles.muted}> / mês</span> : null}</p>
                  <p className={styles.muted}>{plan.promise}</p>
                  <details className={styles.pix}>
                    <summary>Recursos do plano</summary>
                    <p className={styles.muted}>{plan.description}</p>
                    <ul className="space-y-2 py-2 text-sm">{plan.features.map(feature => <li key={feature} className="flex items-start gap-2">
                      <Check size={16} className="mt-0.5 shrink-0" aria-hidden="true" /> {feature}
                    </li>)}</ul>
                  </details>
                  <p className={styles.muted}>{plan.setupLabel}{plan.setupFee ? ` · ${plan.setupFee.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}` : ""}</p>
                  {current ? null : upgrade ? <button type="button" onClick={() => void manageSubscription("upgrade", plan.id)} disabled={Boolean(submitting) || billing.operationPending} className={styles.primary}>
                    {submitting === plan.id ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />} Fazer upgrade
                  </button> : canSubscribe && plan.checkoutEnabled && plan.monthlyPrice ? <button type="button" onClick={() => requestCheckout(plan.id)} disabled={Boolean(submitting)} className={styles.primary}>
                    <CreditCard size={16} aria-hidden="true" /> Assinar agora
                  </button> : <a href="/contato?interest=estrutura_assistida" className={styles.textButton}>Falar com a Cyprian</a>}
                </article>
              );
            })}
          </section>
        )}

        </details> : null}

        {usage && limits ? (
          <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900" data-tour-key="billing-usage">
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
              <div><p className="text-sm font-black">Uso do seu plano</p><p className="mt-1 text-xs text-slate-500">Acompanhe o consumo antes do limite. Avisamos em 70%, 90% e 100%.</p></div>
              <p className="text-xs font-semibold text-slate-400">Competencia {usage.monthRef}</p>
            </div>
            <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {usageLabels.map((item) => {
                const used = Number(usage[item.key] || 0);
                const limit = Number(limits[item.key] || 0);
                const percentage = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
                const tone = percentage >= 100 ? "bg-red-500" : percentage >= 90 ? "bg-amber-500" : percentage >= 70 ? "bg-violet-500" : "bg-blue-500";
                return <div key={item.key} className="rounded-xl border border-slate-100 p-3"><div className="flex items-center justify-between gap-2"><p className="text-xs font-bold text-slate-600">{item.label}</p><span className="text-[10px] font-black text-slate-400">{percentage}%</span></div><p className="mt-2 text-lg font-black">{used.toLocaleString("pt-BR")} <span className="text-xs font-semibold text-slate-400">de {limit.toLocaleString("pt-BR")}</span></p><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${tone}`} style={{ width: `${percentage}%` }} /></div></div>;
              })}
            </div>
          </section>
        ) : null}

        {billing?.canManage && hasSubscription && (["active", "paid", "past_due"].includes(billing.status) || billing.operationPending) ? (
          <section className="mx-auto mt-8 max-w-2xl rounded-2xl border border-slate-200 bg-white p-5">
            {!showCancel ? (
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div><p className="font-black">Precisa cancelar?</p><p className="mt-1 text-xs leading-5 text-slate-500">O cancelamento encerra a recorrencia no Asaas. Quando houver periodo pago restante, seu acesso sera preservado.</p></div>
                <button onClick={() => setShowCancel(true)} className="h-10 shrink-0 rounded-xl border border-red-200 px-4 text-xs font-black text-red-700 hover:bg-red-50">Solicitar cancelamento</button>
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between"><p className="font-black text-red-800">Confirmar cancelamento</p><button onClick={() => setShowCancel(false)} aria-label="Fechar"><X className="h-4 w-4 text-slate-400" /></button></div>
                <p className="mt-2 text-xs leading-5 text-slate-600">As proximas cobrancas serao interrompidas no Asaas. O motivo e opcional e nao impede o cancelamento.</p>
                <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{billing.refundEligible ? "Você está na garantia comercial de sete dias. Solicitaremos o estorno da primeira mensalidade." : `Acesso pago até ${billingDate(billing.paidAccessEndsAt)}. Cobranças ainda abertas da assinatura serão canceladas.`}</p>
                <label className="mt-3 block text-sm">Motivo do cancelamento (opcional)
                  <textarea value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} rows={3} maxLength={300} className="mt-1 w-full rounded-xl border border-slate-200 p-3 text-base" />
                </label>
                <button onClick={() => void manageSubscription("cancel")} disabled={Boolean(submitting)} className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-black text-white disabled:opacity-60">{submitting === "cancel" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Confirmar cancelamento</button>
              </div>
            )}
          </section>
        ) : null}


        {billing ? <details className={styles.details}>
          <summary>Política da assinatura</summary>
          <p className={styles.muted}>Garantia comercial de reembolso da primeira mensalidade em até sete dias do primeiro pagamento, sem prejuízo dos direitos legais aplicáveis. Fora da garantia, o cancelamento interrompe a recorrência e preserva o período pago restante. Pagamentos em atraso têm três dias corridos de tolerância antes do bloqueio.</p>
          <Link className={styles.textButton} href="/termos">Termos de uso</Link><Link className={styles.textButton} href="/privacidade">Privacidade</Link>
        </details> : null}

      {checkoutPlanId ? (
        <dialog ref={checkoutDialog} className={styles.dialog} aria-labelledby="confirm-subscription"
          onCancel={event => { if (submitting) event.preventDefault(); }}
          onClose={() => setCheckoutPlanId(null)}>
            <div className={styles.panelHeader}><h2 id="confirm-subscription">Confirmar assinatura</h2>
              <button type="button" className={styles.textButton} disabled={Boolean(submitting)} onClick={() => checkoutDialog.current?.close()} aria-label="Fechar"><X size={18} aria-hidden="true" /></button>
            </div>
            <p className={styles.muted}>
              Você preencherá seus dados de identificação, endereço e cartão no checkout seguro do Asaas.
            </p>
            {checkoutPlan ? <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50 p-3 text-xs leading-5 text-blue-900"><strong>{checkoutPlan.name}</strong>: {checkoutPlan.monthlyPrice?.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}/mes. {checkoutPlan.setupMode === "required" ? `A implantacao de ${checkoutPlan.setupFee?.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} e obrigatoria e sera formalizada separadamente.` : "A configuracao guiada e opcional."}</div> : null}
            <label className="mt-4 flex items-start gap-3 text-sm leading-6"><input type="checkbox" checked={termsAccepted} onChange={(event) => setTermsAccepted(event.target.checked)} className="mt-1 h-4 w-4 shrink-0" /><span>Concordo com os <Link href="/termos" target="_blank" className="font-bold text-blue-700">termos de uso</Link> e com a renovacao mensal automatica no cartao pelo valor apresentado. Li a <Link href="/privacidade" target="_blank" className="font-bold text-blue-700">politica de privacidade</Link>.</span></label>
            {error ? <p role="alert" className={`${styles.status} mt-3`} data-tone="error">{error}</p> : null}
            <button onClick={() => void startCheckout(checkoutPlanId)} disabled={!termsAccepted || Boolean(submitting)} className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 text-sm font-black text-white disabled:opacity-50">{submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} Continuar no Asaas</button>
        </dialog>
      ) : null}
    </div>
  );
}
