"use client";

import Link from "next/link";
import { FormEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ChevronRight,
  Copy,
  Ellipsis,
  ExternalLink,
  FileText,
  Loader2,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  Search,
  SlidersHorizontal,
  UserRound,
  X,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import {
  CrmAvatar,
  CrmBadge,
  CrmButton,
  CrmEmpty,
  CrmInput,
  CrmLinkButton,
  CrmNotice,
  CrmPanel,
  CrmSelect,
  CrmTextarea,
  CrmWorkspace,
  formatCrmMoney,
  toCrmDate,
} from "@/app/cliente/painel/components/crm-workspace";
import { clearCommercialCreation, commercialHref, commercialRecordId, commercialReturn, commercialSalesFilter, commercialSalesFilterKey, commercialSalesTabFrom, commercialSalesTabHref, type CommercialSalesTab } from "@/lib/client-commercial-navigation";
import { activeSalesChargeReview, commercialFinanceStatus, isPlatformSubscriptionFinance, isProjectedProposalRevenue, isProviderSalesFinance, proposalChargeReviews, upcomingSalesCharges, type SalesFinanceRecord } from "@/lib/client-commercial-finance";
import { getProposalCreateAttempt, completeProposalCreateAttempt, readProposalCreateAttempt, proposalCreateStatuses, type ProposalCreateRecovery } from "@/lib/proposal-create-attempt";
import { clearSavedProposalDrafts, readProposalDraft, removeProposalDraft, writeProposalDraft, type ProposalDraftForm } from "@/lib/proposal-create-draft";
import { catalogBrowseContext, catalogDetailHref, catalogProposalOffer, clearCatalogProposalCreation } from "@/lib/client-catalog-navigation";
import { catalogProposalDraft, type CatalogProposalOffer } from "@/lib/client-catalog-proposal";
import { fetchInboxJson } from "@/lib/inbox-request";
import { supportChargeHelpHref } from "@/lib/client-support";
import { canEditProposalDraft, ProposalDraftEditor } from "./proposal-draft-editor";
import { expiredProposal, localDay, proposalStatus, proposalStatusLabel, supersededProposal, type ProposalVersionLink } from "@/lib/commercial-proposal-status";
import { proposalDeliveryConversationHref } from "@/lib/conversation-source-link";
import { formatBrazilianDocument, isValidBrazilianDocument, normalizeBrazilianDocument } from "@/lib/brazilian-document";
import styles from "./sales-workspace.module.css";

type ProposalRecovery = (ProposalCreateRecovery & { requestId: string }) | { state: "checking" | "error" };
type ProposalFormView = { scopeKey: string; form: ProposalDraftForm | null; persisted: boolean };

function emptyProposalForm(leadId: string): ProposalDraftForm {
  return { leadId, titulo: "", tipo: "Projeto unico", status: "Rascunho", valorTotal: "", validade: nextBusinessDate(7), resumo: "" };
}

type LeadItem = {
  id: string;
  nome?: string;
  empresa?: string;
  email?: string;
  telefone?: string;
  cpfCnpj?: string;
  cpf?: string;
  cnpj?: string;
  pipelineStage?: string;
  stage?: string;
  potentialValue?: number | null;
  owner?: string;
};

async function loadCommercialItems<T>(url: string, fallbackMessage: string, scope?: AbortSignal): Promise<T[]> {
  const { response, payload: data } = await fetchInboxJson<{ lead?: T; item?: T; items?: T[]; error?: string }>(
    signal => authedFetch(url, { signal: scope ? AbortSignal.any([signal, scope]) : signal, cache: "no-store" }), 15_000);
  if (!response.ok || !data || data.error) throw new Error(data?.error || fallbackMessage);
  if (data.lead) return [data.lead];
  if (data.item) return [data.item];
  if (Array.isArray(data.items)) return data.items;
  throw new Error(fallbackMessage);
}

type BudgetItem = {
  id: string;
  revision?: number;
  deliveryRevision?: string | null;
  titulo?: string;
  leadId?: string;
  leadName?: string;
  status?: string;
  valorTotal?: number;
  validade?: string;
  resumo?: string;
  source?: string;
  commercialDelivery?: {
    state?: "approved_for_delivery" | "sending" | "provider_accepted" | "sent" | "delivered" |
      "projection_pending" | "uncertain" | "needs_attention";
    actionId?: string;
    providerReference?: string;
  };
  deliveryMessage?: { chatId: string; messageId: string; generation: string; state: "sent" | "delivered" };
  versionLinks?: ProposalVersionLink[] | null;
  commercialRevision?: {
    kind?: "counterproposal";
    baseProposalId?: string;
  };
  commercialNegotiation?: {
    status?: string;
    supersededByProposalId?: string;
    draftProposalId?: string;
  };
  updatedAt?: unknown;
};

type FinanceItem = SalesFinanceRecord & {
  descricao?: string;
  categoria?: string;
  leadId?: string;
  leadName?: string;
  meioPagamento?: string;
  billingType?: string;
  dataPagamento?: unknown;
  invoiceUrl?: string;
  bankSlipUrl?: string;
  updatedAt?: unknown;
};

type SaleLookup<T> = { key: string; items: T[]; error?: string; nextCursor?: string | null };

type ChargePreview = {
  chargeId?: string;
  financeId?: string;
  invoiceUrl?: string;
  bankSlipUrl?: string;
  billingType?: string;
  pix?: { payload?: string };
};

type CommercialChargeAction = {
  id: string;
  leadId?: string;
  type?: string;
  status?: string;
  slaState?: string;
  title?: string;
  detail?: string | null;
  amount?: number | null;
  currency?: string | null;
  executionAction?: "issue" | "reconcile" | "wait" | null;
  payload?: {
    billingType?: string | null;
    dueDate?: string | null;
    description?: string | null;
    budgetId?: string | null;
  };
};

type ActiveTab = CommercialSalesTab;
type DrawerMode = "none" | "proposal" | "charge" | "finance";
type CommercialReview = { kind: "proposal"; item: BudgetItem } |
  { kind: "accept_proposal"; item: BudgetItem } |
  { kind: "charge"; item: CommercialChargeAction } |
  { kind: "finance"; item: FinanceItem; status: string };

const BUDGET_STATUSES = proposalCreateStatuses;
const FINANCE_STATUSES = [
  { value: "pendente", label: "Pendente" },
  { value: "pago", label: "Pago" },
  { value: "cancelado", label: "Cancelado" },
];
const FINANCE_FILTERS = [
  ...FINANCE_STATUSES,
  { value: "vencido", label: "Vencido" },
  { value: "estorno_em_andamento", label: "Estorno em andamento" },
  { value: "estornado", label: "Estornado" },
  { value: "due_soon", label: "Vencem em até 5 dias" },
];
const BILLING_TYPES = [
  { value: "PIX", label: "PIX imediato" },
  { value: "BOLETO", label: "Boleto bancário" },
  { value: "CREDIT_CARD", label: "Cartão de crédito" },
];
const CHARGE_CONFIRMED_MESSAGE = "Emissão confirmada. Confira os dados da cobrança no detalhe.";

function formatBillingLabel(value?: string | null) {
  const clean = String(value || "").toUpperCase();
  if (clean === "PIX") return "PIX";
  if (clean === "BOLETO") return "Boleto";
  if (clean === "CREDIT_CARD") return "Cartão";
  return value || "Cobrança";
}

function nextBusinessDate(days = 3) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDay(date);
}

function formatIsoDayPt(value: unknown) {
  if (typeof value !== "string") return toCrmDate(value)?.toLocaleDateString("pt-BR") ?? "—";
  if (!value) return "—";
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString("pt-BR");
}

function budgetTone(status?: string) {
  if (status === "Aprovado") return "green" as const;
  if (status === "Perdido") return "red" as const;
  if (status === "Enviado") return "blue" as const;
  return "neutral" as const;
}

function financeTone(status?: string) {
  if (status === "pago") return "green" as const;
  if (status === "cancelado") return "red" as const;
  if (status === "estornado") return "neutral" as const;
  return "orange" as const;
}

function proposalBadgeTone(budget: BudgetItem) {
  if (supersededProposal(budget)) return "neutral" as const;
  if (expiredProposal(budget)) return "orange" as const;
  return budgetTone(budget.status);
}

function proposalNextStep(budget: BudgetItem) {
  if (supersededProposal(budget)) return "Ver a nova versão";
  if (expiredProposal(budget)) return "Revisar a validade";
  const delivery = budget.commercialDelivery?.state;
  if (delivery === "uncertain" || delivery === "needs_attention") return "Conferir o envio";
  if (delivery === "approved_for_delivery" || delivery === "sending" || delivery === "projection_pending") return "Acompanhar o envio";
  if (budget.status === "Aprovado") return "Conferir cobranças";
  if (budget.status === "Perdido") return "Consultar proposta";
  return budget.status === "Enviado" ? "Acompanhar resposta" : "Revisar proposta";
}

function financeStatusLabel(item: FinanceItem) {
  return FINANCE_FILTERS.find(option => option.value === commercialFinanceStatus(item))?.label ?? "Conferir situação";
}

function paymentLink(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

function canChargeProposal(budget: BudgetItem) {
  return Boolean(budget.leadId && budget.status === "Aprovado" && !supersededProposal(budget) &&
    typeof budget.valorTotal === "number" && budget.valorTotal > 0);
}

export default function ClienteComercialPage() {
  const { tenant } = useClienteTenant();
  const params = useSearchParams();
  const scope = JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole, params.get("leadId"), catalogProposalOffer(params, tenant?.tenantId)]);
  return <CommercialWorkspace key={scope} />;
}

function CommercialWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const leadFromQuery = commercialRecordId(searchParams.get("leadId")) || "";
  const recordFromQuery = commercialRecordId(searchParams.get("recordId"));
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const tenantId = tenant?.tenantId;
  const canOperate = hasCapability("manage_commercial");
  const catalogOffer = catalogProposalOffer(searchParams, tenantId);
  const shouldOpenProposal = canOperate && Boolean(leadFromQuery || catalogOffer) && searchParams.get("create") === "proposal";
  const offerFromQuery = shouldOpenProposal ? catalogOffer : null;
  const catalogBackHref = catalogOffer ? catalogDetailHref(tenantId, catalogOffer, catalogBrowseContext(searchParams)) : null;
  const backLink = commercialReturn(searchParams, tenantId, leadFromQuery, "proposals");

  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [budgets, setBudgets] = useState<BudgetItem[]>([]);
  const [finance, setFinance] = useState<FinanceItem[]>([]);
  const activeTab = shouldOpenProposal ? "proposals" : commercialSalesTabFrom(searchParams);
  const selectionKey = recordFromQuery && !shouldOpenProposal ? JSON.stringify([tenantId, leadFromQuery, activeTab, recordFromQuery]) : null;
  const [proposalLookup, setProposalLookup] = useState<SaleLookup<BudgetItem> | null>(null);
  const [financeLookup, setFinanceLookup] = useState<SaleLookup<FinanceItem> | null>(null);
  const [chargeReviewLookup, setChargeReviewLookup] = useState<SaleLookup<CommercialChargeAction> | null>(null);
  const [moreChargeReviewsLoading, setMoreChargeReviewsLoading] = useState(false);
  const chargeReviewRequest = useRef<AbortController | null>(null);
  const [selectionRefresh, setSelectionRefresh] = useState(0);
  const chargeBudgetId = activeTab === "proposals" && selectionKey ? recordFromQuery : null;
  const chargeLeadId = activeTab === "finance" ? leadFromQuery : null;
  const [focusedCharge, setFocusedCharge] = useState<{ tenantId: string; id: string } | null>(null);
  const linkedChargeId = activeTab === "finance" && !recordFromQuery && searchParams.getAll("chargeId").length === 1
    ? commercialRecordId(searchParams.get("chargeId")) : null;
  const chargeId = linkedChargeId || (activeTab === "finance" && focusedCharge?.tenantId === tenantId ? focusedCharge?.id ?? null : null);
  const chargeReviewKey = tenantId && (chargeBudgetId || activeTab === "finance")
    ? JSON.stringify([tenantId, chargeBudgetId, chargeLeadId, chargeId, selectionRefresh]) : null;
  const currentChargeReviews = chargeReviewLookup?.key === chargeReviewKey ? chargeReviewLookup : null;
  const currentProposal = proposalLookup?.key === selectionKey ? proposalLookup : null;
  const currentFinance = financeLookup?.key === selectionKey ? financeLookup : null;
  const currentRecordLookup = activeTab === "proposals" ? currentProposal : currentFinance;
  const selectedRecord = recordFromQuery && selectionKey && (currentRecordLookup?.items ?? (activeTab === "proposals" ? budgets : finance))
    .some(item => item.id === recordFromQuery && (!leadFromQuery || item.leadId === leadFromQuery))
    ? { kind: activeTab, id: recordFromQuery } : null;
  const routeHasRecord = selectedRecord !== null;
  const [drawerMode, setDrawerMode] = useState<DrawerMode>(shouldOpenProposal ? "proposal" : "none");
  const activeWorkspace = useRef(true);
  const [wide, setWide] = useState(false);
  const [review, setReview] = useState<CommercialReview | null>(null);
  const [payerDocument, setPayerDocument] = useState({ actionId: "", value: "" });
  const [payerError, setPayerError] = useState<string | null>(null);
  const [draftToEdit, setDraftToEdit] = useState<BudgetItem | null>(null);
  const [focusBillingId, setFocusBillingId] = useState<string | null>(null);
  const billingHeading = useRef<HTMLHeadingElement>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const operation = useRef(false);
  const loadVersion = useRef(0);
  const [failedSources, setFailedSources] = useState<string[]>([]);

  const [searches, setSearches] = useState<Record<ActiveTab, string>>({ proposals: "", finance: "" });
  const search = searches[activeTab];
  const deferredSearch = useDeferredValue(search);
  const activeStatus = commercialSalesFilter(activeTab, searchParams.get(commercialSalesFilterKey(activeTab)));
  const today = localDay();
  const upcomingChargeIds = useMemo(() => new Set(upcomingSalesCharges(finance, today).map(({ item }) => item.id)), [finance, today]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingBudget, setSavingBudget] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [proposalRecovery, setProposalRecovery] = useState<ProposalRecovery | null>({ state: "checking" });
  const [proposalRecoveryCheck, setProposalRecoveryCheck] = useState(0);
  const [offerSeed, setOfferSeed] = useState<{ id: string; draft?: ReturnType<typeof catalogProposalDraft>; error?: string } | null>(null);
  const offerRequest = useRef<AbortController | null>(null);
  const budgetSubmission = useRef(false);
  const recoveringDraft = useRef(false);
  const [savingFinance, setSavingFinance] = useState(false);
  const [financeError, setFinanceError] = useState<{ text: string; uncertain?: boolean } | null>(null);
  const [creatingCharge, setCreatingCharge] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [chargePreview, setChargePreview] = useState<ChargePreview | null>(null);

  const [proposalFormView, setProposalFormView] = useState<ProposalFormView | null>(null);
  const [confirmDiscardProposalDraft, setConfirmDiscardProposalDraft] = useState(false);

  const [financeForm, setFinanceForm] = useState({
    leadId: leadFromQuery,
    descricao: "",
    tipo: "Receita",
    categoria: "Receita comercial",
    status: "pendente",
    valor: "",
    vencimento: nextBusinessDate(5),
    meioPagamento: "PIX",
  });

  const [chargeForm, setChargeForm] = useState({
    fromProposal: false,
    leadId: leadFromQuery,
    budgetId: "",
    description: "",
    amount: "",
    dueDate: nextBusinessDate(3),
    billingType: "PIX",
  });

  const load = useCallback(async (refreshSelection = true) => {
    if (!tenantId) return;
    if (refreshSelection) setSelectionRefresh(value => value + 1);
    const version = ++loadVersion.current;
    const isCurrent = () => loadVersion.current === version;
    setLoading(true);
    setError(null);
    const base = `/api/tenant/${tenantId}`;
    let loadedFinance: FinanceItem[] | undefined;
    const sources = [
      {
        label: "clientes",
        load: () => loadCommercialItems<LeadItem>(
          leadFromQuery ? `${base}/leads/${encodeURIComponent(leadFromQuery)}?view=compact` : `${base}/leads`,
          "Falha ao carregar clientes."
        ).then(items => { if (isCurrent()) setLeads(items); }),
      },
      {
        label: "propostas",
        load: () => loadCommercialItems<BudgetItem>(
          leadFromQuery ? `${base}/budgets?${new URLSearchParams({ leadId: leadFromQuery })}` : `${base}/budgets`,
          "Falha ao carregar propostas."
        )
          .then(items => { if (isCurrent()) setBudgets(items.sort(
            (a, b) => (toCrmDate(b.updatedAt)?.getTime() || 0) - (toCrmDate(a.updatedAt)?.getTime() || 0)
          )); }),
      },
      {
        label: "lançamentos",
        load: () => loadCommercialItems<FinanceItem>(`${base}/finance`, "Falha ao carregar lançamentos.")
          .then(items => {
            if (!isCurrent()) return;
            loadedFinance = items.filter(item => !isPlatformSubscriptionFinance(item, tenant?.subscriptionId)).sort(
              (a, b) => (toCrmDate(b.updatedAt)?.getTime() || 0) - (toCrmDate(a.updatedAt)?.getTime() || 0)
            );
            setFinance(loadedFinance);
          }),
      },
    ];
    const results = await Promise.allSettled(sources.map((source) => source.load()));
    if (!isCurrent()) return;
    const failed = sources.filter((_, index) => results[index].status === "rejected").map((source) => source.label);
    setFailedSources(failed);
    setLoading(false);
    return loadedFinance;
  }, [leadFromQuery, tenant?.subscriptionId, tenantId]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (!tenantId || !recordFromQuery || !selectionKey) return;
    const controller = new AbortController();
    const base = `/api/tenant/${encodeURIComponent(tenantId)}`;
    if (activeTab === "proposals") {
      const fallback = "Não foi possível consultar a proposta.";
      void loadCommercialItems<BudgetItem>(`${base}/budgets/${encodeURIComponent(recordFromQuery)}`, fallback, controller.signal)
        .then(items => { if (!controller.signal.aborted) setProposalLookup({ key: selectionKey, items }); })
        .catch(() => { if (!controller.signal.aborted) setProposalLookup({ key: selectionKey, items: [], error: fallback }); });
    }
    const scope = new URLSearchParams({ [activeTab === "finance" ? "recordId" : "budgetId"]: recordFromQuery });
    const fallback = activeTab === "finance" ? "Não foi possível consultar a cobrança." : "Não foi possível consultar os recebimentos da proposta.";
    void loadCommercialItems<FinanceItem>(`${base}/finance?${scope}`, fallback, controller.signal)
      .then(items => {
        if (!controller.signal.aborted) setFinanceLookup({ key: selectionKey,
          items: items.filter(item => !isPlatformSubscriptionFinance(item, tenant?.subscriptionId)) });
      })
      .catch(() => { if (!controller.signal.aborted) setFinanceLookup({ key: selectionKey, items: [], error: fallback }); });
    return () => controller.abort();
  }, [activeTab, recordFromQuery, selectionKey, selectionRefresh, tenant?.subscriptionId, tenantId]);

  const loadChargeReviews = useCallback(async (controller: AbortController, cursor?: string) => {
    if (!tenantId || !chargeReviewKey) return;
    const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/commercial-agent/actions`;
    const params = new URLSearchParams(chargeBudgetId ? { budgetId: chargeBudgetId } : { view: "charge_queue" });
    if (chargeLeadId) params.set("leadId", chargeLeadId);
    if (chargeId) params.set("chargeId", chargeId);
    if (cursor) {
      params.set("cursor", cursor);
      setMoreChargeReviewsLoading(true);
    }
    const fallback = "Não foi possível consultar as revisões de cobrança.";
    try {
      const { response, payload } = await fetchInboxJson<Omit<SaleLookup<CommercialChargeAction>, "key">>(
        signal => authedFetch(`${endpoint}?${params}`, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }), 15_000);
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload?.items)) {
        if (cursor && response.status === 400) {
          setChargeReviewLookup(current => current?.key === chargeReviewKey ? { ...current, nextCursor: null } : current);
        }
        throw new Error(payload?.error || fallback);
      }
      setChargeReviewLookup(current => {
        const items = cursor && current?.key === chargeReviewKey ? current.items : [];
        const byId = new Map(items.map(item => [item.id, item]));
        for (const item of payload.items) byId.set(item.id, item);
        return { key: chargeReviewKey, items: [...byId.values()], nextCursor: payload.nextCursor };
      });
    } catch (cause) {
      if (controller.signal.aborted) return;
      const error = cause instanceof Error ? cause.message : fallback;
      setChargeReviewLookup(current => current?.key === chargeReviewKey ? { ...current, error } : { key: chargeReviewKey, items: [], error });
    } finally {
      if (!controller.signal.aborted) setMoreChargeReviewsLoading(false);
    }
  }, [chargeBudgetId, chargeId, chargeLeadId, chargeReviewKey, tenantId]);

  useEffect(() => {
    const controller = new AbortController();
    chargeReviewRequest.current = controller;
    void loadChargeReviews(controller);
    return () => {
      controller.abort();
      chargeReviewRequest.current = null;
    };
  }, [loadChargeReviews]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1280px)");
    const sync = () => setWide(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const dialog = reviewDialog.current;
    if (review && dialog && !dialog.open) dialog.showModal();
  }, [review]);

  useEffect(() => {
    if (!shouldOpenProposal) return;
    setDrawerMode("proposal");
  }, [shouldOpenProposal]);

  const userId = tenant?.userId;
  useEffect(() => {
    if (drawerMode !== "proposal" || !canOperate || !tenantId || !userId) return;
    const controller = new AbortController();
    const check = async () => {
      setProposalRecovery({ state: "checking" });
      try {
        const requestId = readProposalCreateAttempt(sessionStorage, tenantId, userId);
        if (!requestId) {
          setProposalRecovery(null);
          return;
        }
        const { response, payload } = await fetchInboxJson<ProposalCreateRecovery & { tenantId: string }>(signal => authedFetch(
          `/api/tenant/${encodeURIComponent(tenantId)}/budgets`, {
            headers: { "Idempotency-Key": requestId }, cache: "no-store", signal: AbortSignal.any([signal, controller.signal]),
          }), 12_000);
        if (controller.signal.aborted) return;
        if (response.ok && payload.tenantId === tenantId &&
            (payload.state === "unavailable" || payload.state === "unconfirmed" ||
              (payload.state === "saved" && commercialRecordId(payload.proposalId) && commercialRecordId(payload.leadId) && /^[a-f0-9]{64}$/.test(payload.fingerprint)))) {
          if (payload.state !== "unconfirmed") setProposalError(null);
          setProposalRecovery({ ...payload, requestId });
          return;
        }
        throw new Error("Não foi possível confirmar o salvamento anterior.");
      } catch {
        if (!controller.signal.aborted) setProposalRecovery({ state: "error" });
      }
    };
    void check();
    return () => controller.abort();
  }, [canOperate, drawerMode, proposalRecoveryCheck, tenantId, userId]);

  useEffect(() => {
    activeWorkspace.current = true;
    return () => { activeWorkspace.current = false; };
  }, []);

  const loadOfferSeed = useCallback(async () => {
    if (!tenantId || !offerFromQuery || offerRequest.current) return;
    const controller = new AbortController();
    offerRequest.current = controller;
    setOfferSeed(null);
    try {
      const { response, payload } = await fetchInboxJson<{ items?: CatalogProposalOffer[]; tenantId?: string }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/kb-docs`, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }), 15_000);
      if (controller.signal.aborted) return;
      if (!response.ok || payload.tenantId !== tenantId || !Array.isArray(payload.items)) throw new Error("Não foi possível consultar a oferta. Tente novamente.");
      const match = payload.items.find(item => item.type === "catalog" && item.id === offerFromQuery);
      if (!match) throw new Error("A consulta atual do catálogo não encontrou esta oferta.");
      setOfferSeed({ id: offerFromQuery, draft: catalogProposalDraft(match) });
    } catch (error) {
      if (!controller.signal.aborted) setOfferSeed({ id: offerFromQuery, error: error instanceof Error ? error.message : "Não foi possível consultar a oferta." });
    } finally {
      if (offerRequest.current === controller) offerRequest.current = null;
    }
  }, [offerFromQuery, tenantId]);

  useEffect(() => {
    void loadOfferSeed();
    return () => {
      offerRequest.current?.abort();
      offerRequest.current = null;
    };
  }, [loadOfferSeed]);

  const selectedOffer = offerSeed?.id === offerFromQuery ? offerSeed : null;
  const offerReady = !offerFromQuery || Boolean(selectedOffer?.draft);
  const proposalScopeKey = JSON.stringify([tenantId, userId, offerFromQuery, leadFromQuery]);
  const proposalScope = useMemo(() => tenantId && userId ? { tenantId, userId, offerId: offerFromQuery } : null, [tenantId, userId, offerFromQuery]);
  const currentProposalForm = proposalFormView?.scopeKey === proposalScopeKey ? proposalFormView : null;
  const offerDraft = selectedOffer?.draft;
  const defaultProposal = {
    ...emptyProposalForm(leadFromQuery),
    ...(offerDraft ? { titulo: offerDraft.name.slice(0, 180), valorTotal: offerDraft.amount, resumo: offerDraft.scope } : {}),
  };
  const budgetForm = currentProposalForm?.form ?? defaultProposal;
  const offerAmountPresent = !offerFromQuery || Boolean(budgetForm.valorTotal.trim());

  const activeLeadFilter = useMemo(
    () => (leadFromQuery ? leads.find((lead) => lead.id === leadFromQuery) || null : null),
    [leadFromQuery, leads]
  );

  useEffect(() => {
    if (drawerMode !== "proposal" || !canOperate || !proposalScope || loading || failedSources.includes("clientes") || currentProposalForm) return;
    try {
      const draft = readProposalDraft(sessionStorage, proposalScope, leadFromQuery || undefined);
      const visible = draft && (!draft.form.leadId || leads.some(lead => lead.id === draft.form.leadId));
      setProposalFormView({ scopeKey: proposalScopeKey, form: visible ? draft.form : null, persisted: true });
    } catch {
      setProposalFormView({ scopeKey: proposalScopeKey, form: null, persisted: false });
    }
  }, [canOperate, currentProposalForm, drawerMode, failedSources, leadFromQuery, leads, loading, proposalScope, proposalScopeKey]);

  function rememberProposalForm(form: ProposalDraftForm, attemptId?: string) {
    if (!proposalScope) return;
    let persisted = true;
    try { writeProposalDraft(sessionStorage, proposalScope, form, attemptId); }
    catch { persisted = false; }
    setProposalFormView({ scopeKey: proposalScopeKey, form, persisted });
  }

  function chooseProposalLead(leadId: string) {
    if (!proposalScope || leadId === budgetForm.leadId) return;
    const transferring = !budgetForm.leadId && Boolean(leadId) && currentProposalForm?.form;
    try {
      const saved = readProposalDraft(sessionStorage, proposalScope, leadId);
      rememberProposalForm(saved?.form ?? { ...(transferring ? budgetForm : defaultProposal), leadId }, saved?.attemptId);
      if (transferring && !saved) removeProposalDraft(sessionStorage, proposalScope, "");
    } catch {
      rememberProposalForm({ ...(transferring ? budgetForm : defaultProposal), leadId });
    }
    setConfirmDiscardProposalDraft(false);
  }

  function discardProposalDraft() {
    if (!proposalScope) return;
    try {
      removeProposalDraft(sessionStorage, proposalScope, budgetForm.leadId);
      setProposalFormView({ scopeKey: proposalScopeKey, form: null, persisted: true });
    } catch {
      setProposalError("O navegador não conseguiu descartar o rascunho. Tente novamente.");
    }
    setConfirmDiscardProposalDraft(false);
  }

  function closeProposal() {
    if (budgetSubmission.current || recoveringDraft.current) return;
    offerRequest.current?.abort();
    offerRequest.current = null;
    setDrawerMode("none");
    setProposalError(null);
    setProposalRecovery({ state: "checking" });
    setConfirmDiscardProposalDraft(false);
    clearProposalOrigin();
  }

  function clearProposalOrigin() {
    if (tenantId && offerFromQuery) clearCatalogProposalCreation(tenantId, offerFromQuery);
    else clearCommercialCreation("proposals", leadFromQuery);
  }

  const proposalRecoveryBlocksSave = proposalRecovery !== null && proposalRecovery.state !== "unconfirmed";

  function checkPreviousProposal() {
    setProposalRecovery({ state: "checking" });
    setProposalRecoveryCheck(value => value + 1);
  }

  async function finishProposalRecovery(open: boolean) {
    if (recoveringDraft.current || !tenantId || !userId || !proposalScope || !proposalRecovery ||
        (proposalRecovery.state !== "saved" && proposalRecovery.state !== "unavailable")) return;
    recoveringDraft.current = true;
    setSavingBudget(true);
    try {
      if (proposalRecovery.state === "saved") {
        await clearSavedProposalDrafts(sessionStorage, proposalScope, proposalRecovery);
        if (!activeWorkspace.current) return;
        const savedLocally = readProposalDraft(sessionStorage, proposalScope, budgetForm.leadId);
        if (currentProposalForm?.persisted && !savedLocally) {
          setProposalFormView({ scopeKey: proposalScopeKey, form: null, persisted: true });
        }
      }
      completeProposalCreateAttempt(sessionStorage, tenantId, userId, proposalRecovery.requestId);
    } catch {
      setProposalError("Não foi possível liberar este formulário. Confira o armazenamento do navegador e tente novamente.");
      return;
    } finally {
      recoveringDraft.current = false;
      setSavingBudget(false);
    }
    setProposalError(null);
    if (!open || proposalRecovery.state !== "saved") {
      setProposalRecovery(null);
      return;
    }
    const { leadId, proposalId } = proposalRecovery;
    closeProposal();
    if (leadId === leadFromQuery) {
      setSalesLocation("proposals", { recordId: proposalId, status: "all" });
      void load();
    } else {
      router.push(commercialHref("proposals", { tenantId, leadId, recordId: proposalId }));
    }
  }

  const filteredBudgets = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    return budgets.filter((item) => {
      if (activeTab === "proposals" && activeStatus !== "all" && proposalStatus(item) !== activeStatus) return false;
      if (leadFromQuery && item.leadId !== leadFromQuery) return false;
      if (!term) return true;
      return `${item.titulo || ""} ${item.resumo || ""} ${item.leadName || ""} ${item.status || ""}`
        .toLowerCase()
        .includes(term);
    });
  }, [activeStatus, activeTab, budgets, deferredSearch, leadFromQuery]);

  const filteredFinance = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    return finance.filter((item) => {
      if (activeTab === "finance" && activeStatus !== "all") {
        const matchesStatus = activeStatus === "due_soon" ? upcomingChargeIds.has(item.id) : commercialFinanceStatus(item) === activeStatus;
        if (!matchesStatus) return false;
      }
      if (leadFromQuery && item.leadId !== leadFromQuery) return false;
      if (!term) return true;
      return `${item.descricao || ""} ${item.leadName || ""} ${item.status || ""} ${item.meioPagamento || ""}`
        .toLowerCase()
        .includes(term);
    });
  }, [activeStatus, activeTab, deferredSearch, finance, leadFromQuery, upcomingChargeIds]);

  async function createBudget(event: FormEvent) {
    event.preventDefault();
    if (!budgetForm.leadId || (leadFromQuery && !activeLeadFilter) || !offerReady || !offerAmountPresent) return;
    if (!tenant?.tenantId || !canOperate || budgetSubmission.current) return;
    if (proposalRecoveryBlocksSave || !proposalScope || !currentProposalForm) return;
    budgetSubmission.current = true;
    setSavingBudget(true);
    setError(null);
    setProposalError(null);
    setNotice(null);
    let requestId: string | undefined;
    try {
      requestId = getProposalCreateAttempt(sessionStorage, tenant.tenantId, tenant.userId);
      rememberProposalForm(budgetForm, requestId);
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/budgets`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": requestId },
        body: JSON.stringify({ ...budgetForm, valorTotal: Number(budgetForm.valorTotal || 0) }),
        signal: AbortSignal.timeout(20_000),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        id?: string;
        code?: string;
        existingProposalId?: string;
        existingLeadId?: string;
        fingerprint?: string;
        replayed?: boolean;
        retryProtected?: boolean;
      };
      if (!activeWorkspace.current) return;
      const existingProposalId = commercialRecordId(payload.existingProposalId);
      const existingLeadId = commercialRecordId(payload.existingLeadId);
      if (res.status === 409 && payload.code === "CREATION_REQUEST_CONFLICT" && existingProposalId && existingLeadId &&
          payload.fingerprint && /^[a-f0-9]{64}$/.test(payload.fingerprint)) {
        setProposalRecovery({ state: "saved", requestId, proposalId: existingProposalId, leadId: existingLeadId, fingerprint: payload.fingerprint });
        return;
      }
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao criar proposta.");
      if (!payload.id || payload.retryProtected !== true) {
        throw new Error("Criação sem confirmação segura. Repita a tentativa.");
      }
      removeProposalDraft(sessionStorage, proposalScope, budgetForm.leadId);
      completeProposalCreateAttempt(sessionStorage, tenant.tenantId, tenant.userId, requestId);
      setProposalFormView({ scopeKey: proposalScopeKey, form: null, persisted: true });
      setDrawerMode("none");
      setProposalRecovery({ state: "checking" });
      clearProposalOrigin();
      setSalesLocation("proposals", { recordId: catalogBackHref ? null : payload.id, status: "all" });
      setSearches(current => ({ ...current, proposals: "" }));
      setNotice(payload.replayed ? "A proposta já estava salva." : "Proposta criada e pronta para acompanhamento.");
      await load();
    } catch (err) {
      if (!activeWorkspace.current) return;
      setProposalError(err instanceof DOMException && err.name === "TimeoutError"
        ? "O salvamento demorou mais que o esperado."
        : err instanceof TypeError ? "A conexão falhou durante o salvamento."
        : err instanceof Error ? err.message : "Falha ao criar proposta.");
      if (requestId) checkPreviousProposal();
    } finally {
      budgetSubmission.current = false;
      setSavingBudget(false);
    }
  }

  async function createFinance(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || operation.current) return;
    operation.current = true;
    setSavingFinance(true);
    setError(null);
    setFinanceError(null);
    setNotice(null);
    try {
      const { response, payload } = await fetchInboxJson<{ ok?: boolean; error?: string; id?: string; tenantId?: string }>(signal =>
        authedFetch(`/api/tenant/${tenant.tenantId}/finance`, {
          method: "POST", signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...financeForm, valor: Number(financeForm.valor || 0) }),
        }), 20_000);
      if (!response.ok || payload?.error) {
        if (response.status >= 500) throw new Error("Não foi possível confirmar o lançamento.");
        setFinanceError({ text: payload?.error || "Não foi possível salvar o lançamento. Confira os dados." });
        return;
      }
      const id = commercialRecordId(payload?.id);
      if (payload?.ok !== true || payload.tenantId !== tenant.tenantId || !id) throw new Error("Lançamento sem confirmação.");
      setFinanceForm({
        leadId: leadFromQuery || "",
        descricao: "",
        tipo: "Receita",
        categoria: "Receita comercial",
        status: "pendente",
        valor: "",
        vencimento: nextBusinessDate(5),
        meioPagamento: "PIX",
      });
      setDrawerMode("none");
      setSalesLocation("finance", { recordId: id, status: "all" });
      setSearches(current => ({ ...current, finance: "" }));
      setNotice(financeForm.status === "pago" ? "Recebimento registrado." : "Lançamento registrado.");
      await load();
    } catch {
      await load();
      setFinanceError({ text: "Não foi possível confirmar o lançamento. Confira a lista antes de registrar de novo.", uncertain: true });
    } finally {
      operation.current = false;
      setSavingFinance(false);
    }
  }

  async function updateBudgetStatus(budget: BudgetItem, nextStatus: string) {
    if (!tenant?.tenantId || !canOperate || operation.current) return;
    operation.current = true;
    setError(null); setNotice(null);
    setBusyId(budget.id);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/budgets/${budget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          expectedRevision: budget.revision ?? 0,
          expectedDocumentRevision: budget.deliveryRevision || undefined,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 409) await load();
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar proposta.");
      setNotice(nextStatus === "Aprovado" ? "Aceite registrado." : `Situação da proposta atualizada para ${proposalStatusLabel(nextStatus).toLowerCase()}.`);
      await load();
      if (nextStatus === "Aprovado") setFocusBillingId(budget.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar proposta.");
    } finally {
      operation.current = false;
      setBusyId(null);
    }
  }

  async function approveAndDeliverBudget(budget: BudgetItem) {
    if (!tenant?.tenantId || !canOperate || !budget.deliveryRevision || operation.current) return;
    operation.current = true;
    setBusyId(budget.id); setError(null); setNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/budgets/${budget.id}/deliver`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: budget.deliveryRevision }), signal: AbortSignal.timeout(25_000),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string;
        delivery?: { status?: string } };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao enviar proposta.");
      const status = payload.delivery?.status;
      setNotice(status === "completed" ? "Proposta enviada com recibo do canal."
        : status === "awaiting_approval" ? "Conteúdo congelado; falta a aprovação operacional final."
        : status === "projection_pending" ? "O canal aceitou o envio; o registro interno será reparado sem reenviar."
        : "A proposta foi aprovada, mas o envio precisa de conferência operacional.");
      await load();
    } catch (err) {
      await load();
      setError(err instanceof Error ? err.message : "Falha ao enviar proposta.");
    } finally { operation.current = false; setBusyId(null); }
  }

  async function updateFinanceStatus(financeId: string, nextStatus: string, expectedStatus: string) {
    const item = (currentFinance?.items ?? finance).find(item => item.id === financeId);
    if (!tenant?.tenantId || !canOperate || operation.current || !item || isProviderSalesFinance(item)) return;
    operation.current = true;
    setError(null); setNotice(null);
    setBusyId(financeId);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/finance/${financeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus, expectedStatus }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 409) await load();
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar cobrança.");
      setNotice("Status do pagamento atualizado.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar cobrança.");
    } finally {
      operation.current = false;
      setBusyId(null);
    }
  }

  async function prepareChargeRequest(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || operation.current || !chargeForm.leadId || !(Number(chargeForm.amount) > 0)) return;
    const proposalInView = chargeForm.fromProposal && selectedBudget && chargeForm.budgetId === selectedBudget.id && chargeForm.leadId === selectedBudget.leadId
      ? selectedBudget.id : null;
    if (chargeForm.fromProposal && !proposalInView) {
      setError("Abra a proposta vinculada e confira os dados antes de preparar o pagamento.");
      return;
    }
    if (proposalInView && (!currentChargeReviews || currentChargeReviews.error || linkedChargeActions.length)) {
      setError("Confira as revisões desta proposta antes de preparar a cobrança.");
      return;
    }
    if (chargeForm.budgetId) {
      const budget = chargeableBudgets.find(item => item.id === chargeForm.budgetId && item.leadId === chargeForm.leadId);
      if (!budget || !canChargeProposal(budget) || budget.valorTotal !== Number(chargeForm.amount)) {
        setError("Confira a versão aprovada e o valor da proposta antes de preparar a cobrança.");
        return;
      }
      const records = selectedBudget?.id === budget.id ? linkedFinance : finance;
      const alreadyCharged = records.some(item => item.orcamentoId === budget.id && (isProviderSalesFinance(item) || item.status === "pago"));
      const incomplete = selectedBudget?.id === budget.id ? !currentFinance || Boolean(currentFinance.error) : failedSources.includes("lançamentos");
      if (alreadyCharged || incomplete || (proposalInView && linkedFinance.length > 1)) {
        setError("Confira os lançamentos da proposta antes de preparar outra cobrança.");
        return;
      }
    }
    operation.current = true;
    setCreatingCharge(true);
    setError(null);
    setNotice(null);
    setChargePreview(null);
    const tenantId = tenant.tenantId;
    const pendingProposalId = commercialRecordId(chargeForm.budgetId);
    let awaitingReceipt = true;
    try {
      const res = await authedFetch(`/api/tenant/${tenantId}/commercial-agent/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: chargeForm.leadId,
          budgetId: chargeForm.budgetId || null,
          title: `Cobrança ${formatBillingLabel(chargeForm.billingType)} — ${chargeForm.description || "Comercial"}`,
          detail: chargeForm.description || "Revise valor e vencimento para liberar o link de pagamento.",
          description: chargeForm.description,
          amount: Number(chargeForm.amount || 0),
          dueDate: chargeForm.dueDate,
          billingType: chargeForm.billingType,
        }),
        signal: AbortSignal.timeout(18_000),
      });
      const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; tenantId?: string; error?: string; reused?: boolean; action?: { id?: string; status?: string } };
      if (!res.ok || payload.error || !payload.ok || payload.tenantId !== tenantId || !commercialRecordId(payload.action?.id)) {
        awaitingReceipt = res.ok || res.status >= 500;
        throw new Error(payload.error || "Não foi possível confirmar a preparação da cobrança. Confira as revisões existentes.");
      }
      awaitingReceipt = false;
      setDrawerMode("none");
      if (!proposalInView) {
        const id = commercialRecordId(payload.action?.id);
        if (id) setFocusedCharge({ tenantId: tenant.tenantId, id });
        setSalesLocation("finance", { recordId: null, status: "all" });
      }
      await load();
      if (proposalInView) setFocusBillingId(proposalInView);
      if (payload.action?.status === "executed") setNotice("Esta cobrança já foi emitida. Confira o lançamento vinculado.");
      else if (payload.reused) setNotice("Já havia uma cobrança preparada para esta proposta. Confira o valor, o vencimento e a forma de pagamento salvos.");
      else if (payload.action?.status === "pending_approval") setNotice("Cobrança preparada e aguardando aprovação.");
      else if (activeSalesChargeReview({ type: "review_charge", status: payload.action?.status })) {
        setNotice(proposalInView ? "Confira a situação da cobrança nesta proposta." : "Confira a situação na fila de emissão.");
      } else setError("Esta revisão foi encerrada. Confira os lançamentos antes de preparar outra cobrança.");
    } catch (err) {
      const recovered = awaitingReceipt && pendingProposalId ? await loadCommercialItems<CommercialChargeAction>(
        `/api/tenant/${encodeURIComponent(tenantId)}/commercial-agent/actions?${new URLSearchParams({ budgetId: pendingProposalId })}`,
        "Não foi possível conferir a revisão.",
      ).catch(() => []) : [];
      const matching = recovered.filter(item => item.leadId === chargeForm.leadId && item.payload?.budgetId === pendingProposalId &&
        (activeSalesChargeReview(item) || item.status === "executed"));
      if (matching.length === 1 && pendingProposalId) {
        setDrawerMode("none");
        if (!proposalInView) setSalesLocation("proposals", { recordId: pendingProposalId, status: "all" });
        await load();
        setFocusBillingId(pendingProposalId);
        setNotice("Encontrei a cobrança vinculada. Confira a situação e os dados salvos na proposta.");
      } else {
        await load();
        setError(awaitingReceipt && pendingProposalId
          ? "A preparação ainda está sem confirmação. Confira a proposta antes de tentar novamente."
          : err instanceof Error ? err.message : "Falha ao preparar cobrança.");
      }
    } finally {
      operation.current = false;
      setCreatingCharge(false);
    }
  }

  async function executeApprovedCharge(action: CommercialChargeAction, reconcileOnly = false, cpfCnpj?: string) {
    if (!tenant?.tenantId || !canOperate || operation.current) return;
    operation.current = true;
    setBusyId(action.id);
    setError(null);
    setNotice(null);
    setChargePreview(null);
    let customerFailure: string | null = null;
    try {
      const lead = leads.find((item) => item.id === action.leadId);
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/finance/create-charge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approvalActionId: action.id,
          reconcileOnly,
          leadId: action.leadId,
          budgetId: action.payload?.budgetId || null,
          description: action.payload?.description || action.title,
          amount: action.amount,
          dueDate: action.payload?.dueDate,
          billingType: action.payload?.billingType,
          customerInfo: reconcileOnly ? undefined : { name: lead?.nome, email: lead?.email, phone: lead?.telefone,
            cpfCnpj: normalizeBrazilianDocument(cpfCnpj) || undefined },
        }), signal: AbortSignal.timeout(25_000),
      });
      const payload = (await response.json().catch(() => ({}))) as ChargePreview & { error?: string; code?: string };
      if (!response.ok || payload.error || !payload.chargeId || !payload.financeId) {
        if (payload.code?.startsWith("charge_customer")) customerFailure = payload.error || "Confira os dados do pagador.";
        throw new Error(payload.error || "A emissão ainda não foi confirmada. Confira esta cobrança antes de iniciar outra.");
      }
      setChargePreview(payload);
      setPayerDocument({ actionId: "", value: "" });
      setSalesLocation("finance", { recordId: payload.financeId });
      setNotice(CHARGE_CONFIRMED_MESSAGE);
      await load();
    } catch (err) {
      const budgetId = commercialRecordId(action.payload?.budgetId);
      const [records, linked] = await Promise.all([load(), budgetId ? loadCommercialItems<FinanceItem>(
        `/api/tenant/${encodeURIComponent(tenant.tenantId)}/finance?${new URLSearchParams({ budgetId })}`,
        "Não foi possível conferir a emissão.").catch(() => []) : []]);
      const recovered = [...linked, ...(records ?? [])].find(item => item.commercialAgentActionId === action.id &&
        item.leadId === action.leadId && item.asaasChargeId);
      if (recovered) {
        setSalesLocation("finance", { recordId: recovered.id, status: "all" });
        setNotice(CHARGE_CONFIRMED_MESSAGE);
        return;
      }
      setError(err instanceof TypeError || (err instanceof DOMException && err.name === "TimeoutError")
        ? "A emissão ainda está em verificação. Confira a mesma cobrança na fila antes de começar outra."
        : err instanceof Error ? err.message : "Não foi possível conferir a emissão.");
      if (customerFailure && !reconcileOnly) {
        setReview({ kind: "charge", item: action });
        setPayerError(customerFailure);
      }
    } finally {
      operation.current = false;
      setBusyId(null);
    }
  }

  async function copyValue(key: string, value?: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied(current => current === key ? null : current), 1800);
    } catch { setError("Não foi possível copiar. Selecione o conteúdo e copie manualmente."); }
  }

  function openChargeFromBudget(budget: BudgetItem) {
    if (!canChargeProposal(budget)) return;
    setChargeForm({
      fromProposal: true,
      leadId: budget.leadId || leadFromQuery || "",
      budgetId: budget.id,
      description: budget.titulo || "Proposta comercial",
      amount: budget.valorTotal ? String(Number(budget.valorTotal)) : "",
      dueDate: nextBusinessDate(3),
      billingType: "PIX",
    });
    setDrawerMode("charge");
  }

  function selectRecord(kind: ActiveTab, id: string, trigger?: HTMLButtonElement) {
    detailTrigger.current = trigger || null;
    setSalesLocation(kind, { recordId: id, addHistory: true });
  }

  function closeRecord() {
    const id = selectedRecord?.id;
    setSalesLocation(activeTab, { recordId: null });
    window.requestAnimationFrame(() => {
      const previous = detailTrigger.current;
      const trigger = previous?.isConnected && previous.dataset.saleRecord === id ? previous
        : id ? document.querySelector<HTMLButtonElement>(`[data-sale-record="${CSS.escape(id)}"]`) : null;
      detailTrigger.current = null;
      trigger?.focus();
    });
  }

  function setSalesLocation(tab: ActiveTab, options: { recordId?: string | null; status?: string; addHistory?: boolean }) {
    if (!activeWorkspace.current) return;
    const current = new URL(window.location.href);
    if ((commercialRecordId(current.searchParams.get("leadId")) || "") !== leadFromQuery) return;
    const selectedTenant = current.searchParams.get("tenantId");
    if (selectedTenant && selectedTenant !== tenantId) return;
    const previous = current.pathname + current.search + current.hash;
    if (tenantId) current.searchParams.set("tenantId", tenantId);
    const href = commercialSalesTabHref(current, tab, options);
    if (!href || href === previous) return;
    if (options.addHistory) window.history.pushState(null, "", href);
    else window.history.replaceState(null, "", href);
  }

  function switchTab(tab: ActiveTab) {
    if (tab === activeTab) return;
    detailTrigger.current = null;
    setSalesLocation(tab, { recordId: null, addHistory: true });
  }

  function openNewCharge() {
    setChargeForm({ fromProposal: false, leadId: leadFromQuery, budgetId: "", description: "", amount: "", dueDate: nextBusinessDate(3), billingType: "PIX" });
    setError(null);
    setDrawerMode("charge");
  }

  async function approveChargeDraft(action: CommercialChargeAction) {
    if (!tenantId || !canOperate || operation.current) return;
    operation.current = true;
    setBusyId(action.id); setError(null); setNotice(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenantId}/commercial-agent/actions/${action.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "approved" }),
        signal: AbortSignal.timeout(20_000),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; status?: string };
      if (!response.ok || payload.status !== "approved") {
        await load();
        throw new Error(payload.error || "Confira a situação da aprovação na lista.");
      }
      setChargeReviewLookup(current => current?.key === chargeReviewKey ? {
        ...current, items: current.items.map(item => item.id === action.id ? { ...item, status: "approved" } : item),
      } : current);
      setNotice("Cobrança aprovada. A emissão ainda precisa ser confirmada.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível conferir a aprovação.");
    } finally { operation.current = false; setBusyId(null); }
  }

  const selectedBudget = selectedRecord?.kind === "proposals" ? (currentProposal?.items ?? budgets).find(item => item.id === selectedRecord.id) : undefined;
  const selectedBudgetId = selectedBudget?.id;
  const selectedBudgetStatus = selectedBudget?.status;
  useEffect(() => {
    if (!focusBillingId || loading || drawerMode !== "none") return;
    const frame = requestAnimationFrame(() => {
      if (focusBillingId === selectedBudgetId) {
        if (!billingHeading.current || selectedBudgetStatus !== "Aprovado") return;
        billingHeading.current.focus();
      }
      setFocusBillingId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [drawerMode, focusBillingId, loading, selectedBudgetId, selectedBudgetStatus]);
  const selectedFinance = selectedRecord?.kind === "finance" ? (currentFinance?.items ?? finance).find(item => item.id === selectedRecord.id) : undefined;
  const chargeableBudgets = selectedBudget ? [selectedBudget, ...budgets.filter(item => item.id !== selectedBudget.id)] : budgets;
  const selectedLeadId = selectedBudget?.leadId || selectedFinance?.leadId || leadFromQuery;
  const relatedSaleBack = backLink?.page === "proposals" ? backLink : null;
  const relatedSaleParams = relatedSaleBack && new URLSearchParams(relatedSaleBack.href.split("?")[1]);
  const linkedConversation = backLink?.page === "inbox" && hasModule("inbox") ? backLink.href : undefined;
  const linkedOpportunity = backLink?.page === "crm" ? backLink.href : undefined;
  const saleContext = {
    tenantId, leadId: selectedLeadId, salesTab: activeTab, salesStatus: activeStatus, recordId: selectedRecord?.id,
  };
  const saleReturn = commercialHref("proposals", {
    ...saleContext, returnTo: relatedSaleBack?.href || linkedConversation || linkedOpportunity,
  });

  function relatedSaleHref(salesTab: ActiveTab, recordId: string, leadId: string) {
    let returnTo = saleReturn;
    if (relatedSaleBack && relatedSaleParams) {
      if (relatedSaleParams.get("recordId") === recordId) return relatedSaleBack.href;
      const previousOrigin = commercialReturn(relatedSaleParams, tenantId, leadId, "proposals");
      returnTo = commercialHref("proposals", {
        ...saleContext,
        returnTo: previousOrigin?.page === "crm" || (previousOrigin?.page === "inbox" && hasModule("inbox")) ? previousOrigin.href : undefined,
      });
    }
    return commercialHref("proposals", { tenantId, leadId, salesTab, recordId, returnTo });
  }

  const deliveryMessageHref = tenantId && selectedBudget?.leadId && selectedBudget.deliveryMessage && hasModule("inbox")
    ? proposalDeliveryConversationHref(selectedBudget.deliveryMessage, { tenantId, leadId: selectedBudget.leadId, returnTo: saleReturn })
    : null;
  const deliveryState = selectedBudget?.deliveryMessage?.state ?? selectedBudget?.commercialDelivery?.state;
  const recordCustomerHref = selectedLeadId && commercialHref("crm", { tenantId, leadId: selectedLeadId, returnTo: saleReturn });
  const detailTitle = selectedBudget?.titulo || selectedFinance?.descricao || "Detalhe da venda";
  const detailSubtitle = selectedBudget?.leadName || selectedFinance?.leadName || undefined;
  const selectedProviderFinance = Boolean(selectedFinance && isProviderSalesFinance(selectedFinance));
  const selectedRevenueProjection = Boolean(selectedFinance && isProjectedProposalRevenue(selectedFinance));
  const selectedFinanceStatus = selectedFinance && commercialFinanceStatus(selectedFinance);
  const paidLeadId = commercialRecordId(selectedFinance?.leadId);
  const postSaleHref = selectedFinance?.tipo === "Receita" && selectedFinanceStatus === "pago" && paidLeadId && hasModule("crm")
    ? commercialHref("crm", { tenantId, leadId: paidLeadId, crmPostSale: true, returnTo: saleReturn })
    : null;
  const linkedFinance = selectedBudget ? (currentFinance?.items ?? finance)
    .filter(item => item.orcamentoId === selectedBudget.id && item.leadId === selectedBudget.leadId) : [];
  const linkedProposalId = commercialRecordId(selectedFinance?.orcamentoId);
  const linkedProposalLeadId = commercialRecordId(selectedFinance?.leadId);
  const linkedProposal = selectedFinance?.orcamentoId && selectedFinance.leadId
    ? budgets.find(item => item.id === selectedFinance.orcamentoId && item.leadId === selectedFinance.leadId) : null;
  const versions = selectedBudget?.versionLinks;
  const showsVersionHistory = Boolean(selectedBudget?.commercialRevision?.baseProposalId ||
    selectedBudget?.commercialNegotiation?.draftProposalId || (selectedBudget && supersededProposal(selectedBudget)));
  const financeSummary = useMemo(() => filteredFinance.reduce((totals, row) => {
    if (row.tipo === "Despesa" || typeof row.valor !== "number") return totals;
    const status = commercialFinanceStatus(row);
    if (status === "pago") totals.paid += row.valor;
    if (status === "pendente" || status === "vencido") totals.pending += row.valor;
    return totals;
  }, { paid: 0, pending: 0 }), [filteredFinance]);
  const availableChargeActions = (currentChargeReviews?.items ?? []).filter(action =>
    (!leadFromQuery || leadFromQuery === action.leadId) && activeSalesChargeReview(action));
  const displayedChargeActions = activeTab === "finance" ? availableChargeActions : [];
  const linkedChargeActions = proposalChargeReviews(availableChargeActions, selectedBudget);
  const hasIssuedCharge = linkedFinance.some(item => isProviderSalesFinance(item) || item.status === "pago");
  const hasConfirmedCharge = linkedFinance.some(item => item.asaasChargeId || item.status === "pago");
  const invoiceUrl = paymentLink(selectedFinance?.invoiceUrl);
  const bankSlipUrl = paymentLink(selectedFinance?.bankSlipUrl);
  const selectedPix = chargePreview?.financeId === selectedFinance?.id ? chargePreview?.pix?.payload : undefined;
  const activeStatusLabel = activeStatus === "all" ? null : activeTab === "proposals" ? proposalStatusLabel(activeStatus)
    : FINANCE_FILTERS.find(option => option.value === activeStatus)?.label;
  const rows = activeTab === "proposals" ? filteredBudgets.map(item => ({
    id: item.id, name: item.titulo || "Proposta", caption: item.leadName, value: item.valorTotal,
    date: item.validade, dateLabel: "Válida até", state: proposalStatusLabel(proposalStatus(item)), tone: proposalBadgeTone(item), next: proposalNextStep(item),
  })) : filteredFinance.map(item => {
    const status = commercialFinanceStatus(item);
    return {
      id: item.id, name: item.descricao || "Lançamento", caption: item.leadName || item.categoria, value: item.valor,
      date: isProjectedProposalRevenue(item) ? undefined : item.vencimento, dateLabel: status === "vencido" ? "Venceu em" : "Vence em",
      state: financeStatusLabel(item), tone: financeTone(status),
      next: paymentLink(item.invoiceUrl) && (status === "pendente" || status === "vencido") ? "Ver link de pagamento" : "Ver lançamento",
    };
  });
  const reviewItemName = review?.kind === "proposal" || review?.kind === "accept_proposal" ? review.item.titulo : review?.kind === "charge" ? review.item.title : review?.item.descricao;
  const reviewAmount = review?.kind === "proposal" || review?.kind === "accept_proposal" ? review.item.valorTotal : review?.kind === "charge" ? review.item.amount : review?.item.valor;
  const reviewTitle = review?.kind === "proposal" ? "Aprovar e enviar proposta"
    : review?.kind === "accept_proposal" ? "Registrar aceite da proposta"
    : review?.kind === "charge" ? "Emitir link de pagamento"
    : review?.status === "pago" ? "Registrar pagamento recebido"
    : review?.status === "cancelado" ? "Cancelar lançamento manual" : "Atualizar lançamento manual";
  const reviewConfirmLabel = review?.kind === "proposal" ? "Confirmar envio"
    : review?.kind === "accept_proposal" ? "Confirmar aceite"
    : review?.kind === "charge" ? "Confirmar emissão"
    : review?.status === "pago" ? "Confirmar recebimento" : "Confirmar alteração";

  function confirmReview() {
    if (!review || operation.current) return;
    if (review.kind === "charge") {
      const customer = leads.find(lead => lead.id === review.item.leadId);
      if (!customer?.nome || !customer.email) { setPayerError("Confira o nome e o e-mail no cadastro do cliente antes de emitir."); return; }
      if (payerDocument.value && !isValidBrazilianDocument(payerDocument.value)) {
        setPayerError("Informe um CPF ou CNPJ válido.");
        document.getElementById("charge-payer-document")?.focus();
        return;
      }
    }
    reviewDialog.current?.close();
    if (review.kind === "proposal") void approveAndDeliverBudget(review.item);
    if (review.kind === "accept_proposal") void updateBudgetStatus(review.item, "Aprovado");
    if (review.kind === "charge") void executeApprovedCharge(review.item, false,
      payerDocument.actionId === review.item.id ? payerDocument.value : undefined);
    if (review.kind === "finance") void updateFinanceStatus(review.item.id, review.status, review.item.status?.trim() || "");
  }

  function renderChargeReview(action: CommercialChargeAction, pendingLinks = false) {
    const canReviewEmission = action.executionAction === "issue" || action.status === "approved";
    const canReconcileEmission = action.executionAction === "reconcile" || action.status === "execution_failed";
    return <div key={action.id} className={styles.queueItem}>
      <div>
        <p className="text-sm font-semibold">{action.title || "Cobrança comercial"}</p>
        <p className={styles.muted}>{formatCrmMoney(action.amount)} · {formatBillingLabel(action.payload?.billingType)} · {formatIsoDayPt(action.payload?.dueDate || undefined)}</p>
        <p className={styles.muted}>{action.status === "pending_approval" ? "Aguardando aprovação" : canReviewEmission ? "Aprovada para emissão" : "Emissão em verificação"}</p>
      </div>
      <div className={styles.recordActions}>
        {canOperate ? <CrmButton type="button" disabled={Boolean(busyId) || loading || pendingLinks}
          onClick={() => {
            if (action.status === "pending_approval") void approveChargeDraft(action);
            else if (canReviewEmission) {
              const customer = leads.find(lead => lead.id === action.leadId);
              setPayerDocument(previous => previous.actionId === action.id ? previous : { actionId: action.id,
                value: formatBrazilianDocument(customer?.cpfCnpj || customer?.cpf || customer?.cnpj) });
              setPayerError(null);
              setReview({ kind: "charge", item: action });
            }
            else if (canReconcileEmission) void executeApprovedCharge(action, true);
            else void load();
          }}>
          {busyId === action.id ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
          {action.status === "pending_approval" ? "Aprovar cobrança" : canReviewEmission ? "Revisar emissão" : canReconcileEmission ? "Conferir emissão" : "Atualizar situação"}
        </CrmButton> : null}
        {tenantId && <Link href={supportChargeHelpHref(tenantId, { kind: "review", id: action.id })}
          aria-label="Pedir ajuda com esta cobrança" className="inline-flex min-h-11 items-center rounded-lg px-2 text-xs font-medium text-[var(--cliente-card-text-soft)] hover:underline">
          Pedir ajuda
        </Link>}
      </div>
    </div>;
  }

  const details = (
    <div className={styles.detailBody}>
      {!wide && error ? <p role="alert" className={styles.muted}>{error}</p> : null}
      {!wide && notice ? <CrmNotice tone="green">{notice}</CrmNotice> : null}
      {(relatedSaleBack || linkedConversation || linkedOpportunity || (recordCustomerHref && !postSaleHref)) && <div className={styles.recordActions}>
        {relatedSaleBack && <CrmLinkButton href={relatedSaleBack.href}>{relatedSaleBack.label}</CrmLinkButton>}
        {linkedConversation && <CrmLinkButton href={linkedConversation}>Voltar à conversa</CrmLinkButton>}
        {linkedOpportunity ? <CrmLinkButton href={linkedOpportunity}>Voltar à oportunidade</CrmLinkButton>
          : recordCustomerHref && !postSaleHref && <CrmLinkButton href={recordCustomerHref}><UserRound size={15} aria-hidden="true" /> Ficha do cliente</CrmLinkButton>}
      </div>}
      {selectedBudget ? (
        <>
          <div className={styles.amountLine}>
            <strong>{formatCrmMoney(selectedBudget.valorTotal)}</strong>
            <CrmBadge tone={proposalBadgeTone(selectedBudget)}>{proposalStatusLabel(proposalStatus(selectedBudget))}</CrmBadge>
          </div>
          <dl>
            <div><dt>Validade</dt><dd>{formatIsoDayPt(selectedBudget.validade)}</dd></div>
            {selectedBudget.commercialRevision?.kind === "counterproposal" ? <div><dt>Versão</dt><dd>Contraproposta</dd></div> : null}
            {deliveryState ? (
              <div><dt>Envio</dt><dd>{({
                approved_for_delivery: "Aprovada para envio", sending: "Em andamento", provider_accepted: "Aceito pelo canal",
                sent: "Enviado", delivered: "Entregue", projection_pending: "Aceito pelo canal, aguardando registro",
                uncertain: "Aguardando confirmação", needs_attention: "Precisa de revisão",
              })[deliveryState]}</dd></div>
            ) : null}
          </dl>
          <div className={styles.recordActions}>
            {canOperate && canEditProposalDraft(selectedBudget) ? (
              <CrmButton type="button" tone="primary" disabled={Boolean(busyId) || loading || failedSources.includes("propostas")}
                onClick={() => { setNotice(null); setDraftToEdit(selectedBudget); }}>Editar rascunho</CrmButton>
            ) : null}
            {canOperate && selectedBudget.source === "commercial_os" && selectedBudget.status === "Rascunho" &&
                selectedBudget.deliveryRevision && !selectedBudget.commercialDelivery?.state && !expiredProposal(selectedBudget) && !supersededProposal(selectedBudget) ? (
              <CrmButton type="button" tone="primary" disabled={Boolean(busyId) || loading} onClick={() => setReview({ kind: "proposal", item: selectedBudget })}>Aprovar e enviar</CrmButton>
            ) : null}
            {deliveryMessageHref ? <CrmLinkButton href={deliveryMessageHref}>Ver mensagem enviada</CrmLinkButton>
              : !linkedConversation && selectedBudget.leadId && hasModule("inbox") ? (
              <CrmLinkButton href={commercialHref("inbox", { tenantId, leadId: selectedBudget.leadId })}>Abrir conversa</CrmLinkButton>
            ) : null}
          </div>
          {canOperate && selectedBudget.source !== "commercial_os" && !supersededProposal(selectedBudget) ? (
            <label className={styles.muted}>Situação da proposta
              <CrmSelect aria-label="Situação da proposta" value={selectedBudget.status || "Rascunho"} onChange={event => {
                const status = event.target.value;
                if (status === "Aprovado") setReview({ kind: "accept_proposal", item: selectedBudget });
                else void updateBudgetStatus(selectedBudget, status);
              }}
                disabled={Boolean(busyId) || loading || failedSources.includes("propostas")} className="mt-1 block max-w-full">
                {BUDGET_STATUSES.map(status => <option key={status} value={status}>{proposalStatusLabel(status)}</option>)}
              </CrmSelect>
            </label>
          ) : null}
          {selectedBudget.status === "Aprovado" || linkedFinance.length > 0 || linkedChargeActions.length > 0 ? (
            <section className={styles.detailGroup} aria-labelledby="proposal-charge-title">
              <h3 id="proposal-charge-title" ref={billingHeading} tabIndex={-1}>Cobrança da proposta</h3>
              {linkedFinance.length ? <ul>{linkedFinance.map(item => {
                const leadId = commercialRecordId(item.leadId);
                const label = <>{isProjectedProposalRevenue(item) && item.status === "pendente" ? "A receber" : financeStatusLabel(item)} · {formatCrmMoney(item.valor)} <ChevronRight size={14} aria-hidden="true" /></>;
                return <li key={item.id}>{leadId
                  ? <CrmLinkButton href={relatedSaleHref("finance", item.id, leadId)}>{label}</CrmLinkButton>
                  : <CrmButton type="button" onClick={() => selectRecord("finance", item.id)}>{label}</CrmButton>
                }</li>;
              })}</ul> : <p className={styles.muted}>{currentFinance?.error ??
                (!currentFinance ? "Conferindo recebimentos…" : "Nenhum recebimento vinculado.")}</p>}
              {currentFinance?.error ? <CrmButton type="button" onClick={() => setSelectionRefresh(value => value + 1)}>
                Tentar consultar recebimentos novamente
              </CrmButton> : null}
              {currentChargeReviews?.error && !hasConfirmedCharge ? <div className={styles.recordActions}>
                <p className={styles.muted} role="status">{currentChargeReviews.error}</p>
                <CrmButton type="button" onClick={() => setSelectionRefresh(value => value + 1)}>Consultar revisões novamente</CrmButton>
              </div> : null}
              {!currentChargeReviews && !hasConfirmedCharge ? <p className={styles.muted} role="status">Conferindo revisões de cobrança…</p> : null}
              {linkedFinance.length > 1 && !hasConfirmedCharge ? <p className={styles.muted}>
                Há mais de um lançamento vinculado. Confira os registros antes de preparar a cobrança.
              </p> : null}
              {!hasConfirmedCharge && linkedChargeActions.length > 0 ? (
                <div className="grid gap-2">
                  {linkedChargeActions.map(action => renderChargeReview(action,
                    !canChargeProposal(selectedBudget) || !currentFinance || Boolean(currentFinance.error) || linkedFinance.length > 1))}
                </div>
              ) : null}
              {canOperate && canChargeProposal(selectedBudget) && currentFinance && !currentFinance.error && !hasIssuedCharge &&
                currentChargeReviews && !currentChargeReviews.error && !linkedChargeActions.length && linkedFinance.length < 2 ? (
                <div className={styles.recordActions}>
                  <CrmButton type="button" tone="primary" onClick={() => openChargeFromBudget(selectedBudget)} disabled={loading}>Preparar cobrança</CrmButton>
                </div>
              ) : null}
            </section>
          ) : null}
          {showsVersionHistory ? <section className={styles.detailGroup} aria-label="Versões vinculadas">
            <h3>Versões vinculadas</h3>
            {versions?.length ? <ul>{versions.map(item => <li key={item.id}>
              <CrmButton type="button" onClick={() => selectRecord("proposals", item.id)}>
                {item.relation === "replacement" ? "Ver a nova versão" : item.relation === "draft"
                  ? "Abrir rascunho da contraproposta" : "Ver versão anterior"} <ChevronRight size={14} aria-hidden="true" />
              </CrmButton>
              <p className={styles.muted}>{item.titulo || "Proposta"} · {proposalStatusLabel(proposalStatus(item))}
                {typeof item.valorTotal === "number" ? ` · ${formatCrmMoney(item.valorTotal)}` : ""}
              </p>
            </li>)}</ul> : versions === null ? <>
              <p className={styles.muted} role="status">Não foi possível consultar as versões vinculadas.</p>
              <CrmButton type="button" onClick={() => setSelectionRefresh(value => value + 1)}>Tentar novamente</CrmButton>
            </> : <p className={styles.muted} role="status">
              {versions ? "Nenhuma versão vinculada disponível para consulta." : "Conferindo as versões vinculadas…"}
            </p>}
          </section> : null}
          {selectedBudget.resumo ? <section className={styles.detailGroup}>
            <div className={styles.headingLine}>
              <h3>Escopo e condições</h3>
              {!supersededProposal(selectedBudget) ? <CrmButton type="button" onClick={() => void copyValue(`budget-${selectedBudget.id}`, [selectedBudget.titulo,
                formatCrmMoney(selectedBudget.valorTotal), selectedBudget.validade && `Validade ${formatIsoDayPt(selectedBudget.validade)}`, selectedBudget.resumo].filter(Boolean).join("\n"))}>
                {copied === `budget-${selectedBudget.id}` ? "Copiado" : "Copiar proposta"}
              </CrmButton> : null}
            </div>
            <p className={styles.docText}>{selectedBudget.resumo}</p>
          </section> : null}
        </>
      ) : selectedFinance ? (
        <>
          <div className={styles.amountLine}>
            <strong>{formatCrmMoney(selectedFinance.valor)}</strong><CrmBadge tone={financeTone(selectedFinanceStatus)}>{financeStatusLabel(selectedFinance)}</CrmBadge>
          </div>
          <dl>
            {!selectedRevenueProjection ? <div><dt>Vencimento</dt><dd>{formatIsoDayPt(selectedFinance.vencimento)}</dd></div> : null}
            {selectedFinance.dataPagamento && selectedFinance.status === "pago" ? <div><dt>Data do recebimento</dt><dd>{formatIsoDayPt(selectedFinance.dataPagamento)}</dd></div> : null}
            {!selectedRevenueProjection || selectedFinance.meioPagamento ? <div><dt>Forma de pagamento</dt><dd>{formatBillingLabel(selectedFinance.billingType || selectedFinance.meioPagamento)}</dd></div> : null}
            <div><dt>Origem</dt><dd>{selectedFinance.asaasChargeId ? "Asaas" : selectedRevenueProjection ? "Aceite da proposta" : "Lançamento manual"}</dd></div>
          </dl>
          {selectedRevenueProjection && selectedFinance.status === "pendente" && !selectedProviderFinance ? (
            <p className={styles.muted}>O aceite criou um valor a receber.
              {canOperate && linkedProposal && canChargeProposal(linkedProposal) ? " Você pode preparar um link de pagamento na proposta vinculada." : ""}
            </p>
          ) : null}
          {(postSaleHref || (linkedProposalId && linkedProposalLeadId && relatedSaleParams?.get("recordId") !== linkedProposalId)) ? <div className={styles.recordActions}>
            {postSaleHref && <CrmLinkButton href={postSaleHref} tone="primary">Ver pós-venda</CrmLinkButton>}
            {linkedProposalId && linkedProposalLeadId && relatedSaleParams?.get("recordId") !== linkedProposalId &&
              <CrmLinkButton href={relatedSaleHref("proposals", linkedProposalId, linkedProposalLeadId)}>Ver proposta vinculada</CrmLinkButton>}
          </div> : null}
          {(invoiceUrl || bankSlipUrl || selectedPix) && selectedFinanceStatus !== "cancelado" &&
            selectedFinanceStatus !== "estornado" && selectedFinanceStatus !== "estorno_em_andamento" ? (
            <section className={styles.detailGroup}>
              <h3>Pagamento</h3>
              <div className={styles.recordActions}>
                {invoiceUrl ? <><CrmLinkButton href={invoiceUrl} target="_blank"><ExternalLink size={14} aria-hidden="true" /> Abrir fatura</CrmLinkButton>
                  <CrmButton type="button" onClick={() => void copyValue(`link-${selectedFinance.id}`, invoiceUrl)}>{copied === `link-${selectedFinance.id}` ? "Copiado" : "Copiar link"}</CrmButton></> : null}
                {bankSlipUrl ? <CrmLinkButton href={bankSlipUrl} target="_blank">Abrir boleto</CrmLinkButton> : null}
              </div>
              {selectedPix ? <CopyBox label="Pix copia e cola" value={selectedPix} copied={copied === "pix"} onCopy={() => void copyValue("pix", selectedPix)} /> : null}
            </section>
          ) : null}
          {selectedProviderFinance ? <p className={styles.muted}>{selectedFinance.asaasChargeId
            ? "A situação acompanha a confirmação do Asaas."
            : "Acompanhe a confirmação na fila de emissão."}</p> : canOperate ? (
            <label className={styles.muted}>Situação do recebimento
              <CrmSelect value={selectedFinance.status || "pendente"} disabled={Boolean(busyId) || loading}
                onChange={event => setReview({ kind: "finance", item: selectedFinance, status: event.target.value })} className="mt-1 block max-w-full">
                {FINANCE_STATUSES.map(status => <option key={status.value} value={status.value}>{status.label}</option>)}
              </CrmSelect>
            </label>
          ) : null}
          {tenantId && selectedFinance.tipo === "Receita" ? <div className={styles.recordActions}>
            <CrmLinkButton href={supportChargeHelpHref(tenantId, { kind: "finance", id: selectedFinance.id })}>
              Pedir ajuda com esta cobrança
            </CrmLinkButton>
          </div> : null}
        </>
      ) : <CrmEmpty title={loading ? "Carregando detalhes…" : "Registro indisponível"} />}
    </div>
  );

  return (
    <CrmWorkspace className={styles.workspace}>
      <header className={styles.header}>
        <h1>Propostas e cobranças</h1>
        <div className={styles.headerActions}>
          <nav className={styles.tabs} aria-label="Visões de vendas">
            <button type="button" aria-pressed={activeTab === "proposals"} onClick={() => switchTab("proposals")}><FileText size={14} aria-hidden="true" />Propostas</button>
            <button type="button" aria-pressed={activeTab === "finance"} onClick={() => switchTab("finance")}><Receipt size={14} aria-hidden="true" />Cobranças</button>
          </nav>
          {canOperate ? <CrmButton type="button" tone="primary" onClick={activeTab === "finance" ? openNewCharge : () => {
            setError(null); setDrawerMode("proposal");
          }}><Plus size={15} aria-hidden="true" />{activeTab === "finance" ? "Nova cobrança" : "Nova proposta"}</CrmButton> : null}
        </div>
      </header>

      {catalogBackHref && drawerMode !== "proposal" ? <CrmLinkButton href={catalogBackHref}>Voltar à ficha da oferta</CrmLinkButton> : null}
      {failedSources.length ? <div role="status"><CrmNotice tone="red">Falha ao carregar: {failedSources.join(", ")}. <button type="button" className="underline" onClick={() => void load()}>Tentar novamente</button></CrmNotice></div> : null}
      {selectionKey && !routeHasRecord ? <div role="status"><CrmNotice>{currentRecordLookup?.error ??
        (!currentRecordLookup ? "Carregando o registro vinculado…" : "Este registro está indisponível nesta consulta.")}
        {currentRecordLookup?.error ? <> <button type="button" className="underline" onClick={() => setSelectionRefresh(value => value + 1)}>Tentar novamente</button></> : null}
      </CrmNotice></div> : null}
      {error && (wide || !selectedRecord || drawerMode !== "none") ? <CrmNotice tone="red">{error}</CrmNotice> : null}
      {notice && (wide || !selectedRecord || drawerMode !== "none") ? <CrmNotice tone="green">{notice}</CrmNotice> : null}

      {leadFromQuery ? <CrmPanel className={styles.context}>
        <CrmAvatar name={activeLeadFilter?.nome || "Cliente selecionado"} subtitle={activeLeadFilter?.empresa || activeLeadFilter?.telefone || activeLeadFilter?.email} />
        <div className={styles.recordActions}>
          {backLink && !(selectedRecord && relatedSaleBack) && (backLink.page !== "inbox" || hasModule("inbox")) ?
            <CrmLinkButton href={backLink.href}>{backLink.label}</CrmLinkButton> : null}
          {backLink?.page !== "crm" && recordCustomerHref && !selectedRecord ? <CrmLinkButton href={recordCustomerHref}><UserRound size={15} aria-hidden="true" /> Ficha do cliente</CrmLinkButton> : null}
          <CrmLinkButton href={commercialHref("proposals", { tenantId, salesTab: activeTab })}>Ver todos os clientes</CrmLinkButton>
        </div>
      </CrmPanel> : null}

      {activeTab === "finance" && (!currentChargeReviews || currentChargeReviews.error || currentChargeReviews.nextCursor || linkedChargeId || displayedChargeActions.length > 0) ? <CrmPanel className={styles.queue}>
        <h2>Fila de emissão</h2>
        {!currentChargeReviews ? <p className={styles.muted} role="status">Consultando revisões de cobrança…</p> : null}
        {currentChargeReviews?.error ? <div className={styles.recordActions}>
          <p className={styles.muted} role="status">{currentChargeReviews.error}</p>
          <CrmButton type="button" onClick={() => setSelectionRefresh(value => value + 1)}>Consultar revisões novamente</CrmButton>
        </div> : null}
        {linkedChargeId && currentChargeReviews && !currentChargeReviews.error && !displayedChargeActions.some(item => item.id === linkedChargeId) ? (
          <p className={styles.muted}>Esta revisão já saiu da fila ou está indisponível. Confira os lançamentos vinculados à proposta.</p>
        ) : null}
        {displayedChargeActions.map(action => renderChargeReview(action))}
        {currentChargeReviews?.nextCursor ? <div className={styles.recordActions}>
          <CrmButton type="button" style={{ minHeight: 44 }} disabled={moreChargeReviewsLoading || Boolean(busyId)} onClick={() => {
            if (chargeReviewRequest.current && currentChargeReviews.nextCursor) void loadChargeReviews(chargeReviewRequest.current, currentChargeReviews.nextCursor);
          }}>{moreChargeReviewsLoading ? "Consultando…" : displayedChargeActions.length ? "Ver mais cobranças" : "Continuar consulta"}</CrmButton>
        </div> : null}
      </CrmPanel> : null}

      <div className={wide && (selectedRecord || activeTab === "finance") ? styles.boardWithDetail : undefined}>
        <CrmPanel padded={false} className={styles.listPanel}>
          <div className={styles.toolbar}>
            <div className={styles.search}>
              <Search size={16} aria-hidden="true" />
              <CrmInput type="search" aria-label={activeTab === "proposals" ? "Buscar propostas" : "Buscar cobranças"} value={search}
                onChange={event => setSearches(current => ({ ...current, [activeTab]: event.target.value }))} placeholder={activeTab === "proposals" ? "Buscar proposta" : "Buscar cobrança"} />
            </div>
            <div className={styles.recordActions}>
              <details className={styles.filter}>
                <summary><SlidersHorizontal size={14} aria-hidden="true" />Filtros{activeStatus !== "all" ? " (1)" : ""}</summary>
                <div className={styles.menuOptions}>
                  <label>Situação<CrmSelect value={activeStatus} onChange={event => {
                    setSalesLocation(activeTab, { recordId: null, status: event.target.value, addHistory: true });
                    const menu = event.currentTarget.closest("details");
                    menu?.removeAttribute("open");
                    menu?.querySelector("summary")?.focus();
                  }}>
                    <option value="all">Todas as situações</option>
                    {activeTab === "proposals" ? [...BUDGET_STATUSES, "Substituída", "Vencida"].map(status => <option key={status} value={status}>{proposalStatusLabel(status)}</option>)
                      : FINANCE_FILTERS.map(status => <option key={status.value} value={status.value}>{status.label}</option>)}
                  </CrmSelect></label>
                </div>
              </details>
              <details className={styles.actionsMenu}>
                <summary aria-label="Mais opções" title="Mais opções"><Ellipsis size={17} aria-hidden="true" /></summary>
                <div className={styles.menuOptions}>
                  <CrmButton type="button" onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); void load(); }} disabled={loading}><RefreshCw size={14} aria-hidden="true" />Atualizar</CrmButton>
                  {activeTab === "finance" && canOperate ? <CrmButton type="button" onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); setError(null); setDrawerMode("finance"); }}>Registrar manualmente</CrmButton> : null}
                </div>
              </details>
            </div>
          </div>
          {activeStatusLabel && <div className={styles.currentFilter}>
            <span>{activeStatusLabel}</span>
            <button type="button" onClick={() => setSalesLocation(activeTab, { recordId: null, status: "all", addHistory: true })}
              aria-label="Limpar filtro"><X size={14} aria-hidden="true" /></button>
          </div>}
          <div className={styles.tableHead} aria-hidden="true">
            <span>{activeTab === "proposals" ? "Proposta e cliente" : "Lançamento e cliente"}</span><span>Situação</span><span>Valor</span>
            <span>{activeTab === "proposals" ? "Validade" : "Vencimento"}</span><span>Próximo passo</span><span />
          </div>
          {rows.length ? <div>
            {rows.map(row => <button key={row.id} type="button" className={styles.row}
              data-sale-record={row.id}
              aria-current={selectedRecord?.kind === activeTab && selectedRecord.id === row.id ? "true" : undefined}
              onClick={event => selectRecord(activeTab, row.id, event.currentTarget)}>
              <span className={styles.recordName}><strong>{row.name}</strong>{row.caption ? <small>{row.caption}</small> : null}</span>
              <span className={styles.recordState}><CrmBadge tone={row.tone}>{row.state}</CrmBadge></span>
              <span className={styles.recordValue}>{formatCrmMoney(row.value)}</span>
              <span className={styles.recordDate}>{row.date && <span className={styles.datePrefix}>{row.dateLabel} </span>}{formatIsoDayPt(row.date)}</span>
              <span className={styles.recordNext}>{row.next}</span>
              <ChevronRight className={styles.chevron} size={16} aria-hidden="true" />
            </button>)}
          </div> : <div className="p-5"><CrmEmpty title={loading ? "Carregando registros…" : failedSources.includes(activeTab === "proposals" ? "propostas" : "lançamentos")
            ? "Registros indisponíveis nesta consulta" : activeStatus === "due_soon" && !search ? "Nenhuma cobrança vence nos próximos 5 dias nesta lista"
              : activeStatus !== "all" || search ? "Nenhum resultado para esta busca"
              : activeTab === "proposals" ? "Nenhuma proposta cadastrada" : "Nenhuma cobrança registrada"} /></div>}
        </CrmPanel>

        {wide && selectedRecord ? <aside className={styles.detailColumn} aria-label="Detalhe da venda">
          <CrmPanel padded={false} className={styles.detailPanel}>
            <header className={styles.detailHeader}>
              <div className={styles.detailHeadingText}><h2 className={styles.detailTitle}>{detailTitle}</h2>{detailSubtitle ? <p className={styles.muted}>{detailSubtitle}</p> : null}</div>
              <CrmButton type="button" aria-label="Fechar detalhe" onClick={closeRecord}><X size={15} aria-hidden="true" /></CrmButton>
            </header>
            {details}
          </CrmPanel>
        </aside> : activeTab === "finance" ? <CrmPanel padded={false} className={styles.detailPanel}>
          <div className={styles.detailBody}>
            <h2 className={styles.detailTitle}>Receitas nesta lista</h2>
            {failedSources.includes("lançamentos") ? <p className={styles.muted}>Resumo indisponível nesta consulta.</p> : <dl>
              <div><dt>A receber</dt><dd>{formatCrmMoney(financeSummary.pending)}</dd></div>
              <div><dt>Pagamentos registrados</dt><dd>{formatCrmMoney(financeSummary.paid)}</dd></div>
            </dl>}
          </div>
        </CrmPanel> : null}
      </div>

      <CustomerProfileDrawer open={!wide && Boolean(selectedRecord) && drawerMode === "none"} onClose={closeRecord}
        title={detailTitle} subtitle={detailSubtitle} scrollKey={selectedRecord?.id}>
        {details}
      </CustomerProfileDrawer>
      {tenantId && canOperate && draftToEdit && selectedBudget?.id === draftToEdit.id ? (
        <ProposalDraftEditor key={draftToEdit.id} tenantId={tenantId} item={draftToEdit}
          onClose={refresh => { setDraftToEdit(null); if (refresh) void load(); }}
          onSaved={() => {
            setDraftToEdit(null);
            setNotice("Rascunho salvo.");
            setSelectionRefresh(value => value + 1);
            void load();
          }} />
      ) : null}
      <dialog ref={reviewDialog} className={styles.review} aria-labelledby="sales-review-title" onClose={() => { setReview(null); setPayerError(null); }} onKeyDown={event => event.stopPropagation()}>
        {review ? <>
          <h2 id="sales-review-title" className={styles.detailTitle}>{reviewTitle}</h2>
          <p className="mt-2 text-sm font-medium">{reviewItemName} · {formatCrmMoney(reviewAmount)}</p>
          {review.kind === "proposal" ? <>
            <p className={`${styles.muted} mt-2`}>{review.item.leadName || "Cliente vinculado"} · Validade {formatIsoDayPt(review.item.validade)}</p>
            {review.item.resumo ? <p className={`${styles.docText} mt-2`}>{review.item.resumo}</p> : null}
          </> : review.kind === "accept_proposal" ? (
            <p className={`${styles.muted} mt-2`}>Confirme se {review.item.leadName || "o cliente"} aceitou a proposta. O aceite vincula um valor a receber à venda. O link de pagamento é preparado em uma etapa separada.</p>
          ) : review.kind === "charge" ? (<>
            <p className={`${styles.muted} mt-2`}>{formatBillingLabel(review.item.payload?.billingType)} · Vencimento {formatIsoDayPt(review.item.payload?.dueDate || undefined)}</p>
            <div className="mt-4 min-w-0 space-y-1">
              <p className="text-xs font-medium">Pagador</p>
              <p className="break-words text-sm">{leads.find(lead => lead.id === review.item.leadId)?.nome || "Cliente vinculado"}</p>
              <p className={`${styles.muted} break-all`}>{leads.find(lead => lead.id === review.item.leadId)?.email || "E-mail não informado"}</p>
            </div>
            <label htmlFor="charge-payer-document" className="mt-4 block text-xs font-medium">CPF ou CNPJ do pagador</label>
            <CrmInput id="charge-payer-document" className="mt-1 w-full" type="text" autoCapitalize="characters" autoComplete="off" maxLength={18}
              value={payerDocument.actionId === review.item.id ? payerDocument.value : ""} aria-describedby="charge-payer-help"
              aria-invalid={Boolean(payerDocument.value && !isValidBrazilianDocument(payerDocument.value))}
              onChange={event => { setPayerDocument({ actionId: review.item.id, value: formatBrazilianDocument(event.target.value) }); setPayerError(null); }} />
            <p id="charge-payer-help" className={`${styles.muted} mt-1`}>Necessário apenas se o pagador ainda não estiver cadastrado.</p>
            {payerError ? <p role="alert" className="mt-2 text-sm text-[var(--cliente-danger)]">{payerError}</p> : null}
          </>
          ) : review.status === "pago" ? (
            <p className={`${styles.muted} mt-2`}>Confirme se o cliente já pagou. A Cyprian vai registrar o valor como recebido.</p>
          ) : <p className={`${styles.muted} mt-2`}>{financeStatusLabel(review.item)} → {financeStatusLabel({ ...review.item, status: review.status })}</p>}
          <div className={styles.recordActions}>
            <CrmButton type="button" autoFocus onClick={() => reviewDialog.current?.close()}>Voltar</CrmButton>
            <CrmButton type="button" tone="primary" onClick={confirmReview}>{reviewConfirmLabel}</CrmButton>
          </div>
        </> : null}
      </dialog>

      {/* Gaveta: Nova Proposta */}
      <CustomerProfileDrawer
        open={drawerMode === "proposal"}
        onClose={closeProposal}
        title="Nova proposta comercial"
        subtitle="Você pode começar com um rascunho."
        footer={
          <div className="flex justify-end gap-2">
            <CrmButton type="button" onClick={closeProposal} disabled={savingBudget}>
              Fechar
            </CrmButton>
            <CrmButton
              form="budget-create-form"
              type="submit"
              tone="primary"
              disabled={!canOperate || savingBudget || !currentProposalForm || proposalRecoveryBlocksSave || !budgetForm.titulo.trim() || !budgetForm.leadId ||
                (!!leadFromQuery && !activeLeadFilter) || !offerReady || !offerAmountPresent}
            >
              {savingBudget ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              {proposalRecovery?.state === "unconfirmed" ? "Tentar salvar" : "Salvar proposta"}
            </CrmButton>
          </div>
        }
      >
        <form id="budget-create-form" onSubmit={createBudget} className="space-y-3.5">
          {proposalError ? <div role="alert"><CrmNotice tone="red">{proposalError}</CrmNotice></div> : null}
          {proposalRecovery?.state === "checking" ? (
            <p role="status" className="text-sm text-[var(--cliente-card-text-soft)]">Conferindo o salvamento anterior…</p>
          ) : null}
          {proposalRecovery?.state === "error" || proposalRecovery?.state === "unconfirmed" ? (
            <CrmNotice tone={proposalRecovery.state === "error" ? "red" : "blue"}>
              <p role="status">{proposalRecovery.state === "error" ? "Não conseguimos conferir o salvamento anterior. Tente novamente para continuar."
                : "Ainda não encontramos uma proposta salva para esta tentativa. Revise o formulário antes de tentar salvar."}</p>
              <CrmButton type="button" className="mt-2" onClick={checkPreviousProposal} disabled={savingBudget}>Conferir novamente</CrmButton>
            </CrmNotice>
          ) : null}
          {proposalRecovery?.state === "saved" || proposalRecovery?.state === "unavailable" ? (
            <CrmNotice tone={proposalRecovery.state === "saved" ? "green" : "blue"}>
              <p role="status">{proposalRecovery.state === "unavailable" ? "A proposta anterior foi salva e está indisponível para sua conta."
                : budgetForm.leadId && budgetForm.leadId !== proposalRecovery.leadId ? "A tentativa anterior salvou uma proposta para outro cliente."
                : "A tentativa anterior já salvou esta proposta."}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {proposalRecovery.state === "saved" ? (
                  <CrmButton type="button" tone="primary" disabled={savingBudget} onClick={() => void finishProposalRecovery(true)}>Abrir proposta salva</CrmButton>
                ) : null}
                <CrmButton type="button" disabled={savingBudget} onClick={() => void finishProposalRecovery(false)}>Criar outra proposta</CrmButton>
              </div>
            </CrmNotice>
          ) : null}
          {offerFromQuery ? <div className="rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-sm">
            {offerDraft ? <p>Oferta escolhida <strong className="break-words">{offerDraft.name}</strong>. Revise o valor e as condições desta proposta antes de salvar.</p>
              : selectedOffer?.error ? <><p role="alert">{selectedOffer.error}</p><CrmButton type="button" className="mt-2" onClick={() => void loadOfferSeed()}>Tentar de novo</CrmButton></>
                : <p role="status">Conferindo a oferta no catálogo…</p>}
            {offerDraft && !offerDraft.amount ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Informe o valor final combinado em reais.</p> : null}
            {catalogBackHref ? <Link href={catalogBackHref} className="mt-2 inline-flex min-h-8 items-center text-xs font-semibold underline">Voltar à ficha da oferta</Link> : null}
          </div> : null}
          {leadFromQuery && !activeLeadFilter ? (
            <CrmNotice tone={loading ? "blue" : "red"}>
              {loading ? "Carregando o cliente vinculado…" : "O cliente vinculado está indisponível. Feche o formulário e tente carregar a página novamente."}
            </CrmNotice>
          ) : null}
          <div>
            <label htmlFor="proposal-lead" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Cliente</label>
            <LeadSelect
              id="proposal-lead"
              leads={leads}
              value={budgetForm.leadId}
              onChange={chooseProposalLead}
              disabled={!canOperate || !currentProposalForm || !!leadFromQuery || savingBudget}
            />
          </div>
          <div>
            <label htmlFor="proposal-title" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Título da proposta</label>
            <CrmInput
              id="proposal-title"
              autoFocus
              value={budgetForm.titulo}
              onChange={(event) => rememberProposalForm({ ...budgetForm, titulo: event.target.value })}
              disabled={!canOperate || !currentProposalForm || !offerReady || savingBudget}
              maxLength={180}
              placeholder="Ex.: Plano Comercial Anual / Pedido Atacado"
              className="w-full"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="proposal-amount" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Valor total (R$)</label>
              <CrmInput
                id="proposal-amount"
                type="number"
                min="0"
                step="0.01"
                value={budgetForm.valorTotal}
                onChange={(event) => rememberProposalForm({ ...budgetForm, valorTotal: event.target.value })}
                disabled={!canOperate || !currentProposalForm || !offerReady || savingBudget}
                required={Boolean(offerFromQuery)}
                placeholder="0,00"
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="proposal-expiration" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Validade</label>
              <CrmInput
                id="proposal-expiration"
                type="date"
                value={budgetForm.validade}
                onChange={(event) => rememberProposalForm({ ...budgetForm, validade: event.target.value })}
                disabled={!canOperate || !currentProposalForm || !offerReady || savingBudget}
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="proposal-status" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Status inicial</label>
              <CrmSelect
                id="proposal-status"
                value={budgetForm.status}
                onChange={(event) => rememberProposalForm({ ...budgetForm, status: event.target.value })}
                disabled={!canOperate || !currentProposalForm || !offerReady || savingBudget}
                className="w-full"
              >
                {BUDGET_STATUSES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </CrmSelect>
            </div>
          </div>
          <div>
            <label htmlFor="proposal-scope" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Escopo e condições</label>
            <CrmTextarea
              id="proposal-scope"
              value={budgetForm.resumo}
              onChange={(event) => rememberProposalForm({ ...budgetForm, resumo: event.target.value })}
              disabled={!canOperate || !currentProposalForm || !offerReady || savingBudget}
              maxLength={4000}
              placeholder="Itens inclusos, prazo de entrega e condições de pagamento..."
              rows={4}
              className="w-full"
            />
          </div>
          {currentProposalForm?.form ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[var(--cliente-card-text-soft)]" role="status">
                {currentProposalForm.persisted ? "Rascunho guardado nesta aba." : "O navegador não conseguiu guardar os campos. Mantenha esta tela aberta."}
              </p>
              <CrmButton type="button" disabled={savingBudget} onClick={() => setConfirmDiscardProposalDraft(true)}>Descartar rascunho</CrmButton>
            </div>
          ) : null}
          {confirmDiscardProposalDraft ? (
            <CrmNotice>
              <p>Descartar os campos deste rascunho?</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <CrmButton type="button" onClick={() => setConfirmDiscardProposalDraft(false)}>Manter rascunho</CrmButton>
                <CrmButton type="button" disabled={savingBudget || !canOperate} onClick={discardProposalDraft}>Descartar campos</CrmButton>
              </div>
            </CrmNotice>
          ) : null}
        </form>
      </CustomerProfileDrawer>

      {/* Gaveta: Gerar PIX / Cobrança */}
      <CustomerProfileDrawer
        open={drawerMode === "charge"}
        onClose={() => { if (!creatingCharge) setDrawerMode("none"); }}
        title="Preparar cobrança"
        subtitle="Confira cliente, valor, vencimento e forma de pagamento antes de enviar para aprovação."
        footer={
          <div className="flex justify-end gap-2">
            <CrmButton type="button" onClick={() => setDrawerMode("none")} disabled={creatingCharge}>
              Cancelar
            </CrmButton>
            <CrmButton
              form="charge-create-form"
              type="submit"
              tone="primary"
              disabled={!canOperate || creatingCharge || !chargeForm.leadId || !(Number(chargeForm.amount) > 0)}
            >
              {creatingCharge ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <QrCode className="h-3.5 w-3.5" />}
              Preparar cobrança
            </CrmButton>
          </div>
        }
      >
        <form id="charge-create-form" onSubmit={prepareChargeRequest} className="space-y-3.5">
          {error ? <CrmNotice tone="red">{error}</CrmNotice> : null}
          <div>
            <label htmlFor="charge-client" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Cliente</label>
            <LeadSelect
              id="charge-client"
              leads={leads}
              value={chargeForm.leadId}
              onChange={(leadId) => setChargeForm(c => ({ ...c, leadId, budgetId: "", amount: c.budgetId ? "" : c.amount, description: c.budgetId ? "" : c.description }))}
              disabled={!canOperate || creatingCharge || Boolean(leadFromQuery) || chargeForm.fromProposal}
            />
          </div>
          <div>
            <label htmlFor="charge-proposal" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">
              {chargeForm.fromProposal ? "Proposta vinculada" : "Vincular a uma proposta (opcional)"}
            </label>
            <CrmSelect
              id="charge-proposal"
              value={chargeForm.budgetId}
              onChange={(event) => {
                const budget = chargeableBudgets.find((item) => item.id === event.target.value);
                setChargeForm((c) => ({
                  ...c,
                  budgetId: event.target.value,
                  description: budget?.titulo || (c.budgetId ? "" : c.description),
                  amount: budget?.valorTotal ? String(Number(budget.valorTotal)) : c.budgetId ? "" : c.amount,
                }));
              }}
              disabled={!canOperate || creatingCharge || !chargeForm.leadId || chargeForm.fromProposal}
              className="w-full"
            >
              <option value="">Cobrança avulsa</option>
              {chargeableBudgets
                .filter(item => item.leadId === chargeForm.leadId && canChargeProposal(item))
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.titulo || "Proposta"} — {formatCrmMoney(item.valorTotal)}
                  </option>
                ))}
            </CrmSelect>
          </div>
          <div>
            <label htmlFor="charge-description" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Descrição na cobrança</label>
            <CrmInput
              id="charge-description"
              value={chargeForm.description}
              onChange={(event) => setChargeForm((c) => ({ ...c, description: event.target.value }))}
              disabled={!canOperate || creatingCharge}
              placeholder="Ex.: Entrada Pedido #104 / Mensalidade"
              className="w-full"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="charge-amount" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Valor (R$)</label>
              <CrmInput
                id="charge-amount"
                type="number"
                min="0"
                step="0.01"
                value={chargeForm.amount}
                onChange={(event) => setChargeForm((c) => ({ ...c, amount: event.target.value }))}
                disabled={!canOperate || creatingCharge}
                readOnly={Boolean(chargeForm.budgetId)}
                placeholder="0,00"
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="charge-date" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Vencimento</label>
              <CrmInput
                id="charge-date"
                type="date"
                value={chargeForm.dueDate}
                onChange={(event) => setChargeForm((c) => ({ ...c, dueDate: event.target.value }))}
                disabled={!canOperate || creatingCharge}
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="charge-billing" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Forma de pagamento</label>
              <CrmSelect
                id="charge-billing"
                value={chargeForm.billingType}
                onChange={(event) => setChargeForm((c) => ({ ...c, billingType: event.target.value }))}
                disabled={!canOperate || creatingCharge}
                className="w-full"
              >
                {BILLING_TYPES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </CrmSelect>
            </div>
          </div>
        </form>
      </CustomerProfileDrawer>

      {/* Gaveta: Lançamento Manual */}
      <CustomerProfileDrawer
        open={drawerMode === "finance"}
        onClose={() => { if (!savingFinance) setDrawerMode("none"); }}
        title="Registrar recebimento manual"
        subtitle="Adicione um pagamento direto, transferência ou parcela combinada fora do link automático."
        footer={
          <div className="flex justify-end gap-2">
            <CrmButton type="button" onClick={() => setDrawerMode("none")} disabled={savingFinance}>
              Cancelar
            </CrmButton>
            <CrmButton
              form="finance-create-form"
              type="submit"
              tone="primary"
              disabled={!canOperate || savingFinance || !financeForm.descricao.trim()}
            >
              {savingFinance ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Receipt className="h-3.5 w-3.5" />}
              Registrar
            </CrmButton>
          </div>
        }
      >
        <form id="finance-create-form" onSubmit={createFinance} className="space-y-3.5">
          {financeError ? <div role="alert" className="space-y-2">
            <CrmNotice tone="red">{financeError.text}</CrmNotice>
            {financeError.uncertain && <CrmButton type="button" onClick={() => {
              setDrawerMode("none");
              setSalesLocation("finance", { recordId: null, status: "all" });
              setSearches(current => ({ ...current, finance: "" }));
            }}>Conferir lista de cobranças</CrmButton>}
          </div> : null}
          <div>
            <label htmlFor="finance-lead" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Cliente</label>
            <LeadSelect
              id="finance-lead"
              leads={leads}
              value={financeForm.leadId}
              onChange={(leadId) => setFinanceForm((c) => ({ ...c, leadId }))}
              disabled={!canOperate || Boolean(leadFromQuery) || savingFinance}
            />
          </div>
          <div>
            <label htmlFor="finance-description" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Descrição</label>
            <CrmInput
              id="finance-description"
              value={financeForm.descricao}
              onChange={(event) => setFinanceForm((c) => ({ ...c, descricao: event.target.value }))}
              disabled={!canOperate || savingFinance}
              placeholder="Ex.: Sinal pago via PIX direto"
              className="w-full"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="finance-amount" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Valor (R$)</label>
              <CrmInput
                id="finance-amount"
                type="number"
                min="0.01"
                step="0.01"
                required
                value={financeForm.valor}
                onChange={(event) => setFinanceForm((c) => ({ ...c, valor: event.target.value }))}
                disabled={!canOperate || savingFinance}
                placeholder="0,00"
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="finance-due-date" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Vencimento / Data</label>
              <CrmInput
                id="finance-due-date"
                type="date"
                value={financeForm.vencimento}
                onChange={(event) => setFinanceForm((c) => ({ ...c, vencimento: event.target.value }))}
                disabled={!canOperate || savingFinance}
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="finance-status" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Situação</label>
              <CrmSelect
                id="finance-status"
                value={financeForm.status}
                onChange={(event) => setFinanceForm((c) => ({ ...c, status: event.target.value }))}
                disabled={!canOperate || savingFinance}
                className="w-full"
              >
                {FINANCE_STATUSES.map((st) => (
                  <option key={st.value} value={st.value}>
                    {st.label}
                  </option>
                ))}
              </CrmSelect>
            </div>
          </div>
          <div>
            <label htmlFor="finance-payment" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Meio de pagamento</label>
            <CrmInput
              id="finance-payment"
              value={financeForm.meioPagamento}
              onChange={(event) => setFinanceForm((c) => ({ ...c, meioPagamento: event.target.value }))}
              disabled={!canOperate}
              placeholder="PIX, Cartão, Transferência..."
              className="w-full"
            />
          </div>
        </form>
      </CustomerProfileDrawer>
    </CrmWorkspace>
  );
}

function LeadSelect({
  id,
  leads,
  value,
  onChange,
  disabled,
}: {
  id?: string;
  leads: LeadItem[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <CrmSelect id={id} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} className="w-full">
      <option value="">Selecionar cliente</option>
      {leads.map((lead) => (
        <option key={lead.id} value={lead.id}>
          {lead.nome || "Cliente"} {lead.empresa ? `· ${lead.empresa}` : ""}
        </option>
      ))}
    </CrmSelect>
  );
}

function CopyBox({
  label,
  value,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="flex flex-col justify-between rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-2.5">
      <div>
        <p className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[var(--cliente-card-text-soft)]">
          {label}
        </p>
        <p className="mt-1 line-clamp-2 break-all text-[11.5px] text-[var(--cliente-card-text)]">{value}</p>
      </div>
      <CrmButton type="button" onClick={onCopy} className="mt-2 w-full">
        <Copy className="h-3.5 w-3.5" />
        {copied ? "Copiado!" : "Copiar"}
      </CrmButton>
    </div>
  );
}
