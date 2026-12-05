"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, MoreHorizontal, RefreshCw, Search } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { StateBadge } from "@/app/cliente/painel/components/ui";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialHref, commercialRecordId } from "@/lib/client-commercial-navigation";
import controls from "../canais/channels.module.css";
import styles from "./trash.module.css";

type TrashItem = {
  id: string;
  entity: string;
  entityId: string;
  label: string;
  documentCount: number;
  storageObjectCount?: number;
  createdAt: string | null;
  expiresAt: string | null;
  needsReview: boolean;
  canPurge: boolean;
  canRecover: boolean;
  preparationFailed: boolean;
  recoveryMessage: string;
};

type Action = "read" | "restore" | "delete";
type Task = { action: Action; id?: string };
type Outcome = { action: Exclude<Action, "read">; item: TrashItem };
type Problem = { message: string; support?: boolean; origin?: TrashItem };

const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const countFormat = new Intl.NumberFormat("pt-BR");

function formatDate(value: string) {
  return dateFormat.format(new Date(value));
}

function validDate(value: string | null): value is string {
  return Boolean(value && Number.isFinite(Date.parse(value)));
}

function searchableName(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").trim().replace(/\s+/g, " ");
}

class TrashRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function explainFailure(caught: unknown, action: Exclude<Action, "read">): Problem {
  const detail = caught instanceof TrashRequestError
    ? caught.message.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase() : "";
  if (/registro ativo alterado/.test(detail)) {
    return { message: "Já existe um registro ativo com alterações. Confira o item na origem e peça ajuda para conciliar a cópia.", support: true };
  }
  if (/copia de seguranca incompleta|manifesto incompleto/.test(detail)) {
    return { message: "A cópia está incompleta e a operação foi bloqueada. Fale com o suporte para revisar o item.", support: true };
  }
  if (/item da lixeira nao encontrado/.test(detail)) {
    return { message: "O item não está mais na lixeira. Ele pode ter sido restaurado ou excluído em outra sessão." };
  }
  if (caught instanceof TrashRequestError && caught.status === 409) {
    return { message: "O item mudou ou outra operação está em andamento. Confira a situação atual antes de tentar novamente." };
  }
  if (action === "delete") {
    return { message: "Não foi possível confirmar a exclusão. Confira a situação do item antes de repetir a operação." };
  }
  return { message: "Não foi possível confirmar a restauração. Confira o item na origem antes de tentar novamente.", support: true };
}

function originLabel(entity: string) {
  return entity === "lead" ? "Clientes" : entity === "chat" ? "Conversas" : "Origem indisponível";
}

function deletionDetailsMatch(before: TrashItem, after: TrashItem) {
  return before.label === after.label && before.entity === after.entity && before.entityId === after.entityId
    && before.documentCount === after.documentCount && before.storageObjectCount === after.storageObjectCount;
}

export default function ClientTrashPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();

  return <div className={controls.page}>
    {tenant && (hasCapability("manage_settings")
      ? <TrashWorkspace key={JSON.stringify([tenant.tenantId, tenant.userId])}
          tenantId={tenant.tenantId} canOpenChats={hasModule("inbox")} canOpenLeads={hasModule("crm")} />
      : <RestrictedTrash />)}
  </div>;
}

function RestrictedTrash() {
  return <>
    <header className={controls.header}><h1>Lixeira</h1></header>
    <div className={controls.empty}>
      <h2>Acesso restrito</h2>
      <p>Peça a quem administra sua empresa para consultar ou restaurar um item.</p>
    </div>
  </>;
}

function TrashWorkspace({ tenantId, canOpenChats, canOpenLeads }: {
  tenantId: string;
  canOpenChats: boolean;
  canOpenLeads: boolean;
}) {
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/trash";
  const scope = useRef<AbortController | null>(null);
  const pending = useRef<AbortSignal | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogOpener = useRef<HTMLElement | null>(null);
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [task, setTask] = useState<Task | null>({ action: "read" });
  const [query, setQuery] = useState("");
  const [origin, setOrigin] = useState("all");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [confirmation, setConfirmation] = useState<TrashItem | null>(null);
  const [dialogNote, setDialogNote] = useState("");

  const send = useCallback(async (action: Action, signal: AbortSignal, item?: TrashItem) => {
    const response = await authedFetch(endpoint, {
      method: action === "restore" ? "POST" : action === "delete" ? "DELETE" : "GET",
      ...(item && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashId: item.id }) }),
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(action === "read" ? 18_000 : 60_000)]),
    });
    const payload = await response.json().catch(() => null) as {
      ok?: boolean; error?: string; items?: TrashItem[]; restored?: number; deleted?: number;
    } | null;
    if (!response.ok) throw new TrashRequestError(response.status, payload?.error || "");
    return payload;
  }, [endpoint]);

  const readItems = useCallback(async (signal: AbortSignal) => {
    const payload = await send("read", signal);
    if (!Array.isArray(payload?.items)) throw new Error("Invalid trash listing");
    return payload.items;
  }, [send]);

  const run = useCallback(async (
    signal: AbortSignal, activity: Task, work: () => Promise<void>,
  ) => {
    if (signal.aborted || pending.current === signal) return;
    pending.current = signal;
    setTask(activity);
    setProblem(null);
    setOutcome(null);
    try {
      await work();
    } catch (caught) {
      if (signal.aborted) return;
      if (caught instanceof TrashRequestError && (caught.status === 401 || caught.status === 403)) {
        setItems(null);
        setRestricted(true);
        dialog.current?.close();
      } else {
        setStale(true);
        setProblem({ message: "Não foi possível atualizar a lixeira. Tente consultar novamente." });
        dialog.current?.close();
      }
    } finally {
      if (pending.current === signal) pending.current = null;
      if (!signal.aborted) setTask(null);
    }
  }, []);

  const refresh = useCallback((signal: AbortSignal) => run(signal, { action: "read" }, async () => {
    const latest = await readItems(signal);
    if (signal.aborted) return;
    setItems(latest);
    setStale(false);
  }), [readItems, run]);

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (confirmation && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [confirmation]);

  useEffect(() => {
    if (outcome) result.current?.focus({ preventScroll: false });
  }, [outcome]);

  function openConfirmation(item: TrashItem, trigger: HTMLButtonElement) {
    if (pending.current || stale || !item.canPurge) return;
    const options = trigger.closest("details");
    dialogOpener.current = options?.querySelector("summary") || trigger;
    if (options) options.open = false;
    setDialogNote("");
    setConfirmation(item);
  }

  function closeConfirmation() {
    setConfirmation(null);
    setDialogNote("");
    const trigger = dialogOpener.current;
    dialogOpener.current = null;
    if (result.current) {
      result.current.focus({ preventScroll: false });
    } else if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
    } else {
      heading.current?.focus({ preventScroll: true });
    }
  }

  function mutate(action: Outcome["action"], item: TrashItem) {
    const signal = scope.current?.signal;
    if (!signal || stale || restricted || (action === "restore" ? !item.canRecover : !item.canPurge)) return;
    void run(signal, { action, id: item.id }, async () => {
      if (action === "delete") {
        const latest = await readItems(signal);
        if (signal.aborted) return;
        setItems(latest);
        const current = latest.find(row => row.id === item.id);
        if (!current?.canPurge) {
          dialog.current?.close();
          setProblem({ message: current ? "O item precisa de revisão antes de ser excluído." : "O item não está mais na lixeira." });
          return;
        }
        if (!deletionDetailsMatch(item, current)) {
          setConfirmation(current);
          setDialogNote("Os vínculos da cópia mudaram. Confira os dados atualizados antes de confirmar.");
          return;
        }
      }

      try {
        const response = await send(action, signal, item);
        if (signal.aborted) return;
        const affected = action === "restore" ? response?.restored : response?.deleted;
        if (!response?.ok || typeof affected !== "number" || affected <= 0) throw new Error("Operation not confirmed");
      } catch (caught) {
        if (signal.aborted) return;
        if (caught instanceof TrashRequestError && (caught.status === 401 || caught.status === 403)) throw caught;
        if (action === "delete") dialog.current?.close();
        const next = explainFailure(caught, action);
        let refreshed = true;
        try {
          const latest = await readItems(signal);
          if (signal.aborted) return;
          setItems(latest);
        } catch (readError) {
          if (signal.aborted) return;
          if (readError instanceof TrashRequestError && (readError.status === 401 || readError.status === 403)) throw readError;
          refreshed = false;
          setStale(true);
        }
        setProblem({ ...next, origin: action === "restore" ? item : undefined,
          message: refreshed ? next.message : next.message + " Atualize a lixeira para liberar as ações." });
        return;
      }

      if (action === "delete") dialog.current?.close();
      setItems(current => current?.filter(row => row.id !== item.id) ?? []);
      setOutcome({ action, item });
    });
  }

  function originLink(item: TrashItem, exact = false) {
    const identity = exact ? commercialRecordId(item.entityId) : null;
    if (exact && !identity) return null;
    if (item.entity === "lead" && canOpenLeads) return commercialHref("crm", { tenantId, leadId: identity });
    if (item.entity === "chat" && canOpenChats) return commercialHref("inbox", { tenantId, chatId: identity });
    return null;
  }

  if (restricted) return <RestrictedTrash />;

  const searchTerm = searchableName(query);
  const filtered = (items || []).filter(item => (origin === "all" || item.entity === origin)
    && (!reviewOnly || item.needsReview) && (!searchTerm || searchableName(item.label).includes(searchTerm)));
  const hasFilters = Boolean(searchTerm || origin !== "all" || reviewOnly);
  const isMutating = task?.action === "restore" || task?.action === "delete";
  const actionsDisabled = Boolean(task) || stale;
  const currentOutcomeLink = outcome?.action === "restore" ? originLink(outcome.item, true) : null;
  const problemOriginLink = problem?.origin ? originLink(problem.origin) : null;

  function clearFilters() {
    setQuery("");
    setOrigin("all");
    setReviewOnly(false);
  }

  return <section className={styles.workspace} aria-labelledby="trash-items-heading">
    <h2 id="trash-items-heading" className="sr-only">Itens excluídos</h2>
    <header className={styles.toolbar}>
      <h1 ref={heading} tabIndex={-1}>Lixeira</h1>
      <button type="button" className={controls.secondary} disabled={Boolean(task)}
        onClick={() => { if (scope.current) void refresh(scope.current.signal); }}>
        <RefreshCw size={16} aria-hidden="true" /> {task?.action === "read" ? "Atualizando…" : "Atualizar"}
      </button>
    </header>

    {problem ? <div className={styles.feedback}>
      <p role="alert">{problem.message}</p>
      <div className={styles.actions}>
        {problemOriginLink && problem.origin ? <Link className={controls.textAction} href={problemOriginLink}>
          Conferir em {originLabel(problem.origin.entity)}
        </Link> : null}
        {problem.support ? <ClienteHelp label="Falar com suporte" subject="Restauração na Lixeira" /> : null}
      </div>
    </div> : null}

    {outcome ? <div ref={result} tabIndex={-1} className={styles.feedback}>
      <p role="status"><strong>{outcome.item.label}</strong> {outcome.action === "restore" ? "restaurado." : "excluído definitivamente."}</p>
      {outcome.action === "restore" ? <p className={styles.muted}>Envios anteriores podem precisar de revisão.</p> : null}
      {currentOutcomeLink ? <Link className={controls.textAction} href={currentOutcomeLink}>
        {outcome?.item.entity === "chat" ? "Abrir conversa" : "Abrir contato"} <ArrowUpRight size={15} aria-hidden="true" />
      </Link> : null}
    </div> : null}

    {items?.length ? <div className={styles.filters} role="group" aria-label="Filtrar itens">
      <label className={styles.search}>
        <span className="sr-only">Buscar pelo nome</span>
        <Search size={16} aria-hidden="true" />
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar pelo nome" />
      </label>
      <label className={styles.origin}>
        <span className="sr-only">Origem</span>
        <select value={origin} onChange={event => setOrigin(event.target.value)}>
          <option value="all">Todas as origens</option>
          <option value="lead">Clientes</option>
          <option value="chat">Conversas</option>
        </select>
      </label>
      <label className={styles.checkbox}><input type="checkbox" checked={reviewOnly}
        onChange={event => setReviewOnly(event.target.checked)} /> Em revisão</label>
    </div> : null}

    {filtered.length ? <div className={styles.surface}>
      <table className={styles.table} role="table" aria-label="Itens na lixeira">
        <thead role="rowgroup"><tr role="row">
          <th scope="col" role="columnheader">Item</th><th scope="col" role="columnheader">Origem</th>
          <th scope="col" role="columnheader">Data</th><th scope="col" role="columnheader">Retenção</th>
          <th scope="col" role="columnheader"><span className="sr-only">Ações</span></th>
        </tr></thead>
        <tbody role="rowgroup">{filtered.map(item => <tr role="row" key={item.id}>
          <th role="rowheader" scope="row" className={styles.identity}>
            <strong>{item.label}</strong>
            {item.needsReview ? <StateBadge label="Em revisão" tone="warning" /> : null}
            {item.recoveryMessage ? <small className={styles.muted}>{item.recoveryMessage}</small> : null}
          </th>
          <td role="cell" className={styles.meta}>{originLabel(item.entity)}</td>
          <td role="cell" className={styles.meta}>
            {validDate(item.createdAt) ? <time dateTime={item.createdAt}>
              {item.needsReview ? "Solicitado em " : <span className={styles.mobileOnly}>Removido em </span>}{formatDate(item.createdAt)}
            </time> : "Data indisponível"}
          </td>
          <td role="cell" className={styles.meta}>
            {item.needsReview ? "Cópia protegida" : validDate(item.expiresAt)
              ? <time dateTime={item.expiresAt}><span className={styles.mobileOnly}>Até </span>{formatDate(item.expiresAt)}</time> : "Prazo indisponível"}
          </td>
          <td role="cell">
            <div className={styles.rowActions}>
              {item.canRecover ? <button type="button" className={controls.secondary} disabled={actionsDisabled}
                aria-label={(item.preparationFailed ? "Verificar recuperação de " : "Restaurar ") + item.label}
                onClick={() => mutate("restore", item)}>
                {task?.action === "restore" && task.id === item.id ? "Restaurando…" : item.preparationFailed ? "Verificar recuperação" : "Restaurar"}
              </button> : null}
              {item.canPurge ? <details className={styles.more}
                onKeyDown={event => {
                  if (event.key === "Escape" && event.currentTarget.open) {
                    event.stopPropagation();
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector("summary")?.focus();
                  }
                }}>
                <summary className={controls.secondary} aria-label={"Mais opções para " + item.label}>
                  <MoreHorizontal size={20} aria-hidden="true" />
                </summary>
                <button type="button" className={controls.remove} disabled={actionsDisabled}
                  onClick={event => openConfirmation(item, event.currentTarget)}>Excluir definitivamente…</button>
              </details> : null}
            </div>
          </td>
        </tr>)}</tbody>
      </table>
    </div> : items ? <div className={controls.empty}>
      <h3>{hasFilters && items.length ? "Nenhum item corresponde à busca" : "A lixeira está vazia"}</h3>
      {hasFilters && items.length ? <button type="button" className={controls.textAction} onClick={clearFilters}>Limpar filtros</button>
        : <p>Contatos e conversas removidos aparecem aqui enquanto houver uma cópia disponível.</p>}
    </div> : task?.action === "read" ? <p className={controls.empty} role="status">Buscando os itens excluídos…</p> : null}

    {task?.action === "restore" ? <p className="sr-only" role="status">Restaurando o item. Aguarde a confirmação.</p> : null}

    <dialog ref={dialog} className={styles.dialog} aria-labelledby="trash-confirm-title" aria-describedby="trash-confirm-copy"
      onCancel={event => { if (isMutating) event.preventDefault(); }} onClose={closeConfirmation}>
      {confirmation ? <>
        <h2 id="trash-confirm-title">Excluir definitivamente?</h2>
        <p className={styles.fullName}>{confirmation.label}</p>
        <dl className={styles.impact}>
          <div><dt>Origem</dt><dd>{originLabel(confirmation.entity)}</dd></div>
          <div><dt>Registros na cópia</dt><dd>{countFormat.format(confirmation.documentCount)}</dd></div>
          {typeof confirmation.storageObjectCount === "number" ? <div><dt>Arquivos vinculados</dt>
            <dd>{countFormat.format(confirmation.storageObjectCount)}</dd></div> : null}
        </dl>
        <p id="trash-confirm-copy" className={styles.muted}>
          A cópia e os vínculos arquivados serão apagados. Depois disso, o item não poderá ser restaurado.
        </p>
        {dialogNote ? <p role="status">{dialogNote}</p> : null}
        {task?.action === "delete" ? <p role="status">Conferindo a cópia e aguardando confirmação…</p> : null}
        <div className={styles.dialogActions}>
          <button type="button" className={controls.secondary} autoFocus disabled={isMutating} onClick={() => dialog.current?.close()}>Cancelar</button>
          <button type="button" className={controls.remove} disabled={actionsDisabled}
            onClick={() => mutate("delete", confirmation)}>Excluir definitivamente</button>
        </div>
      </> : null}
    </dialog>
  </section>;
}
