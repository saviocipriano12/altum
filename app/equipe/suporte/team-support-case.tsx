"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/context/AuthContext";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { SUPPORT_TEAM_PATH, SUPPORT_TEAM_REPLY_LIMIT, type SupportTeamCase, type SupportTeamReply } from "@/lib/client-support";

const secondary = "inline-flex min-h-11 items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 font-medium disabled:opacity-50";
const primary = "inline-flex min-h-11 items-center justify-center rounded-lg bg-neutral-900 px-4 font-medium text-white disabled:opacity-50";
const section = "grid min-w-0 gap-3 rounded-xl border border-neutral-200 bg-white p-4 sm:p-5";

export function TeamSupportCase({ reference }: { reference: string }) {
  const { user } = useAuth();
  const params = new URLSearchParams({ protocolo: reference });
  const login = "/login?" + new URLSearchParams({ returnTo: SUPPORT_TEAM_PATH + "?" + params });
  if (!user) return <div className={section}>
    <p>Entre com sua conta de equipe para abrir o protocolo {reference}.</p>
    <Link className={`${primary} justify-self-start`} href={login}>Entrar</Link>
  </div>;
  return <CaseWorkspace key={user.uid} reference={reference} userId={user.uid} url={"/api/support/team?" + params} />;
}

function CaseWorkspace({ reference, url, userId }: { reference: string; url: string; userId: string }) {
  const [data, setData] = useState<SupportTeamCase | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState("");
  const [sendFailed, setSendFailed] = useState("");
  const [sent, setSent] = useState(false);
  const [draft, setDraft] = useState("");
  const write = useRef<AbortController | null>(null);
  const older = useRef<AbortController | null>(null);
  const intent = useRef<{ summary: string; id: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchInboxJson<SupportTeamCase & { error?: string }>(timeout =>
      authedFetch(url, { signal: AbortSignal.any([controller.signal, timeout]) }), 15_000
    ).then(({ response, payload }) => {
      if (controller.signal.aborted) return;
      if (response.ok) setData(payload);
      else setLoadFailed(payload.error || "Não foi possível abrir o pedido.");
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed("Não foi possível abrir o pedido.");
    });
    return () => controller.abort();
  }, [url, revision]);

  useEffect(() => () => { write.current?.abort(); older.current?.abort(); }, []);

  async function loadOlder() {
    if (!data?.nextUpdateCursor || older.current || write.current) return;
    const controller = new AbortController();
    older.current = controller;
    setBusy(true);
    setLoadFailed("");
    try {
      const { response, payload } = await fetchInboxJson<SupportTeamCase>(timeout =>
        authedFetch(url + "&updateCursor=" + encodeURIComponent(data.nextUpdateCursor!),
          { signal: AbortSignal.any([controller.signal, timeout]) }), 15_000);
      if (!response.ok) throw new Error();
      if (!controller.signal.aborted) setData(current => current && {
        ...current, updates: [...current.updates, ...payload.updates], nextUpdateCursor: payload.nextUpdateCursor,
      });
    } catch {
      if (!controller.signal.aborted) setLoadFailed("Não foi possível carregar as mensagens anteriores.");
    } finally {
      if (older.current === controller) older.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    const summary = draft.trim();
    if (!summary || write.current || older.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    write.current = controller;
    if (intent.current?.summary !== summary) intent.current = { summary, id: crypto.randomUUID() };
    setBusy(true);
    setSendFailed("");
    setSent(false);
    try {
      const { response, payload } = await fetchInboxJson<{ reply?: SupportTeamReply; error?: string }>(timeout =>
        authedFetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ summary, replyId: intent.current?.id }),
          signal: AbortSignal.any([controller.signal, timeout]) }), 15_000);
      if (controller.signal.aborted) return;
      const reply = payload.reply;
      if (!response.ok || !reply) {
        setSendFailed(payload.error || "Não foi possível confirmar a publicação. Você pode tentar novamente.");
        return;
      }
      setData(current => current && { ...current, updates: [reply, ...current.updates.filter(item => item.id !== reply.id)] });
      intent.current = null;
      setDraft("");
      setSent(true);
    } catch {
      if (!controller.signal.aborted) setSendFailed("Não foi possível confirmar a publicação. Você pode tentar novamente.");
    } finally {
      if (write.current === controller) write.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <>
    <section className={section} aria-labelledby="support-case">
      <h2 className="font-semibold" id="support-case">Protocolo {reference}</h2>
      {loadFailed ? <p role="alert" className="text-red-800">{loadFailed}</p> : null}
      {!data && !loadFailed ? <p role="status">Abrindo pedido…</p> : null}
      {!data && loadFailed ? <button className={`${secondary} justify-self-start`} onClick={() => {
        setLoadFailed("");
        setRevision(current => current + 1);
      }}>Consultar novamente</button> : null}
      {data ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{data.report}</p> : null}
    </section>
    {data ? <>
      <form className={section} onSubmit={event => void publish(event)}>
        <label htmlFor="team-support-reply" className="font-semibold">Resposta ao cliente</label>
        <p className="text-sm text-neutral-600" id="team-support-help">O cliente verá a resposta neste pedido, no painel da Cyprian.</p>
        <textarea id="team-support-reply" aria-describedby="team-support-help" rows={4} maxLength={SUPPORT_TEAM_REPLY_LIMIT}
          className="w-full min-w-0 rounded-lg border border-neutral-300 p-3 text-base" value={draft} readOnly={busy}
          onChange={event => setDraft(event.currentTarget.value)} required />
        <button className={`${primary} justify-self-start`} disabled={busy || !draft.trim()}>Publicar resposta</button>
        {sendFailed ? <p role="alert" className="text-red-800">{sendFailed}</p> : null}
        {sent ? <p role="status">Resposta publicada no pedido.</p> : null}
      </form>
      {data.updates.length ? <section className={section} aria-labelledby="support-activity">
        <h2 id="support-activity" className="font-semibold">Mensagens do pedido</h2>
        <ul className="divide-y divide-neutral-200">{data.updates.map(item => <li key={item.id} className="grid gap-1 py-3">
          <p className="text-sm font-semibold">{item.source === "team" ? "Equipe Cyprian" : "Cliente"}</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.summary}</p>
          {item.requestedAt ? <time className="text-sm text-neutral-600" dateTime={item.requestedAt}>
            {new Date(item.requestedAt).toLocaleDateString("pt-BR")}
          </time> : null}
        </li>)}</ul>
        {data.nextUpdateCursor ? <button type="button" className={`${secondary} justify-self-start`} disabled={busy}
          onClick={() => void loadOlder()}>Ver mensagens anteriores</button> : null}
      </section> : null}
    </> : null}
  </>;
}
