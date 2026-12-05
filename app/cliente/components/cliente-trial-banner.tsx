"use client";

import Link from "next/link";
import { AlertTriangle, Clock3, CreditCard } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { billingEntryHref, subscriptionHref } from "@/lib/client-billing-redirect";

const DAY_MS = 24 * 60 * 60 * 1000;

export function ClienteTrialBanner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { tenant } = useClienteTenant();
  const [now, setNow] = useState<number | null>(null);
  const trialEndsAt = tenant?.trialEndsAt ? new Date(tenant.trialEndsAt).getTime() : 0;
  const status = String(tenant?.billingStatus || "").toLowerCase();
  const billingBlockAt = tenant?.billingBlockAt ? new Date(tenant.billingBlockAt).getTime() : 0;
  const accessEndsAt = tenant?.accessEndsAt ? new Date(tenant.accessEndsAt).getTime() : 0;

  useEffect(() => {
    setNow(Date.now());
  }, []);

  const remainingDays = trialEndsAt && now ? Math.max(0, Math.ceil((trialEndsAt - now) / DAY_MS)) : 0;

  const isPastDue = status === "past_due";
  const isCancelScheduled = status === "cancel_scheduled";
  const isRefundPending = status === "refund_pending";
  const shouldShowTrial = Boolean(trialEndsAt && status !== "active" && status !== "paid");

  if (!now || !pathname?.startsWith("/cliente/painel") || billingEntryHref(pathname) ||
    (!shouldShowTrial && !isPastDue && !isCancelScheduled && !isRefundPending)) {
    return null;
  }

  const pending = status === "pending";
  const title = isPastDue
    ? "Pagamento em atraso"
    : isCancelScheduled
      ? "Cancelamento agendado"
      : isRefundPending
        ? "Reembolso em processamento"
        : pending
          ? "Pagamento em processamento"
          : `${remainingDays} dia${remainingDays === 1 ? "" : "s"} restante${remainingDays === 1 ? "" : "s"} no teste`;
  const detail = isPastDue
    ? `Regularize ate ${billingBlockAt ? new Date(billingBlockAt).toLocaleDateString("pt-BR") : "o fim da tolerancia"} para evitar o bloqueio.`
    : isCancelScheduled
      ? `Seu acesso continua ate ${accessEndsAt ? new Date(accessEndsAt).toLocaleDateString("pt-BR") : "o fim do periodo contratado"}.`
      : isRefundPending
        ? "O acesso sera encerrado quando o Asaas confirmar o estorno."
        : pending
          ? "O acesso sera atualizado assim que o Asaas confirmar."
          : "Escolha um plano antes do fim do trial para continuar sem interrupcao.";
  const search = searchParams.toString();
  const next = pathname + (search ? `?${search}` : "");
  const billingHref = subscriptionHref({ tenantId: tenant?.tenantId, next });
  return (
    <aside className={`mx-auto mb-4 max-w-[1520px] rounded-[var(--cliente-radius-xl)] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3 text-[var(--cliente-text)] ${pathname.includes("/inbox") ? "hidden" : ""}`}>
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--cliente-selection-soft)] text-[var(--cliente-text)]">
          {isPastDue ? <AlertTriangle className="h-5 w-5" /> : pending || isRefundPending ? <CreditCard className="h-5 w-5" /> : <Clock3 className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{title}</p>
          <p className="mt-1 text-xs leading-5 text-[var(--cliente-text-muted)]">{detail}</p>
        </div>
      </div>
      <Link href={billingHref} className="mt-3 grid min-h-11 place-items-center rounded-xl bg-[var(--cliente-primary)] px-3 text-xs font-semibold text-[var(--cliente-on-primary)] transition hover:bg-[var(--cliente-primary-hover)]">
        {isPastDue ? "Regularizar agora" : pending || isCancelScheduled || isRefundPending ? "Ver assinatura" : "Conhecer planos"}
      </Link>
    </aside>
  );
}
