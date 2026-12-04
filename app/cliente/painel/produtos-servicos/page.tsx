"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  ImageIcon,
  Loader2,
  Package,
  PencilLine,
  Plus,
  Search,
  Trash2,
  Video,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { catalogItemAvailability, catalogItemKind, catalogItemPrice, catalogItemSource, catalogKindLabels, catalogTextMatch } from "@/lib/client-catalog-display";
import { fetchInboxJson } from "@/lib/inbox-request";
import { activityDateIso } from "@/lib/crm-activity";
import { catalogBrowseContext, catalogDetailHref, type CatalogBrowseContext } from "@/lib/client-catalog-navigation";
import {
  ClientTabs,
  EmptyState,
  PageHeader,
  PanelCard,
  StatStrip,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type CatalogKind = "produto" | "servico" | "plano" | "pacote" | "imovel";
type Availability = "active" | "seasonal" | "paused";
type MediaType = "image" | "video" | "document";

type MediaItem = {
  mediaUrl: string;
  mediaType: MediaType;
  mediaTitle?: string | null;
  mediaStoragePath?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  usage?: "auto" | "suggest" | "blocked";
};

type CatalogDoc = {
  id: string;
  type: "faq" | "catalog" | "policy";
  content: string;
  tags: string[];
  mediaUrl?: string | null;
  mediaType?: MediaType | null;
  mediaTitle?: string | null;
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
  createdAt?: unknown;
  updatedAt?: unknown;
  commercialReadiness?: {
    readyForAi?: boolean;
    issues?: string[];
    sellable?: boolean;
    sellabilityReason?: string;
  };
};

const KIND_OPTIONS: Array<{ value: CatalogKind | "all"; label: string }> = [
  { value: "all", label: "Todos" },
  { value: "produto", label: "Produtos" },
  { value: "servico", label: "Serviços" },
  { value: "plano", label: "Planos" },
  { value: "pacote", label: "Pacotes" },
  { value: "imovel", label: "Imóveis" },
];

const AVAILABILITY_OPTIONS = [
  { value: "all", label: "Todas as situações" },
  { value: "available", label: "Disponíveis e sob encomenda" },
  { value: "seasonal", label: "Sazonais" },
  { value: "unknown", label: "Estoque a confirmar" },
  { value: "unavailable", label: "Indisponíveis e sem estoque" },
];

const itemActionClass = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-muted)] sm:min-h-8 sm:min-w-8";

function normalizeText(value: unknown) {
  return String(value || "").trim();
}

function mediaCount(item: CatalogDoc) {
  return Array.isArray(item.mediaItems) && item.mediaItems.length ? item.mediaItems.length : item.mediaUrl ? 1 : 0;
}

function isThin(item: CatalogDoc) {
  return !item.productName || !item.content || item.content.length < 160 || !(item.tags || []).length || !item.targetProfile;
}

function isAiReady(item: CatalogDoc) {
  if (typeof item.commercialReadiness?.readyForAi === "boolean") return item.commercialReadiness.readyForAi;
  return (
    item.availability !== "paused" &&
    !isThin(item) &&
    mediaCount(item) > 0 &&
    (typeof item.priceFrom === "number" || typeof item.priceTo === "number")
  );
}

function compactContent(value: string) {
  return value
    .replace(/^Nome:.*$/gim, "")
    .replace(/^Tipo:.*$/gim, "")
    .replace(/^Categoria:.*$/gim, "")
    .replace(/^Publico ideal:.*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function mediaIcon(type?: MediaType | null) {
  if (type === "image") return ImageIcon;
  if (type === "video") return Video;
  if (type === "document") return FileText;
  return Package;
}

export default function ClienteProdutosServicosPage() {
  const { tenant } = useClienteTenant();
  const params = useSearchParams();
  const context = catalogBrowseContext(params);
  return <ClientCatalog key={JSON.stringify([tenant?.tenantId, tenant?.userId, context])} initialContext={context} />;
}

function ClientCatalog({ initialContext }: { initialContext: CatalogBrowseContext }) {
  const { tenant, hasCapability } = useClienteTenant();
  const canManage = hasCapability("manage_ai");

  const [loading, setLoading] = useState(true);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [docs, setDocs] = useState<CatalogDoc[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState(initialContext.search);
  const deferredSearch = useDeferredValue(search);
  const [kindFilter, setKindFilter] = useState<CatalogKind | "all">(initialContext.kind);
  const [availabilityFilter, setAvailabilityFilter] = useState(initialContext.availability);
  const [visibleCount, setVisibleCount] = useState(40);
  const inFlight = useRef<AbortController | null>(null);

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      setLoading(true);
      setError(null);
      const { response, payload } = await fetchInboxJson<{ items?: CatalogDoc[]; error?: string }>(
        signal => authedFetch(`/api/tenant/${encodeURIComponent(tenant.tenantId)}/kb-docs`, { signal: AbortSignal.any([signal, controller.signal]) }), 15_000);
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload.items)) {
        if (response.status === 401 || response.status === 403) {
          setDocs([]);
          setLoaded(false);
        }
        throw new Error(payload.error || "Falha ao carregar catálogo.");
      }
      setDocs(payload.items.filter(item => item.type === "catalog"));
      setLoaded(true);
    } catch (loadError) {
      if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : "Falha ao carregar catálogo.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    void loadData();
    return () => inFlight.current?.abort();
  }, [loadData]);

  const stats = useMemo(() => {
    const active = docs.filter((item) => item.availability !== "paused").length;
    const withMedia = docs.filter((item) => mediaCount(item) > 0).length;
    const imported = docs.filter(item => catalogItemSource(item).label !== "Cadastro manual").length;
    const aiReady = docs.filter(isAiReady).length;
    return { total: docs.length, active, withMedia, imported, aiReady };
  }, [docs]);

  const filteredDocs = useMemo(() => {
    return docs
      .filter((item) => {
        if (kindFilter !== "all" && catalogItemKind(item) !== kindFilter) return false;
        if (availabilityFilter !== "all" && catalogItemAvailability(item).key !== availabilityFilter) return false;
        return !deferredSearch.trim() || catalogTextMatch(item, deferredSearch);
      })
      .sort((a, b) => {
        if (a.availability === "paused" && b.availability !== "paused") return 1;
        if (a.availability !== "paused" && b.availability === "paused") return -1;
        return normalizeText(a.productName || a.content).localeCompare(
          normalizeText(b.productName || b.content),
          "pt-BR"
        );
      });
  }, [docs, kindFilter, availabilityFilter, deferredSearch]);

  function resetFilters() {
    setSearch("");
    setKindFilter("all");
    setAvailabilityFilter("all");
    setVisibleCount(40);
  }

  async function removeDoc(docId: string) {
    if (!tenant?.tenantId || !canManage) return;
    if (!window.confirm("Remover esta oferta do catálogo?")) return;
    try {
      setBusyDocId(docId);
      setError(null);
      setNotice(null);
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/kb-docs/${docId}`, { method: "DELETE" });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || "Falha ao remover item.");
      setNotice("Oferta removida do catálogo.");
      await loadData();
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Falha ao remover item.");
    } finally {
      setBusyDocId(null);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Catálogo"
        title="Produtos, serviços e ofertas"
        subtitle="Consulte preços e disponibilidade durante o atendimento."
        actions={
          <>
            <Link
              href="/cliente/painel/conhecimento"
              className={`${itemActionClass} gap-1.5 px-3 text-sm`}
            >
              <BookOpen className="h-3.5 w-3.5 text-[var(--cliente-ai)]" />
              FAQ & Políticas
            </Link>
            {canManage ? (
              <>
                <Link
                  href="/cliente/painel/produtos-servicos/importar"
                  className={`${itemActionClass} gap-1.5 px-3 text-sm`}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--cliente-primary)]" />
                  Importar planilha
                </Link>
                <Link
                  href="/cliente/painel/produtos-servicos/novo"
                  data-v4-solid=""
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-[var(--cliente-primary)] px-3 text-sm font-medium text-white transition hover:brightness-95 sm:min-h-8"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Adicionar item
                </Link>
              </>
            ) : null}
          </>
        }
      />

      {canManage && loaded ? <details className="rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5">
        <summary className="cursor-pointer text-sm font-semibold">Resumo do catálogo</summary>
        <div className="mt-3"><StatStrip
        items={[
          { label: "Ofertas ativas", value: String(stats.active), subvalue: `de ${stats.total}`, tone: "success" },
          {
            label: "Prontas para a IA",
            value: String(stats.aiReady),
            tone: stats.aiReady > 0 ? "ai" : "warning",
          },
          { label: "Com foto / PDF / vídeo", value: String(stats.withMedia), tone: "info" },
          { label: "Sincronizadas / Importadas", value: String(stats.imported) },
        ]}
        /></div>
      </details> : null}

      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-danger-soft)] px-3.5 py-2.5 text-sm">
          <p role="alert">{error}{loaded ? " Veja os dados da última consulta abaixo." : ""}</p>
          <button type="button" onClick={() => void loadData()} className="min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 font-semibold sm:min-h-8">Tentar de novo</button>
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-success)_28%,var(--cliente-border))] bg-[var(--cliente-success-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {notice}
        </div>
      ) : null}

      <PanelCard className="overflow-hidden p-0">
        <div className="space-y-3 border-b border-[var(--cliente-border)] p-3.5">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,auto)]">
            <label className="relative min-w-0">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cliente-card-text-soft)]" />
              <input type="search" aria-label="Buscar por nome ou código" value={search}
                onChange={event => { setSearch(event.target.value); setVisibleCount(40); }}
                placeholder="Buscar por nome ou código"
                className="client-input min-h-11 w-full rounded-lg border pl-8 pr-2.5 text-base sm:min-h-9 sm:text-sm" />
            </label>
            <select aria-label="Disponibilidade" value={availabilityFilter} onChange={event => {
              setAvailabilityFilter(event.target.value);
              setVisibleCount(40);
            }} className="client-input min-h-11 w-full min-w-0 rounded-lg border px-2.5 text-base sm:min-h-9 sm:text-sm">
              {AVAILABILITY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>
          <ClientTabs
            value={kindFilter}
            onChange={(value) => {
              setKindFilter(value as CatalogKind | "all");
              setVisibleCount(40);
            }}
            items={KIND_OPTIONS}
          />

        </div>

        {loading && !loaded ? (
          <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm">
            <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-[var(--cliente-primary)]" /> Carregando catálogo…
          </div>
        ) : !loaded ? null : filteredDocs.length === 0 ? (
          <div className="p-5 sm:p-8">
            <EmptyState
              icon={Package}
              title={docs.length ? "Nenhum resultado" : "Nenhum item no catálogo"}
              description={docs.length ? "Tente outro nome ou código, ou limpe os filtros." : "Os produtos e serviços cadastrados aparecem aqui."}
              action={
                docs.length ? <button type="button" onClick={resetFilters} className="min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-semibold">Limpar filtros</button> : canManage ? (
                  <Link
                    href="/cliente/painel/produtos-servicos/novo"
                    data-v4-solid=""
                    className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-[var(--cliente-primary)] px-3 text-[12.5px] font-medium text-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Cadastrar primeira oferta
                  </Link>
                ) : null
              }
            />
          </div>
        ) : (
          <>
            <div className="divide-y divide-[var(--cliente-border)]">
              {filteredDocs.slice(0, visibleCount).map((item) => {
              const kind = catalogItemKind(item);
              const source = catalogItemSource(item);
              const availability = catalogItemAvailability(item);
              const primaryMedia = item.mediaItems?.[0];
              const MediaIcon = mediaIcon(primaryMedia?.mediaType || item.mediaType);
              const updated = source.fromStore ? activityDateIso(item.updatedAt) : null;
              const description = compactContent(item.content || "");
              const name = item.productName || "Oferta sem nome";
              const detailHref = catalogDetailHref(tenant?.tenantId, item.id, { search, kind: kindFilter, availability: availabilityFilter });

              return (
                <article
                  key={item.id}
                  className="flex flex-col gap-3 px-4 py-3.5 transition hover:bg-[var(--cliente-surface-muted)] lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span aria-hidden="true" className="mt-0.5 hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[var(--cliente-primary)] sm:inline-flex">
                      <MediaIcon className="h-4 w-4" />
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link
                          href={detailHref}
                          className="min-w-0 break-words text-sm font-semibold text-[var(--cliente-card-text)] hover:text-[var(--cliente-primary)]"
                        >
                          {name}
                        </Link>
                        <StateBadge label={catalogKindLabels[kind]} tone="neutral" />
                        <StateBadge label={availability.label} tone={availability.tone} />
                      </div>

                      <p className="mt-1 break-words text-xs text-[var(--cliente-card-text-soft)]">
                        {[
                          item.productCategory,
                          item.sku ? `SKU ${item.sku}` : item.serviceKey ? `Código ${item.serviceKey}` : null,
                          source.label,
                          kind === "produto" && availability.label === "Disponível" && item.inventoryQuantity ? `${item.inventoryQuantity} un.` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>

                      {source.fromStore ? <p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">
                        {updated ? `Registro atualizado em ${new Date(updated).toLocaleDateString("pt-BR")}. ` : "Data de atualização indisponível. "}
                        Confirme o estoque na loja.
                      </p> : null}

                      {description ? (
                        <p className="mt-1 hidden text-xs text-[var(--cliente-card-text-muted)] sm:line-clamp-1">
                          {description}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 lg:justify-end">
                    <span className="text-[13.5px] font-semibold tabular-nums text-[var(--cliente-card-text)]">
                      {catalogItemPrice(item)}
                    </span>

                    <div className="flex items-center gap-1.5">
                      {item.checkoutUrl?.startsWith("https://") ? (
                        <a
                          href={item.checkoutUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Abrir link de checkout"
                          aria-label={`Abrir checkout de ${name}`}
                          className={itemActionClass}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      ) : null}

                      <Link
                        href={detailHref}
                        aria-label={`Ver detalhes de ${name}`}
                        className={`${itemActionClass} px-2.5 text-xs font-medium`}
                      >
                        Detalhes
                      </Link>

                      {canManage ? (
                        <Link
                          href={`/cliente/painel/produtos-servicos/novo?docId=${item.id}`}
                          title="Editar oferta"
                          aria-label={`Editar ${name}`}
                          className={itemActionClass}
                        >
                          <PencilLine className="h-3.5 w-3.5" />
                        </Link>
                      ) : null}

                      {canManage ? (
                        <button
                          type="button"
                          disabled={busyDocId === item.id}
                          onClick={() => void removeDoc(item.id)}
                          title="Remover oferta"
                          aria-label={`Remover ${name}`}
                          className={`${itemActionClass} hover:text-[var(--cliente-danger)] disabled:opacity-50`}
                        >
                          {busyDocId === item.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-2.5 text-[12px] text-[var(--cliente-card-text-soft)]">
              <span>
                Exibindo{" "}
                <strong className="text-[var(--cliente-card-text)]">
                  {Math.min(visibleCount, filteredDocs.length)}
                </strong>{" "}
                de <strong className="text-[var(--cliente-card-text)]">{filteredDocs.length}</strong> ofertas
              </span>
              {visibleCount < filteredDocs.length ? (
                <button
                  type="button"
                  onClick={() => setVisibleCount((current) => current + 40)}
                  className="inline-flex h-8 items-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-[12px] font-medium text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-hover)]"
                >
                  Mostrar mais ofertas (+40)
                </button>
              ) : null}
            </div>
          </>
        )}
      </PanelCard>
    </div>
  );
}
