"use client";

import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ClientAccessShell } from "@/app/cliente/components/client-access-shell";
import styles from "@/app/cliente/components/client-access.module.css";
import { AUTH_EMAIL_TEMPORARILY_UNAVAILABLE, clientLoginHref } from "@/lib/client-access";

const subscribeToHydration = () => () => {};

export function EsqueciSenhaForm({ initialEmail, next, tenantId }: { initialEmail: string; next: string | null; tenantId: string }) {
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [email, setEmail] = useState(initialEmail);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const waiting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waiting.current) return;
    waiting.current = true;
    setError("");
    setLoading(true);
    try {
      const response = await fetch("/api/auth/email/password-reset", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({ email: email.trim().toLowerCase(), next, tenantId }),
      });
      if (response.status === 429) {
        setError("Você já pediu vários links. Aguarde alguns minutos e tente de novo.");
      } else if (response.status === 503) {
        setError(AUTH_EMAIL_TEMPORARILY_UNAVAILABLE);
      } else if (!response.ok) {
        setError("Não foi possível solicitar o link. Confira o e-mail e tente novamente.");
      } else {
        setSent(true);
      }
    } catch {
      setError("Não foi possível solicitar o link. Confira a conexão e tente novamente.");
    } finally {
      waiting.current = false;
      setLoading(false);
    }
  }

  return (
    <ClientAccessShell title={sent ? "Confira seu e-mail" : "Redefina sua senha"}
      description={sent ? "Se existir uma conta com esse endereço, enviaremos as instruções por e-mail." : "Peça um link para criar uma nova senha."}>
      {sent ? <div className={styles.stack}>
        <p className={styles.email}>{email.trim().toLowerCase()}</p>
        <p className={styles.body}>Confira também Spam, Lixo eletrônico e Promoções.</p>
        <button type="button" onClick={() => setSent(false)} className={styles.link}>Corrigir o e-mail ou pedir outro link</button>
      </div> : <form onSubmit={submit} className={styles.form}>
        <div className={styles.field}>
          <label htmlFor="reset-email">E-mail da sua conta</label>
          <input id="reset-email" className={styles.input} required disabled={!ready} type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
            value={email} onChange={event => setEmail(event.target.value)} />
        </div>
        {error && <p role="alert" className={styles.feedback}>{error}</p>}
        <button type="submit" className={styles.primary} disabled={!ready || loading}>{loading ? "Solicitando link…" : "Enviar link de redefinição"}</button>
      </form>}
      <Link href={clientLoginHref(next, tenantId)} className={styles.link}>Voltar para o login</Link>
    </ClientAccessShell>
  );
}
