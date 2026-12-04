"use client";

import Link from "next/link";
import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  PackageCheck,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { catalogServiceKey, type CatalogImportItem, type CatalogImportKind } from "@/lib/catalog-import";
import { catalogFormPriceValue, parseCatalogFormPrice } from "@/lib/client-catalog-input";
import { catalogItemPrice } from "@/lib/client-catalog-display";
import { importCatalogKeys, importReviewWarnings, normalizeImportPreview, prepareImportPublication, restoreImportPublication,
  type ImportPublication } from "@/lib/client-catalog-import-review";
import { fetchInboxJson } from "@/lib/inbox-request";

type Preview = {
  fileName: string;
  fileSize: number;
  summary: string;
  engine: "ai" | "local";
  model: string | null;
  items: CatalogImportItem[];
  warnings: string[];
};

type PublishResult = {
  createdCount: number;
  duplicateCount: number;
  duplicates: string[];
  createdIds?: string[];
};

type RecordedOffer = { id: string; productName?: string; serviceKey?: string; type?: string; tags?: string[] };
type PublicationMatch = { id: string; confirmed: boolean };
const definiteRejections = new Set([400, 401, 403, 404, 422]);

const KIND_OPTIONS: Array<{ value: CatalogImportKind; label: string }> = [
  { value: "produto", label: "Produto" },
  { value: "servico", label: "Serviço" },
  { value: "plano", label: "Plano" },
  { value: "pacote", label: "Pacote" },
  { value: "imovel", label: "Imóvel" },
];
const allowedFiles = /\.(pdf|xlsx|xls|csv|tsv|txt|md)$/i;
const maxFileSize = 4 * 1024 * 1024;

function fileSizeLabel(value: number) {
  return value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`;
}

type PriceDraft = { from: string; to: string };

function reviewPrices({ from, to }: PriceDraft) {
  const priceFrom = parseCatalogFormPrice(from);
  const priceTo = parseCatalogFormPrice(to);
  const invalid = (from.trim() && priceFrom === null) || (to.trim() && priceTo === null);
  return { priceFrom, priceTo, issue: invalid ? "Confira o preço ou deixe o campo vazio."
    : priceFrom !== null && priceTo !== null && priceTo < priceFrom ? "O preço final deve ser igual ou maior que o inicial." : null };
}

function priceDraft(item: CatalogImportItem): PriceDraft {
  return { from: catalogFormPriceValue(item.priceFrom), to: catalogFormPriceValue(item.priceTo) };
}

function parseReviewLines(value: string) {
  return value.split(/\n|;/).map((item) => item.trim()).filter(Boolean).slice(0, 10);
}

export default function ImportarCatalogoPage() {
  const { tenant } = useClienteTenant();
  return <CatalogImportWorkspace key={JSON.stringify([tenant?.tenantId, tenant?.userId])} />;
}

function CatalogImportWorkspace() {
  const { tenant, hasCapability } = useClienteTenant();
  const storageKey = JSON.stringify(["cyprian:catalog-import-receipt:v1", tenant?.tenantId, tenant?.userId]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [prices, setPrices] = useState<Record<string, PriceDraft>>({});
  const [reviewIndex, setReviewIndex] = useState(0);
  const [analyzing, setAnalyzing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PublishResult | null>(null);
  const [receipt, setReceipt] = useState<ImportPublication | null>(null);
  const [verified, setVerified] = useState<Map<string, PublicationMatch | null> | null>(null);
  const [endingReview, setEndingReview] = useState(false);
  const [checking, setChecking] = useState(false);
  const [restoreReady, setRestoreReady] = useState(false);
  const [catalogKeys, setCatalogKeys] = useState<Set<string>>(new Set());
  const [catalogChecked, setCatalogChecked] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const analyzingRequest = useRef(false);
  const publishingRequest = useRef(false);
  const canManage = hasCapability("manage_ai");

  useEffect(() => {
    try { setReceipt(restoreImportPublication(window.sessionStorage.getItem(storageKey))); }
    catch { setStorageUnavailable(true); }
    setRestoreReady(true);
    return () => activeRequest.current?.abort();
  }, [storageKey]);

  useEffect(() => {
    if (!analyzing && !publishing && !(receipt && storageUnavailable)) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [analyzing, publishing, receipt, storageUnavailable]);

  const selectedItems = useMemo(
    () => (preview?.items || []).filter((item) => selectedIds.has(item.tempId)),
    [preview?.items, selectedIds]
  );
  const warningCount = useMemo(
    () => selectedItems.reduce((total, item) => total + item.warnings.length, 0),
    [selectedItems]
  );
  const invalidSelected = selectedItems.filter(item => !item.name.trim() || reviewPrices(prices[item.tempId] || priceDraft(item)).issue);
  const repeated = useMemo(() => importReviewWarnings(preview?.items || [], catalogKeys), [preview?.items, catalogKeys]);

  function rememberPublication(value: ImportPublication | null) {
    setReceipt(value);
    setVerified(null);
    setEndingReview(false);
    try {
      if (value) window.sessionStorage.setItem(storageKey, JSON.stringify(value));
      else window.sessionStorage.removeItem(storageKey);
    } catch { setStorageUnavailable(true); }
  }

  async function readCatalog(controller: AbortController) {
    if (!tenant?.tenantId) throw new Error("Selecione a empresa para conferir o catálogo.");
    const { response, payload } = await fetchInboxJson<{ items?: RecordedOffer[]; tenantId?: string }>(signal => authedFetch(
      `/api/tenant/${encodeURIComponent(tenant.tenantId)}/kb-docs`, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }), 15_000);
    if (!response.ok || payload.tenantId !== tenant.tenantId || !Array.isArray(payload.items)) throw new Error("Não foi possível conferir o catálogo.");
    return payload.items;
  }

  function chooseFile(nextFile: File | null) {
    if (analyzingRequest.current || publishingRequest.current || receipt) return;
    if (nextFile && (!allowedFiles.test(nextFile.name) || nextFile.size > maxFileSize || !nextFile.size)) {
      setFile(null);
      setError(!allowedFiles.test(nextFile.name) ? "Use PDF, Excel, CSV, TSV, TXT ou MD."
        : !nextFile.size ? "O arquivo está vazio. Escolha um arquivo com dados." : "Escolha um arquivo de até 4 MB.");
      return;
    }
    setFile(nextFile);
    setPreview(null);
    setSelectedIds(new Set());
    setPrices({});
    setReviewIndex(0);
    setCatalogKeys(new Set());
    setCatalogChecked(false);
    setResult(null);
    setError(null);
  }

  async function analyzeFile() {
    if (!tenant?.tenantId || !file || !canManage || !restoreReady || receipt || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    analyzingRequest.current = true;
    setAnalyzing(true);
    setError(null);
    setResult(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const catalog = readCatalog(controller).catch(() => null);
      const { response, payload } = await fetchInboxJson<{ preview?: Preview; error?: string }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenant.tenantId)}/catalog-import/preview`, {
          method: "POST", body: form, signal: AbortSignal.any([signal, controller.signal]),
        }), 75_000);
      if (controller.signal.aborted) return;
      if (!response.ok || !payload.preview) throw new Error(payload.error || "Não foi possível analisar o arquivo.");
      const items = normalizeImportPreview(payload.preview.items || []);
      if (!items.length) throw new Error("Nenhum item foi encontrado. Confira os cabeçalhos e o conteúdo do arquivo.");
      setPreview({ ...payload.preview, items });
      setPrices({});
      setReviewIndex(0);
      setSelectedIds(new Set(items.map(item => item.tempId)));
      const currentCatalog = await catalog;
      if (!controller.signal.aborted && currentCatalog) {
        setCatalogChecked(true);
        setCatalogKeys(importCatalogKeys(currentCatalog));
      }
    } catch (analysisError) {
      if (!controller.signal.aborted) setError(analysisError instanceof Error ? analysisError.message : "Não foi possível analisar o arquivo.");
    } finally {
      analyzingRequest.current = false;
      activeRequest.current = null;
      if (!controller.signal.aborted) setAnalyzing(false);
    }
  }

  function updateItem(tempId: string, patch: Partial<CatalogImportItem>) {
    setPreview((current) => current ? {
      ...current,
      items: current.items.map((item) => item.tempId === tempId ? { ...item, ...patch } : item),
    } : current);
  }

  function toggleItem(tempId: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(tempId)) next.delete(tempId);
      else next.add(tempId);
      return next;
    });
  }

  function toggleAll() {
    const allIds = preview?.items.map((item) => item.tempId) || [];
    setSelectedIds(selectedIds.size === allIds.length ? new Set() : new Set(allIds));
  }

  async function publishItems() {
    if (!tenant?.tenantId || !preview || !selectedItems.length || !canManage || receipt || activeRequest.current) return;
    if (invalidSelected.length) {
      setError("Revise nome e preço dos itens selecionados antes de publicar.");
      return;
    }
    const controller = new AbortController();
    activeRequest.current = controller;
    publishingRequest.current = true;
    setPublishing(true);
    setError(null);
    const publication = prepareImportPublication(preview.fileName, selectedItems.map(item => {
      const { priceFrom, priceTo } = reviewPrices(prices[item.tempId] || priceDraft(item));
      return { ...item, priceFrom, priceTo };
    }), () => crypto.randomUUID());
    rememberPublication(publication.receipt);
    try {
      const { response, payload } = await fetchInboxJson<PublishResult & { ok?: boolean; error?: string }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenant.tenantId)}/catalog-import`, {
          method: "POST", signal: AbortSignal.any([signal, controller.signal]), headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName: preview.fileName, items: publication.items }),
        }), 30_000);
      if (controller.signal.aborted) return;
      if (response.ok && payload.ok && typeof payload.createdCount === "number" && Array.isArray(payload.duplicates)) {
        rememberPublication(null);
        setResult(payload);
      } else if (response.status === 409 && Array.isArray(payload.duplicates) && payload.duplicates.length === selectedItems.length) {
        rememberPublication(null);
        setResult({ createdCount: 0, duplicateCount: payload.duplicates.length, duplicates: payload.duplicates });
      } else if (definiteRejections.has(response.status)) {
        rememberPublication(null);
        setError(payload.error || "Não foi possível publicar. Confira os dados e tente novamente.");
      } else {
        setError("O catálogo ainda precisa confirmar a publicação.");
      }
    } catch {
      if (!controller.signal.aborted) setError("O catálogo ainda precisa confirmar a publicação.");
    } finally {
      activeRequest.current = null;
      publishingRequest.current = false;
      if (!controller.signal.aborted) setPublishing(false);
    }
  }

  async function verifyPublication() {
    if (!receipt || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setChecking(true);
    setError(null);
    try {
      const recorded = await readCatalog(controller);
      if (controller.signal.aborted) return;
      const offers = recorded.filter(offer => offer.type === "catalog");
      const confirmations = new Map<string, PublicationMatch | null>();
      for (const item of receipt.items) {
        const matching = offers.filter(offer => offer.tags?.includes(item.marker));
        if (matching.length === 1) {
          confirmations.set(item.marker, { id: matching[0].id, confirmed: true });
          continue;
        }
        const key = catalogServiceKey(item.name);
        const sameName = key ? offers.filter(offer => catalogServiceKey(offer.serviceKey || offer.productName || "") === key) : [];
        confirmations.set(item.marker, sameName.length === 1 ? { id: sameName[0].id, confirmed: false } : null);
      }
      setVerified(confirmations);
    } catch {
      if (!controller.signal.aborted) setError("Não foi possível consultar o catálogo. Tente conferir de novo.");
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  if (receipt && !publishing) {
    const allFound = verified?.size === receipt.items.length && [...verified.values()].every(Boolean);
    const startNew = () => { rememberPublication(null); setPreview(null); setFile(null); };
    return <div className="client-daily-page mx-auto max-w-3xl space-y-4">
      <section className="space-y-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5">
        <h1 className="text-xl font-semibold">Conferir publicação</h1>
        <p className="break-words text-sm text-[var(--cliente-card-text-muted)]">{receipt.fileName}</p>
        <p className="text-sm">Confira a situação dos itens no catálogo antes de publicar outra vez.</p>
        {storageUnavailable ? <p className="text-sm">Mantenha a página aberta para preservar a conferência.</p> : null}
        {error ? <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p> : null}
        <ul className="divide-y divide-[var(--cliente-border)]">
          {receipt.items.map(item => {
            const match = verified?.get(item.marker);
            return <li key={item.marker} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="min-w-0 break-words">{item.name}</span>
              {match ? <Link href={`/cliente/painel/produtos-servicos/${encodeURIComponent(match.id)}`} className="underline">{match.confirmed ? "Publicado · abrir ficha" : "Nome encontrado · conferir ficha"}</Link>
                : <span className="text-[var(--cliente-card-text-soft)]">Aguardando confirmação</span>}
            </li>;
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => void verifyPublication()} disabled={checking} className="min-h-11 rounded-lg bg-[var(--cliente-primary)] px-4 text-sm font-semibold text-white disabled:opacity-55">{checking ? "Conferindo…" : "Conferir no catálogo"}</button>
          <Link href="/cliente/painel/produtos-servicos" className="inline-flex min-h-11 items-center text-sm underline">Ver catálogo</Link>
          {allFound ? <button type="button" className="min-h-11 text-sm underline" onClick={startNew}>Importar outro arquivo</button> : null}
          {verified && !allFound ? <button type="button" className="min-h-11 text-sm underline" onClick={() => setEndingReview(true)}>Encerrar conferência</button> : null}
        </div>
        {endingReview ? <div className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3 text-sm">
          <p>A Cyprian ainda aguarda a confirmação de alguns itens. Encerrar limpa esta lista de conferência. Confira os itens no catálogo antes de reenviar o arquivo.</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="min-h-11 font-semibold underline" onClick={startNew}>Encerrar e escolher outro arquivo</button>
            <button type="button" className="min-h-11 underline" onClick={() => setEndingReview(false)}>Continuar conferindo</button>
          </div>
        </div> : null}
      </section>
    </div>;
  }

  if (result) {
    return (
      <div className="client-daily-page mx-auto max-w-3xl space-y-4">
        <section className="overflow-hidden rounded-[24px] border border-[color:color-mix(in_srgb,var(--cliente-success)_28%,var(--cliente-border))] bg-[linear-gradient(145deg,var(--cliente-card),color-mix(in_srgb,var(--cliente-success)_8%,var(--cliente-card)))] p-7 text-center shadow-[var(--cliente-shadow-soft)] md:p-10">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-[22px] bg-[var(--cliente-success-soft)] text-[var(--cliente-success)]">
            <PackageCheck className="h-8 w-8" />
          </span>
          <p className="mt-5 text-xs font-black uppercase tracking-[0.16em] text-[var(--cliente-success)]">Catálogo publicado</p>
          <h1 className="mt-2 text-2xl font-semibold text-[var(--cliente-card-text)]">{result.createdCount ? `${result.createdCount} ${result.createdCount === 1 ? "oferta publicada" : "ofertas publicadas"}` : "Os itens já estão no catálogo"}</h1>
          <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-[var(--cliente-card-text-muted)]">
            Os itens já estão disponíveis em Produtos & Serviços e passam a compor o contexto comercial da Cyprian.
          </p>
          {result.duplicateCount ? (
            <details className="mx-auto mt-4 max-w-xl rounded-xl border border-[var(--cliente-border)] p-3 text-left text-sm">
              <summary className="cursor-pointer font-semibold">{result.duplicateCount} {result.duplicateCount === 1 ? "item já cadastrado" : "itens já cadastrados"}</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5">{result.duplicates.map((name, index) => <li key={`${index}:${name}`} className="break-words">{name}</li>)}</ul>
            </details>
          ) : null}
          {result.createdIds?.length ? <details className="mx-auto mt-4 max-w-xl rounded-xl border border-[var(--cliente-border)] p-3 text-left text-sm">
            <summary className="cursor-pointer font-semibold">Fichas recém-publicadas</summary>
            <ul className="mt-2 space-y-1">{result.createdIds.map((id, index) => <li key={id}><Link href={`/cliente/painel/produtos-servicos/${encodeURIComponent(id)}`} className="underline">Abrir ficha {index + 1}</Link></li>)}</ul>
          </details> : null}
          <div className="mt-7 flex flex-wrap justify-center gap-2">
            <Link href="/cliente/painel/produtos-servicos" className="inline-flex items-center gap-2 rounded-[14px] bg-[var(--cliente-primary)] px-5 py-3 text-sm font-bold text-white">
              Ver catálogo
            </Link>
            <button type="button" onClick={() => chooseFile(null)} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-5 py-3 text-sm font-bold text-[var(--cliente-card-text)]">
              Importar outro arquivo
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="client-daily-page space-y-4">
      <section className="rounded-[24px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_20%,var(--cliente-border))] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-primary)_11%,var(--cliente-card)),var(--cliente-card)_62%,color-mix(in_srgb,var(--cliente-ai)_8%,var(--cliente-card)))] p-5 shadow-[var(--cliente-shadow-soft)] md:p-7">
        <Link href="/cliente/painel/produtos-servicos" className="inline-flex items-center gap-2 text-sm font-bold text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-primary)]">
          <ArrowLeft className="h-4 w-4" /> Voltar ao catálogo
        </Link>
        <div className="mt-5 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-3xl">
            <div className="flex flex-wrap gap-2">
              <span className="rounded-full bg-[var(--cliente-primary-soft)] px-3 py-1 text-xs font-black uppercase tracking-[0.12em] text-[var(--cliente-primary)]">Importação inteligente</span>
              <span className="rounded-full bg-[var(--cliente-ai-soft)] px-3 py-1 text-xs font-black uppercase tracking-[0.12em] text-[var(--cliente-ai)]">Revisão antes de publicar</span>
            </div>
            <h1 className="mt-4 text-2xl font-black tracking-tight text-[var(--cliente-card-text)] md:text-3xl">Transforme seu arquivo em um catálogo comercial utilizável.</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--cliente-card-text-muted)]">A Cyprian identifica ofertas, preços e argumentos. Você revisa tudo e decide o que entra na operação.</p>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <FlowStep number="1" label="Enviar" active={!preview} />
            <FlowStep number="2" label="Revisar" active={Boolean(preview) && !publishing} />
            <FlowStep number="3" label="Publicar" active={publishing} />
          </div>
        </div>
      </section>

      {error ? <p role="alert" className="rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">{error}</p> : null}

      {!preview ? (
        <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5 shadow-[var(--cliente-shadow-soft)] md:p-7">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={analyzing}
              className="flex min-h-64 w-full flex-col items-center justify-center rounded-[20px] border border-dashed border-[color:color-mix(in_srgb,var(--cliente-primary)_38%,var(--cliente-border))] bg-[var(--cliente-primary-soft)]/40 px-5 text-center transition hover:border-[var(--cliente-primary)] hover:bg-[var(--cliente-primary-soft)]"
            >
              <span className="flex h-14 w-14 items-center justify-center rounded-[20px] bg-[var(--cliente-card)] text-[var(--cliente-primary)] shadow-sm"><UploadCloud className="h-7 w-7" /></span>
              <p className="mt-4 text-base font-black text-[var(--cliente-card-text)]">{file ? file.name : "Escolha seu catálogo ou planilha"}</p>
              <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">{file ? fileSizeLabel(file.size) : "PDF, Excel, CSV, TSV ou TXT · até 4 MB"}</p>
              <input ref={fileRef} type="file" accept=".pdf,.xlsx,.xls,.csv,.tsv,.txt,.md" className="hidden" onChange={(event: ChangeEvent<HTMLInputElement>) => chooseFile(event.target.files?.[0] || null)} />
            </button>
            {analyzing ? <p role="status" className="mt-3 text-sm">Mantenha a aba aberta enquanto a Cyprian lê o arquivo.</p> : null}
            <button type="button" onClick={analyzeFile} disabled={!restoreReady || !file || analyzing || !canManage} className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-[16px] bg-[var(--cliente-primary)] px-5 py-3.5 text-sm font-black text-white shadow-sm transition hover:bg-[var(--cliente-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50">
              {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {analyzing ? "Lendo e organizando o catálogo..." : "Analisar arquivo"}
            </button>
          </div>
          <aside className="rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5 shadow-[var(--cliente-shadow-soft)]">
            <p className="text-sm font-black text-[var(--cliente-card-text)]">O que a Cyprian prepara</p>
            <div className="mt-4 space-y-3">
              {["Produtos, serviços, planos e pacotes", "Preço e categoria", "Descrição e principais benefícios", "FAQ, objeções e indicação comercial", "Alertas do que precisa ser revisado"].map((label) => (
                <div key={label} className="flex gap-3 text-sm text-[var(--cliente-card-text-muted)]"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cliente-success)]" />{label}</div>
              ))}
            </div>
            <p className="mt-5 rounded-2xl bg-[var(--cliente-surface-muted)] px-4 py-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">Nenhum item é publicado automaticamente. Arquivos CSV funcionam mesmo sem IA; PDF e Excel usam a interpretação inteligente contratada.</p>
          </aside>
        </section>
      ) : (
        <>
          <section className="rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5 shadow-[var(--cliente-shadow-soft)]">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[16px] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]"><FileSpreadsheet className="h-5 w-5" /></span>
                <div className="min-w-0"><p className="truncate text-sm font-black text-[var(--cliente-card-text)]">{preview.fileName}</p><p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">{preview.summary}</p></div>
              </div>
              <div className="flex flex-wrap gap-2">
                <span className="rounded-full bg-[var(--cliente-ai-soft)] px-3 py-1.5 text-xs font-bold text-[var(--cliente-ai)]">{preview.engine === "ai" ? "Organizado com IA" : "Leitura da planilha"}</span>
                <span className="rounded-full bg-[var(--cliente-surface-muted)] px-3 py-1.5 text-xs font-bold text-[var(--cliente-card-text-muted)]">{preview.items.length} {preview.items.length === 1 ? "item" : "itens"}</span>
                <button type="button" disabled={publishing} onClick={() => chooseFile(null)} className="inline-flex items-center gap-1 rounded-full border border-[var(--cliente-border)] px-3 py-1.5 text-xs font-bold text-[var(--cliente-card-text-muted)]"><X className="h-3.5 w-3.5" /> Trocar arquivo</button>
              </div>
            </div>
            {preview.warnings.map((warning) => <p key={warning} className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{warning}</p>)}
            {!catalogChecked && !analyzing ? <p className="mt-2 text-sm text-[var(--cliente-card-text-soft)]">A lista de ofertas existentes será conferida na publicação.</p> : null}
          </section>

          <section className="rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] shadow-[var(--cliente-shadow-soft)]">
            <div className="flex flex-col gap-3 border-b border-[var(--cliente-border)] p-4 md:flex-row md:items-center md:justify-between md:px-5">
              <div><h2 className="text-base font-black text-[var(--cliente-card-text)]">Revise antes de publicar</h2><p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">Corrija nome, tipo, preço e contexto comercial quando necessário.</p></div>
              <button type="button" disabled={publishing} onClick={toggleAll} className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-[var(--cliente-primary)]"><Check className="h-4 w-4" />{selectedIds.size === preview.items.length ? "Desmarcar todos" : "Selecionar todos"}</button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2 md:hidden">
              <button type="button" className="min-h-11 text-sm font-semibold disabled:opacity-50" onClick={() => setReviewIndex(index => index - 1)} disabled={reviewIndex === 0}>Anterior</button>
              <p role="status" className="text-sm">Item {reviewIndex + 1} de {preview.items.length}{invalidSelected.length ? ` · ${invalidSelected.length} a revisar` : ""}</p>
              <button type="button" className="min-h-11 text-sm font-semibold disabled:opacity-50" onClick={() => setReviewIndex(index => index + 1)} disabled={reviewIndex >= preview.items.length - 1}>Próximo</button>
            </div>
            <fieldset disabled={publishing} className="min-w-0 divide-y divide-[var(--cliente-border)]">
              <legend className="sr-only">Ofertas para revisar</legend>
              {preview.items.map((item, index) => <div key={item.tempId} className={index === reviewIndex ? "block" : "hidden md:block"}>
                <CatalogReviewRow item={item} selected={selectedIds.has(item.tempId)} onToggle={() => toggleItem(item.tempId)} onChange={patch => updateItem(item.tempId, patch)}
                  repeatedName={repeated.get(item.tempId)} prices={prices[item.tempId] || priceDraft(item)}
                  onPriceChange={patch => setPrices(current => ({ ...current, [item.tempId]: { ...(current[item.tempId] || priceDraft(item)), ...patch } }))} />
              </div>)}
            </fieldset>
          </section>

          <section className="sticky bottom-3 z-10 flex flex-col gap-3 rounded-[20px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_24%,var(--cliente-border))] bg-[color:color-mix(in_srgb,var(--cliente-card)_94%,transparent)] p-4 shadow-[0_18px_50px_rgba(15,23,42,0.16)] backdrop-blur md:flex-row md:items-center md:justify-between">
            <div><p className="text-sm font-semibold text-[var(--cliente-card-text)]">{selectedItems.length} de {preview.items.length} selecionados</p><p className="mt-0.5 text-xs text-[var(--cliente-card-text-muted)]">{invalidSelected.length ? `Corrija nome ou preço em ${invalidSelected.length} ${invalidSelected.length === 1 ? "item" : "itens"} para publicar.` : warningCount ? `${warningCount} alertas para revisar` : "Itens prontos para publicar"}</p></div>
            <button type="button" onClick={publishItems} disabled={!selectedItems.length || publishing || invalidSelected.length > 0} className="inline-flex items-center justify-center gap-2 rounded-[16px] bg-[var(--cliente-primary)] px-6 py-3.5 text-sm font-black text-white disabled:cursor-not-allowed disabled:opacity-50">
              {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageCheck className="h-4 w-4" />}{publishing ? "Publicando..." : "Publicar no catálogo"}
            </button>
          </section>
        </>
      )}
    </div>
  );
}

function FlowStep({ number, label, active }: { number: string; label: string; active: boolean }) {
  return <div aria-current={active ? "step" : undefined} className={`rounded-[14px] border px-3 py-2 ${active ? "border-[color:color-mix(in_srgb,var(--cliente-primary)_30%,var(--cliente-border))] bg-[var(--cliente-card)] text-[var(--cliente-primary)] shadow-sm" : "border-transparent bg-[var(--cliente-surface-muted)] text-[var(--cliente-card-text-soft)]"}`}><p className="text-xs font-black">{number}</p><p className="text-[11px] font-bold">{label}</p></div>;
}

function CatalogReviewRow({ item, selected, onToggle, onChange, repeatedName, prices, onPriceChange }: {
  item: CatalogImportItem; selected: boolean; onToggle: () => void; onChange: (patch: Partial<CatalogImportItem>) => void;
  repeatedName?: string; prices: PriceDraft; onPriceChange: (patch: Partial<PriceDraft>) => void;
}) {
  const { issue, priceFrom, priceTo } = reviewPrices(prices);
  return (
    <article className={`p-4 transition md:p-5 ${selected ? "bg-transparent" : "bg-[var(--cliente-surface-muted)] opacity-65"}`}>
      <div className="flex items-start gap-3">
        <button type="button" onClick={onToggle} aria-label={selected ? `Desmarcar ${item.name}` : `Selecionar ${item.name}`} className={`mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${selected ? "border-[var(--cliente-primary)] bg-[var(--cliente-primary)] text-white" : "border-[var(--cliente-border)] bg-[var(--cliente-card)] text-transparent"}`}><Check className="h-4 w-4" /></button>
        <div className="min-w-0 flex-1">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <ReviewInput label="Nome da oferta" value={item.name} onChange={(value) => onChange({ name: value })} />
            <label className="text-[11px] font-black uppercase tracking-[0.1em] text-[var(--cliente-card-text-soft)]">Tipo<select value={item.kind} onChange={(event) => onChange({ kind: event.target.value as CatalogImportKind })} className="client-input mt-1.5 w-full rounded-xl border px-3 py-2.5 text-sm font-bold normal-case tracking-normal outline-none">{KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <ReviewInput label="Categoria" value={item.category} onChange={(value) => onChange({ category: value })} />
            <ReviewInput label="Preço inicial" value={prices.from} onChange={value => onPriceChange({ from: value })} placeholder="R$ 0,00" inputMode="decimal" />
            <ReviewInput label="Preço final" value={prices.to} onChange={value => onPriceChange({ to: value })} placeholder="Opcional" inputMode="decimal" />
            <p className="self-end text-sm text-[var(--cliente-card-text-soft)]">{issue || catalogItemPrice({ priceFrom, priceTo })}</p>
            {item.name.trim() ? null : <p className="text-sm text-[var(--cliente-danger)]">Informe o nome da oferta.</p>}
          </div>
          {repeatedName ? <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">{repeatedName}</p> : null}
          <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(180px,0.8fr)_minmax(260px,1.4fr)]">
            <ReviewInput label="Público ideal" value={item.targetProfile} onChange={(value) => onChange({ targetProfile: value })} placeholder="Para quem faz sentido" />
            <label className="text-[11px] font-black uppercase tracking-[0.1em] text-[var(--cliente-card-text-soft)]">Descrição comercial<textarea value={item.description} onChange={(event) => onChange({ description: event.target.value })} rows={2} className="client-input mt-1.5 w-full resize-y rounded-xl border px-3 py-2.5 text-sm font-medium normal-case leading-5 tracking-normal outline-none" /></label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2.5 py-1 text-[11px] font-black ${item.confidence === "high" ? "bg-emerald-50 text-emerald-700" : item.confidence === "low" ? "bg-amber-50 text-amber-800" : "bg-blue-50 text-blue-700"}`}>{item.confidence === "high" ? "Alta confiança" : item.confidence === "low" ? "Revisar com atenção" : "Confiança média"}</span>
            {item.benefits.length ? <span className="rounded-full bg-[var(--cliente-ai-soft)] px-2.5 py-1 text-[11px] font-bold text-[var(--cliente-ai)]">{item.benefits.length} benefício(s)</span> : null}
            {item.commonQuestions.length ? <span className="rounded-full bg-[var(--cliente-primary-soft)] px-2.5 py-1 text-[11px] font-bold text-[var(--cliente-primary)]">{item.commonQuestions.length} FAQ(s)</span> : null}
            {item.warnings.map((warning) => <span key={warning} className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800"><AlertTriangle className="h-3 w-3" />{warning}</span>)}
          </div>
          <details className="mt-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-3">
            <summary className="cursor-pointer text-xs font-black text-[var(--cliente-primary)]">Revisar argumentos, dúvidas e recomendação</summary>
            <div className="mt-4 grid gap-3 lg:grid-cols-2">
              <ReviewTextarea label="Principais benefícios" value={item.benefits.join("\n")} onChange={(value) => onChange({ benefits: parseReviewLines(value) })} placeholder="Um benefício por linha" />
              <ReviewTextarea label="Dúvidas frequentes" value={item.commonQuestions.join("\n")} onChange={(value) => onChange({ commonQuestions: parseReviewLines(value) })} placeholder="Uma dúvida por linha" />
              <ReviewTextarea label="Objeções comuns" value={item.objections.join("\n")} onChange={(value) => onChange({ objections: parseReviewLines(value) })} placeholder="Uma objeção por linha" />
              <ReviewTextarea label="Quando recomendar" value={item.whenRecommend} onChange={(value) => onChange({ whenRecommend: value })} placeholder="Situação ou necessidade ideal" />
            </div>
          </details>
        </div>
      </div>
    </article>
  );
}

function ReviewInput({ label, value, onChange, placeholder, inputMode }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; inputMode?: "decimal";
}) {
  return <label className="text-[11px] font-semibold text-[var(--cliente-card-text-soft)]">{label}<input value={value} onChange={event => onChange(event.target.value)} inputMode={inputMode} placeholder={placeholder} className="client-input mt-1.5 w-full rounded-xl border px-3 py-2.5 text-base font-medium outline-none sm:text-sm" /></label>;
}

function ReviewTextarea({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (value: string) => void; placeholder?: string }) {
  return <label className="text-[11px] font-black uppercase tracking-[0.1em] text-[var(--cliente-card-text-soft)]">{label}<textarea value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} rows={3} className="client-input mt-1.5 w-full resize-y rounded-xl border px-3 py-2.5 text-sm font-medium normal-case leading-5 tracking-normal outline-none" /></label>;
}
