"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bot,
  CheckCircle2,
  Edit3,
  ExternalLink,
  FileText,
  ImageIcon,
  Loader2,
  Package,
  Plus,
  Send,
  Video,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CardTitle, ClientActionButton, EmptyState, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { catalogItemAvailability, catalogItemKind, catalogItemPrice, catalogItemSource, catalogKindLabels } from "@/lib/client-catalog-display";
import { catalogBrowseContext, catalogBrowseHref, catalogProposalHref, type CatalogBrowseContext } from "@/lib/client-catalog-navigation";
import { catalogOfferConditions } from "@/lib/client-catalog-proposal";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { normalizeCommercialOfferUrl } from "@/lib/commercial-offer";
import { fetchInboxJson } from "@/lib/inbox-request";

type CatalogKind = "produto" | "servico" | "plano" | "pacote" | "imovel";
type Availability = "active" | "seasonal" | "paused";
type MediaType = "image" | "video" | "document";
type MediaUsage = "auto" | "suggest" | "blocked";

type MediaItem = {
  mediaUrl: string;
  mediaType: MediaType;
  mediaTitle?: string | null;
  mediaStoragePath?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  usage?: MediaUsage;
};

type CatalogDoc = {
  id: string;
  type: "faq" | "catalog" | "policy";
  content: string;
  tags: string[];
  mediaUrl?: string | null;
  mediaType?: MediaType | null;
  mediaTitle?: string | null;
  mediaStoragePath?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  mediaItems?: MediaItem[];
  kind?: CatalogKind;
  serviceKey?: string | null;
  productName?: string | null;
  productCategory?: string | null;
  targetProfile?: string | null;
  priceFrom?: number | null;
  priceTo?: number | null;
  currency?: string | null;
  sku?: string | null;
  inventoryQuantity?: number | null;
  checkoutUrl?: string | null;
  upsellKeys?: string[];
  crossSellKeys?: string[];
  upsellOfferIds?: string[];
  crossSellOfferIds?: string[];
  priority?: number | null;
  availability?: Availability;
  description?: string | null;
  paymentConditions?: string | null;
  stockDelivery?: string | null;
  duration?: string | null;
  schedulingRules?: string | null;
  warranty?: string | null;
  commercialReadiness?: { sellabilityReason?: string; sellable?: boolean };
};

function mediaLabel(type?: MediaType | null) {
  if (type === "image") return "Imagem";
  if (type === "video") return "Video";
  if (type === "document") return "Documento";
  return "Material";
}

function usageLabel(value?: MediaUsage) {
  if (value === "auto") return "pode enviar";
  if (value === "blocked") return "interno";
  return "sugerir";
}

function mediaItemsFromDoc(item: CatalogDoc): MediaItem[] {
  if (Array.isArray(item.mediaItems) && item.mediaItems.length) return item.mediaItems;
  if (item.mediaUrl && item.mediaType) {
    return [
      {
        mediaUrl: item.mediaUrl,
        mediaType: item.mediaType,
        mediaTitle: item.mediaTitle,
        mediaStoragePath: item.mediaStoragePath,
        mediaMimeType: item.mediaMimeType,
        mediaSize: item.mediaSize,
        usage: "suggest",
      },
    ];
  }
  return [];
}

function qualityChecks(item: CatalogDoc) {
  const materials = mediaItemsFromDoc(item);
  return [
    { label: "Nome claro", done: Boolean(item.productName) },
    { label: "Público ideal", done: Boolean(item.targetProfile) },
    { label: "Descrição comercial", done: (item.description || item.content || "").length > 160 },
    { label: "Material de apoio", done: materials.length > 0 },
    { label: "Pode enviar material", done: materials.some((media) => media.usage === "auto") },
    { label: "Estoque confirmado", done: catalogItemKind(item) !== "produto" || typeof item.inventoryQuantity === "number" },
    { label: "Venda adicional", done: Boolean((item.upsellOfferIds || []).length || (item.crossSellOfferIds || []).length || (item.upsellKeys || []).length || (item.crossSellKeys || []).length) },
  ];
}

export default function ProdutoServicoDetalhePage() {
  const params = useParams<{ docId: string }>();
  const query = useSearchParams();
  const { tenant } = useClienteTenant();
  const docId = commercialRecordId(params?.docId) || "";
  return <OfferDetails key={JSON.stringify([tenant?.tenantId, tenant?.userId, docId])} docId={docId} browse={catalogBrowseContext(query)} />;
}

function OfferDetails({ docId, browse }: { docId: string; browse: CatalogBrowseContext }) {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const tenantId = tenant?.tenantId;
  const [loading, setLoading] = useState(Boolean(docId));
  const [loadError, setLoadError] = useState<{ type: "missing" | "request"; message: string } | null>(null);
  const [item, setItem] = useState<CatalogDoc | null>(null);
  const [catalogItems, setCatalogItems] = useState<CatalogDoc[]>([]);
  const [testPrompt, setTestPrompt] = useState("Cliente perguntou o preço e pediu uma foto antes de decidir.");
  const [testAnswer, setTestAnswer] = useState("");
  const [testError, setTestError] = useState("");
  const [runningTest, setRunningTest] = useState(false);
  const readRequest = useRef<AbortController | null>(null);
  const aiRequest = useRef<AbortController | null>(null);

  const canManage = hasCapability("manage_ai");
  const canTestAssistant = canManage && hasModule("ai");
  const canPropose = hasCapability("manage_commercial");
  const backHref = catalogBrowseHref(tenantId, browse);

  const loadData = useCallback(async () => {
    if (!tenantId || !docId) return;
    readRequest.current?.abort();
    const request = new AbortController();
    readRequest.current = request;

    try {
      setLoading(true);
      setLoadError(null);
      const { response, payload } = await fetchInboxJson<{ items?: CatalogDoc[]; tenantId?: string; error?: string }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/kb-docs`, { signal: AbortSignal.any([request.signal, signal]), cache: "no-store" }), 15_000);
      if (request.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload.items) || (payload.tenantId && payload.tenantId !== tenantId)) {
        throw new Error(payload.error || "Não foi possível consultar o catálogo.");
      }
      const items = payload.items;
      setCatalogItems(items.filter((doc) => doc.type === "catalog"));
      const found = items.find((doc) => doc.id === docId && doc.type === "catalog");
      setItem(found || null);
      if (!found) setLoadError({ type: "missing", message: "A consulta atual do catálogo não encontrou esta oferta." });
    } catch (error) {
      if (!request.signal.aborted) setLoadError({ type: "request", message: error instanceof Error ? error.message : "Não foi possível carregar a ficha." });
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [docId, tenantId]);

  useEffect(() => {
    void loadData();
    return () => { readRequest.current?.abort(); aiRequest.current?.abort(); };
  }, [loadData]);

  const mediaItems = useMemo(() => (item ? mediaItemsFromDoc(item) : []), [item]);
  const checks = useMemo(() => (item ? qualityChecks(item) : []), [item]);
  const offerNameById = useMemo(() => new Map(catalogItems.map((offer) => [offer.id, offer.productName || "Oferta sem nome"])), [catalogItems]);
  const score = checks.length ? Math.round((checks.filter((check) => check.done).length / checks.length) * 100) : 0;

  if (loading) {
    return (
      <div className="client-daily-page space-y-4"><Link href={backHref} className="inline-flex min-h-11 items-center text-sm font-semibold">Voltar ao catálogo</Link>
        <p role="status" className="flex min-h-[35vh] items-center justify-center gap-2 text-sm"><Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" /> Carregando oferta…</p>
      </div>
    );
  }

  if (loadError || !item) {
    return (
      <div className="client-daily-page">
        <EmptyState title={loadError?.type === "request" ? "Não foi possível abrir a ficha" : "Oferta indisponível"}
          description={loadError?.message || "Confira o endereço ou volte ao catálogo."}
          action={<div className="flex flex-wrap items-center gap-3">
            <Link href={backHref} className="inline-flex min-h-11 items-center font-semibold underline">Voltar ao catálogo</Link>
            {loadError?.type === "request" ? <ClientActionButton type="button" onClick={() => void loadData()}>Tentar de novo</ClientActionButton> : null}
          </div>} />
      </div>
    );
  }

  const kind = catalogItemKind(item);
  const availability = catalogItemAvailability(item);
  const source = catalogItemSource(item);
  const conditions = catalogOfferConditions(item);
  const checkout = normalizeCommercialOfferUrl(item.checkoutUrl);
  const proposalHref = canPropose && tenantId ? catalogProposalHref(tenantId, item.id, browse) : null;
  const upsellItems = (item.upsellOfferIds || []).map((id) => offerNameById.get(id)).filter((name): name is string => Boolean(name));
  const crossSellItems = (item.crossSellOfferIds || []).map((id) => offerNameById.get(id)).filter((name): name is string => Boolean(name));

  async function runRealPreview() {
    if (!tenantId || !testPrompt.trim() || aiRequest.current) return;
    const request = new AbortController();
    aiRequest.current = request;
    setRunningTest(true);
    setTestError("");
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string; preview?: { responseText?: string } }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/ai-preview`, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: testPrompt.trim() }), signal: AbortSignal.any([request.signal, signal]) }), 30_000);
      if (request.signal.aborted) return;
      if (!response.ok || !payload.preview?.responseText) throw new Error(payload.error || "O Assistente não gerou uma resposta para este teste.");
      setTestAnswer(payload.preview.responseText);
    } catch (previewError) {
      if (!request.signal.aborted) setTestError(previewError instanceof Error ? previewError.message : "Falha ao testar a resposta do Assistente.");
    } finally {
      aiRequest.current = null;
      if (!request.signal.aborted) setRunningTest(false);
    }
  }

  return (
    <div className={`produtos-refined client-daily-page space-y-4 ${proposalHref ? "pb-16 md:pb-0" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href={backHref} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-sm font-semibold hover:bg-[var(--cliente-surface-hover)]">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Voltar ao catálogo
        </Link>
        <div className="flex flex-wrap gap-2">
          {canManage ? <Link href={`/cliente/painel/produtos-servicos/novo?docId=${encodeURIComponent(item.id)}${tenantId ? `&tenantId=${encodeURIComponent(tenantId)}` : ""}`}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-sm font-semibold hover:bg-[var(--cliente-surface-hover)]">
            <Edit3 className="h-4 w-4" aria-hidden="true" /> Editar ficha
          </Link> : null}
          {proposalHref ? <Link href={proposalHref} className="fixed inset-x-3 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--cliente-primary)] px-4 text-sm font-semibold text-white shadow-md hover:bg-[var(--cliente-primary-hover)] md:static md:shadow-none">
            <Plus className="h-4 w-4" aria-hidden="true" /> Criar proposta
          </Link> : null}
        </div>
      </div>

      <section className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 md:p-5">
        <div className="grid gap-4">
          <div>
            <div className="flex flex-wrap gap-2">
              <StateBadge label={catalogKindLabels[kind]} tone="neutral" />
              <StateBadge label={availability.label} tone={availability.tone} />
            </div>
            <h1 className="mt-3 break-words text-2xl font-bold leading-tight text-[var(--cliente-card-text)] md:text-3xl">
              {item.productName || "Item sem nome"}
            </h1>
            <p className="mt-2 text-lg font-semibold tabular-nums">{catalogItemPrice(item)}</p>
            <p className="mt-1 break-words text-sm text-[var(--cliente-card-text-muted)]">{[item.productCategory, source.label].filter(Boolean).join(" · ")}</p>
            {source.fromStore ? <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Edite preço e estoque na loja de origem para atualizar os dados sincronizados.</p> : null}
          </div>
        </div>
      </section>

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-4">
          <PanelCard className="p-5 md:p-6">
            <CardTitle title="Condições de venda" />
            <dl className="mt-3 grid gap-2 sm:grid-cols-2">
              <FactBox label={item.sku ? "SKU" : "Código"} value={item.sku || item.serviceKey || "Não informado"} />
              {kind === "produto" ? <FactBox label="Estoque" value={typeof item.inventoryQuantity === "number" ? `${item.inventoryQuantity} un.` : "A confirmar"} /> : null}
              {conditions.map(({ label, value }) => <FactBox key={label} label={label} value={value} />)}
            </dl>
            {checkout ? (
              <a href={checkout} target="_blank" rel="noreferrer" className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-semibold">
                Abrir link de compra ou contratação
                <ExternalLink className="h-4 w-4" />
              </a>
            ) : null}
          </PanelCard>
          <PanelCard className="p-5 md:p-6">
            <CardTitle title="Descrição comercial" />
            <p className="mt-3 whitespace-pre-line break-words text-sm leading-6 text-[var(--cliente-card-text-muted)]">
              {item.description || item.content || "Sem descrição cadastrada."}
            </p>
          </PanelCard>
        </div>
        <aside className="min-w-0 space-y-4">
          <PanelCard className="p-5 md:p-6">
            <CardTitle title="Materiais de apoio" />
            <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
              {mediaItems.length ? (
                mediaItems.map((media, index) => (
                  <MaterialCard key={`${media.mediaUrl}_${index}`} media={media} main={index === 0} />
                ))
              ) : (
                <p className="text-sm text-[var(--cliente-card-text-muted)]">Esta oferta ainda não tem materiais.</p>
              )}
            </div>
          </PanelCard>
          <details className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
            <summary className="cursor-pointer text-sm font-semibold">Dados para o Assistente · {score}% preenchido</summary>
            <div className="mt-3 space-y-2">{checks.map(check => <QualityRow key={check.label} done={check.done} label={check.label} />)}</div>
          </details>
          {canTestAssistant ? <details className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
            <summary className="cursor-pointer text-sm font-semibold">Testar resposta da Cyprian</summary>
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_22%,transparent)] bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]">
                <Bot className="h-5 w-5" />
              </span>
              <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Simule uma pergunta para ver a resposta do Assistente.</p>
            </div>
            <textarea
              aria-label="Pergunta para testar o Assistente"
              value={testPrompt}
              onChange={(event) => setTestPrompt(event.target.value)}
              rows={4}
              className="client-input mt-4 w-full resize-y rounded-[18px] border px-3 py-3 text-sm leading-6 outline-none"
              placeholder="Ex.: o cliente pediu preço e garantia"
            />
            <ClientActionButton type="button" tone="ai" className="mt-3 w-full" disabled={runningTest || !testPrompt.trim()} onClick={() => void runRealPreview()}>
              {runningTest ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {runningTest ? "Testando…" : "Testar resposta"}
            </ClientActionButton>
            {testError ? <p role="alert" className="mt-3 text-sm text-[var(--cliente-danger)]">{testError}</p> : null}
            {testAnswer ? <p role="status" className="mt-3 whitespace-pre-line break-words text-sm leading-6">{testAnswer}</p> : null}
          </details> : null}

          <PanelCard className="p-5">
            <CardTitle title="Venda adicional" subtitle="Caminhos para aumentar ticket sem forcar a conversa." />
            <div className="mt-4 space-y-3">
              <OfferBox label="Upsell" items={upsellItems.length ? upsellItems : item.upsellKeys || []} />
              <OfferBox label="Complementos" items={crossSellItems.length ? crossSellItems : item.crossSellKeys || []} />
            </div>
          </PanelCard>
        </aside>
      </section>
    </div>
  );
}

function QualityRow({ done, label }: { done: boolean; label: string }) {
  return (
    <div className="flex items-center gap-3 rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2.5">
      <span className={`flex h-6 w-6 items-center justify-center rounded-full border ${done ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-600" : "border-amber-500/20 bg-amber-500/10 text-amber-700"}`}>
        <CheckCircle2 className="h-3.5 w-3.5" />
      </span>
      <p className="text-sm font-semibold text-[var(--cliente-card-text-muted)]">{label}</p>
    </div>
  );
}

function FactBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3">
      <dt className="text-xs font-medium text-[var(--cliente-card-text-soft)]">{label}</dt>
      <dd className="mt-1 whitespace-pre-line break-words text-sm font-semibold text-[var(--cliente-card-text)]">{value}</dd>
    </div>
  );
}

function MaterialCard({ media, main }: { media: MediaItem; main: boolean }) {
  const url = normalizeCommercialOfferUrl(media.mediaUrl);
  if (!url) return <div className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">
    <p className="break-words font-semibold">{media.mediaTitle || mediaLabel(media.mediaType)}</p>
    <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Link do material indisponível.</p>
  </div>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="group block min-h-11 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 hover:bg-[var(--cliente-surface-hover)]">
      <div className="flex items-start gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[16px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_18%,var(--cliente-border))] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]">
          <MaterialIcon type={media.mediaType} />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-black text-[var(--cliente-card-text)]">{media.mediaTitle || mediaLabel(media.mediaType)}</p>
            {main ? <StateBadge label="principal" tone="info" /> : null}
          </div>
          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{mediaLabel(media.mediaType)} | {usageLabel(media.usage)}</p>
        </div>
      </div>
    </a>
  );
}

function MaterialIcon({ type }: { type?: MediaType | null }) {
  if (type === "image") return <ImageIcon className="h-5 w-5" />;
  if (type === "video") return <Video className="h-5 w-5" />;
  if (type === "document") return <FileText className="h-5 w-5" />;
  return <Package className="h-5 w-5" />;
}

function OfferBox({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
      <p className="text-xs font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">{label}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {items.length ? items.map((item) => <StateBadge key={item} label={item} tone="ai" />) : <span className="text-sm text-[var(--cliente-card-text-muted)]">Nao configurado</span>}
      </div>
    </div>
  );
}
