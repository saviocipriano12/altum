"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialHref } from "@/lib/client-commercial-navigation";
import styles from "./channels.module.css";

type Stage = "not_started" | "waiting_inbound" | "waiting_reply" | "waiting_delivery" | "delivery_failed" | "verified" | "expired";
type Test = { stage: Stage; code?: string; responseText?: string; chatId?: string | null; verifiedAt?: string | null };

const results: Partial<Record<Stage, string>> = {
  waiting_reply: "A mensagem chegou. Responda pela Cyprian com o texto de confirmação.",
  waiting_delivery: "A resposta entrou na fila. Aguarde a confirmação de entrega do WhatsApp.",
  delivery_failed: "A resposta falhou. Confira a conversa e tente enviar novamente por lá.",
  verified: "Entrada e entrega confirmadas.",
  expired: "O código venceu. Inicie outro teste para gerar um novo.",
};

export default function WhatsAppDeliveryCheck({ tenantId, channelId, initiallyOpen = false }: {
  tenantId: string; channelId: string; initiallyOpen?: boolean;
}) {
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/channels/${encodeURIComponent(channelId)}/delivery-check`;
  const [open, setOpen] = useState(initiallyOpen);
  const [test, setTest] = useState<Test | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const pending = useRef<AbortController | null>(null);
  const canStart = test && ["not_started", "verified", "expired"].includes(test.stage);

  const request = useCallback(async (action?: "start" | "check") => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setCopyStatus("");
    try {
      const response = await authedFetch(endpoint, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        ...(action ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) } : {}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível consultar o teste.");
      if (!controller.signal.aborted) setTest(data);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error && error.name !== "TimeoutError"
        ? error.message : "A consulta demorou. Tente novamente.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, [endpoint]);

  useEffect(() => {
    if (open) void request();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [open, request]);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("Texto copiado.");
    } catch {
      setCopyStatus("Selecione o texto para copiar.");
    }
  }

  return <details id="teste-de-mensagens" open={open} onToggle={event => setOpen(event.currentTarget.open)} className={styles.advanced}>
    <summary>Testar troca de mensagens</summary>
    {open && <div className="space-y-3 pt-2 text-sm" aria-busy={busy}>
      {busy && !test && <p role="status">Consultando teste…</p>}
      {error && <p role="alert">{error}</p>}
      {error && !test && <button className={styles.secondary} type="button" disabled={busy} onClick={() => void request()}>Tentar novamente</button>}
      {test?.verifiedAt && <p className="text-[var(--cliente-text-muted)]">Última entrega confirmada em {new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short", timeStyle: "short",
      }).format(new Date(test.verifiedAt))}.</p>}
      {test && results[test.stage] && <p role="status">{results[test.stage]}</p>}
      {test?.stage === "waiting_inbound" && test.code && <>
        <p>De outro telefone, envie este código ao número que está conectando.</p>
        <div className="flex flex-wrap items-center gap-2"><code>{test.code}</code>
          <button type="button" className={styles.secondary} onClick={() => void copy(test.code!)}>Copiar código</button>
        </div>
      </>}
      {test?.chatId && test.responseText && ["waiting_reply", "waiting_delivery", "delivery_failed"].includes(test.stage) && <>
        <div className="flex flex-wrap items-center gap-2"><code>{test.responseText}</code>
          <button type="button" className={styles.secondary} onClick={() => void copy(test.responseText!)}>Copiar resposta</button>
        </div>
        <Link className={styles.secondary} target="_blank" rel="noopener noreferrer" href={commercialHref("inbox", {
          tenantId, chatId: test.chatId,
        })}>Abrir conversa em nova aba</Link>
      </>}
      {copyStatus && <p role="status">{copyStatus}</p>}
      {canStart && <button className={styles.primary} type="button" disabled={busy} onClick={() => void request("start")}>
        {test.stage === "not_started" ? "Iniciar teste" : "Iniciar outro teste"}
      </button>}
      {test && !canStart && <button className={styles.secondary} type="button" disabled={busy} onClick={() => void request("check")}>
        {busy ? "Conferindo…" : "Conferir teste"}
      </button>}
    </div>}
  </details>;
}
