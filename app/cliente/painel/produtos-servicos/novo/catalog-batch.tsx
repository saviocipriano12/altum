"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { ClientActionButton } from "@/app/cliente/painel/components/ui";
import { catalogBatchError, catalogBatchMarker, catalogBatchPayload, catalogSkuKey, pasteCatalogRows,
  restoreCatalogRows, type CatalogBatchFields, type CatalogBatchRow } from "@/lib/client-catalog-batch";
import { catalogBulkLimit, parseCatalogFormPrice } from "@/lib/client-catalog-input";
import { catalogItemPrice } from "@/lib/client-catalog-display";
import { catalogDetailHref, type CatalogBrowseContext } from "@/lib/client-catalog-navigation";
import { fetchInboxJson } from "@/lib/inbox-request";

const definiteErrors = new Set([400, 401, 403, 404, 409, 422]);
const fields: [keyof CatalogBatchFields, string][] = [
  ["name", "Nome"], ["category", "Categoria"], ["price", "Preço"], ["targetProfile", "Público"], ["sku", "SKU"], ["description", "Descrição"],
];
const inputClass = "client-input w-full rounded-lg border px-3 py-2 text-base sm:text-sm";
const statusText = { pending: "Pendente", rejected: "Precisa de revisão", saved: "Publicado", unconfirmed: "Confirmação pendente" };
type CatalogRecord = { id: string; type?: string; sku?: string | null; tags?: string[] };

export function CatalogBatch({ tenantId, userId, disabled, writePending, onPublishing, browse }: {
  tenantId: string; userId: string; disabled: boolean; writePending: RefObject<boolean>; onPublishing: (busy: boolean) => void;
  browse: CatalogBrowseContext;
}) {
  const id = useId();
  const storageKey = JSON.stringify(["cyprian:catalog-batch:v1", tenantId, userId]);
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/kb-docs`;
  const [rows, setRows] = useState<CatalogBatchRow[]>([]);
  const currentRows = useRef<CatalogBatchRow[]>([]);
  const [ready, setReady] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [working, setWorking] = useState<"publishing" | "checking" | null>(null);
  const operation = useRef<AbortController | null>(null);
  const firstRowFocus = useRef<HTMLHeadingElement | null>(null);
  const shouldFocusSummary = useRef(false);

  useEffect(() => {
    try {
      const restored = restoreCatalogRows(window.sessionStorage.getItem(storageKey));
      currentRows.current = restored;
      setRows(restored);
    } catch {
      setStorageUnavailable(true);
    }
    setReady(true);
    return () => operation.current?.abort();
  }, [storageKey]);

  useEffect(() => {
    if (rows.length && shouldFocusSummary.current) {
      shouldFocusSummary.current = false;
      firstRowFocus.current?.focus();
    }
  }, [rows.length]);

  useEffect(() => {
    if (!working && !(storageUnavailable && rows.some(row => row.status !== "saved"))) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [rows, storageUnavailable, working]);

  function saveRows(next: CatalogBatchRow[]) {
    currentRows.current = next;
    setRows(next);
    try {
      if (next.length) window.sessionStorage.setItem(storageKey, JSON.stringify(next));
      else window.sessionStorage.removeItem(storageKey);
    } catch {
      setStorageUnavailable(true);
    }
  }

  function changeRow(rowId: string, update: Partial<CatalogBatchRow>) {
    saveRows(currentRows.current.map(row => row.id === rowId ? { ...row, ...update } : row));
  }

  function review() {
    const lines = source.split(/\r?\n/).filter(line => line.trim()).length;
    setError("");
    if (!lines || lines > catalogBulkLimit) {
      setError(lines ? `O lote tem ${lines} linhas. Envie até ${catalogBulkLimit} por vez.` : "Cole pelo menos uma linha de produto.");
      return;
    }
    shouldFocusSummary.current = true;
    saveRows(pasteCatalogRows(source, () => crypto.randomUUID()));
    setSource("");
  }

  async function readCatalog(controller: AbortController) {
    const { response, payload } = await fetchInboxJson<{ items?: CatalogRecord[] }>(signal => authedFetch(endpoint, {
      signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
    }), 15_000);
    if (!response.ok || !Array.isArray(payload.items)) throw new Error("A consulta do catálogo está indisponível.");
    return payload.items.filter(item => item.type === "catalog");
  }

  async function checkPending() {
    if (operation.current || disabled) return;
    const controller = new AbortController();
    operation.current = controller;
    setWorking("checking");
    setStatus("");
    setError("");
    try {
      const recorded = await readCatalog(controller);
      if (controller.signal.aborted) return;
      let recovered = 0;
      saveRows(currentRows.current.map(row => {
        if (row.status !== "unconfirmed") return row;
        const found = recorded.filter(item => item.tags?.includes(catalogBatchMarker(row.id)));
        if (found.length !== 1 || !found[0]?.id) return row;
        recovered += 1;
        return { ...row, status: "saved", savedId: found[0].id, message: undefined };
      }));
      setStatus(recovered ? `O catálogo confirmou ${recovered} item(ns).` : "Ainda não encontramos a confirmação. As linhas pendentes de confirmação permanecem em revisão.");
    } catch {
      if (!controller.signal.aborted) setError("Não foi possível conferir o catálogo. Tente novamente.");
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setWorking(null);
    }
  }

  const skuCounts = new Map<string, number>();
  for (const row of rows) {
    const sku = catalogSkuKey(row.sku);
    if (sku) skuCounts.set(sku, (skuCounts.get(sku) || 0) + 1);
  }
  const valid = rows.filter(row => (row.status === "pending" || row.status === "rejected") && !catalogBatchError(row, skuCounts));
  const saved = rows.filter(row => row.status === "saved").length;
  const unconfirmed = rows.filter(row => row.status === "unconfirmed").length;

  async function publish() {
    if (operation.current || disabled || writePending.current || !valid.length) return;
    const controller = new AbortController();
    operation.current = controller;
    writePending.current = true;
    onPublishing(true);
    setWorking("publishing");
    setError("");
    setStatus("");
    try {
      const existingSku = new Set<string>();
      if (valid.some(row => catalogSkuKey(row.sku))) {
        const recorded = await readCatalog(controller);
        if (controller.signal.aborted) return;
        recorded.forEach(item => { if (item.sku) existingSku.add(catalogSkuKey(item.sku)); });
      }
      for (const row of valid) {
        if (controller.signal.aborted) return;
        const sku = catalogSkuKey(row.sku);
        if (sku && existingSku.has(sku)) {
          changeRow(row.id, { status: "rejected", message: "Este SKU já está cadastrado. Revise o código antes de publicar." });
          continue;
        }
        changeRow(row.id, { status: "unconfirmed", message: "Confira a publicação no catálogo antes de enviar de novo." });
        try {
          const { response, payload } = await fetchInboxJson<{ ok?: boolean; tenantId?: string; kbDocId?: string; error?: string }>(signal => authedFetch(endpoint, {
            method: "POST", signal: AbortSignal.any([signal, controller.signal]), headers: { "Content-Type": "application/json" },
            body: JSON.stringify(catalogBatchPayload(row)),
          }), 20_000);
          if (controller.signal.aborted) return;
          if (response.ok && payload.ok === true && payload.tenantId === tenantId && payload.kbDocId) {
            changeRow(row.id, { status: "saved", savedId: payload.kbDocId, message: undefined });
            if (sku) existingSku.add(sku);
          } else if (definiteErrors.has(response.status)) {
            changeRow(row.id, { status: "rejected", message: payload.error || "Revise os dados antes de publicar novamente." });
            if (response.status === 401 || response.status === 403) {
              setError("O acesso foi interrompido. Os itens restantes continuam no rascunho desta aba.");
              return;
            }
          } else {
            setError("A resposta da publicação foi interrompida. Confira o item no catálogo e publique os demais quando estiver pronto.");
            return;
          }
        } catch {
          if (!controller.signal.aborted) setError("A resposta da publicação foi interrompida. Confira o item no catálogo e publique os demais quando estiver pronto.");
          return;
        }
      }
      setStatus("Publicação encerrada. Confira a situação de cada item na lista.");
    } catch {
      if (!controller.signal.aborted) setError("Não foi possível conferir os SKUs do catálogo. Tente novamente.");
    } finally {
      operation.current = null;
      writePending.current = false;
      onPublishing(false);
      if (!controller.signal.aborted) setWorking(null);
    }
  }

  return <details className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
    <summary className="cursor-pointer text-sm font-semibold">Cadastrar produtos em lote{rows.length ? ` · ${saved} de ${rows.length} publicados` : ""}</summary>
    <div className="mt-4 space-y-4">
      {!ready ? <p role="status">Carregando o rascunho…</p> : null}
      {ready && !rows.length ? <div className="space-y-3">
        <p id={`${id}-help`} className="text-sm text-[var(--cliente-card-text-soft)]">Cole até 30 produtos, um por linha. Separe os campos por barra vertical.</p>
        <label htmlFor={`${id}-source`} className="block text-sm font-medium">Lista de produtos</label>
        <textarea id={`${id}-source`} aria-describedby={`${id}-help`} value={source} rows={4} className={inputClass}
          placeholder="Nome | Categoria | Preço | Público | Descrição" onChange={event => setSource(event.target.value)} />
        <ClientActionButton type="button" disabled={disabled || !source.trim()} onClick={review}>Revisar itens</ClientActionButton>
      </div> : null}
      {rows.length ? <>
        <div className="space-y-1">
          <h2 ref={firstRowFocus} tabIndex={-1} className="text-base font-semibold">Revisão do lote</h2>
          <p role="status" className="text-sm text-[var(--cliente-card-text-soft)]">{saved} publicados · {valid.length} prontos para publicar · {unconfirmed} aguardando confirmação</p>
          {storageUnavailable ? <p className="text-sm">Mantenha esta página aberta para preservar as alterações.</p> :
            <p className="text-sm text-[var(--cliente-card-text-soft)]">O rascunho pode ser retomado nesta aba após atualizar a página.</p>}
        </div>
        <ul className="space-y-2">
          {rows.map(row => {
            const issue = catalogBatchError(row, skuCounts) || row.message;
            const editable = row.status === "pending" || row.status === "rejected";
            return <li key={row.id} className="rounded-lg border border-[var(--cliente-border)] p-3">
              <details>
                <summary className="cursor-pointer break-words text-sm font-semibold">
                  Linha {row.line} · {row.name.trim() || "Sem nome"} · {statusText[row.status]}
                </summary>
                {editable ? <fieldset disabled={Boolean(working) || disabled} className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
                  <legend className="sr-only">Editar linha {row.line}</legend>
                  {fields.map(([field, label]) => <label key={field} className="space-y-1 text-xs font-medium">
                    <span>{label}</span>
                    {field === "description" ? <textarea rows={2} value={row[field]} className={inputClass}
                      onChange={event => changeRow(row.id, { [field]: event.target.value, status: "pending", message: undefined })} /> :
                      <input value={row[field]} className={inputClass} inputMode={field === "price" ? "decimal" : undefined}
                        onChange={event => changeRow(row.id, { [field]: event.target.value, status: "pending", message: undefined })} />}
                  </label>)}
                  <ClientActionButton type="button" onClick={() => saveRows(currentRows.current.filter(item => item.id !== row.id))}>Remover linha {row.line}</ClientActionButton>
                </fieldset> : null}
                {row.savedId ? <Link className="mt-2 inline-flex min-h-10 items-center text-sm underline" href={catalogDetailHref(tenantId, row.savedId, browse)}>Abrir item publicado</Link> : null}
              </details>
              <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{row.price.trim() && parseCatalogFormPrice(row.price) === null ? "Preço a revisar" : row.price.trim() ? catalogItemPrice({ priceFrom: parseCatalogFormPrice(row.price) }) : "Preço sob consulta"}</p>
              {issue && row.status !== "saved" ? <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">{issue}</p> : null}
            </li>;
          })}
        </ul>
        <div className="flex flex-wrap gap-2">
          {valid.length || working === "publishing" ? <ClientActionButton type="button" tone="primary" disabled={Boolean(working) || disabled} onClick={() => void publish()}>{working === "publishing" ? "Publicando…" : `Publicar ${valid.length} ${valid.length === 1 ? "item" : "itens"}`}</ClientActionButton> : null}
          {unconfirmed ? <ClientActionButton type="button" disabled={Boolean(working) || disabled} onClick={() => void checkPending()}>Conferir no catálogo</ClientActionButton> : null}
          {saved === rows.length ? <ClientActionButton type="button" disabled={Boolean(working)} onClick={() => { saveRows([]); setStatus(""); setError(""); }}>Começar novo lote</ClientActionButton> : null}
        </div>
      </> : null}
      {error ? <p role="alert" className="text-sm">{error}</p> : null}
      {status ? <p role="status" className="text-sm">{status}</p> : null}
    </div>
  </details>;
}
