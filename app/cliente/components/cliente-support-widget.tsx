"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, MessageCircle, X } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CLIENT_SUPPORT_PATH, supportRequestHistoryHref } from "@/lib/client-support";
import { clientGuideHref } from "@/lib/client-guides";
import { observeSupportLauncherPosition } from "@/lib/client-support-position";
import styles from "./cliente-support-widget.module.css";

const Conversation = dynamic(() => import("@/app/cliente/painel/suporte/support-workspace").then(module => module.FloatingSupportConversation), {
  ssr: false, loading: () => <p role="status" className={styles.loading}>Abrindo o suporte…</p>,
});

export function ClienteSupportWidget() {
  const { tenant } = useClienteTenant();
  const pathname = usePathname();
  const params = useSearchParams().toString();
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const title = useId();
  const scope = JSON.stringify([tenant?.tenantId, tenant?.userId]);

  useEffect(() => {
    if (pathname?.startsWith("/cliente/painel/inbox") && launcher.current) return observeSupportLauncherPosition(launcher.current);
  }, [pathname, scope]);

  useEffect(() => {
    dialog.current?.close();
    setSource(null);
  }, [scope]);
  useEffect(() => { dialog.current?.close(); }, [pathname, params]);

  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const update = () => {
      dialog.current?.style.setProperty("--support-height", `${viewport?.height ?? window.innerHeight}px`);
      dialog.current?.style.setProperty("--support-top", `${viewport?.offsetTop ?? 0}px`);
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => { viewport?.removeEventListener("resize", update); viewport?.removeEventListener("scroll", update); };
  }, [open]);

  if (!tenant || pathname?.startsWith(CLIENT_SUPPORT_PATH)) return null;
  const support = `${CLIENT_SUPPORT_PATH}?${new URLSearchParams({ tenantId: tenant.tenantId, voltar: source || pathname || "/cliente/painel" })}`;
  return <>
    <button ref={launcher} type="button" className={styles.launcher} aria-label="Conversar com o suporte da Cyprian"
      aria-haspopup="dialog" aria-expanded={open} onClick={() => {
        setSource(window.location.pathname + window.location.search);
        if (window.matchMedia("(max-width: 639px)").matches) dialog.current?.showModal();
        else dialog.current?.show();
        setOpen(true);
      }}><MessageCircle size={23} aria-hidden="true" /><span>Ajuda</span></button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={title} onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented &&
          event.target instanceof HTMLElement && event.target.closest("dialog") === dialog.current) {
        event.preventDefault();
        dialog.current?.close();
      }
    }} onClose={() => {
      setOpen(false);
      launcher.current?.focus({ preventScroll: true });
    }}>
      <header className={styles.header}>
        <h2 id={title}>Suporte Cyprian</h2>
        <Link href={support} aria-label="Abrir suporte em página completa" onClick={() => dialog.current?.close()}><ArrowUpRight size={19} aria-hidden="true" /></Link>
        <button type="button" autoFocus aria-label="Minimizar suporte" onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
      </header>
      <div className={styles.body}>{source && <Conversation key={scope} sourceHref={source} />}</div>
      <footer className={styles.footer}><Link href={clientGuideHref(tenant.tenantId)} onClick={() => dialog.current?.close()}>Guias de uso</Link><Link href={supportRequestHistoryHref(tenant.tenantId)} onClick={() => dialog.current?.close()}>Meus pedidos de suporte</Link></footer>
    </dialog>
  </>;
}
