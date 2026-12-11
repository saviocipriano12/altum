"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useAuth } from "@/context/AuthContext";
import { SUPPORT_TEAM_PATH, type SupportTeamQueue } from "@/lib/client-support";
import { fetchInboxJson } from "@/lib/inbox-request";

const control = "inline-flex min-h-11 items-center rounded-lg border border-neutral-300 bg-white px-3 text-sm font-medium disabled:opacity-50";

export function TeamSupportQueue({ cursor }: { cursor: string | null }) {
  const { user } = useAuth();
  if (!user) return <section className="grid justify-items-start gap-3 rounded-xl border border-neutral-200 bg-white p-4">
    <p>Entre com sua conta de equipe para consultar os pedidos.</p>
    <Link className={control} href={"/login?" + new URLSearchParams({ returnTo: SUPPORT_TEAM_PATH })}>Entrar</Link>
  </section>;
  return <Queue key={JSON.stringify([user.uid, cursor])} cursor={cursor} />;
}

function Queue({ cursor }: { cursor: string | null }) {
  const [queue, setQueue] = useState<SupportTeamQueue | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const url = "/api/support/team" + (cursor ? "?" + new URLSearchParams({ cursor }) : "");
    void fetchInboxJson<SupportTeamQueue & { error?: string }>(timeout =>
      authedFetch(url, { signal: AbortSignal.any([controller.signal, timeout]) }), 15_000
    ).then(({ response, payload }) => {
      if (!response.ok || !Array.isArray(payload.requests)) throw new Error(payload.error || "Não foi possível consultar os pedidos.");
      if (!controller.signal.aborted) setQueue(payload);
    }).catch(issue => {
      if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : "Não foi possível consultar os pedidos.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [cursor, refresh]);

  return <section className="grid min-w-0 gap-4 rounded-xl border border-neutral-200 bg-white p-4 sm:p-5" aria-labelledby="support-queue">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="support-queue" className="font-semibold">Pedidos de clientes</h2>
      <button className={control} disabled={loading} onClick={() => {
        setError("");
        setLoading(true);
        setRefresh(value => value + 1);
      }}>Atualizar</button>
    </div>
    {loading ? <p role="status" className="text-sm text-neutral-600">Consultando pedidos…</p> : null}
    {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
    {!loading && !error && !queue?.requests.length ? <p className="text-sm text-neutral-600">Nenhum pedido nesta página.</p> : null}
    {queue?.requests.length ? <ul className="divide-y divide-neutral-200">{queue.requests.map(request => (
      <li key={request.reference}>
        <Link href={SUPPORT_TEAM_PATH + "?" + new URLSearchParams({ protocolo: request.reference })}
          className="grid gap-1 rounded-lg px-2 py-3 hover:bg-neutral-50 focus-visible:outline-2">
          <div className="flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="font-semibold">{request.reference}</span>
            <time className="text-neutral-600" dateTime={request.requestedAt}>{new Date(request.requestedAt).toLocaleDateString("pt-BR")}</time>
          </div>
          <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{request.summary}</p>
          <span className="text-xs text-neutral-600">{request.hasReply ? "Com resposta da equipe" : "Aguardando primeira resposta"}</span>
        </Link>
      </li>
    ))}</ul> : null}
    {cursor || queue?.nextCursor ? <nav className="flex flex-wrap gap-2" aria-label="Páginas de pedidos">
      {cursor ? <Link className={control} href={SUPPORT_TEAM_PATH}>Pedidos recentes</Link> : null}
      {queue?.nextCursor ? <Link className={control} href={SUPPORT_TEAM_PATH + "?" + new URLSearchParams({ cursor: queue.nextCursor })}>Pedidos anteriores</Link> : null}
    </nav> : null}
  </section>;
}
