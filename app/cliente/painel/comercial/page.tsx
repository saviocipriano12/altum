"use client";

import Link from "next/link";
import { FormEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquareText,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  Search,
  UserRound,
  X,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { StatStrip } from "@/app/cliente/painel/components/ui";
import {
  CrmAvatar,
  CrmBadge,
  CrmButton,
  CrmEmpty,
  CrmHero,
  CrmInput,
  CrmLinkButton,
  CrmNotice,
  CrmPanel,
  CrmSectionTitle,
  CrmSelect,
  CrmTextarea,
  CrmWorkspace,
  formatCrmDate,
  formatCrmMoney,
  toCrmDate,
} from "@/app/cliente/painel/components/crm-workspace";
import { getPipelineStageLabel } from "@/lib/pipeline";
import { clearCommercialCreation, commercialHref, commercialRecordId, commercialReturn } from "@/lib/client-commercial-navigation";
import { getProposalCreateAttempt, completeProposalCreateAttempt } from "@/lib/proposal-create-attempt";
import { catalogBrowseContext, catalogDetailHref, catalogProposalOffer, clearCatalogProposalCreation } from "@/lib/client-catalog-navigation";
import { catalogProposalDraft, type CatalogProposalOffer } from "@/lib/client-catalog-proposal";
import { fetchInboxJson } from "@/lib/inbox-request";

type LeadItem = {
  id: string;
  nome?: string;
  empresa?: string;
  email?: string;
  telefone?: string;
  pipelineStage?: string;
  stage?: string;
  potentialValue?: number | null;
  owner?: string;
};

async function loadCommercialItems<T>(url: string, fallbackMessage: string): Promise<T[]> {
  const response = await authedFetch(url, { signal: AbortSignal.timeout(15_000) });
  const data = (await response.json().catch(() => ({}))) as { lead?: T; items?: T[]; error?: string };
  if (!response.ok || data.error) throw new Error(data.error || fallbackMessage);
  if (data.lead) return [data.lead];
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
  commercialRevision?: {
    kind?: "counterproposal";
    baseProposalId?: string;
  };
  commercialNegotiation?: {
    status?: string;
    supersededByProposalId?: string;
  };
  updatedAt?: unknown;
};

type FinanceItem = {
  id: string;
  descricao?: string;
  tipo?: string;
  categoria?: string;
  status?: string;
  valor?: number;
  leadId?: string;
  leadName?: string;
  vencimento?: string;
  meioPagamento?: string;
  billingType?: string;
  invoiceUrl?: string;
  bankSlipUrl?: string;
  updatedAt?: unknown;
};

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
  title?: string;
  detail?: string | null;
  amount?: number | null;
  currency?: string | null;
  payload?: {
    billingType?: string | null;
    dueDate?: string | null;
    description?: string | null;
    budgetId?: string | null;
  };
};

type ActiveTab = "proposals" | "finance";
type DrawerMode = "none" | "proposal" | "charge" | "finance";

const BUDGET_STATUSES = ["Rascunho", "Enviado", "Aprovado", "Perdido"];
const FINANCE_STATUSES = [
  { value: "pendente", label: "Pendente" },
  { value: "pago", label: "Pago" },
  { value: "cancelado", label: "Cancelado" },
];
const BILLING_TYPES = [
  { value: "PIX", label: "PIX imediato" },
  { value: "BOLETO", label: "Boleto bancário" },
  { value: "CREDIT_CARD", label: "Cartão de crédito" },
];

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
  return date.toISOString().split("T")[0];
}

function formatIsoDayPt(value?: string) {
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
  return "orange" as const;
}

export default function ClienteComercialPage() {
  const { tenant } = useClienteTenant();
  const params = useSearchParams();
  const scope = JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole, params.get("leadId"), catalogProposalOffer(params, tenant?.tenantId)]);
  return <CommercialWorkspace key={scope} />;
}

function CommercialWorkspace() {
  const searchParams = useSearchParams();
  const leadFromQuery = commercialRecordId(searchParams.get("leadId")) || "";
  const { tenant, hasCapability } = useClienteTenant();
  const tenantId = tenant?.tenantId;
  const canOperate = hasCapability("manage_commercial");
  const catalogOffer = catalogProposalOffer(searchParams, tenantId);
  const shouldOpenProposal = canOperate && Boolean(leadFromQuery || catalogOffer) && searchParams.get("create") === "proposal";
  const offerFromQuery = shouldOpenProposal ? catalogOffer : null;
  const catalogBackHref = catalogOffer ? catalogDetailHref(tenantId, catalogOffer, catalogBrowseContext(searchParams)) : null;
  const backLink = commercialReturn(searchParams, tenantId, leadFromQuery);

  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [budgets, setBudgets] = useState<BudgetItem[]>([]);
  const [finance, setFinance] = useState<FinanceItem[]>([]);
  const [chargeActions, setChargeActions] = useState<CommercialChargeAction[]>([]);
  const [activeTab, setActiveTab] = useState<ActiveTab>("proposals");
  const [drawerMode, setDrawerMode] = useState<DrawerMode>(shouldOpenProposal ? "proposal" : "none");

  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [budgetStatus, setBudgetStatus] = useState("all");
  const [financeStatus, setFinanceStatus] = useState("all");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingBudget, setSavingBudget] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [offerSeed, setOfferSeed] = useState<{ id: string; name?: string; error?: string; amountRequired?: boolean } | null>(null);
  const offerRequest = useRef<AbortController | null>(null);
  const budgetSubmission = useRef(false);
  const [savingFinance, setSavingFinance] = useState(false);
  const [creatingCharge, setCreatingCharge] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [chargePreview, setChargePreview] = useState<ChargePreview | null>(null);

  const [budgetForm, setBudgetForm] = useState({
    leadId: leadFromQuery,
    titulo: "",
    tipo: "Projeto unico",
    status: "Rascunho",
    valorTotal: "",
    validade: nextBusinessDate(7),
    resumo: "",
  });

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
    leadId: leadFromQuery,
    budgetId: "",
    description: "",
    amount: "",
    dueDate: nextBusinessDate(3),
    billingType: "PIX",
  });

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setError(null);
    const base = `/api/tenant/${tenantId}`;
    const sources = [
      {
        label: "clientes",
        load: () => loadCommercialItems<LeadItem>(
          leadFromQuery ? `${base}/leads/${encodeURIComponent(leadFromQuery)}?view=compact` : `${base}/leads`,
          "Falha ao carregar clientes."
        ).then(setLeads),
      },
      {
        label: "propostas",
        load: () => loadCommercialItems<BudgetItem>(`${base}/budgets`, "Falha ao carregar propostas.")
          .then((items) => setBudgets(items.sort(
            (a, b) => (toCrmDate(b.updatedAt)?.getTime() || 0) - (toCrmDate(a.updatedAt)?.getTime() || 0)
          ))),
      },
      {
        label: "lançamentos",
        load: () => loadCommercialItems<FinanceItem>(`${base}/finance`, "Falha ao carregar lançamentos.")
          .then((items) => setFinance(items.sort(
            (a, b) => (toCrmDate(b.updatedAt)?.getTime() || 0) - (toCrmDate(a.updatedAt)?.getTime() || 0)
          ))),
      },
      {
        label: "revisões de cobrança",
        load: () => loadCommercialItems<CommercialChargeAction>(`${base}/commercial-agent/actions`, "Falha ao carregar revisões de cobrança.")
          .then((items) => setChargeActions(items.filter(
            (item) => item.type === "review_charge" && ["approved", "execution_failed"].includes(item.status || "")
          ))),
      },
    ];
    const results = await Promise.allSettled(sources.map((source) => source.load()));
    const failed = sources.filter((_, index) => results[index].status === "rejected").map((source) => source.label);
    if (failed.length) setError(`Falha ao carregar: ${failed.join(", ")}. Atualize a lista para tentar novamente.`);
    setLoading(false);
  }, [leadFromQuery, tenantId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!shouldOpenProposal) return;
    setActiveTab("proposals");
    setDrawerMode("proposal");
  }, [shouldOpenProposal]);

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
      const draft = catalogProposalDraft(match);
      setBudgetForm(current => ({ ...current, titulo: draft.name, valorTotal: draft.amount, resumo: draft.scope }));
      setOfferSeed({ id: offerFromQuery, name: draft.name, amountRequired: draft.amount === "" });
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
  const offerReady = !offerFromQuery || Boolean(selectedOffer?.name);
  const offerAmountPresent = !offerFromQuery || Boolean(budgetForm.valorTotal.trim());

  const activeLeadFilter = useMemo(
    () => (leadFromQuery ? leads.find((lead) => lead.id === leadFromQuery) || null : null),
    [leadFromQuery, leads]
  );

  function closeProposal() {
    if (budgetSubmission.current) return;
    offerRequest.current?.abort();
    offerRequest.current = null;
    setDrawerMode("none");
    setProposalError(null);
    if (offerFromQuery) {
      setBudgetForm(current => ({ ...current, titulo: "", valorTotal: "", resumo: "" }));
    }
    clearProposalOrigin();
  }

  function clearProposalOrigin() {
    if (tenantId && offerFromQuery) clearCatalogProposalCreation(tenantId, offerFromQuery);
    else clearCommercialCreation("proposals", leadFromQuery);
  }

  const openNegotiationValue = useMemo(
    () =>
      budgets
        .filter((item) => item.status === "Enviado" || item.status === "Rascunho")
        .reduce((sum, item) => sum + Number(item.valorTotal || 0), 0),
    [budgets]
  );
  const approvedValue = useMemo(
    () => budgets.filter((item) => item.status === "Aprovado").reduce((sum, item) => sum + Number(item.valorTotal || 0), 0),
    [budgets]
  );
  const pendingFinance = useMemo(
    () => finance.filter((item) => item.status === "pendente").reduce((sum, item) => sum + Number(item.valor || 0), 0),
    [finance]
  );
  const sentBudgetsCount = useMemo(() => budgets.filter((item) => item.status === "Enviado").length, [budgets]);

  const filteredBudgets = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    return budgets.filter((item) => {
      if (budgetStatus !== "all" && item.status !== budgetStatus) return false;
      if (leadFromQuery && item.leadId !== leadFromQuery) return false;
      if (!term) return true;
      return `${item.titulo || ""} ${item.resumo || ""} ${item.leadName || ""} ${item.status || ""}`
        .toLowerCase()
        .includes(term);
    });
  }, [budgetStatus, budgets, deferredSearch, leadFromQuery]);

  const filteredFinance = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    return finance.filter((item) => {
      if (financeStatus !== "all" && item.status !== financeStatus) return false;
      if (leadFromQuery && item.leadId !== leadFromQuery) return false;
      if (!term) return true;
      return `${item.descricao || ""} ${item.leadName || ""} ${item.status || ""} ${item.meioPagamento || ""}`
        .toLowerCase()
        .includes(term);
    });
  }, [deferredSearch, finance, financeStatus, leadFromQuery]);

  async function createBudget(event: FormEvent) {
    event.preventDefault();
    if (!budgetForm.leadId || (leadFromQuery && !activeLeadFilter) || !offerReady || !offerAmountPresent) return;
    if (!tenant?.tenantId || !canOperate || budgetSubmission.current) return;
    budgetSubmission.current = true;
    setSavingBudget(true);
    setError(null);
    setProposalError(null);
    setNotice(null);
    try {
      const requestId = getProposalCreateAttempt(sessionStorage, tenant.tenantId, tenant.userId);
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
        retryProtected?: boolean;
      };
      if (res.status === 409 && payload.code === "CREATION_REQUEST_CONFLICT" && payload.existingProposalId) {
        completeProposalCreateAttempt(sessionStorage, tenant.tenantId, tenant.userId, requestId);
        setDrawerMode("none");
        clearProposalOrigin();
        setActiveTab("proposals");
        await load();
        setError("A tentativa anterior já criou esta proposta. Confira a lista antes de criar outra.");
        return;
      }
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao criar proposta.");
      if (!payload.id || payload.retryProtected !== true) {
        throw new Error("Criação sem confirmação segura. Repita a tentativa.");
      }
      completeProposalCreateAttempt(sessionStorage, tenant.tenantId, tenant.userId, requestId);
      setBudgetForm({
        leadId: leadFromQuery || "",
        titulo: "",
        tipo: "Projeto unico",
        status: "Rascunho",
        valorTotal: "",
        validade: nextBusinessDate(7),
        resumo: "",
      });
      setDrawerMode("none");
      clearProposalOrigin();
      setActiveTab("proposals");
      setBudgetStatus("all");
      setSearch("");
      setNotice("Proposta criada e pronta para acompanhamento.");
      await load();
    } catch (err) {
      setProposalError(err instanceof DOMException && err.name === "TimeoutError"
        ? "A criação demorou mais que o esperado. Tente novamente para conferir o resultado."
        : err instanceof Error ? err.message : "Falha ao criar proposta.");
    } finally {
      budgetSubmission.current = false;
      setSavingBudget(false);
    }
  }

  async function createFinance(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate) return;
    setSavingFinance(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/finance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...financeForm, valor: Number(financeForm.valor || 0) }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao registrar lançamento.");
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
      setActiveTab("finance");
      setNotice("Recebimento registrado.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao registrar lançamento.");
    } finally {
      setSavingFinance(false);
    }
  }

  async function updateBudgetStatus(budgetId: string, nextStatus: string) {
    if (!tenant?.tenantId || !canOperate) return;
    setBusyId(budgetId);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/budgets/${budgetId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          expectedRevision: budgets.find((item) => item.id === budgetId)?.revision ?? 0,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar proposta.");
      setNotice(`Proposta marcada como ${nextStatus}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar proposta.");
    } finally {
      setBusyId(null);
    }
  }

  async function approveAndDeliverBudget(budget: BudgetItem) {
    if (!tenant?.tenantId || !canOperate || !budget.deliveryRevision) return;
    if (!window.confirm("Você revisou título, resumo, valor, validade e destinatário desta proposta? O conteúdo exibido será enviado ao cliente.")) return;
    setBusyId(budget.id); setError(null); setNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/budgets/${budget.id}/deliver`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: budget.deliveryRevision }),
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
      setError(err instanceof Error ? err.message : "Falha ao enviar proposta.");
    } finally { setBusyId(null); }
  }

  async function updateFinanceStatus(financeId: string, nextStatus: string) {
    if (!tenant?.tenantId || !canOperate) return;
    setBusyId(financeId);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/finance/${financeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar cobrança.");
      setNotice("Status do pagamento atualizado.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar cobrança.");
    } finally {
      setBusyId(null);
    }
  }

  async function prepareChargeRequest(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate) return;
    setCreatingCharge(true);
    setError(null);
    setNotice(null);
    setChargePreview(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/commercial-agent/actions`, {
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
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao preparar cobrança.");
      setDrawerMode("none");
      setNotice("Cobrança pronta para confirmação acima antes de gerar o link oficial.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao preparar cobrança.");
    } finally {
      setCreatingCharge(false);
    }
  }

  async function executeApprovedCharge(action: CommercialChargeAction) {
    if (!tenant?.tenantId || !canOperate) return;
    setBusyId(action.id);
    setError(null);
    setNotice(null);
    setChargePreview(null);
    try {
      const lead = leads.find((item) => item.id === action.leadId);
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/finance/create-charge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approvalActionId: action.id,
          leadId: action.leadId,
          budgetId: action.payload?.budgetId || null,
          description: action.payload?.description || action.title,
          amount: action.amount,
          dueDate: action.payload?.dueDate,
          billingType: action.payload?.billingType,
          customerInfo: { name: lead?.nome, email: lead?.email, phone: lead?.telefone },
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as ChargePreview & { error?: string };
      if (!response.ok || payload.error) throw new Error(payload.error || "Falha ao gerar link de cobrança.");
      setChargePreview(payload);
      setNotice("Link de cobrança emitido e salvo nos recebimentos!");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao gerar link de cobrança.");
    } finally {
      setBusyId(null);
    }
  }

  async function copyValue(key: string, value?: string) {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) return;
    await navigator.clipboard.writeText(value);
    setCopied(key);
    setTimeout(() => setCopied((current) => (current === key ? null : current)), 1800);
  }

  function openChargeFromBudget(budget: BudgetItem) {
    setChargeForm({
      leadId: budget.leadId || leadFromQuery || "",
      budgetId: budget.id,
      description: budget.titulo || "Proposta comercial",
      amount: budget.valorTotal ? String(Number(budget.valorTotal)) : "",
      dueDate: budget.validade || nextBusinessDate(3),
      billingType: "PIX",
    });
    setDrawerMode("charge");
  }

  return (
    <CrmWorkspace>
      <CrmHero
        active="Propostas"
        eyebrow="Clientes & Negócios"
        title="Propostas e cobranças"
        description="Envie propostas claras, acompanhe aprovações e gere PIX ou link de pagamento sem sair do cliente."
        actions={
          <>
            {catalogBackHref && drawerMode !== "proposal" ? <CrmLinkButton href={catalogBackHref}>Voltar à ficha da oferta</CrmLinkButton> : null}
            <CrmButton type="button" onClick={() => void load()}>
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Atualizar
            </CrmButton>
            {canOperate ? (
              <>
                <CrmButton
                  type="button"
                  onClick={() => {
                    setChargeForm((current) => ({ ...current, leadId: leadFromQuery || current.leadId }));
                    setDrawerMode("charge");
                  }}
                >
                  <QrCode className="h-3.5 w-3.5" />
                  Gerar PIX / Cobrança
                </CrmButton>
                <CrmButton
                  type="button"
                  tone="primary"
                  onClick={() => {
                    setBudgetForm((current) => ({ ...current, leadId: leadFromQuery || current.leadId }));
                    setDrawerMode("proposal");
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Nova proposta
                </CrmButton>
              </>
            ) : null}
          </>
        }
      />

      <StatStrip
        items={[
          {
            label: "Em negociação",
            value: formatCrmMoney(openNegotiationValue),
            subvalue: `${sentBudgetsCount} enviada(s)`,
            tone: "info",
          },
          {
            label: "Propostas aprovadas",
            value: formatCrmMoney(approvedValue),
            tone: "success",
          },
          {
            label: "A receber",
            value: formatCrmMoney(pendingFinance),
            tone: pendingFinance > 0 ? "warning" : "neutral",
          },
          {
            label: "Total de propostas",
            value: String(budgets.length),
          },
        ]}
      />

      {error ? <CrmNotice tone="red">{error}</CrmNotice> : null}
      {notice ? <CrmNotice tone="green">{notice}</CrmNotice> : null}

      {/* Filtro ativo por cliente vindo da Conversa ou Ficha */}
      {leadFromQuery ? (
        <CrmPanel className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="flex items-center gap-2.5">
            <CrmAvatar
              name={activeLeadFilter?.nome || "Cliente selecionado"}
              subtitle={activeLeadFilter?.empresa || activeLeadFilter?.telefone || activeLeadFilter?.email}
            />
            {activeLeadFilter ? (
              <CrmBadge tone="blue">
                {getPipelineStageLabel(activeLeadFilter.pipelineStage || activeLeadFilter.stage || "captado")}
              </CrmBadge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {backLink ? <CrmLinkButton href={backLink.href}>
              <MessageSquareText className="h-3.5 w-3.5" />
              {backLink.label}
            </CrmLinkButton> : <CrmLinkButton href={commercialHref("inbox", { tenantId, leadId: leadFromQuery })}>
              <MessageSquareText className="h-3.5 w-3.5" />
              Conversa
            </CrmLinkButton>}
            {backLink?.page !== "crm" && <CrmLinkButton href={commercialHref("crm", { tenantId, leadId: leadFromQuery, returnTo: backLink?.href })}>
              <UserRound className="h-3.5 w-3.5" />
              Ficha
            </CrmLinkButton>}
            <CrmLinkButton href={commercialHref("proposals", { tenantId })}>
              <X className="h-3.5 w-3.5" />
              Ver todos os clientes
            </CrmLinkButton>
          </div>
        </CrmPanel>
      ) : null}

      {/* Links gerados na sessão (PIX Copia e Cola / Link / Boleto) */}
      {chargePreview ? (
        <CrmPanel className="border-[color:color-mix(in_srgb,var(--cliente-success)_30%,var(--cliente-border))] bg-[var(--cliente-success-soft)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--cliente-card-text)]">
              <CheckCircle2 className="h-4 w-4 text-[var(--cliente-success)]" />
              Link de pagamento pronto para enviar ao cliente
            </div>
            <button
              type="button"
              onClick={() => setChargePreview(null)}
              className="text-[11.5px] font-medium text-[var(--cliente-card-text-soft)] hover:text-[var(--cliente-card-text)]"
            >
              Fechar
            </button>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {chargePreview.invoiceUrl ? (
              <CopyBox
                label="Link de pagamento"
                value={chargePreview.invoiceUrl}
                copied={copied === "invoice"}
                onCopy={() => void copyValue("invoice", chargePreview.invoiceUrl)}
              />
            ) : null}
            {chargePreview.pix?.payload ? (
              <CopyBox
                label="PIX Copia e Cola"
                value={chargePreview.pix.payload}
                copied={copied === "pix"}
                onCopy={() => void copyValue("pix", chargePreview.pix?.payload)}
              />
            ) : null}
            {chargePreview.bankSlipUrl ? (
              <CopyBox
                label="Boleto"
                value={chargePreview.bankSlipUrl}
                copied={copied === "bankSlip"}
                onCopy={() => void copyValue("bankSlip", chargePreview.bankSlipUrl)}
              />
            ) : null}
          </div>
        </CrmPanel>
      ) : null}

      {/* Cobranças aguardando confirmação humana antes de emitir no Asaas */}
      {chargeActions.length > 0 ? (
        <CrmPanel className="space-y-2.5 p-3.5">
          <CrmSectionTitle
            eyebrow="Confirmação rápida"
            title="Cobranças prontas para gerar link"
            description="Confirme os valores abaixo para emitir o PIX, boleto ou link oficial."
          />
          <div className="grid gap-2 md:grid-cols-2">
            {chargeActions.map((action) => (
              <div
                key={action.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <CrmBadge tone={action.status === "execution_failed" ? "red" : "green"}>
                      {action.status === "execution_failed" ? "Tentar novamente" : "Pronta"}
                    </CrmBadge>
                    <CrmBadge tone="blue">{formatBillingLabel(action.payload?.billingType)}</CrmBadge>
                  </div>
                  <p className="mt-1 truncate text-[13px] font-semibold text-[var(--cliente-card-text)]">
                    {action.title || "Cobrança comercial"}
                  </p>
                  <p className="text-[11.5px] text-[var(--cliente-card-text-soft)]">
                    <strong className="tabular-nums text-[var(--cliente-card-text)]">
                      {formatCrmMoney(action.amount)}
                    </strong>{" "}
                    · vencimento {formatIsoDayPt(action.payload?.dueDate || undefined)}
                  </p>
                </div>
                <CrmButton
                  type="button"
                  tone="primary"
                  disabled={!canOperate || busyId === action.id}
                  onClick={() => void executeApprovedCharge(action)}
                >
                  {busyId === action.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5" />}
                  Emitir link agora
                </CrmButton>
              </div>
            ))}
          </div>
        </CrmPanel>
      ) : null}

      {/* Mesa principal: Propostas | Cobranças & Recebimentos */}
      <CrmPanel padded={false} className="overflow-hidden">
        <div className="flex flex-col gap-2.5 border-b border-[var(--cliente-border)] p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab("proposals")}
              className={
                activeTab === "proposals"
                  ? "inline-flex items-center gap-1.5 rounded-[6px] bg-[var(--cliente-card)] px-3 py-1.5 text-[12.5px] font-semibold text-[var(--cliente-card-text)] shadow-xs"
                  : "inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-[12.5px] font-medium text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-card-text)]"
              }
            >
              <FileText className="h-3.5 w-3.5" />
              Propostas ({filteredBudgets.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("finance")}
              className={
                activeTab === "finance"
                  ? "inline-flex items-center gap-1.5 rounded-[6px] bg-[var(--cliente-card)] px-3 py-1.5 text-[12.5px] font-semibold text-[var(--cliente-card-text)] shadow-xs"
                  : "inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-[12.5px] font-medium text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-card-text)]"
              }
            >
              <Receipt className="h-3.5 w-3.5" />
              Cobranças & Recebimentos ({filteredFinance.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-[210px] flex-1 sm:w-[250px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cliente-card-text-soft)]" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar proposta ou cliente..."
                className="client-input h-8 w-full rounded-[7px] border pl-8 pr-2.5 text-[16px] outline-none sm:text-[12.5px]"
              />
            </label>

            {activeTab === "proposals" ? (
              <CrmSelect value={budgetStatus} onChange={(event) => setBudgetStatus(event.target.value)}>
                <option value="all">Todos status</option>
                {BUDGET_STATUSES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </CrmSelect>
            ) : (
              <>
                <CrmSelect value={financeStatus} onChange={(event) => setFinanceStatus(event.target.value)}>
                  <option value="all">Todos status</option>
                  {FINANCE_STATUSES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </CrmSelect>
                {canOperate ? (
                  <CrmButton type="button" onClick={() => setDrawerMode("finance")}>
                    <Plus className="h-3.5 w-3.5" />
                    Registrar manual
                  </CrmButton>
                ) : null}
              </>
            )}
          </div>
        </div>

        {/* ABA 1: PROPOSTAS */}
        {activeTab === "proposals" ? (
          <div>
            {loading ? (
              <div className="p-8">
                <CrmEmpty title="Carregando propostas..." />
              </div>
            ) : filteredBudgets.length === 0 ? (
              <div className="p-8">
                <CrmEmpty
                  title="Nenhuma proposta encontrada"
                  description="Crie uma proposta comercial para registrar escopo, validade e gerar PIX em 1 clique."
                />
              </div>
            ) : (
              <div className="divide-y divide-[var(--cliente-border)]">
              {filteredBudgets.map((budget) => (
                <article key={budget.id} className="grid gap-4 px-5 py-4 transition hover:bg-[var(--cliente-surface-muted)] lg:grid-cols-[minmax(0,1fr)_150px_160px_220px] lg:items-center">
                  <div>
                    <CrmAvatar name={budget.titulo || "Proposta"} subtitle={budget.leadName || "Sem cliente"} />
                    {budget.resumo ? <p className="mt-2 line-clamp-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{budget.resumo}</p> : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <CrmBadge tone={budgetTone(budget.status)}>{budget.status || "Rascunho"}</CrmBadge>
                    {budget.commercialRevision?.kind === "counterproposal" ? <CrmBadge tone="blue">Contraproposta</CrmBadge> : null}
                    {budget.commercialNegotiation?.status === "counterproposal_sent" ? <CrmBadge tone="orange">Substituída</CrmBadge> : null}
                    {budget.commercialDelivery?.state ? <CrmBadge tone={budget.commercialDelivery.state === "delivered" || budget.commercialDelivery.state === "sent" ? "green"
                      : budget.commercialDelivery.state === "uncertain" || budget.commercialDelivery.state === "needs_attention" ? "red" : "orange"}>
                      {budget.commercialDelivery.state === "approved_for_delivery" ? "aprovada para envio"
                        : budget.commercialDelivery.state === "provider_accepted" ? "canal aceitou"
                        : budget.commercialDelivery.state === "sent" ? "enviada"
                        : budget.commercialDelivery.state === "delivered" ? "entregue"
                        : budget.commercialDelivery.state === "uncertain" ? "envio incerto"
                        : budget.commercialDelivery.state === "needs_attention" ? "revisar envio"
                        : "processando"}</CrmBadge> : null}
                  </div>
                  <div>
                    <p className="text-sm font-black text-[var(--cliente-card-text)]">{formatCrmMoney(budget.valorTotal)}</p>
                    <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Validade {formatIsoDayPt(budget.validade)}</p>
                  </div>
                  <div className="flex flex-wrap gap-2 lg:justify-end">
                    {budget.source === "commercial_os" ? (
                      <CrmButton type="button" tone="primary" onClick={() => approveAndDeliverBudget(budget)}
                        disabled={!canOperate || busyId === budget.id || budget.status !== "Rascunho" ||
                          Boolean(budget.commercialDelivery?.state)}>
                        {busyId === budget.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                        {budget.commercialDelivery?.state ? "Envio registrado" : "Aprovar e enviar"}
                      </CrmButton>
                    ) : <CrmSelect value={budget.status || "Rascunho"} onChange={(event) => updateBudgetStatus(budget.id, event.target.value)} disabled={!canOperate || busyId === budget.id} className="max-w-[130px]">
                      {BUDGET_STATUSES.map((item) => <option key={item} value={item}>{item}</option>)}
                    </CrmSelect>}
                    {budget.leadId ? (
                        <Link href={budget.leadId === leadFromQuery && backLink?.page === "inbox"
                          ? backLink.href : commercialHref("inbox", { tenantId, leadId: budget.leadId })}
                        aria-label="Abrir conversa do cliente"
                        className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-[var(--cliente-border)]">
                        <MessageSquareText className="h-4 w-4" aria-hidden="true" />
                      </Link>
                    ) : null}
                    <CrmButton type="button" onClick={() => openChargeFromBudget(budget)}
                      disabled={!canOperate || budget.commercialNegotiation?.status === "counterproposal_sent" ||
                        (budget.source === "commercial_os" && budget.status !== "Aprovado")}
                      title={budget.commercialNegotiation?.status === "counterproposal_sent"
                        ? "Esta versão foi substituída por uma contraproposta." : undefined}>
                      <CreditCard className="h-4 w-4" />
                      {budget.commercialNegotiation?.status === "counterproposal_sent" ? "Substituída" : "Cobrar"}
                    </CrmButton>
                  </div>
                </article>
              ))}
              </div>
            )}
          </div>
        ) : null}

        {/* ABA 2: COBRANÇAS & RECEBIMENTOS */}
        {activeTab === "finance" ? (
          <div>
            {loading ? (
              <div className="p-8">
                <CrmEmpty title="Carregando cobranças..." />
              </div>
            ) : filteredFinance.length === 0 ? (
              <div className="p-8">
                <CrmEmpty
                  title="Nenhuma cobrança ou recebimento"
                  description="Gere uma cobrança PIX/Boleto ou registre um recebimento manual."
                />
              </div>
            ) : (
              <div className="divide-y divide-[var(--cliente-border)]">
                {filteredFinance.map((item) => (
                  <article
                    key={item.id}
                    className="flex flex-col gap-3 px-4 py-3.5 transition hover:bg-[var(--cliente-surface-muted)] lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-[13.5px] font-semibold text-[var(--cliente-card-text)]">
                          {item.descricao || "Cobrança comercial"}
                        </p>
                        <CrmBadge tone={financeTone(item.status)}>
                          {item.status === "pago" ? "Pago" : item.status === "cancelado" ? "Cancelado" : "Pendente"}
                        </CrmBadge>
                        {item.billingType || item.meioPagamento ? (
                          <CrmBadge tone="neutral">{formatBillingLabel(item.billingType || item.meioPagamento)}</CrmBadge>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[12px] text-[var(--cliente-card-text-soft)]">
                        {item.leadName || item.categoria || "Receita comercial"} · Vencimento{" "}
                        {item.vencimento ? formatIsoDayPt(item.vencimento) : formatCrmDate(item.updatedAt)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2.5 lg:justify-end">
                      <span className="text-[14px] font-semibold tabular-nums text-[var(--cliente-card-text)]">
                        {formatCrmMoney(item.valor)}
                      </span>

                      <select
                        aria-label="Status do pagamento"
                        value={item.status || "pendente"}
                        onChange={(event) => void updateFinanceStatus(item.id, event.target.value)}
                        disabled={!canOperate || busyId === item.id}
                        className="client-input h-8 rounded-[7px] border px-2 text-[12px] font-medium text-[var(--cliente-card-text)] outline-none"
                      >
                        {FINANCE_STATUSES.map((st) => (
                          <option key={st.value} value={st.value}>
                            {st.label}
                          </option>
                        ))}
                      </select>

                      {item.invoiceUrl ? (
                        <CrmButton
                          type="button"
                          onClick={() => void copyValue(`fin-${item.id}`, item.invoiceUrl)}
                        >
                          <Copy className="h-3.5 w-3.5" />
                          {copied === `fin-${item.id}` ? "Copiado" : "Copiar link"}
                        </CrmButton>
                      ) : null}

                      {item.invoiceUrl ? (
                        <a
                          href={item.invoiceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-primary)]"
                          title="Abrir fatura"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </CrmPanel>

      {/* Gaveta: Nova Proposta */}
      <CustomerProfileDrawer
        open={drawerMode === "proposal"}
        onClose={closeProposal}
        title="Nova proposta comercial"
        subtitle="Registre o valor, a validade e o escopo. Você pode começar com um rascunho."
        footer={
          <div className="flex justify-end gap-2">
            <CrmButton type="button" onClick={closeProposal} disabled={savingBudget}>
              Cancelar
            </CrmButton>
            <CrmButton
              form="budget-create-form"
              type="submit"
              tone="primary"
              disabled={!canOperate || savingBudget || !budgetForm.titulo.trim() || !budgetForm.leadId ||
                (!!leadFromQuery && !activeLeadFilter) || !offerReady || !offerAmountPresent}
            >
              {savingBudget ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Salvar proposta
            </CrmButton>
          </div>
        }
      >
        <form id="budget-create-form" onSubmit={createBudget} className="space-y-3.5">
          {proposalError ? <div role="alert"><CrmNotice tone="red">{proposalError}</CrmNotice></div> : null}
          {offerFromQuery ? <div className="rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-sm">
            {selectedOffer?.name ? <p>Oferta escolhida <strong className="break-words">{selectedOffer.name}</strong>. Revise o valor e as condições desta proposta antes de salvar.</p>
              : selectedOffer?.error ? <><p role="alert">{selectedOffer.error}</p><CrmButton type="button" className="mt-2" onClick={() => void loadOfferSeed()}>Tentar de novo</CrmButton></>
                : <p role="status">Conferindo a oferta no catálogo…</p>}
            {selectedOffer?.amountRequired ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Informe o valor final combinado em reais.</p> : null}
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
              onChange={(leadId) => setBudgetForm((c) => ({ ...c, leadId }))}
              disabled={!canOperate || !!leadFromQuery || savingBudget}
            />
          </div>
          <div>
            <label htmlFor="proposal-title" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Título da proposta</label>
            <CrmInput
              id="proposal-title"
              autoFocus
              value={budgetForm.titulo}
              onChange={(event) => setBudgetForm((c) => ({ ...c, titulo: event.target.value }))}
              disabled={!canOperate || !offerReady || savingBudget}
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
                onChange={(event) => setBudgetForm((c) => ({ ...c, valorTotal: event.target.value }))}
                disabled={!canOperate || !offerReady || savingBudget}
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
                onChange={(event) => setBudgetForm((c) => ({ ...c, validade: event.target.value }))}
                disabled={!canOperate}
                className="w-full"
              />
            </div>
            <div>
              <label htmlFor="proposal-status" className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Status inicial</label>
              <CrmSelect
                id="proposal-status"
                value={budgetForm.status}
                onChange={(event) => setBudgetForm((c) => ({ ...c, status: event.target.value }))}
                disabled={!canOperate}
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
              onChange={(event) => setBudgetForm((c) => ({ ...c, resumo: event.target.value }))}
              disabled={!canOperate || !offerReady || savingBudget}
              placeholder="Itens inclusos, prazo de entrega e condições de pagamento..."
              rows={4}
              className="w-full"
            />
          </div>
        </form>
      </CustomerProfileDrawer>

      {/* Gaveta: Gerar PIX / Cobrança */}
      <CustomerProfileDrawer
        open={drawerMode === "charge"}
        onClose={() => setDrawerMode("none")}
        title="Gerar PIX ou link de pagamento"
        subtitle="Prepare a cobrança vinculada ao cliente para emitir PIX Copia e Cola, Boleto ou Cartão."
        footer={
          <div className="flex justify-end gap-2">
            <CrmButton type="button" onClick={() => setDrawerMode("none")}>
              Cancelar
            </CrmButton>
            <CrmButton
              form="charge-create-form"
              type="submit"
              tone="primary"
              disabled={!canOperate || creatingCharge || !chargeForm.leadId || !chargeForm.amount}
            >
              {creatingCharge ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <QrCode className="h-3.5 w-3.5" />}
              Preparar cobrança
            </CrmButton>
          </div>
        }
      >
        <form id="charge-create-form" onSubmit={prepareChargeRequest} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Cliente</label>
            <LeadSelect
              leads={leads}
              value={chargeForm.leadId}
              onChange={(leadId) => setChargeForm((c) => ({ ...c, leadId }))}
              disabled={!canOperate}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Vincular a uma proposta (opcional)</label>
            <CrmSelect
              value={chargeForm.budgetId}
              onChange={(event) => {
                const budget = budgets.find((item) => item.id === event.target.value);
                setChargeForm((c) => ({
                  ...c,
                  budgetId: event.target.value,
                  description: budget?.titulo || c.description,
                  amount: budget?.valorTotal ? String(Number(budget.valorTotal)) : c.amount,
                }));
              }}
              disabled={!canOperate || !chargeForm.leadId}
              className="w-full"
            >
              <option value="">Cobrança avulsa</option>
              {budgets
                .filter((item) => !chargeForm.leadId || item.leadId === chargeForm.leadId)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.titulo || "Proposta"} — {formatCrmMoney(item.valorTotal)}
                  </option>
                ))}
            </CrmSelect>
          </div>
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Descrição na cobrança</label>
            <CrmInput
              value={chargeForm.description}
              onChange={(event) => setChargeForm((c) => ({ ...c, description: event.target.value }))}
              disabled={!canOperate}
              placeholder="Ex.: Entrada Pedido #104 / Mensalidade"
              className="w-full"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Valor (R$)</label>
              <CrmInput
                type="number"
                min="0"
                step="0.01"
                value={chargeForm.amount}
                onChange={(event) => setChargeForm((c) => ({ ...c, amount: event.target.value }))}
                disabled={!canOperate}
                placeholder="0,00"
                className="w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Vencimento</label>
              <CrmInput
                type="date"
                value={chargeForm.dueDate}
                onChange={(event) => setChargeForm((c) => ({ ...c, dueDate: event.target.value }))}
                disabled={!canOperate}
                className="w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Forma de pagamento</label>
              <CrmSelect
                value={chargeForm.billingType}
                onChange={(event) => setChargeForm((c) => ({ ...c, billingType: event.target.value }))}
                disabled={!canOperate}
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
        onClose={() => setDrawerMode("none")}
        title="Registrar recebimento manual"
        subtitle="Adicione um pagamento direto, transferência ou parcela combinada fora do link automático."
        footer={
          <div className="flex justify-end gap-2">
            <CrmButton type="button" onClick={() => setDrawerMode("none")}>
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
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Cliente</label>
            <LeadSelect
              leads={leads}
              value={financeForm.leadId}
              onChange={(leadId) => setFinanceForm((c) => ({ ...c, leadId }))}
              disabled={!canOperate}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Descrição</label>
            <CrmInput
              value={financeForm.descricao}
              onChange={(event) => setFinanceForm((c) => ({ ...c, descricao: event.target.value }))}
              disabled={!canOperate}
              placeholder="Ex.: Sinal pago via PIX direto"
              className="w-full"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Valor (R$)</label>
              <CrmInput
                type="number"
                min="0"
                step="0.01"
                value={financeForm.valor}
                onChange={(event) => setFinanceForm((c) => ({ ...c, valor: event.target.value }))}
                disabled={!canOperate}
                placeholder="0,00"
                className="w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Vencimento / Data</label>
              <CrmInput
                type="date"
                value={financeForm.vencimento}
                onChange={(event) => setFinanceForm((c) => ({ ...c, vencimento: event.target.value }))}
                disabled={!canOperate}
                className="w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Status</label>
              <CrmSelect
                value={financeForm.status}
                onChange={(event) => setFinanceForm((c) => ({ ...c, status: event.target.value }))}
                disabled={!canOperate}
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
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">Meio de pagamento</label>
            <CrmInput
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
