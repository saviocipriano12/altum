"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { CrmButton, CrmInput } from "../components/crm-workspace";

export function HistoryLinkControl({ tenantId, chatId }: { tenantId: string; chatId: string }) {
  const prefix = useId();
  const [link, setLink] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const pending = useRef<{ key: string; requestId: string } | null>(null);

  async function change(operation: "verify" | "revoke") {
    if (saving) return;
    setFeedback(null);
    let otherChatId: string | null = null;
    try {
      const url = new URL(link.trim(), location.origin);
      if (url.origin === location.origin && url.pathname === "/cliente/painel/inbox") otherChatId = url.searchParams.get("chatId");
    } catch { /* The same validation message also covers invalid URLs. */ }
    if (!otherChatId || otherChatId === chatId) {
      setFeedback({ text: "Cole o link de outra conversa da empresa.", error: true });
      return;
    }
    const body = { otherChatId, operation, reason: reason.trim(), confirmed };
    const key = JSON.stringify(body);
    if (!pending.current || pending.current.key !== key) pending.current = { key, requestId: crypto.randomUUID() };
    setSaving(true);
    try {
      const requestId = pending.current.requestId;
      const url = `/api/tenant/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(chatId)}/history-link`;
      const { response, payload } = await fetchInboxJson<{ error?: string }>((signal) => authedFetch(url, {
        method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, requestId }),
      }));
      if (!response.ok) throw new Error(payload.error || "Não foi possível atualizar o vínculo.");
      setFeedback({ text: operation === "verify" ? "Histórico vinculado para esta pessoa." : "Compartilhamento do histórico revogado.", error: false });
      pending.current = null;
      setConfirmed(false);
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Não foi possível atualizar o vínculo.", error: true });
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saving && confirmed && reason.trim()) void change("verify");
  }

  return <details className="mt-3 rounded-xl border border-[var(--cliente-border)] p-2 text-sm">
    <summary className="cursor-pointer font-semibold">Vincular histórico entre conversas</summary>
    <form onSubmit={submit} className="mt-2 grid gap-2">
      <label htmlFor={`${prefix}-link`}>Link da outra conversa</label>
      <CrmInput id={`${prefix}-link`} value={link} onChange={(event) => setLink(event.target.value)} disabled={saving} maxLength={1800} />
      <label htmlFor={`${prefix}-reason`}>Como a identidade foi confirmada</label>
      <CrmInput id={`${prefix}-reason`} value={reason} onChange={(event) => setReason(event.target.value)} disabled={saving} maxLength={300} />
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={saving} />
        As duas conversas são da mesma pessoa.
      </label>
      <div className="flex flex-wrap gap-2">
        <CrmButton type="submit" tone="primary" disabled={saving || !link.trim() || !reason.trim() || !confirmed}>Confirmar vínculo</CrmButton>
        <CrmButton type="button" disabled={saving || !link.trim()} onClick={() => void change("revoke")}>Revogar vínculo</CrmButton>
      </div>
      {feedback ? <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p> : null}
    </form>
  </details>;
}
