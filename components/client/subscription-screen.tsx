"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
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
import { BILLING_TERMS_VERSION, canPaySubscriptionCharge } from "@/lib/subscription-lifecycle";
import { awaitingCheckoutConfirmation, canStartSubscriptionCheckout } from "@/lib/client-subscription-checkout";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import { SubscriptionOverview, billingDate, type SubscriptionPayment, type SubscriptionInvoice, type SubscriptionActivity } from "@/components/client/subscription-overview";
import { StripeCardAction } from "@/components/client/stripe-card-action";
import { auth } from "@/firebaseConfig";
import type { PlatformPlan, PlatformPlanId } from "@/lib/platform-plans";
import { isPlanUpgrade } from "@/lib/platform-subscription-policy";
import { billingCheckoutResult, billingDashboardHref, billingTaskHref, subscriptionHref } from "@/lib/client-billing-redirect";
import { clientSettingsHref, CLIENT_SETTINGS_INDEX } from "@/lib/client-settings-index";
import { supportSubscriptionCardHref } from "@/lib/client-support";
import { readActiveWorkspace, workspaceChooserHref } from "@/lib/client-workspaces";
import type { RestrictedBillingAccess } from "@/lib/tenant-billing-access";
import styles from "./subscription.module.css";

type BillingState = {
  tenantId?: string;
  tenantName?: string | null;
  accessDenial?: { code: string; message: string } | null;
  status: string;
  planId: string;
  pendingPlanId: string | null;
  checkoutStatus?: string | null;
  checkoutOpening?: boolean;
  checkoutUrl?: string | null;
  trialEndsAt: string | null;
  blockAt: string | null;
  accessEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  subscriptionId: string | null;
  nextDueDate: string | null;
  billingType: string | null;
  cardLastFour?: string | null;
  provider?: "stripe" | "asaas" | null;
  canUpdateStripeCard?: boolean;
  cardUpdatePending?: boolean;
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
const CHECKOUT_CONFIRMATION_LIMIT = 3;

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
  if (billing.checkoutOpening) return { label: "Link de pagamento em conferência", tone: "warning",
    detail: "Se a abertura for confirmada, você poderá continuar por aqui." };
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
  const searchParams = useSearchParams();
  const tenantId = suppliedTenantId || searchParams.get("tenantId") || undefined;
  return <SubscriptionWorkspace key={tenantId || "current-company"} tenantId={tenantId} suppliedTenantId={suppliedTenantId} />;
}

function SubscriptionWorkspace({ tenantId, suppliedTenantId }: { tenantId?: string; suppliedTenantId?: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const accessReason = searchParams.get("reason") || "";
  const checkout = billingCheckoutResult(searchParams.get("checkout"));
  const stripeCardReturn = ["returned", "cancelled"].includes(searchParams.get("card") || "");
  const nextParam = searchParams.get("next");
  const [storedNext, setStoredNext] = useState<string | null>(null);
  const next = nextParam || (checkout ? storedNext : null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    if (nextParam || !checkout || !tenantId) return;
    try { setStoredNext(window.sessionStorage.getItem(billingReturnKey(tenantId))); } catch { /* The dashboard remains the fallback. */ }
  }, [nextParam, checkout, tenantId]);
  const [plans, setPlans] = useState<PlatformPlan[]>([]);
  const [billing, setBilling] = useState<BillingState | null>(null);
  const [restrictedAccess, setRestrictedAccess] = useState<RestrictedBillingAccess | null>(null);
  const [invoices, setInvoices] = useState<SubscriptionInvoice[]>([]);
  const [activity, setActivity] = useState<SubscriptionActivity[]>([]);
  const [invoicesAvailable, setInvoicesAvailable] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [automaticChecks, setAutomaticChecks] = useState(0);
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
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [checkoutPlanId, setCheckoutPlanId] = useState<string | null>(null);
  const billingRead = useRef<AbortController | null>(null);
  const activeRefresh = useRef<symbol | null>(null);
  const checkoutWrite = useRef<AbortController | null>(null);
  const checkoutDialog = useRef<HTMLDialogElement>(null);
  const openingCheckout = useRef(false);

  const loadBilling = useCallback(async (company = tenantId) => {
    const user = auth.currentUser;
    billingRead.current?.abort();
    if (!user) {
      setBilling(null);
      return;
    }
    const request = new AbortController();
    billingRead.current = request;
    const token = await user.getIdToken();
    const selectedCompany = company || readActiveWorkspace(user.uid);
    const subscriptionUrl = selectedCompany
      ? `/api/billing/asaas/subscription?tenantId=${encodeURIComponent(selectedCompany)}`
      : "/api/billing/asaas/subscription";
    const response = await fetch(subscriptionUrl, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(42_000)]),
    });
    const payload = (await response.json().catch(() => ({}))) as { billing?: BillingState; invoices?: SubscriptionInvoice[]; activity?: SubscriptionActivity[]; invoicesAvailable?: boolean; payments?: SubscriptionPayment[]; paymentsAvailable?: boolean; nextPaymentOffset?: number | null; usage?: UsageState; limits?: LimitState; error?: string; code?: string; billingAccess?: RestrictedBillingAccess };
    if (request.signal.aborted || auth.currentUser?.uid !== user.uid) return;
    if (response.status === 401 || response.status === 403) {
      checkoutWrite.current?.abort();
      setCheckoutPlanId(null);
      setShowCancel(false);
      setBilling(null);
      setInvoices([]);
      setActivity([]);
      setPayments([]);
      setNextPaymentOffset(null);
      setUsage(null);
      setLimits(null);
      const access = payload.billingAccess;
      if (payload.code === "billing_owner_required" && access && (!selectedCompany || access.tenantId === selectedCompany)) {
        setRestrictedAccess(access);
        setSuccess(activeRefresh.current && access.paused ? "O painel continua pausado." : "");
        return null;
      }
      setRestrictedAccess(null);
    }
    if (!response.ok) throw new Error(payload.error || "Não foi possível carregar a assinatura.");
    if (selectedCompany && payload.billing?.tenantId !== selectedCompany) {
      throw new Error("Não foi possível carregar o faturamento desta empresa. Escolha a empresa e tente novamente.");
    }
    setRestrictedAccess(null);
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
    return payload.billing || null;
  }, [tenantId]);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async user => {
      checkoutWrite.current?.abort();
      activeRefresh.current = null;
      setRefreshing(false);
      setAutomaticChecks(0);
      setSignedIn(Boolean(user));
      setBilling(null);
      setRestrictedAccess(null);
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
        const [billingResult, planResult] = await Promise.allSettled([loadBilling(), getPlans()]);
        if (billingResult.status === "rejected") throw billingResult.reason;
        if (billingResult.value && planResult.status === "rejected") throw planResult.reason;
      } catch (caught) {
        if (active && auth.currentUser?.uid === user.uid) setError(caught instanceof Error ? caught.message : "Não foi possível consultar a assinatura.");
      } finally {
        if (active && auth.currentUser?.uid === user.uid) setLoading(false);
      }
    });
    return () => { active = false; activeRefresh.current = null; unsubscribe(); billingRead.current?.abort(); checkoutWrite.current?.abort(); };
  }, [loadBilling]);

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
  const checkoutOpening = billing?.checkoutOpening === true;
  const checkoutPending = awaitingCheckoutConfirmation(billing, checkout);
  const canSubscribe = canStartSubscriptionCheckout(billing, checkout);
  const company = billing?.tenantId || restrictedAccess?.tenantId || tenantId;
  const automaticConfirmation = Boolean(
    signedIn && !loading && billing?.tenantId &&
    (checkoutOpening || checkoutPending && (billing.status === "pending" || billing.status === "trial")) &&
    billing.accessDenial?.code !== "tenant_billing_blocked" &&
    automaticChecks < CHECKOUT_CONFIRMATION_LIMIT,
  );
  const taskHref = billingTaskHref(next, company);
  const comesFromSettings = pathname === `${CLIENT_SETTINGS_INDEX}/faturamento`;
  const settingsHref = comesFromSettings
    ? clientSettingsHref(company, searchParams.get("settingsSearch"), searchParams.get("settingsGroup"))
    : null;
  const backHref = taskHref || settingsHref || billingDashboardHref(null, company);
  const settingsReturn = backHref.split(/[?#]/, 1)[0] === CLIENT_SETTINGS_INDEX;
  const backLabel = settingsReturn ? "Voltar às configurações" : taskHref ? "Voltar à tarefa" : "Voltar ao painel";
  const loginParams = new URLSearchParams();
  if (company) loginParams.set("tenantId", company);
  const billingPath = subscriptionHref({ tenantId: company, reason: accessReason, next: taskHref, checkout });
  loginParams.set("next", billingPath);
  const loginHref = `/cliente/login?${loginParams}`;

  function rememberBillingReturn() {
    const company = billing?.tenantId || tenantId;
    if (!company) return;
    const returnPath = taskHref || settingsHref;
    // The hosted checkout does not need the URL of the customer's task.
    try {
      if (returnPath) window.sessionStorage.setItem(billingReturnKey(company), returnPath);
      else window.sessionStorage.removeItem(billingReturnKey(company));
    } catch { /* The dashboard remains the fallback. */ }
  }

  function forgetBillingReturn() {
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
  async function refreshBilling(automatic = false) {
    if (activeRefresh.current) return;
    const refresh = Symbol();
    activeRefresh.current = refresh;
    setRefreshing(true);
    if (!automatic) setError("");
    try {
      await loadBilling(company);
    } catch (caught) {
      if (!automatic && activeRefresh.current === refresh) {
        setError(caught instanceof Error ? caught.message : "Não foi possível atualizar a assinatura.");
      }
    } finally {
      if (activeRefresh.current === refresh) {
        activeRefresh.current = null;
        setRefreshing(false);
      }
    }
  }

  useAdaptivePolling({
    enabled: automaticConfirmation,
    onTick: async () => {
      if (activeRefresh.current || loadingMore || submitting) return;
      setAutomaticChecks(count => count + 1);
      await refreshBilling(true);
    },
    runOnMount: false,
    refreshOnResume: true,
    fastIntervalMs: 7_000,
    slowIntervalMs: 18_000,
    source: "subscription-confirmation",
  });

  async function loadMorePayments() {
    const user = auth.currentUser;
    const read = billingRead.current;
    if (!user || !read || nextPaymentOffset === null || loadingMore || refreshing) return;
    setLoadingMore(true);
    setHistoryError("");
    try {
      const query = new URLSearchParams({ paymentOffset: String(nextPaymentOffset) });
      if (company) query.set("tenantId", company);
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
    if (!company) return;
    const user = auth.currentUser; if (!user) return;
    setSubmitting("download"); setError("");
    try {
      const query = new URLSearchParams({ download: "1", tenantId: company });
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
    if (!company || openingCheckout.current) return;
    openingCheckout.current = true;
    const request = new AbortController();
    checkoutWrite.current = request;
    setSubmitting(planId);
    setError("");
    setSuccess("");

    const openCurrentCheckout = async () => {
      const latest = await loadBilling(company);
      if (request.signal.aborted) return;
      if (!latest || latest.tenantId !== company || auth.currentUser?.uid !== user.uid) {
        throw new Error("Não foi possível conferir a assinatura desta empresa. Atualize a página e tente novamente.");
      }
      if (!canStartSubscriptionCheckout(latest, checkout)) {
        checkoutDialog.current?.close();
        setSuccess("O faturamento foi atualizado. Confira a situação da assinatura antes de continuar.");
        return;
      }

      const token = await user.getIdToken(true);
      const response = await fetch("/api/billing/asaas/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ planId, tenantId: company, termsVersion: BILLING_TERMS_VERSION }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(35_000)]),
      }).catch(() => null);
      const payload = (await response?.json().catch(() => null)) as { checkoutUrl?: string; error?: string; code?: string } | null;
      if (request.signal.aborted || auth.currentUser?.uid !== user.uid) return;
      if (!response || !payload || payload.code === "checkout_opening") {
        checkoutDialog.current?.close();
        const updated = await loadBilling(company).catch(() => null);
        if (!request.signal.aborted && auth.currentUser?.uid === user.uid &&
            (!updated || (!updated.checkoutOpening && canStartSubscriptionCheckout(updated, checkout)))) {
          setError(payload?.error || "A resposta do checkout se perdeu. Confira a situação antes de tentar novamente.");
        }
        return;
      }
      if (!response.ok || !payload.checkoutUrl) throw new Error(payload.error || "Não foi possível abrir o checkout.");
      rememberBillingReturn();
      window.location.assign(payload.checkoutUrl);
    };

    try {
      if (navigator.locks) {
        await navigator.locks.request(`cyprian:checkout:${company}`, { ifAvailable: true }, async lock => {
          if (!lock) throw new Error("O checkout está sendo aberto em outra aba. Aguarde e confira a situação da assinatura.");
          await openCurrentCheckout();
        });
      } else {
        await openCurrentCheckout();
      }
    } catch (caught) {
      if (request.signal.aborted) return;
      setError(caught instanceof Error && caught.name === "TimeoutError"
        ? "A resposta demorou. Confira a situação da assinatura antes de tentar novamente."
        : caught instanceof Error ? caught.message : "Falha ao iniciar pagamento.");
    } finally {
      if (checkoutWrite.current === request) checkoutWrite.current = null;
      openingCheckout.current = false;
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
    if (!company) return;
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
          tenantId: company,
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
      await loadBilling(company);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Nao foi possivel alterar a assinatura.");
    } finally {
      setSubmitting(null);
    }
  }

  const blocked = billing ? Boolean(billing.accessDenial || billing.status === "blocked") : Boolean(accessReason);
  const status = billing ? billingStatus(billing) : null;
  const stripeBalance = billing?.provider === "stripe" && blocked && paymentsAvailable &&
    payments.some(payment => canPaySubscriptionCharge(payment.status));
  const needsPayment = stripeBalance || ((billing?.status === "past_due" || billing?.accessDenial?.code === "billing_grace_expired") &&
    billing?.accessDenial?.code !== "tenant_billing_blocked");
  const trial = billing?.status === "trial" && !hasSubscription;
  const planName = activePlan?.name || billing?.planId || "Plano não informado";
  const cancelled = Boolean(billing?.cancelAtPeriodEnd || billing?.status === "cancelled" || billing?.status === "cancel_scheduled");
  const asaasCardHelp = billing?.provider === "asaas" && billing.canManage && billing.billingType === "CREDIT_CARD" &&
    billing.tenantId && hasSubscription && !blocked && !cancelled ? supportSubscriptionCardHref(billing.tenantId) : null;
  const statusInline = status?.tone === "success" && !checkoutPending;
  const canReturn = signedIn && (billing || suppliedTenantId) && !blocked;
  const checkoutAccessReady = Boolean(checkout === "success" && canReturn && statusInline);

  if (restrictedAccess) {
    const { paused, tenantName } = restrictedAccess;
    return (
      <div className={styles.page} data-tour-key="subscription-content">
        <header className={styles.header}>
          <h1>{paused ? "Acesso pausado" : "Plano e faturamento"}</h1>
          {tenantName ? <p>{tenantName}</p> : null}
        </header>
        <section className={styles.status} data-tone={paused ? "warning" : undefined}>
          <div role="status">
            <h2>{paused ? "Fale com quem administra a assinatura" : "O painel está disponível"}</h2>
          </div>
          <p>{paused ? "Peça a quem administra a assinatura da empresa para conferir a pendência. Volte aqui para consultar se o painel foi liberado."
            : "Você pode continuar no painel. Quem administra a assinatura da empresa pode consultar os detalhes do faturamento."}</p>
          {success && !error ? <p role="status">{success}</p> : null}
          {error ? <p role="alert">{error}</p> : null}
          <div className={styles.rowActions}>
            {paused ? <button type="button" onClick={() => void refreshBilling()} disabled={refreshing} className={styles.primary}>
              {refreshing ? "Conferindo…" : "Conferir acesso"}
            </button> : <Link href={backHref} onClick={forgetBillingReturn} className={styles.primary}>
              <ArrowLeft size={16} aria-hidden="true" /> {backLabel}
            </Link>}
            <ClienteHelp label="Falar com suporte" subject="Plano e faturamento" billingRestricted
              guidance={paused ? "Informe o nome da empresa e diga que o acesso está pausado." : undefined} />
          </div>
        </section>
        <div className={styles.rowActions}>
          <Link href={workspaceChooserHref(company, billingPath)} className={styles.textButton}>Trocar empresa</Link>
          <button type="button" onClick={() => void leaveAccount()} className={styles.textButton}>Sair da conta</button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page} data-tour-key="subscription-content">
      {!suppliedTenantId || canReturn ? <div className={styles.toolbar}>
        <div className={styles.rowActions}>
          {canReturn && !checkoutAccessReady ? <Link href={backHref} onClick={forgetBillingReturn} className={styles.textButton}>
            <ArrowLeft size={16} aria-hidden="true" /> {backLabel}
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
        {stripeBalance ? <p>Confira a cobrança em aberto na Stripe. Se você já pagou, confira a situação antes de tentar novamente.</p>
          : status.detail ? <p>{status.detail}</p> : null}
        {needsPayment ? <div className={styles.rowActions}>
          {hasSubscription ? <a href="#cobrancas-assinatura" className={styles.primary}>Ver cobranças</a> : null}
          <button type="button" onClick={() => void refreshBilling()} disabled={refreshing} className={hasSubscription ? styles.button : styles.primary}>{refreshing ? "Conferindo…" : "Conferir pagamento"}</button>
          <ClienteHelp label="Falar com suporte" subject="Plano e faturamento" />
        </div> : null}
        {checkoutOpening || billing?.status === "pending" && !checkoutClosed ? <div className={styles.rowActions}>
          {billing?.checkoutUrl ? <a className={styles.primary} href={billing.checkoutUrl} onClick={rememberBillingReturn}>Retomar checkout no Asaas</a> : null}
          <button type="button" className={styles.button} onClick={() => void refreshBilling()} disabled={refreshing}>
            {refreshing ? "Conferindo…" : checkoutOpening ? "Atualizar situação" : "Conferir pagamento"}
          </button>
          {checkoutOpening ? <ClienteHelp label="Falar com suporte" subject="Link de pagamento" /> : null}
        </div> : null}
        {blocked && !needsPayment && (billing?.accessDenial?.code === "tenant_billing_blocked" || billing?.status === "blocked") ? <div className={styles.rowActions}>
          <ClienteHelp label="Falar com suporte" />
        </div> : null}
      </section> : null}
      {checkoutPending && signedIn ? <section className={styles.status} data-tone="warning" aria-label="Confirmação de pagamento">
        <h2>Aguardando confirmação do pagamento</h2>
        <p>{automaticConfirmation || refreshing ? "A Cyprian vai conferir o andamento por alguns instantes."
          : "Você pode consultar o andamento novamente aqui."}</p>
        <div className={styles.rowActions}>
          <button type="button" className={styles.primary} onClick={() => void refreshBilling()} disabled={refreshing}>{refreshing ? "Conferindo…" : "Conferir pagamento"}</button>
        </div>
      </section> : null}
      {checkoutAccessReady ? <section className={styles.status} data-tone="success">
        <h2 role="status">Seu acesso está liberado</h2>
        <div className={styles.rowActions}>
          <Link href={backHref} onClick={forgetBillingReturn} className={styles.primary}>
            <ArrowLeft size={16} aria-hidden="true" /> {backLabel}
          </Link>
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
          cancelled={cancelled}
          providerAvailable={billing.providerAvailable} operationPending={billing.operationPending}
          fiscalStatus={billing.fiscalStatus} billingType={billing.billingType} cardLastFour={billing.cardLastFour} provider={billing.provider}
          cardAction={asaasCardHelp ? <Link href={asaasCardHelp} className={styles.button}>Pedir troca de cartão</Link>
            : billing.provider === "stripe" && billing.canManage && billing.tenantId &&
            (billing.canUpdateStripeCard || billing.cardUpdatePending || stripeCardReturn) ? (
              <StripeCardAction key={billing.tenantId} tenantId={billing.tenantId} pending={billing.cardUpdatePending === true}
                returned={stripeCardReturn} onUpdated={loadBilling} />
            ) : null}
          payments={payments} paymentsAvailable={paymentsAvailable} historyError={historyError} loadingMore={loadingMore}
          onLoadMore={nextPaymentOffset !== null ? () => void loadMorePayments() : undefined}
          invoices={invoices} invoicesAvailable={invoicesAvailable} activity={activity}
          onRefresh={checkoutOpening ? undefined : () => void refreshBilling()} refreshing={refreshing}
          hasSubscription={hasSubscription} canManage={billing.canManage} /> : null}
        {hasSubscription ? <div className="mt-3"><button type="button" onClick={() => void downloadBilling()} disabled={Boolean(submitting)} className={styles.textButton}>Exportar dados da assinatura</button></div> : null}
        {billing && plans.length && !checkoutPending && !checkoutOpening && (billing.status !== "pending" || checkoutClosed) ? <details className={styles.details} open={canSubscribe}>
          <summary>{hasSubscription && !canSubscribe ? "Comparar planos" : "Escolher seu plano"}</summary>
        {loading ? <Loader2 className="mx-auto mt-14 h-7 w-7 animate-spin text-[var(--cliente-primary)]" aria-hidden="true" /> : (
          <section className="grid items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {plans.map((plan) => {
              const current = !canSubscribe && billing?.planId === plan.id && (billing.status === "active" || billing.status === "paid" || billing.status === "past_due" || billing.status === "cancel_scheduled");
              const upgrade = billing?.canManage && billing.provider !== "stripe" && hasSubscription && (billing?.status === "active" || billing?.status === "paid") && isPlanUpgrade(billing?.planId, plan.id);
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
          <section className={`mt-6 ${styles.panel}`} data-tour-key="billing-usage">
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
              <div><p className="text-sm font-black">Uso do seu plano</p><p className="mt-1 text-xs text-slate-500">Acompanhe o consumo antes do limite. Avisamos em 70%, 90% e 100%.</p></div>
              <p className="text-xs font-semibold text-slate-400">Competencia {usage.monthRef}</p>
            </div>
            <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {usageLabels.map((item) => {
                const used = Number(usage[item.key] || 0);
                const limit = Number(limits[item.key] || 0);
                const percentage = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
                const tone = percentage >= 100 ? "limit" : percentage >= 90 ? "warning" : "normal";
                return <div key={item.key} className={styles.usageCard}>
                  <div className="flex items-center justify-between gap-2">
                    <p className={styles.muted}>{item.label}</p>
                    <span className={styles.muted}>{percentage}%</span>
                  </div>
                  <strong>{used.toLocaleString("pt-BR")} <span className={styles.muted}>de {limit.toLocaleString("pt-BR")}</span></strong>
                  <div className={styles.usageTrack} aria-hidden="true">
                    <div className={styles.usageFill} data-tone={tone} style={{ width: `${percentage}%` }} />
                  </div>
                </div>;
              })}
            </div>
          </section>
        ) : null}

        {billing?.canManage && billing.provider !== "stripe" && hasSubscription && (["active", "paid", "past_due"].includes(billing.status) || billing.operationPending) ? (
          <section className={`mt-6 ${styles.panel}`}>
            {!showCancel ? (
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div><p className="font-semibold">Precisa cancelar?</p><p className={styles.muted}>O cancelamento encerra a recorrência no Asaas. Seu acesso continua pelo período já pago.</p></div>
                <button type="button" onClick={() => setShowCancel(true)} className={`${styles.button} shrink-0`}>Solicitar cancelamento</button>
              </div>
            ) : (
              <div>
                <div className={styles.panelHeader}><p className="font-semibold">Confirmar cancelamento</p><button type="button" className={styles.textButton} onClick={() => setShowCancel(false)} aria-label="Fechar"><X className="h-4 w-4" aria-hidden="true" /></button></div>
                <p className={styles.muted}>As próximas cobranças serão interrompidas no Asaas.</p>
                <p className={`${styles.notice} mt-3`}>{billing.refundEligible ? "Você está na garantia comercial de sete dias. Solicitaremos o estorno da primeira mensalidade." : `Acesso pago até ${billingDate(billing.paidAccessEndsAt)}. Cobranças ainda abertas da assinatura serão canceladas.`}</p>
                <label className="mt-3 block text-sm">Motivo do cancelamento (opcional)
                  <textarea value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} rows={3} maxLength={300} className={styles.cancelReason} />
                </label>
                <button type="button" onClick={() => void manageSubscription("cancel")} disabled={Boolean(submitting)} className={`${styles.primary} ${styles.checkoutSubmit}`}>{submitting === "cancel" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null} Confirmar cancelamento</button>
              </div>
            )}
          </section>
        ) : null}


        {billing ? <details className={styles.details}>
          <summary>Política da assinatura</summary>
          <p className={styles.muted}>{billing.provider === "stripe"
            ? "Consulte os termos da assinatura. O suporte pode orientar sobre cancelamento, reembolso e acesso."
            : "Garantia comercial de reembolso da primeira mensalidade em até sete dias do primeiro pagamento, sem prejuízo dos direitos legais aplicáveis. Fora da garantia, o cancelamento interrompe a recorrência e preserva o período pago restante. Pagamentos em atraso têm três dias corridos de tolerância antes do bloqueio."}</p>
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
            {checkoutPlan ? <div className={styles.checkoutPlan}><strong>{checkoutPlan.name}</strong> · {checkoutPlan.monthlyPrice?.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}/mês. {checkoutPlan.setupMode === "required" ? `A implantação de ${checkoutPlan.setupFee?.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} é obrigatória e será formalizada separadamente.` : "A configuração guiada é opcional."}</div> : null}
            <label className={styles.checkoutTerms}>
              <input type="checkbox" checked={termsAccepted} onChange={(event) => setTermsAccepted(event.target.checked)} />
              <span>Concordo com os <Link href="/termos" target="_blank">termos de uso</Link> e com a renovação mensal automática no cartão pelo valor apresentado. Li a <Link href="/privacidade" target="_blank">política de privacidade</Link>.</span>
            </label>
            {error ? <p role="alert" className={`${styles.status} mt-3`} data-tone="error">{error}</p> : null}
            <button type="button" onClick={() => void startCheckout(checkoutPlanId)} disabled={!termsAccepted || Boolean(submitting)} className={`${styles.primary} ${styles.checkoutSubmit}`}>{submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4" aria-hidden="true" />} {submitting ? "Conferindo assinatura…" : "Continuar no Asaas"}</button>
        </dialog>
      ) : null}
    </div>
  );
}
