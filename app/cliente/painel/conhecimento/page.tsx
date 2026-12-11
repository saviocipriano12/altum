"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Building2,
  CheckCircle2,
  FileText,
  HelpCircle,
  Loader2,
  Paperclip,
  PencilLine,
  Save,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { KNOWLEDGE_FILE_TEXT_LIMIT, KNOWLEDGE_TEXT_LIMIT, type KnowledgeFile } from "@/lib/knowledge-file";
import type { KnowledgeFilePreview } from "@/lib/client-knowledge-file";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  CardTitle,
  ClientActionButton,
  ClientTabs,
  EmptyState,
  MetricCard,
  PanelCard,
  SectionHeader,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type KbDoc = {
  id: string;
  type: "faq" | "catalog" | "policy";
  content: string;
  tags: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
  editRevision?: string | null;
  file?: KnowledgeFile | null;
};

type AiLog = {
  id: string;
  decision?: "respond" | "ask_more" | "handoff" | "skip";
  reason?: string;
  matchedKbDocIds?: string[];
  createdAt?: unknown;
};

type FormState = {
  type: "faq" | "policy";
  area: string;
  title: string;
  content: string;
  tags: string;
};

type Publication = {
  requestId: string;
  docId: string | null;
  body: { type: FormState["type"]; content: string; tags: string[]; expectedRevision?: string; file?: KnowledgeFile };
};

const EMPTY_FORM: FormState = {
  type: "faq",
  area: "Atendimento",
  title: "",
  content: "",
  tags: "",
};

const AREAS = ["Todos", "Atendimento", "Comercial", "Entrega", "Pagamento", "Politicas", "FAQ", "Documentos"] as const;

function clean(value: unknown, max = 180) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function toDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000);
  }
  if (typeof value === "number") return new Date(value);
  return null;
}

function formatDate(value: unknown) {
  const date = toDate(value);
  if (!date) return "sem data";
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function parseTags(value: string) {
  return value
    .split(/,|\n|;|\|/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function unique(values: string[]) {
  return Array.from(new Set(values.map((item) => item.trim()).filter(Boolean)));
}

function areaFromDoc(doc: KbDoc) {
  const areaTag = (doc.tags || []).find((tag) => tag.toLowerCase().startsWith("area:"));
  if (!areaTag) {
    if (doc.type === "policy") return "Politicas";
    if (doc.type === "catalog") return "Comercial";
    return "FAQ";
  }
  return areaTag.slice("area:".length).trim() || "FAQ";
}

function titleFromDoc(doc: KbDoc) {
  const firstLine = clean(doc.content.split("\n")[0], 1600);
  if (firstLine.toLowerCase().startsWith("titulo:")) return firstLine.slice(7).trim() || "Conhecimento";
  if (doc.type === "catalog") return clean((doc as KbDoc & { productName?: string }).productName, 120) || "Produto ou servico";
  return firstLine || "Conhecimento";
}

function bodyFromDoc(doc: KbDoc) {
  const lines = doc.content.split("\n");
  if (lines[0]?.toLowerCase().startsWith("titulo:")) return lines.slice(1).join("\n").trim();
  return doc.content;
}

function typeLabel(type: KbDoc["type"]) {
  if (type === "catalog") return "produto ou serviço";
  if (type === "policy") return "política";
  return "pergunta";
}

function typeTone(type: KbDoc["type"]) {
  if (type === "catalog") return "ai" as const;
  if (type === "policy") return "warning" as const;
  return "success" as const;
}

function buildContent(form: FormState) {
  return [`Titulo: ${form.title.trim()}`, form.content.trim()].filter(Boolean).join("\n\n");
}

function tagsFromForm(form: FormState) {
  return unique([`area:${form.area}`, form.type === "policy" ? "politica" : "faq", ...parseTags(form.tags)]);
}

function areaLabel(area: string) {
  return area === "Politicas" ? "Políticas" : area;
}

export default function ClienteConhecimentoPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canManage = hasCapability("manage_ai");
  const hasCatalog = hasModule("commerce");
  if (!tenant) return null;
  return <KnowledgeWorkspace key={JSON.stringify([tenant.tenantId, tenant.userId, canManage, hasCatalog])}
    tenantId={tenant.tenantId} canManage={canManage} hasCatalog={hasCatalog} />;
}

function KnowledgeWorkspace({ tenantId, canManage, hasCatalog }: { tenantId: string; canManage: boolean; hasCatalog: boolean }) {
  const [refreshing, setRefreshing] = useState(true);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingPublication, setPendingPublication] = useState<Publication | null>(null);
  const [revisionConflict, setRevisionConflict] = useState(false);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [docs, setDocs] = useState<KbDoc[]>([]);
  const [logs, setLogs] = useState<AiLog[] | null>(null);
  const [search, setSearch] = useState("");
  const [areaFilter, setAreaFilter] = useState("Todos");
  const [originFilter, setOriginFilter] = useState("all");
  const [editing, setEditing] = useState<{ id: string; revision: string } | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [sourceFile, setSourceFile] = useState<KnowledgeFile | null>(null);
  const [filePreview, setFilePreview] = useState<KnowledgeFilePreview | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const editorHeading = useRef<HTMLDivElement>(null);
  const editorContent = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileRequest = useRef<AbortController | null>(null);
  const libraryRequest = useRef<AbortController | null>(null);
  const writeRequest = useRef<AbortController | null>(null);
  const api = `/api/tenant/${encodeURIComponent(tenantId)}`;
  const catalogHref = `/cliente/painel/produtos-servicos?tenantId=${encodeURIComponent(tenantId)}`;
  const editingDocId = editing?.id;
  const publishedSource = docs.find((doc) => doc.id === editingDocId);
  const hasConfirmedLibrary = !refreshing && !libraryError;
  const contentLimit = sourceFile ? KNOWLEDGE_FILE_TEXT_LIMIT : KNOWLEDGE_TEXT_LIMIT;
  const contentLength = buildContent(form).length;

  const loadLibrary = useCallback(async () => {
    libraryRequest.current?.abort();
    const request = new AbortController();
    libraryRequest.current = request;
    setRefreshing(true);
    try {
      const { response, payload } = await fetchInboxJson<{ items?: KbDoc[] }>(signal =>
        authedFetch(`${api}/kb-docs?view=knowledge`, { signal: AbortSignal.any([signal, request.signal]), cache: "no-store" }));
      if (request.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setDocs([]);
        setLibraryError("Seu acesso à biblioteca está indisponível.");
        return;
      }
      if (!response.ok || !Array.isArray(payload?.items)) throw new Error();
      setDocs(payload.items);
      setLibraryError(null);
    } catch {
      if (!request.signal.aborted) setLibraryError("A biblioteca não pôde ser atualizada.");
    } finally {
      if (libraryRequest.current === request) libraryRequest.current = null;
      if (!request.signal.aborted) setRefreshing(false);
    }
  }, [api]);

  useEffect(() => {
    void loadLibrary();
    const activity = new AbortController();
    if (canManage) {
      void fetchInboxJson<{ items?: AiLog[] }>(signal =>
        authedFetch(`${api}/ai-logs`, { signal: AbortSignal.any([signal, activity.signal]), cache: "no-store" }))
        .then(({ response, payload }) => {
          if (!activity.signal.aborted && response.ok && Array.isArray(payload?.items)) setLogs(payload.items);
        }).catch(() => {});
    }
    return () => {
      activity.abort();
      libraryRequest.current?.abort();
      writeRequest.current?.abort();
      fileRequest.current?.abort();
    };
  }, [api, canManage, loadLibrary]);

  const usageMap = useMemo(() => {
    const map = new Map<string, number>();
    logs?.forEach((log) => {
      (log.matchedKbDocIds || []).forEach((docId) => map.set(docId, (map.get(docId) || 0) + 1));
    });
    return map;
  }, [logs]);

  const stats = useMemo(() => {
    const faq = docs.filter((doc) => doc.type === "faq").length;
    const policies = docs.filter((doc) => doc.type === "policy").length;
    const catalog = docs.filter((doc) => doc.type === "catalog").length;
    const used = docs.filter((doc) => (usageMap.get(doc.id) || 0) > 0).length;
    const thin = docs.filter((doc) => doc.type !== "catalog" && clean(doc.content, 2000).length < 90).length;
    return { total: docs.length, faq, policies, catalog, used, thin };
  }, [docs, usageMap]);

  const filteredDocs = useMemo(() => {
    const term = search.trim().toLowerCase();
    return docs
      .filter((doc) => {
        const area = areaFromDoc(doc);
        if (areaFilter !== "Todos" && area !== areaFilter) return false;
        const origin = doc.file ? "file" : doc.type === "catalog" ? "catalog" : "text";
        if (originFilter !== "all" && origin !== originFilter) return false;
        if (!term) return true;
        return `${titleFromDoc(doc)} ${doc.content} ${doc.file?.name ?? ""} ${(doc.tags || []).join(" ")}`.toLowerCase().includes(term);
      })
      .sort((a, b) => {
        const usedDiff = (usageMap.get(b.id) || 0) - (usageMap.get(a.id) || 0);
        if (usedDiff !== 0) return usedDiff;
        return titleFromDoc(a).localeCompare(titleFromDoc(b), "pt-BR");
      });
  }, [areaFilter, docs, originFilter, search, usageMap]);

  const topHandoff = useMemo(() => {
    const map = new Map<string, number>();
    logs
      ?.filter((log) => log.decision === "handoff")
      .forEach((log) => {
        const reason = clean(log.reason, 120) || "Sem motivo";
        map.set(reason, (map.get(reason) || 0) + 1);
      });
    return Array.from(map.entries())
      .map(([reason, total]) => ({ reason, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 4);
  }, [logs]);

  async function submitDoc(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || writeRequest.current || revisionConflict || fileRequest.current || filePreview) return;
    const content = buildContent(form);
    if (!pendingPublication && (!form.title.trim() || !form.content.trim() || content.length > contentLimit)) {
      setError(content.length > contentLimit
        ? `Use até ${contentLimit.toLocaleString("pt-BR")} caracteres no título e no conteúdo somados.`
        : "Preencha título e conteúdo.");
      return;
    }

    const publication: Publication = pendingPublication ?? {
      requestId: crypto.randomUUID(),
      docId: editing?.id ?? null,
      body: { type: form.type, content, tags: tagsFromForm(form), expectedRevision: editing?.revision, file: sourceFile ?? undefined },
    };
    const request = new AbortController();
    writeRequest.current = request;
    setPendingPublication(publication);
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const path = publication.docId ? `/kb-docs/${encodeURIComponent(publication.docId)}` : "/kb-docs";
      const { response, payload } = await fetchInboxJson<{ ok?: boolean; kbDocId?: string; code?: string; item?: KbDoc }>(signal =>
        authedFetch(`${api}${path}?view=knowledge`, {
          method: publication.docId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": publication.requestId },
          body: JSON.stringify(publication.body),
          signal: AbortSignal.any([signal, request.signal]),
        }));
      if (request.signal.aborted) return;
      if (response.status >= 500 || response.status === 408 || response.status === 429) throw new Error();
      if (!response.ok) {
        setPendingPublication(null);
        if (response.status === 409 && payload?.code === "knowledge_revision_conflict" && publication.docId) {
          setRevisionConflict(true);
          setError("Esta fonte mudou enquanto você editava. Seu texto foi mantido. Confira a versão publicada antes de continuar.");
          await loadLibrary();
        } else if (payload?.code === "knowledge_file_already_published") {
          setError("Este arquivo já está na biblioteca. Busque pelo nome do arquivo e abra a fonte para atualizá-la.");
          await loadLibrary();
        } else if (response.status === 409) {
          setError("A publicação não pôde ser confirmada. Confira a biblioteca antes de tentar novamente.");
          await loadLibrary();
        } else {
          setError(response.status === 401 || response.status === 403
            ? "Seu acesso à publicação está indisponível. O texto foi mantido."
            : "A publicação foi recusada. Confira os campos e tente novamente.");
        }
        return;
      }
      if (payload?.ok !== true || typeof payload.kbDocId !== "string") throw new Error();
      const item = payload.item;
      if (item && item.id === payload.kbDocId && item.editRevision) {
        setDocs((current) => [item, ...current.filter((doc) => doc.id !== item.id)]);
        if (libraryRequest.current) void loadLibrary();
      } else {
        void loadLibrary();
      }
      resetForm();
      setPendingPublication(null);
      setNotice("Publicação confirmada.");
    } catch {
      if (!request.signal.aborted) setError("A confirmação da publicação ainda não chegou. Confira a mesma tentativa para evitar duplicações.");
    } finally {
      if (!request.signal.aborted) setSaving(false);
      if (writeRequest.current === request) writeRequest.current = null;
    }
  }

  async function removeDoc(docId: string) {
    if (!canManage || writeRequest.current || pendingPublication || revisionConflict) return;
    const request = new AbortController();
    writeRequest.current = request;
    try {
      setBusyDocId(docId);
      setError(null);
      setNotice(null);
      const { response } = await fetchInboxJson(signal => authedFetch(`${api}/kb-docs/${encodeURIComponent(docId)}`, {
        method: "DELETE",
        signal: AbortSignal.any([signal, request.signal]),
      }));
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error();
      if (editingDocId === docId) resetForm();
      setNotice("Fonte removida.");
      await loadLibrary();
    } catch {
      if (!request.signal.aborted) setError("Não foi possível confirmar a remoção. Atualize a biblioteca para conferir.");
    } finally {
      if (!request.signal.aborted) setBusyDocId(null);
      if (writeRequest.current === request) writeRequest.current = null;
    }
  }

  function startEdit(doc: KbDoc) {
    if (doc.type === "catalog" || !doc.editRevision || writeRequest.current || pendingPublication || revisionConflict) return;
    setEditing({ id: doc.id, revision: doc.editRevision });
    clearFilePreview();
    setSourceFile(doc.file ?? null);
    setForm({
      type: doc.type === "policy" ? "policy" : "faq",
      area: areaFromDoc(doc),
      title: titleFromDoc(doc),
      content: doc.content.split("\n").slice(1).join("\n").trim() || bodyFromDoc(doc),
      tags: (doc.tags || []).filter((tag) => !tag.startsWith("area:") && tag !== "faq" && tag !== "politica").join(", "),
    });
    setNotice(null);
    setError(null);
    editorHeading.current?.focus();
  }

  function resetForm() {
    setEditing(null);
    setRevisionConflict(false);
    setForm(EMPTY_FORM);
    clearFilePreview();
    setSourceFile(null);
    setNotice(null);
    setError(null);
  }

  function applyTemplate(template: Partial<FormState>) {
    if (writeRequest.current || pendingPublication || revisionConflict) return;
    setEditing(null);
    clearFilePreview();
    setSourceFile(null);
    setForm((current) => ({ ...current, ...template }));
    setNotice(null);
    setError(null);
    editorHeading.current?.focus();
  }

  function continueEditing() {
    if (!hasConfirmedLibrary || writeRequest.current) return;
    setEditing(publishedSource?.editRevision ? { id: publishedSource.id, revision: publishedSource.editRevision } : null);
    setRevisionConflict(false);
    setError(null);
  }

  function clearFilePreview() {
    fileRequest.current?.abort();
    fileRequest.current = null;
    setReadingFile(false);
    setFilePreview(null);
  }

  async function readFile(file: File) {
    if (!canManage || pendingPublication || revisionConflict || writeRequest.current) return;
    clearFilePreview();
    const request = new AbortController();
    fileRequest.current = request;
    setReadingFile(true);
    setError(null);
    setNotice(null);
    const deadline = AbortSignal.timeout(30_000);
    const signal = AbortSignal.any([deadline, request.signal]);
    let abort = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const read = import("@/lib/client-knowledge-file").then(({ previewKnowledgeFile }) => previewKnowledgeFile(file, signal));
      const preview = await Promise.race([read, interrupted]);
      if (!request.signal.aborted) setFilePreview(preview);
    } catch (problem) {
      if (!request.signal.aborted) setError(deadline.aborted
        ? "A leitura demorou demais. Tente um arquivo menor."
        : problem instanceof Error && problem.name === "KnowledgeFileReadError"
          ? problem.message : "Não foi possível ler este arquivo. Confira o formato e tente novamente.");
    } finally {
      signal.removeEventListener("abort", abort);
      if (fileRequest.current === request) {
        fileRequest.current = null;
        setReadingFile(false);
      }
    }
  }

  function useFileText() {
    if (!filePreview || writeRequest.current || pendingPublication || revisionConflict) return;
    setSourceFile(filePreview.file);
    setForm(current => ({ ...current,
      area: current.title || current.content ? current.area : "Documentos",
      title: current.title || filePreview.file.name.replace(/\.[^.]+$/, "").slice(0, 150),
      content: filePreview.text,
    }));
    setFilePreview(null);
    setError(null);
    editorContent.current?.focus();
  }

  return (
    <div className="client-daily-page space-y-4">
      <SectionHeader
        title="Base do assistente"
        subtitle="Gerencie as fontes que orientam o assistente no atendimento."
        action={canManage || hasCatalog ? (
          <div className="flex flex-wrap gap-2">
            {hasCatalog ? (
              <Link href={catalogHref} className="inline-flex items-center gap-2 rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--cliente-card-text-muted)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-hover)]">
                Produtos e serviços
                <ArrowUpRight className="h-4 w-4" />
              </Link>
            ) : null}
            {canManage ? (
              <ClientActionButton type="button" tone="primary" onClick={() => editorHeading.current?.focus()}>
                {editingDocId || pendingPublication ? "Ir para o editor" : "Nova fonte"}
              </ClientActionButton>
            ) : null}
          </div>
        ) : undefined}
      />

      {hasConfirmedLibrary || docs.length ? (
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          <MetricCard label="Fontes" value={String(stats.total)} icon={FileText} trend={logs ? `${stats.used} usadas pelo assistente` : undefined} tone="ai" />
          <MetricCard label="Perguntas" value={String(stats.faq)} icon={HelpCircle} tone="success" />
          <MetricCard label="Políticas" value={String(stats.policies)} icon={ShieldCheck} tone="warning" />
          {hasCatalog ? <MetricCard label="Produtos" value={String(stats.catalog)} icon={Building2} tone="brand" /> : null}
          <MetricCard label="Fontes curtas" value={String(stats.thin)} icon={CheckCircle2} tone={stats.thin ? "warning" : "success"} />
        </section>
      ) : null}

      <section className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(360px,0.75fr)]">
        <PanelCard className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <CardTitle title="Biblioteca" />
            <ClientTabs
              value={areaFilter}
              onChange={setAreaFilter}
              items={AREAS.map((area) => ({ value: area, label: areaLabel(area) }))}
            />
          </div>

          {libraryError ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <p role="status">{libraryError} {docs.length ? "A lista mostra as versões da última consulta." : null}</p>
              <ClientActionButton type="button" tone="secondary" disabled={refreshing || saving} onClick={() => void loadLibrary()}>
                Atualizar biblioteca
              </ClientActionButton>
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            <label className="flex min-w-[12rem] flex-1 items-center gap-2 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2.5 text-sm text-[var(--cliente-card-text-muted)]">
              <Search className="h-4 w-4 shrink-0 text-[var(--cliente-primary)]" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar por assunto ou arquivo"
                aria-label="Buscar na biblioteca"
                className="min-w-0 w-full bg-transparent outline-none placeholder:text-[var(--cliente-card-text-soft)]"
              />
            </label>
            <select aria-label="Origem da fonte" value={originFilter} onChange={event => setOriginFilter(event.target.value)}
              className="client-input min-w-0 rounded-xl border px-3 py-2.5 text-sm">
              <option value="all">Todas as origens</option>
              <option value="file">Arquivos</option>
              <option value="text">Textos cadastrados</option>
              {hasCatalog ? <option value="catalog">Catálogo</option> : null}
            </select>
          </div>

          <div className="mt-4 space-y-3">
            {filteredDocs.length ? (
              filteredDocs.map((doc) => {
                const totalUsage = usageMap.get(doc.id) || 0;
                const isCatalog = doc.type === "catalog";
                return (
                  <article key={doc.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <StateBadge label={areaLabel(areaFromDoc(doc))} tone="neutral" />
                          <StateBadge label={typeLabel(doc.type)} tone={typeTone(doc.type)} />
                          {logs && totalUsage > 0 ? <StateBadge label={`${totalUsage} usos`} tone="success" /> : null}
                          {doc.updatedAt || doc.createdAt ? <StateBadge label={`atualizado ${formatDate(doc.updatedAt || doc.createdAt)}`} tone="neutral" /> : null}
                        </div>
                        <h3 className="mt-3 break-words text-lg font-semibold tracking-normal text-[var(--cliente-card-text)]">{titleFromDoc(doc)}</h3>
                        {doc.file ? (
                          <p className="mt-1 flex items-center gap-1.5 text-xs text-[var(--cliente-card-text-muted)]">
                            <Paperclip aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                            <span className="break-all">{doc.file.name}</span>
                          </p>
                        ) : null}
                        <p className="mt-2 line-clamp-4 break-words text-sm leading-6 text-[var(--cliente-card-text-muted)]">{bodyFromDoc(doc)}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {(doc.tags || []).filter((tag) => !tag.startsWith("area:")).slice(0, 8).map((tag) => (
                            <StateBadge key={`${doc.id}_${tag}`} label={tag} tone="neutral" />
                          ))}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap gap-2">
                        {isCatalog ? (
                          <Link
                            href={catalogHref}
                            className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:border-[var(--cliente-border-strong)]"
                          >
                            Editar oferta
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </Link>
                        ) : null}
                        {canManage && !isCatalog ? (
                          <button
                            type="button"
                            disabled={!doc.editRevision || Boolean(pendingPublication || revisionConflict || busyDocId)}
                            onClick={() => startEdit(doc)}
                            className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:border-[var(--cliente-border-strong)] disabled:opacity-60"
                          >
                            <PencilLine className="h-4 w-4" />
                            Editar
                          </button>
                        ) : null}
                        {canManage && !isCatalog ? (
                          <button
                            type="button"
                            disabled={Boolean(pendingPublication || revisionConflict || busyDocId)}
                            onClick={() => void removeDoc(doc.id)}
                            className="inline-flex items-center gap-2 rounded-xl border border-rose-400/20 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-500/15 disabled:opacity-60 dark:text-rose-100"
                          >
                            {busyDocId === doc.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                            Remover
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </article>
                );
              })
            ) : refreshing ? <p role="status" className="text-sm text-[var(--cliente-card-text-muted)]">Carregando biblioteca…</p>
              : hasConfirmedLibrary || docs.length ? (
                <EmptyState title={docs.length ? "Nenhuma fonte encontrada" : "A biblioteca ainda está vazia"}
                  description={docs.length ? "Ajuste a busca ou os filtros." : "Publique um texto ou importe um arquivo da sua empresa."} />
              ) : null}
          </div>
        </PanelCard>

        <div className="space-y-4">
          <PanelCard className="p-5 md:p-6">
            <div ref={editorHeading} tabIndex={-1} className="scroll-mt-4">
              <SectionHeader title={editingDocId ? "Editar fonte" : "Nova fonte"} />
            </div>

            {error ? (
              <p role="alert" className="mb-3 rounded-2xl border border-rose-400/20 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-100">
                {error}
              </p>
            ) : null}
            {notice ? (
              <p role="status" className="mb-3 rounded-2xl border border-emerald-400/20 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-100">
                {notice}
              </p>
            ) : null}
            {saving && pendingPublication ? (
              <p role="status" className="mb-3 text-sm text-[var(--cliente-card-text-muted)]">
                Confirmando publicação. A biblioteca continua mostrando as últimas versões consultadas.
              </p>
            ) : null}
            {editingDocId && publishedSource ? (
              <details open={revisionConflict || undefined} className="mb-3 rounded-xl border border-[var(--cliente-border)] p-3 text-sm break-words">
                <summary className="cursor-pointer font-semibold">
                  {hasConfirmedLibrary ? "Versão publicada" : "Última versão consultada"}
                </summary>
                <p className="mt-2 font-semibold">{titleFromDoc(publishedSource)}</p>
                <p className="mt-1 whitespace-pre-wrap">{bodyFromDoc(publishedSource)}</p>
              </details>
            ) : null}
            {revisionConflict ? (
              <div className="mb-3 flex flex-wrap gap-2">
                {hasConfirmedLibrary && !publishedSource ? <p className="w-full text-sm">A fonte saiu da biblioteca.</p> : null}
                <ClientActionButton type="button" tone="secondary" onClick={continueEditing} disabled={saving || !hasConfirmedLibrary}>
                  {publishedSource ? "Manter meu texto" : "Continuar como nova fonte"}
                </ClientActionButton>
                <ClientActionButton type="button" tone="secondary" onClick={resetForm} disabled={saving}>
                  Descartar edição
                </ClientActionButton>
              </div>
            ) : null}

            {canManage ? (
              <form onSubmit={submitDoc} className="space-y-3">
                <fieldset disabled={Boolean(pendingPublication || busyDocId)} className="min-w-0 space-y-3 disabled:opacity-70">
                  <div className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={fileInput}
                        type="file"
                        aria-label="Selecionar arquivo da fonte"
                        accept=".pdf,.docx,.txt"
                        hidden
                        onChange={event => {
                          const file = event.target.files?.[0];
                          event.target.value = "";
                          if (file) void readFile(file);
                        }}
                      />
                      <ClientActionButton type="button" tone="secondary" disabled={revisionConflict}
                        onClick={() => fileInput.current?.click()}>
                        <Paperclip aria-hidden="true" className="h-4 w-4" />
                        {sourceFile ? "Trocar arquivo" : "Importar arquivo"}
                      </ClientActionButton>
                      {readingFile ? (
                        <ClientActionButton type="button" tone="secondary" onClick={clearFilePreview}>Cancelar leitura</ClientActionButton>
                      ) : null}
                    </div>
                    {sourceFile ? <p className="break-all text-xs text-[var(--cliente-card-text-muted)]">{sourceFile.name}</p>
                      : <p className="text-xs text-[var(--cliente-card-text-muted)]">PDF com texto selecionável, DOCX ou TXT de até 10 MB.</p>}
                    {readingFile ? <p role="status" className="text-sm">Lendo arquivo…</p> : null}
                    {filePreview ? (
                      <div className="space-y-2 border-t border-[var(--cliente-border)] pt-2">
                        <p role="status" className="break-all text-sm font-semibold">{filePreview.file.name}</p>
                        <p className="line-clamp-3 break-words text-sm text-[var(--cliente-card-text-muted)]">{filePreview.text}</p>
                        {filePreview.pagesWithoutText > 0 ? (
                          <p className="text-xs text-[var(--cliente-card-text-muted)]">
                            {filePreview.pagesWithoutText === 1 ? "Uma página ficou sem texto selecionável." : `${filePreview.pagesWithoutText} páginas ficaram sem texto selecionável.`}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                          <ClientActionButton type="button" tone="secondary" onClick={useFileText}>
                            {form.content ? "Substituir texto em edição" : "Revisar texto no editor"}
                          </ClientActionButton>
                          <ClientActionButton type="button" tone="secondary" onClick={clearFilePreview}>Descartar arquivo</ClientActionButton>
                        </div>
                      </div>
                    ) : null}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FieldSelect
                      label="Tipo"
                      value={form.type}
                      onChange={(value) => setForm((current) => ({ ...current, type: value as "faq" | "policy" }))}
                      options={[
                        { value: "faq", label: "Pergunta frequente" },
                        { value: "policy", label: "Política ou regra" },
                      ]}
                    />
                    <FieldSelect
                      label="Área"
                      value={form.area}
                      onChange={(value) => setForm((current) => ({ ...current, area: value }))}
                      options={unique([...AREAS.filter((area) => area !== "Todos"), form.area]).map((area) => ({ value: area, label: areaLabel(area) }))}
                    />
                  </div>
                  <FieldInput label="Título" value={form.title} onChange={(value) => setForm((current) => ({ ...current, title: value }))} placeholder="Como explicamos o prazo de entrega" />
                  <FieldTextArea inputRef={editorContent} label="Conteúdo" value={form.content} onChange={(value) => setForm((current) => ({ ...current, content: value }))} />
                  {sourceFile ? (
                    <p className="text-xs text-[var(--cliente-card-text-muted)]">
                      Revise o texto que será usado pelo assistente. {contentLength.toLocaleString("pt-BR")} de {contentLimit.toLocaleString("pt-BR")} caracteres.
                    </p>
                  ) : null}
                  <FieldInput label="Tags (opcional)" value={form.tags} onChange={(value) => setForm((current) => ({ ...current, tags: value }))} placeholder="preço, garantia, prazo" />
                </fieldset>

                <div className="flex flex-wrap justify-end gap-2">
                  {(editingDocId || sourceFile) && !pendingPublication && !revisionConflict ? (
                    <ClientActionButton type="button" tone="secondary" onClick={resetForm} disabled={Boolean(busyDocId)}>
                      {editingDocId ? "Cancelar" : "Limpar rascunho"}
                    </ClientActionButton>
                  ) : null}
                  <ClientActionButton type="submit" tone="primary" disabled={saving || revisionConflict || readingFile || Boolean(filePreview || busyDocId)}>
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    {saving ? "Confirmando…" : pendingPublication ? "Conferir publicação" : editingDocId ? "Publicar atualização" : "Publicar fonte"}
                  </ClientActionButton>
                </div>
              </form>
            ) : (
              <EmptyState title="Somente leitura" description="Sua conta pode consultar as fontes publicadas." />
            )}
          </PanelCard>

          {canManage ? <PanelCard tone="ai" className="p-5">
            <CardTitle title="Modelos de fonte" />
            <fieldset disabled={Boolean(pendingPublication || revisionConflict || busyDocId)} className="mt-4 min-w-0 space-y-2 disabled:opacity-60">
              <TemplateButton
                title="Pergunta sobre preço"
                onClick={() =>
                  applyTemplate({
                    type: "faq",
                    area: "Comercial",
                    title: "Como responder quando perguntam preco",
                    content: "Explique a faixa de investimento, valide o contexto do cliente e direcione para a melhor proxima acao sem pressionar.",
                    tags: "preco, comercial, objeção",
                  })
                }
              />
              <TemplateButton
                title="Política de troca ou garantia"
                onClick={() =>
                  applyTemplate({
                    type: "policy",
                    area: "Politicas",
                    title: "Politica de troca e garantia",
                    content: "Descreva prazos, condicoes, excecoes e quando a IA deve chamar uma pessoa da equipe.",
                    tags: "troca, garantia, atendimento",
                  })
                }
              />
              <TemplateButton
                title="Processo de entrega"
                onClick={() =>
                  applyTemplate({
                    type: "policy",
                    area: "Entrega",
                    title: "Como explicamos prazos de entrega",
                    content: "Explique como o prazo e calculado, o que pode atrasar e quais informacoes o cliente precisa enviar.",
                    tags: "prazo, entrega, pos-venda",
                  })
                }
              />
            </fieldset>
          </PanelCard> : null}

          {canManage ? <PanelCard className="p-5">
            <CardTitle title="Motivos para chamar a equipe" subtitle="Use os motivos mais frequentes para decidir quais fontes incluir." />
            <div className="mt-4 space-y-2">
              {topHandoff.length ? (
                topHandoff.map((item) => (
                  <div key={item.reason} className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                    <p className="text-sm text-[var(--cliente-card-text-muted)]">{item.reason}</p>
                    <StateBadge label={`${item.total}x`} tone="warning" />
                  </div>
                ))
              ) : (
                <p className="text-sm text-[var(--cliente-card-text-muted)]">
                  {logs ? "Ainda não há escaladas nesta consulta." : "Atividade indisponível."}
                </p>
              )}
            </div>
          </PanelCard> : null}
        </div>
      </section>
    </div>
  );
}

function FieldInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="block text-xs font-semibold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">
      {label}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="client-input mt-2 w-full rounded-xl border px-3 py-2.5 text-sm font-normal normal-case tracking-normal outline-none placeholder:text-[var(--cliente-card-text-soft)]"
      />
    </label>
  );
}

function FieldTextArea({
  inputRef,
  label,
  value,
  onChange,
  placeholder,
}: {
  inputRef: React.Ref<HTMLTextAreaElement>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div className="block text-xs font-semibold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={7}
        placeholder={placeholder}
        className="client-input mt-2 w-full resize-y rounded-xl border px-3 py-2.5 text-sm font-normal normal-case leading-6 tracking-normal outline-none placeholder:text-[var(--cliente-card-text-soft)]"
      />
    </div>
  );
}

function FieldSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="block text-xs font-semibold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="client-input mt-2 w-full rounded-xl border px-3 py-2.5 text-sm font-normal normal-case tracking-normal outline-none"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function TemplateButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-3 text-left text-sm font-semibold text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)]"
    >
      <span className="inline-flex items-center gap-2">
        <FileText className="h-4 w-4 text-[var(--cliente-ai)]" />
        {title}
      </span>
    </button>
  );
}
