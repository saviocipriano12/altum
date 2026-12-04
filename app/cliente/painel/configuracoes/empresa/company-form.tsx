"use client";

import { type FormEvent, type ReactNode, useState } from "react";
import { Loader2 } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { changedSettings } from "./company-settings";
import styles from "./company.module.css";

type SaveState = { kind: "idle" | "saving" | "saved" | "error"; message?: string };

export function useCompanyForm<T extends object>(options: {
  initial: T;
  endpoint: string;
  validate: (patch: Partial<T>) => string | undefined;
  wrap?: (patch: Partial<T>) => object;
  onSaved: (patch: Partial<T>) => void;
}) {
  const [draft, setDraft] = useState(options.initial);
  const [saved, setSaved] = useState(options.initial);
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  const patch = changedSettings(saved, draft);
  const dirty = Object.keys(patch).length > 0;

  function edit<K extends keyof T>(key: K, value: T[K]) {
    setDraft(current => ({ ...current, [key]: value }));
    if (state.kind !== "idle") setState({ kind: "idle" });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || state.kind === "saving") return;
    const error = options.validate(patch);
    if (error) {
      setState({ kind: "error", message: error });
      return;
    }

    setState({ kind: "saving" });
    try {
      const response = await authedFetch(options.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options.wrap ? options.wrap(patch) : patch),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) {
        setState({ kind: "error", message: response.status === 403
          ? "Sua permissão para alterar estes dados precisa ser confirmada."
          : "A alteração não foi salva. Confira os dados e tente novamente." });
        return;
      }
      const confirmed = { ...saved, ...patch };
      setSaved(confirmed);
      setDraft(confirmed);
      options.onSaved(patch);
      setState({ kind: "saved" });
    } catch {
      setState({ kind: "error", message: "Não foi possível confirmar a gravação. Seus dados continuam nesta tela para tentar novamente." });
    }
  }

  return { draft, saved, state, dirty, edit, save };
}

export function CompanySave({ state, dirty, label }: { state: SaveState; dirty: boolean; label: string }) {
  return <footer className={styles.actions}>
    <div>
      {state.kind === "error" ? <p className={styles.error} role="alert">{state.message}</p>
        : <p className={styles.status} role="status">{state.kind === "saved" ? "Alterações salvas." : state.kind === "saving" ? "Salvando…" : dirty ? "Alterações ainda não salvas." : ""}</p>}
    </div>
    <button className={styles.primary} type="submit" disabled={!dirty || state.kind === "saving"}>
      {state.kind === "saving" ? <Loader2 className="animate-spin motion-reduce:animate-none" size={16} aria-hidden="true" /> : null}
      {label}
    </button>
  </footer>;
}

export function CompanyField({ label, value, edit, type = "text", limit, description }: {
  label: string; value: string; edit: (value: string) => void; type?: string; limit?: number; description?: ReactNode;
}) {
  return <label className={styles.field}>
    <span>{label}</span>
    <input type={type} value={value} onChange={event => edit(event.target.value)} maxLength={limit} />
    {description ? <small>{description}</small> : null}
  </label>;
}
