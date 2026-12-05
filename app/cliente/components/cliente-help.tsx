"use client";

import { useId, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, CircleHelp, Copy, Mail, MessageCircle, X } from "lucide-react";
import styles from "./cliente-help.module.css";

const supportMessage = "Olá, preciso de ajuda com a plataforma Cyprian.";
const supportPhone = "+55 31 97254-5430";
export const SUPPORT_EMAIL = "suporte.altum@gmail.com";

export function ClienteHelp({ compact = false, label = "Ajuda", subject, guidance }: {
  compact?: boolean; label?: string; subject?: string; guidance?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [copyStatus, setCopyStatus] = useState("");
  const message = subject ? `Olá, preciso de ajuda com este assunto. ${subject}.` : supportMessage;
  const whatsappUrl = `https://wa.me/5531972545430?text=${encodeURIComponent(message)}`;

  async function copy(value: string, field: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus(`${field} copiado.`);
    } catch {
      setCopyStatus("Não foi possível copiar automaticamente. Selecione o contato para copiá-lo.");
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
        onClick={() => { setCopyStatus(""); if (!dialog.current?.open) dialog.current?.showModal(); }}
        className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-medium text-[var(--cliente-text-muted,#334155)] hover:bg-[var(--cliente-surface-hover,#f1f5f9)] ${compact ? "min-w-11" : "px-3"}`}
      >
        <CircleHelp size={18} aria-hidden="true" />
        {!compact && label}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClose={() => launcher.current?.focus()}
        className={styles.dialog}
      >
        <header className={styles.header}>
          <h2 id={titleId}>Ajuda da Cyprian</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="Fechar ajuda" autoFocus className={styles.close}>
            <X size={20} className={styles.desktopIcon} aria-hidden="true" />
            <span className={styles.mobileBack}><ArrowLeft size={17} aria-hidden="true" /> Voltar</span>
          </button>
        </header>
        <div className={styles.body}>
          <section className={styles.contacts} aria-labelledby={`${titleId}-support`}>
            <h3 id={`${titleId}-support`}>Falar com suporte</h3>
            {guidance ? <p>{guidance}</p> : null}
            <a href={whatsappUrl} target="_blank" rel="noopener noreferrer" className={styles.whatsapp}>
              <MessageCircle size={18} aria-hidden="true" /> Abrir WhatsApp <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            <p>O WhatsApp abrirá em outra aba. Envie a mensagem por lá para iniciar o atendimento.</p>
            <div className={styles.contact}>
              <span>{supportPhone}</span><button type="button" onClick={() => void copy(supportPhone, "Número")} aria-label="Copiar número do suporte">
                <Copy size={16} aria-hidden="true" /> Copiar
              </button>
            </div>
            <div className={styles.contact}>
              <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject || "Ajuda com a Cyprian")}`}>
                <Mail size={16} aria-hidden="true" /> {SUPPORT_EMAIL}
              </a>
              <button type="button" onClick={() => void copy(SUPPORT_EMAIL, "E-mail")} aria-label="Copiar e-mail do suporte">
                <Copy size={16} aria-hidden="true" /> Copiar
              </button>
            </div>
            <p role="status" hidden={!copyStatus}>{copyStatus}</p>
          </section>
          <section className={styles.guides} aria-labelledby={`${titleId}-guides`}>
            <h3 id={`${titleId}-guides`}>Dúvidas rápidas</h3>
            <details><summary>Onde mudo meus dados de acesso?</summary>
              <p>Abra Minha conta e entre em Acesso. Para trocar o e-mail, confirme o link recebido no novo endereço.</p>
            </details>
            <details><summary>Como conecto um canal?</summary>
              <p>Em Configurações, abra Canais de atendimento e escolha o canal. A tela indica se falta conexão ou permissão.</p>
            </details>
            <details><summary>Onde vejo as cobranças da Cyprian?</summary>
              <p>Abra Plano e faturamento em Configurações. Se o item estiver indisponível no seu menu, fale com quem administra a assinatura na sua empresa.</p>
            </details>
          </section>
        </div>
      </dialog>
    </>
  );
}
