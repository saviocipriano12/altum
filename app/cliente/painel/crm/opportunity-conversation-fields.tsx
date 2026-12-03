"use client";

import { useId, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import type { CommercialCrmFieldGroup, CommercialCrmFieldRevision } from "@/lib/commercial-operating-plan";
import { CrmButton, CrmInput } from "../components/crm-workspace";

type Field = CommercialCrmFieldGroup["fields"][number];
type History = { revisions: CommercialCrmFieldRevision[]; hasEarlier: boolean };

function fieldDate(ms: number) {
  return new Date(ms).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

export function OpportunityConversationFields({ groups, tenantId, leadId, canEdit, onRefresh }: {
  groups?: CommercialCrmFieldGroup[]; tenantId: string; leadId: string; canEdit: boolean; onRefresh: () => Promise<void>;
}) {
  if (!groups?.length) return null;
  const resource = `/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(leadId)}/conversation-field`;
  return <section className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
    <h3 className="text-sm font-semibold text-[var(--cliente-card-text)]">Dados da conversa</h3>
    {groups.map((group) => <div key={group.caseId} className="mt-2 border-t border-[var(--cliente-border)] pt-2">
      {groups.length > 1 && group.updatedAtMs > 0 ? <time dateTime={new Date(group.updatedAtMs).toISOString()}
        className="text-xs text-[var(--cliente-card-text-soft)]">{fieldDate(group.updatedAtMs)}</time> : null}
      <dl className="grid min-w-0 gap-2 text-sm">
        {group.fields.map((field) => <ConversationField key={`${resource}:${field.key}`} field={field}
          url={`${resource}?${new URLSearchParams({ caseId: group.caseId, key: field.key })}`}
          canEdit={canEdit} onRefresh={onRefresh} />)}
      </dl>
    </div>)}
  </section>;
}

function ConversationField({ field, url, canEdit, onRefresh }: {
  field: Field; url: string; canEdit: boolean; onRefresh: () => Promise<void>;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState<{ value: string; expectedRevision: number; requestId: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<(History & { fieldRevision: number }) | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const visibleHistory = history?.fieldRevision === field.revision ? history : null;
  const stale = draft && draft.expectedRevision !== field.revision;

  function beginEdit() {
    setDraft({ value: field.value, expectedRevision: field.revision, requestId: crypto.randomUUID() });
    setEditError("");
    setNotice("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || stale || saving || !canEdit) return;
    setSaving(true);
    setEditError("");
    try {
      const res = await authedFetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409) await onRefresh();
        throw new Error(data.error || "Não foi possível salvar a correção.");
      }
      await onRefresh();
      setDraft(null);
      setHistory(null);
      setNotice("Dado revisado pela equipe.");
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Não foi possível salvar a correção.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleHistory() {
    if (visibleHistory) {
      setHistory(null);
      return;
    }
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const res = await authedFetch(url);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Não foi possível carregar o histórico.");
      setHistory({ ...data, fieldRevision: field.revision });
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Não foi possível carregar o histórico.");
    } finally {
      setHistoryLoading(false);
    }
  }

  return <div className="min-w-0 break-words">
    <dt className="text-xs text-[var(--cliente-card-text-soft)]">{field.label}</dt>
    <dd className="text-[var(--cliente-card-text)]">
      <span>{field.value || "Retirado pela equipe"}</span>
      {field.source === "team" && field.value ? <span className="ml-2 text-xs text-[var(--cliente-card-text-soft)]">Revisado pela equipe</span> : null}
      {draft && canEdit ? <form onSubmit={save} className="mt-2 grid gap-2">
        <label htmlFor={inputId} className="sr-only">Novo valor de {field.label}</label>
        <CrmInput id={inputId} value={draft.value} maxLength={400} disabled={saving}
          aria-describedby={`${inputId}-help`} className="w-full" autoFocus
          onChange={(event) => setDraft({ ...draft, value: event.target.value, requestId: crypto.randomUUID() })} />
        <p id={`${inputId}-help`} className="text-xs text-[var(--cliente-card-text-soft)]">Deixe em branco para retirar o valor.</p>
        {stale ? <p role="status" className="text-xs">O dado mudou. Confira o valor acima antes de editar novamente.</p> : null}
        {editError ? <p role="alert" className="text-xs text-red-600">{editError}</p> : null}
        <div className="flex flex-wrap gap-2">
          {stale ? <CrmButton type="button" disabled={saving} onClick={beginEdit}>Editar valor atual</CrmButton>
            : <CrmButton type="submit" tone="primary" disabled={saving}>{saving ? "Salvando…" : "Salvar correção"}</CrmButton>}
          <CrmButton type="button" disabled={saving} onClick={() => setDraft(null)}>Cancelar</CrmButton>
        </div>
      </form> : <div className="mt-1 flex flex-wrap gap-2">
        {canEdit ? <CrmButton type="button" onClick={beginEdit} aria-label={`Corrigir ${field.label}`}>Corrigir</CrmButton> : null}
        <CrmButton type="button" onClick={() => void toggleHistory()} disabled={historyLoading} aria-expanded={Boolean(visibleHistory)}
          aria-label={`Histórico de ${field.label}`}>{historyLoading ? "Carregando…" : visibleHistory ? "Ocultar histórico" : "Histórico"}</CrmButton>
      </div>}
      {notice ? <p role="status" className="mt-1 text-xs">{notice}</p> : null}
      {historyError ? <p role="alert" className="mt-1 text-xs text-red-600">{historyError}</p> : null}
      {visibleHistory ? <div className="mt-2 rounded-xl bg-[var(--cliente-panel-soft)] p-2 text-xs">
        <ul className="space-y-2" aria-label={`Alterações de ${field.label}`}>
          {visibleHistory.revisions.map((revision) => <li key={revision.revision}>
            <strong>{revision.value || "Valor retirado"}</strong>
            <span className="ml-2 text-[var(--cliente-card-text-soft)]">
              {revision.source === "customer" ? "Informado na conversa" : revision.actorName || "Equipe"}
              {revision.updatedAtMs ? ` · ${fieldDate(revision.updatedAtMs)}` : ""}
            </span>
          </li>)}
        </ul>
        {visibleHistory.hasEarlier ? <p className="mt-2 text-[var(--cliente-card-text-soft)]">Mostrando as últimas 20 alterações.</p> : null}
      </div> : null}
    </dd>
  </div>;
}
