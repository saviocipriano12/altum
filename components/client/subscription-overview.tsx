"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { ArrowUpRight, CreditCard, RefreshCw } from "lucide-react";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { canPaySubscriptionCharge, fiscalLabel, PAID_STATUSES, paymentLabel } from "@/lib/subscription-lifecycle";
import styles from "./subscription.module.css";

export type SubscriptionPayment = {
  id: string; status: string; value: number | null; dueDate: string | null; paidAt: string | null;
  billingType?: string | null; invoiceUrl: string | null; bankSlipUrl: string | null; receiptUrl?: string | null;
  pixPayload?: string | null; pixQrCode?: string | null;
};
export type SubscriptionInvoice = { id: string; status: string; number: string | null; value: number; effectiveDate: string; pdfUrl: string | null; xmlUrl: string | null };
export type SubscriptionActivity = {
  id: string;
  action: string;
  createdAt: string | null;
  protocol: string | null;
  pending: boolean;
  receiptEmail?: "sent" | "pending" | "review" | "unavailable" | null;
};

const receiptEmailLabels = {
  sent: "Comprovante encaminhado por e-mail",
  pending: "Comprovante por e-mail em processamento",
  review: "Envio por e-mail em conferência",
  unavailable: "Envio por e-mail indisponível",
};

const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeZone: "America/Sao_Paulo" });
const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const paymentLabels: Partial<Record<string, string>> = { PIX: "Pix", BOLETO: "Boleto", CREDIT_CARD: "Cartão de crédito", DEBIT_CARD: "Cartão de débito" };

export function billingDate(value?: string | null) {
  if (!value) return "Data indisponível";
  const parsed = new Date(value.length === 10 ? `${value}T12:00:00-03:00` : value);
  return Number.isFinite(parsed.getTime()) ? dateFormat.format(parsed) : "Data indisponível";
}

function amount(value: number | null) {
  return value !== null && Number.isFinite(value) ? currency.format(value) : "Valor indisponível";
}

function PaymentRow({ payment, current }: { payment: SubscriptionPayment; current: boolean }) {
  const [copyStatus, setCopyStatus] = useState("");
  const payable = canPaySubscriptionCharge(payment.status);
  const detailsUrl = payment.invoiceUrl || (payable && payment.billingType === "BOLETO" ? payment.bankSlipUrl : null);
  const receipt = PAID_STATUSES.has(payment.status) ? payment.receiptUrl : null;
  const method = paymentLabels[payment.billingType ?? ""];

  async function copyPix() {
    if (!payment.pixPayload) return;
    try {
      await navigator.clipboard.writeText(payment.pixPayload);
      setCopyStatus("Código Pix copiado.");
    } catch {
      setCopyStatus("Selecione o código Pix para copiar.");
    }
  }

  return <li className={styles.historyRow}>
    <div className={styles.historyText}>
      <p className={styles.strong}>{amount(payment.value)} <span className={styles.state} data-state={payment.status}>{paymentLabel(payment.status)}</span></p>
      <p className={styles.muted}>
        {payment.dueDate ? `Vencimento ${billingDate(payment.dueDate)}` : "Vencimento indisponível"}
        {payment.paidAt ? ` · Pagamento em ${billingDate(payment.paidAt)}` : ""}{method ? ` · ${method}` : ""}
      </p>
    </div>
    <div className={styles.rowActions}>
      {detailsUrl ? <a href={detailsUrl} target="_blank" rel="noopener noreferrer" className={styles.textButton}>
        {payable && current ? "Abrir cobrança" : "Detalhes da cobrança"} <ArrowUpRight size={14} aria-hidden="true" />
      </a> : null}
      {receipt ? <a href={receipt} target="_blank" rel="noopener noreferrer" className={styles.textButton}>
        Recibo <ArrowUpRight size={14} aria-hidden="true" />
      </a> : null}
    </div>
    {payable && current && (payment.pixPayload || payment.pixQrCode) ? <details className={styles.pix}>
      <summary>Ver código Pix</summary>
      {payment.pixQrCode && /^(?:data:image\/png;base64,)?[a-z0-9+/=]+$/i.test(payment.pixQrCode) ? (
        // The Asaas response supplies the actual payment code.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={payment.pixQrCode.startsWith("data:") ? payment.pixQrCode : `data:image/png;base64,${payment.pixQrCode}`}
          width={132} height={132} alt="QR Code Pix" />
      ) : null}
      {payment.pixPayload ? <>
        <code>{payment.pixPayload}</code>
        <button type="button" className={styles.button} onClick={() => void copyPix()}>Copiar código Pix</button>
        <p role="status" className={styles.muted}>{copyStatus}</p>
      </> : null}
    </details> : null}
  </li>;
}

export function SubscriptionOverview({
  planName, value, nextDueDate, accessEndsAt, trialEndsAt, trial, cancelled, providerAvailable, operationPending,
  fiscalStatus, billingType, cardLastFour, provider, cardAction, payments, paymentsAvailable, invoices, invoicesAvailable,
  activity, onRefresh, refreshing, hasSubscription, canManage, onLoadMore, loadingMore, historyError,
}: {
  planName: string; value: number | null; nextDueDate: string | null; trialEndsAt: string | null;
  accessEndsAt: string | null; cancelled: boolean; trial: boolean;
  providerAvailable: boolean; operationPending: boolean; fiscalStatus: string; billingType: string | null;
  cardLastFour?: string | null;
  provider?: "stripe" | "asaas" | null;
  cardAction?: ReactNode;
  payments: SubscriptionPayment[]; paymentsAvailable: boolean; onLoadMore?: () => void; loadingMore: boolean; historyError: string;
  invoices: SubscriptionInvoice[]; invoicesAvailable: boolean;
  activity: SubscriptionActivity[]; onRefresh?: () => void; refreshing: boolean; hasSubscription: boolean; canManage: boolean;
}) {
  const method = paymentLabels[billingType ?? ""];
  const providerLabel = provider === "stripe" ? "Stripe" : provider === "asaas" ? "Asaas" : null;
  const ordered = [...payments].sort((a, b) => {
    const byStatus = Number(canPaySubscriptionCharge(b.status)) - Number(canPaySubscriptionCharge(a.status));
    if (byStatus) return byStatus;
    return canPaySubscriptionCharge(a.status) ? (a.dueDate || "9999").localeCompare(b.dueDate || "9999") :
      (b.dueDate ?? "").localeCompare(a.dueDate ?? "");
  });
  return <div className={styles.overview} data-tour-key="billing-history">
    <div className={styles.summary}>
      <section className={styles.panel} aria-labelledby="subscription-plan-title">
        <div className={styles.panelHeader}>
          <div>
            <h2 id="subscription-plan-title">{trial ? "Seu teste" : "Seu plano"}</h2>
            <p className={styles.planName}>{planName}</p>
          </div>
          {onRefresh ? <button type="button" className={styles.button} onClick={onRefresh} disabled={refreshing} aria-label="Atualizar assinatura">
            <RefreshCw size={16} aria-hidden="true" /> {refreshing ? "Conferindo…" : "Atualizar"}
          </button> : null}
        </div>
        <dl className={styles.metrics}>
          {!trial ? <div><dt>Mensalidade</dt><dd>{amount(value)}</dd></div> : null}
          <div><dt>{cancelled ? "Acesso até" : trial ? "Teste até" : "Próxima cobrança"}</dt>
            <dd>{billingDate(cancelled ? accessEndsAt : trial ? trialEndsAt : nextDueDate)}</dd></div>
        </dl>
        {operationPending ? <p className={styles.notice} role="status">Há uma solicitação em conferência. Consulte a assinatura antes de repetir a ação.</p> : null}
        {hasSubscription && !providerAvailable ? <p className={styles.muted}>Consulta indisponível no provedor. Os dados disponíveis são os últimos registrados na Cyprian.</p> : null}
      </section>
      <section className={styles.panel} aria-labelledby="subscription-method-title">
        <h2 id="subscription-method-title">Forma de pagamento</h2>
        <p className={styles.method}><CreditCard size={19} aria-hidden="true" /> {method || (hasSubscription ? "Método indisponível" : "A definir")}
          {billingType === "CREDIT_CARD" && cardLastFour && /^\d{4}$/.test(cardLastFour) ? ` · final ${cardLastFour}` : ""}</p>
        {hasSubscription && providerLabel ? <p className={styles.muted}>Provedor {providerLabel}</p> : null}
        {cardAction || (hasSubscription && canManage && !cancelled && (billingType === "CREDIT_CARD" || !method) ? (
          <ClienteHelp label={billingType === "CREDIT_CARD" ? "Ajuda para trocar cartão" : "Ajuda com a forma de pagamento"}
            subject="Forma de pagamento da assinatura Cyprian"
            guidance="Informe o nome da empresa para receber orientação. Nunca envie número do cartão, código de segurança ou senha por mensagem." />
        ) : null)}
        {hasSubscription && (billingType === "PIX" || billingType === "BOLETO") ? <a className={styles.textButton} href="#cobrancas-assinatura">
          Conferir cobranças
        </a> : null}
      </section>
    </div>
    {hasSubscription ? <div className={styles.history}>
      <section className={styles.panel} aria-labelledby="cobrancas-assinatura">
        <h2 id="cobrancas-assinatura" tabIndex={-1}>{provider === "stripe" ? "Últimas cobranças" : "Cobranças e pagamentos"}</h2>
        {!paymentsAvailable ? <p className={styles.muted}>Consulta indisponível. {ordered.length ? "A lista mostra os últimos dados registrados." : "Atualize para consultar as cobranças."}</p> : null}
        {ordered.length ? <ul className={styles.historyList}>{ordered.map(payment => <PaymentRow key={payment.id} payment={payment} current={paymentsAvailable} />)}</ul>
          : paymentsAvailable ? <p className={styles.muted}>Nenhuma cobrança gerada para esta assinatura.</p> : null}
        {onLoadMore ? <button type="button" className={styles.button} onClick={onLoadMore} disabled={loadingMore || refreshing}>
          {loadingMore ? "Carregando…" : "Carregar mais cobranças"}
        </button> : null}
        {historyError ? <p role="alert" className={styles.muted}>{historyError}</p> : null}
      </section>
      <section className={styles.panel} aria-labelledby="subscription-tax-title">
        <h2 id="subscription-tax-title">Notas fiscais</h2>
        {invoices.length ? <ul className={styles.historyList}>{invoices.map(invoice => <li key={invoice.id} className={styles.historyRow}>
          <div className={styles.historyText}>
            <p className={styles.strong}>{invoice.number ? `Nota ${invoice.number}` : "Nota fiscal"} · {amount(invoice.value)}</p>
            <p className={styles.muted}>{billingDate(invoice.effectiveDate)} · {fiscalLabel(invoice.status)}</p>
          </div>
          {invoice.status === "AUTHORIZED" ? <div className={styles.rowActions}>
            {invoice.pdfUrl ? <a href={invoice.pdfUrl} target="_blank" rel="noopener noreferrer" className={styles.textButton}>PDF</a> : null}
            {invoice.xmlUrl ? <a href={invoice.xmlUrl} target="_blank" rel="noopener noreferrer" className={styles.textButton}>XML</a> : null}
          </div> : null}
        </li>)}</ul> : <p className={styles.muted}>{provider === "stripe" ? "Solicite suas notas fiscais ao suporte."
          : !invoicesAvailable ? "Não foi possível consultar as notas agora."
          : fiscalStatus === "not_configured" ? "A emissão fiscal ainda não está ativa para esta assinatura." : "Nenhuma nota fiscal disponível."}</p>}
        <ClienteHelp label="Ajuda com nota fiscal" subject="Nota fiscal da assinatura Cyprian"
          guidance="Informe a empresa e qual nota você precisa consultar." />
      </section>
    </div> : null}
    {activity.length ? <section className={styles.panel} aria-labelledby="subscription-activity-title">
      <h2 id="subscription-activity-title">Solicitações da assinatura</h2>
      <ul className={styles.historyList}>{activity.map(item => <li key={item.id} className={styles.historyRow}>
        <div className={styles.historyText}>
          <p>{item.pending ? "Cancelamento em conferência" : "Cancelamento registrado"}{item.protocol ? ` · Protocolo ${item.protocol}` : ""}</p>
          {!item.pending && item.receiptEmail ? <p className={styles.muted}>{receiptEmailLabels[item.receiptEmail]}</p> : null}
        </div>
        <span className={styles.muted}>{billingDate(item.createdAt)}</span>
      </li>)}</ul>
    </section> : null}
  </div>;
}
