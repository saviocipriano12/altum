"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { auth } from "@/firebaseConfig";
import { stripeCardCheckoutUrl } from "@/lib/client-subscription-provider";
import styles from "./subscription.module.css";

type Action = "open" | "sync";
type Status = "none" | "open" | "waiting" | "applied" | "expired";

export function StripeCardAction({ tenantId, pending, returned, onUpdated }: {
  tenantId: string; pending: boolean; returned: boolean; onUpdated: (tenantId: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<Action | null>(null);
  const [status, setStatus] = useState<Status>(pending || returned ? "waiting" : "none");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const shouldCheck = pending || returned;

  const act = useCallback(async (action: Action) => {
    const user = auth.currentUser;
    if (!user || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(action);
    setError("");
    try {
      const token = await user.getIdToken();
      if (controller.signal.aborted || auth.currentUser?.uid !== user.uid) return;
      const response = await fetch("/api/billing/stripe/card-update", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, tenantId }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(34_000)]),
      });
      const result = await response.json() as { state?: Status; error?: string; checkoutUrl?: string };
      if (controller.signal.aborted || auth.currentUser?.uid !== user.uid) return;
      if (!response.ok || !result.state) throw new Error(result.error || "Não foi possível consultar a troca agora.");
      setStatus(result.state);
      const checkoutUrl = stripeCardCheckoutUrl(result.checkoutUrl);
      if (checkoutUrl && action === "open") {
        window.location.assign(checkoutUrl);
        return;
      }
      if (result.state === "applied") await onUpdated(tenantId);
    } catch (error) {
      if (!controller.signal.aborted && auth.currentUser?.uid === user.uid) {
        setError(error instanceof Error && error.name === "Error" ? error.message : "Não foi possível consultar a troca agora. Tente novamente.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setBusy(null);
      }
    }
  }, [tenantId, onUpdated]);

  useEffect(() => {
    if (shouldCheck) void act("sync");
  }, [act, shouldCheck]);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  const canResume = status === "open" || status === "waiting";
  const message = status === "open" ? "A troca está em aberto na Stripe."
    : status === "waiting" ? "A atualização está em verificação."
    : status === "expired" ? "O prazo desta tentativa terminou. Você pode iniciar outra troca."
    : status === "applied" ? "Cartão atualizado para as próximas cobranças desta assinatura." : "";

  return <div className="space-y-2">
    <p className={styles.muted}>O novo cartão é informado na Stripe.</p>
    {message ? <p role="status" className={styles.muted}>{message}</p> : null}
    {error ? <p role="alert" className={styles.muted}>{error}</p> : null}
    <div className={styles.rowActions}>
      <button type="button" className={styles.button} disabled={Boolean(busy)} onClick={() => void act("open")}>
        {busy === "open" ? "Abrindo a Stripe…" : canResume ? "Retomar na Stripe" : "Trocar cartão"} <ArrowUpRight size={16} aria-hidden="true" />
      </button>
      {(returned || canResume) && status !== "applied" && status !== "expired" ? (
        <button type="button" className={styles.textButton} disabled={Boolean(busy)} onClick={() => void act("sync")}>
          {busy === "sync" ? "Conferindo…" : "Verificar alteração"}
        </button>
      ) : null}
    </div>
  </div>;
}
