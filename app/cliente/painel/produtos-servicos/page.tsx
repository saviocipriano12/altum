"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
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

function normalizeText(value: unknown) {
  return String(value || "").trim();
}

function tagValue(tags: string[], prefix: string) {
  const found = tags.find((tag) => tag.toLowerCase().startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : "";
}

function kindFromDoc(item: CatalogDoc): CatalogKind {
  const kind = tagValue(item.tags || [], "tipo:");
  if (kind === "servico" || kind === "plano" || kind === "pacote" || kind === "imovel") return kind;
  return "produto";
}

function kindLabelPt(kind: CatalogKind) {
  if (kind === "servico") return "Serviço";
  if (kind === "plano") return "Plano";
  if (kind === "pacote") return "Pacote";
  return "Produto";
}

function sourceFromDoc(item: CatalogDoc) {
  return tagValue(item.tags || [], "origem:") || "manual";
}

function statusLabel(value?: Availability) {
  if (value === "seasonal") return "Sazonal";
  if (value === "paused") return "Pausado";
  return "Ativo";
}

function statusTone(value?: Availability) {
  if (value === "paused") return "warning" as const;
  if (value === "seasonal") return "info" as const;
  return "success" as const;
}

function money(value?: number | null, currency = "BRL") {
  if (typeof value !== "number") return "Sob consulta";
  return value.toLocaleString("pt-BR", { style: "currency", currency: currency || "BRL" });
}

function priceLabel(item: CatalogDoc) {
  if (typeof item.priceFrom !== "number" && typeof item.priceTo !== "number") return "Sob consulta";
  if (typeof item.priceFrom === "number" && typeof item.priceTo === "number" && item.priceFrom !== item.priceTo) {
    return `${money(item.priceFrom, item.currency || "BRL")} – ${money(item.priceTo, item.currency || "BRL")}`;
  }
  return money(item.priceFrom ?? item.priceTo ?? null, item.currency || "BRL");
}

function stockLabel(item: CatalogDoc, kind: CatalogKind) {
  if (kind !== "produto") return "Serviço contínuo";
  if (item.inventoryQuantity === 0) return "Sem estoque";
  if (typeof item.inventoryQuantity === "number") return `${item.inventoryQuantity} un.`;
  return "Sob consulta";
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
  const { tenant, hasCapability } = useClienteTenant();
  const canManage = hasCapability("manage_ai");

  const [loading, setLoading] = useState(true);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [docs, setDocs] = useState<CatalogDoc[]>([]);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<CatalogKind | "all">("all");
  const [visibleCount, setVisibleCount] = useState(40);

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId) return;
    try {
      setLoading(true);
      setError(null);
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/kb-docs`);
      const payload = (await res.json()) as { items?: CatalogDoc[]; error?: string };
      if (!res.ok) throw new Error(payload.error || "Falha ao carregar catálogo.");
      setDocs((payload.items || []).filter((item) => item.type === "catalog"));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Falha ao carregar catálogo.");
    } finally {
      setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const stats = useMemo(() => {
    const active = docs.filter((item) => item.availability !== "paused").length;
    const withMedia = docs.filter((item) => mediaCount(item) > 0).length;
    const imported = docs.filter((item) => sourceFromDoc(item) !== "manual").length;
    const aiReady = docs.filter(isAiReady).length;
    return { total: docs.length, active, withMedia, imported, aiReady };
  }, [docs]);

  const filteredDocs = useMemo(() => {
    const term = search.trim().toLowerCase();
    return docs
      .filter((item) => {
        const kind = kindFromDoc(item);
        if (kindFilter !== "all" && kind !== kindFilter) return false;
        if (!term) return true;
        const haystack = `${item.productName || ""} ${item.productCategory || ""} ${item.sku || ""} ${item.targetProfile || ""} ${item.content || ""} ${(item.tags || []).join(" ")}`.toLowerCase();
        return haystack.includes(term);
      })
      .sort((a, b) => {
        if (a.availability === "paused" && b.availability !== "paused") return 1;
        if (a.availability !== "paused" && b.availability === "paused") return -1;
        return normalizeText(a.productName || a.content).localeCompare(
          normalizeText(b.productName || b.content),
          "pt-BR"
        );
      });
  }, [docs, kindFilter, search]);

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
        subtitle="Itens que a sua equipe e o Assistente Cyprian usam para tirar dúvidas, enviar mídia e recomendar vendas."
        actions={
          <>
            <Link
              href="/cliente/painel/conhecimento"
              className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-[12.5px] font-medium text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-muted)]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[var(--cliente-ai)]" />
              FAQ & Políticas
            </Link>
            {canManage ? (
              <>
                <Link
                  href="/cliente/painel/produtos-servicos/importar"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-[12.5px] font-medium text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-muted)]"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--cliente-primary)]" />
                  Importar planilha
                </Link>
                <Link
                  href="/cliente/painel/produtos-servicos/novo"
                  data-v4-solid=""
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-[var(--cliente-primary)] px-3 text-[12.5px] font-medium text-white transition hover:brightness-95"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Nova oferta
                </Link>
              </>
            ) : null}
          </>
        }
      />

      <StatStrip
        items={[
          { label: "Ofertas ativas", value: String(stats.active), subvalue: `de ${stats.total}`, tone: "success" },
          {
            label: "Prontas p/ IA vender",
            value: String(stats.aiReady),
            tone: stats.aiReady > 0 ? "ai" : "warning",
          },
          { label: "Com foto / PDF / vídeo", value: String(stats.withMedia), tone: "info" },
          { label: "Sincronizadas / Importadas", value: String(stats.imported) },
        ]}
      />

      {error ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-danger)_28%,var(--cliente-border))] bg-[var(--cliente-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-success)_28%,var(--cliente-border))] bg-[var(--cliente-success-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {notice}
        </div>
      ) : null}

      <PanelCard className="overflow-hidden p-0">
        <div className="flex flex-col gap-2.5 border-b border-[var(--cliente-border)] p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <ClientTabs
            value={kindFilter}
            onChange={(value) => {
              setKindFilter(value as CatalogKind | "all");
              setVisibleCount(40);
            }}
            items={KIND_OPTIONS}
          />

          <label className="relative min-w-[220px] sm:w-[290px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cliente-card-text-soft)]" />
            <input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setVisibleCount(40);
              }}
              placeholder="Buscar nome, SKU, categoria..."
              className="client-input h-8 w-full rounded-[7px] border pl-8 pr-2.5 text-[16px] outline-none sm:text-[12.5px]"
            />
          </label>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--cliente-primary)]" />
          </div>
        ) : filteredDocs.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={Package}
              title="Nenhum item no catálogo"
              description="Cadastre seus produtos ou serviços com preço e descrição para que o time e a IA recomendem com segurança."
              action={
                canManage ? (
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
              const kind = kindFromDoc(item);
              const source = sourceFromDoc(item);
              const primaryMedia = item.mediaItems?.[0];
              const totalMedia = mediaCount(item);
              const MediaIcon = mediaIcon(primaryMedia?.mediaType || item.mediaType);
              const ready = isAiReady(item);

              return (
                <article
                  key={item.id}
                  className="flex flex-col gap-3 px-4 py-3.5 transition hover:bg-[var(--cliente-surface-muted)] lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[var(--cliente-primary)]">
                      <MediaIcon className="h-4 w-4" />
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link
                          href={`/cliente/painel/produtos-servicos/${item.id}`}
                          className="truncate text-[13.5px] font-semibold text-[var(--cliente-card-text)] hover:text-[var(--cliente-primary)]"
                        >
                          {item.productName || "Oferta sem nome"}
                        </Link>
                        <StateBadge label={kindLabelPt(kind)} tone="neutral" />
                        <StateBadge label={statusLabel(item.availability)} tone={statusTone(item.availability)} />
                        {ready ? (
                          <StateBadge label="IA pronta" tone="ai" />
                        ) : (
                          <StateBadge label="Completar dados" tone="warning" />
                        )}
                        {source !== "manual" ? <StateBadge label={source} tone="info" /> : null}
                      </div>

                      <p className="mt-0.5 text-[12px] text-[var(--cliente-card-text-soft)]">
                        {[
                          item.productCategory,
                          item.sku ? `SKU ${item.sku}` : null,
                          stockLabel(item, kind),
                          totalMedia ? `${totalMedia} arquivo(s)` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>

                      {compactContent(item.content) ? (
                        <p className="mt-1 line-clamp-1 text-[12px] text-[var(--cliente-card-text-muted)]">
                          {compactContent(item.content)}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 lg:justify-end">
                    <span className="text-[13.5px] font-semibold tabular-nums text-[var(--cliente-card-text)]">
                      {priceLabel(item)}
                    </span>

                    <div className="flex items-center gap-1.5">
                      {item.checkoutUrl?.startsWith("https://") ? (
                        <a
                          href={item.checkoutUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Abrir link de checkout"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-primary)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      ) : null}

                      <Link
                        href={`/cliente/painel/produtos-servicos/${item.id}`}
                        className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-[12px] font-medium text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-muted)]"
                      >
                        Detalhes
                      </Link>

                      {canManage ? (
                        <Link
                          href={`/cliente/painel/produtos-servicos/novo?docId=${item.id}`}
                          title="Editar oferta"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-card-text)]"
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
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-danger)] disabled:opacity-50"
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
