import Link from "next/link";
import { ArrowUpRight, Instagram, MessageCircle, Workflow } from "lucide-react";
import styles from "./automation-workspace.module.css";

export function AutomationShortcuts({ tenantId, whatsapp, instagram, rulesReady, onChooseTemplate }: {
  tenantId: string; whatsapp: boolean; instagram: boolean; rulesReady: boolean; onChooseTemplate: () => void;
}) {
  const query = new URLSearchParams({ tenantId }).toString();
  return <section aria-label="Escolha o que automatizar" className={styles.shortcuts}>
    {whatsapp ? <Link href={`/cliente/painel/disparos?${query}`}>
      <MessageCircle size={20} aria-hidden="true" />
      <strong>WhatsApp</strong><p>Envie uma campanha para uma lista de clientes e acompanhe as respostas.</p>
      <span>Abrir disparos <ArrowUpRight size={15} aria-hidden="true" /></span>
    </Link> : null}
    {instagram ? <Link href={`/cliente/painel/automacao-instagram?${query}`}>
      <Instagram size={20} aria-hidden="true" />
      <strong>Instagram</strong><p>Configure respostas no Direct e transforme comentários em conversas.</p>
      <span>Configurar Instagram <ArrowUpRight size={15} aria-hidden="true" /></span>
    </Link> : null}
    <button type="button" disabled={!rulesReady} onClick={onChooseTemplate}>
      <Workflow size={20} aria-hidden="true" />
      <strong>Rotinas comerciais</strong><p>Escolha um modelo para organizar retornos, propostas e acompanhamento de clientes.</p>
      <span>{rulesReady ? "Escolher um modelo" : "Aguardando a lista de fluxos"} <ArrowUpRight size={15} aria-hidden="true" /></span>
    </button>
  </section>;
}
