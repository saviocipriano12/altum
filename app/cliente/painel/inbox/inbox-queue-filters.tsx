"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import styles from "./conversations.module.css";

export function InboxQueueFilters({ open, onClose, activeCount, onClear, children, utilities }: {
  open: boolean; onClose: () => void; activeCount: number; onClear: () => void;
  children: ReactNode; utilities?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const element = dialog.current;
    if (open && !element?.open) element?.showModal();
    else if (!open && element?.open) element.close();
  }, [open]);

  return <dialog ref={dialog} className={styles.queueFiltersDialog} aria-labelledby={title} onClose={onClose}>
    <header><h2 id={title}>Filtros e opções de conversas</h2>
      <button type="button" aria-label="Fechar filtros" onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
    </header>
    {open && <div className={styles.queueFiltersBody}>{children}{utilities}</div>}
    <footer>
      <button type="button" className={styles.secondaryButton} disabled={!activeCount} onClick={onClear}>Limpar filtros{activeCount ? ` (${activeCount})` : ""}</button>
      <button type="button" className={styles.primaryButton} onClick={() => dialog.current?.close()}>Ver conversas</button>
    </footer>
  </dialog>;
}
