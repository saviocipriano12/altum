"use client";

import { useState } from "react";
import { Bot, X } from "lucide-react";
import styles from "./reply-suggestion.module.css";

export function ReplySuggestion({ text, handoff, disabled, onUse, onDismiss }: {
  text: string; handoff: boolean; disabled: boolean; onUse: () => void; onDismiss: () => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const label = handoff ? "Rascunho de atendimento" : "Sugestão da Cyprian";
  return <aside className={styles.suggestion} aria-label={label}>
    <div className={styles.header}>
      <strong><Bot size={15} aria-hidden="true" />{label}</strong>
      <div className={styles.actions}>
        <button type="button" disabled={disabled} onClick={onUse}>Usar rascunho</button>
        <button type="button" aria-label="Dispensar sugestão" title="Dispensar sugestão" onClick={() => { setDismissed(true); onDismiss(); }}><X size={17} aria-hidden="true" /></button>
      </div>
    </div>
    <details><summary>Ver sugestão</summary><p>{text}</p><span>Revise antes de enviar.</span></details>
  </aside>;
}
