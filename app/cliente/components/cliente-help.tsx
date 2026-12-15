"use client";

import Link from "next/link";
import { createContext, useContext, useId, useRef, useState, type ReactNode } from "react";
import { CLIENT_SETTINGS_INDEX } from "@/lib/client-settings-index";
import { clientGuideHref, guideForClientPath } from "@/lib/client-guides";
import { CLIENT_SUPPORT_EMAIL, CLIENT_SUPPORT_PATH, CLIENT_SUPPORT_PHONE, clientSupportContactLinks } from "@/lib/client-support";
import { ArrowLeft, ArrowRight, ArrowUpRight, CircleHelp, Copy, Mail, MessageCircle, Sparkles, X } from "lucide-react";
import styles from "./cliente-help.module.css";

const supportMessage = "Olá, preciso de ajuda com a plataforma Cyprian.";
type HelpWorkspace = {
  tenantId: string; pathname: string; companyChannels: boolean; personalWhatsApp: boolean; billing: boolean;
  guideIds?: string[];
};

export const ClienteHelpWorkspace = createContext<HelpWorkspace | null>(null);

function helpDestination(workspace: HelpWorkspace | null, path: string, query?: string) {
  if (!workspace || !query && workspace.pathname === path) return null;
  const params = new URLSearchParams(query);
  params.set("tenantId", workspace.tenantId);
  return path + "?" + params;
}

function HelpShortcut({ href, children }: { href: string | null; children: string }) {
  return href && <Link href={href} target="_blank" rel="noopener noreferrer" prefetch={false}
    className={styles.shortcut} aria-label={children + " em outra aba"}>
    {children} <ArrowUpRight size={15} aria-hidden="true" />
  </Link>;
}

export function ClienteHelp({ compact = false, label = "Ajuda", subject, guidance, handoff, billingRestricted = false }: {
  compact?: boolean; label?: string; subject?: string; guidance?: string; handoff?: ReactNode; billingRestricted?: boolean;
}) {
  const workspace = useContext(ClienteHelpWorkspace);
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const phone = useRef<HTMLSpanElement>(null);
  const email = useRef<HTMLAnchorElement>(null);
  const copySequence = useRef(0);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [openedHandoff, setOpenedHandoff] = useState<ReactNode>(null);
  const [supportOrigin, setSupportOrigin] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const path = workspace?.pathname || "";
  const topic = subject || (path.startsWith("/cliente/painel/inbox") ? "Conversas"
    : path.endsWith("/canais") || path.endsWith("/meu-whatsapp") ? "Conexão de canais"
    : path.endsWith("/faturamento") || path.endsWith("/assinatura") ? "Plano e faturamento"
    : path.endsWith("/conta") ? "Minha conta" : "");
  const message = topic ? `${supportMessage}\n${topic}.` : supportMessage;
  const { whatsappUrl, emailUrl } = clientSupportContactLinks(topic || "Ajuda com a Cyprian", message);
  const accountHref = helpDestination(workspace, "/cliente/painel/conta", "secao=acesso");
  const assistantHref = workspace?.pathname === CLIENT_SUPPORT_PATH ? null : helpDestination(
    workspace, CLIENT_SUPPORT_PATH, supportOrigin ? new URLSearchParams({ voltar: supportOrigin }).toString() : undefined,
  );
  const channelsHref = helpDestination(workspace, `${CLIENT_SETTINGS_INDEX}/canais`);
  const personalHref = helpDestination(workspace, `${CLIENT_SETTINGS_INDEX}/meu-whatsapp`);
  const billingHref = helpDestination(workspace, `${CLIENT_SETTINGS_INDEX}/faturamento`);
  const currentGuide = guideForClientPath(supportOrigin || path);
  const guide = currentGuide && workspace?.guideIds?.includes(currentGuide.id) ? currentGuide : null;

  async function copy(value: string, field: string, fallback: HTMLElement | null) {
    const attempt = ++copySequence.current;
    try {
      await navigator.clipboard.writeText(value);
      if (attempt === copySequence.current) setCopyStatus(`${field} copiado.`);
    } catch {
      if (attempt !== copySequence.current) return;
      const selection = window.getSelection();
      if (fallback && selection) {
        const range = document.createRange();
        range.selectNodeContents(fallback);
        selection.removeAllRanges();
        selection.addRange(range);
        setCopyStatus("Contato selecionado. Use o comando Copiar do seu dispositivo.");
      } else {
        setCopyStatus("Selecione o contato para copiar.");
      }
    }
  }

  return (
    <>
      <button
        ref={launcher}
        type="button"
        aria-haspopup="dialog"
        aria-label={label}
        title={label}
        onClick={() => {
          if (dialog.current?.open) return;
          setCopyStatus("");
          setSupportOrigin(window.location.pathname + window.location.search);
          setOpenedHandoff(handoff ?? null);
          dialog.current?.showModal();
          setOpen(true);
        }}
        className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-medium text-[var(--cliente-text-muted,#334155)] hover:bg-[var(--cliente-surface-hover,#f1f5f9)] ${compact ? "min-w-11" : "px-3"}`}
      >
        <CircleHelp size={18} aria-hidden="true" />
        {!compact && label}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClose={() => {
          copySequence.current += 1;
          setOpen(false);
          setOpenedHandoff(null);
          launcher.current?.focus({ preventScroll: true });
        }}
        className={styles.dialog}
      >
        <header className={styles.header}>
          <h2 id={titleId}>Ajuda da Cyprian</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="Fechar ajuda" autoFocus className={styles.close}>
            <X size={20} className={styles.desktopIcon} aria-hidden="true" />
            <span className={styles.mobileBack}><ArrowLeft size={17} aria-hidden="true" /> Voltar</span>
          </button>
        </header>
        {open && <div className={styles.body}>
          {workspace && <section className={styles.guides} aria-label="Guias de uso">
            {guide && <><h3>{guide.title}</h3><p>{guide.description}</p>
              <Link href={clientGuideHref(workspace.tenantId, guide.id)} className={styles.shortcut} onClick={() => dialog.current?.close()}>Ver passo a passo desta área <ArrowRight size={15} aria-hidden="true" /></Link></>}
            <Link href={clientGuideHref(workspace.tenantId)} className={styles.shortcut} onClick={() => dialog.current?.close()}>Todos os guias de uso <ArrowRight size={15} aria-hidden="true" /></Link>
          </section>}
          {assistantHref && <Link href={assistantHref} onClick={() => dialog.current?.close()}
            className="flex min-h-12 items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-ai-soft)] px-3 text-sm font-semibold text-[var(--cliente-ai)]">
            <Sparkles size={18} aria-hidden="true" /> Conversar com o assistente de suporte
            <ArrowRight size={16} className="ml-auto shrink-0" aria-hidden="true" />
          </Link>}
          {openedHandoff ?? <section className={styles.contacts} aria-labelledby={`${titleId}-support`}>
            <h3 id={`${titleId}-support`}>Falar com suporte</h3>
            {topic && <p className={styles.topic}>{topic}</p>}
            {guidance ? <p>{guidance}</p> : null}
            <a href={whatsappUrl} target="_blank" rel="noopener noreferrer" className={styles.whatsapp}>
              <MessageCircle size={18} aria-hidden="true" /> Abrir WhatsApp <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            <p>Envie a mensagem no WhatsApp para iniciar o atendimento.</p>
            <div className={styles.contact}>
              <span ref={phone}>{CLIENT_SUPPORT_PHONE}</span><button type="button" onClick={() => void copy(CLIENT_SUPPORT_PHONE, "Número", phone.current)} aria-label="Copiar número do suporte">
                <Copy size={16} aria-hidden="true" /> Copiar
              </button>
            </div>
            <div className={styles.contact}>
              <a ref={email} href={emailUrl}>
                <Mail size={16} aria-hidden="true" /> {CLIENT_SUPPORT_EMAIL}
              </a>
              <button type="button" onClick={() => void copy(CLIENT_SUPPORT_EMAIL, "E-mail", email.current)} aria-label="Copiar e-mail do suporte">
                <Copy size={16} aria-hidden="true" /> Copiar
              </button>
            </div>
            <p role="status" className={copyStatus ? undefined : "sr-only"}>{copyStatus}</p>
          </section>}
          <section className={styles.guides} aria-labelledby={`${titleId}-guides`}>
            <h3 id={`${titleId}-guides`}>Dúvidas rápidas</h3>
            <details><summary>Onde mudo meus dados de acesso?</summary>
              <p>Em Minha conta, abra Acesso para trocar a senha ou o e-mail. A troca de e-mail pede confirmação no novo endereço.</p>
              <HelpShortcut href={accountHref}>Abrir Acesso</HelpShortcut>
            </details>
            <details><summary>Como conecto um canal?</summary>
              <p>{workspace && !workspace.companyChannels && !workspace.personalWhatsApp
                ? "Peça a quem administra a empresa para revisar a conexão ou liberar seu acesso."
                : "A tela do canal mostra o que falta para concluir a conexão."}</p>
              {workspace?.companyChannels && <HelpShortcut href={channelsHref}>Abrir Canais da empresa</HelpShortcut>}
              {workspace?.personalWhatsApp && <HelpShortcut href={personalHref}>Abrir Meu WhatsApp</HelpShortcut>}
            </details>
            <details><summary>Onde vejo as cobranças da Cyprian?</summary>
              <p>{billingRestricted || (workspace && !workspace.billing)
                ? "Peça a quem administra a assinatura para consultar as cobranças e a forma de pagamento."
                : "Em Plano e faturamento, consulte as cobranças e a seção Forma de pagamento."}</p>
              {workspace?.billing && !billingRestricted && <HelpShortcut href={billingHref}>Abrir Plano e faturamento</HelpShortcut>}
            </details>
          </section>
        </div>}
      </dialog>
    </>
  );
}
