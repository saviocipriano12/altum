"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { confirmPasswordReset, signOut, verifyPasswordResetCode } from "firebase/auth";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { ClientAccessShell } from "@/app/cliente/components/client-access-shell";
import styles from "@/app/cliente/components/client-access.module.css";
import { clientAccessQuery } from "@/lib/client-access";
import { clientPasswordChecks } from "@/lib/client-password-checks";
import { auth } from "@/firebaseConfig";
import { firebaseAuthErrorMessage, getFirebaseAuthErrorCode } from "@/lib/firebase-auth-errors";

export function RedefinirSenhaForm({ oobCode, next, tenantId }: { oobCode: string; next: string | null; tenantId: string }) {
  const router = useRouter();
  const [checking, setChecking] = useState(Boolean(oobCode));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [loading, setLoading] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState(oobCode ? "" : "Este link de redefinição está incompleto.");
  const submission = useRef(false);
  const checks = clientPasswordChecks(password);
  const strongPassword = Object.values(checks).every(Boolean);
  const query = clientAccessQuery(next, tenantId);
  const newLinkHref = query.size ? `/cliente/esqueci-senha?${query}` : "/cliente/esqueci-senha";

  useEffect(() => {
    if (!oobCode) return;
    let active = true;
    void verifyPasswordResetCode(auth, oobCode).then(address => {
      if (active) setEmail(address);
    }).catch(caught => {
      if (active) setError(firebaseAuthErrorMessage(caught, "Não foi possível conferir este link. Solicite outro para continuar."));
    }).finally(() => {
      if (active) setChecking(false);
    });
    return () => { active = false; };
  }, [oobCode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submission.current) return;
    if (!strongPassword) return setError("Use uma senha que atenda aos requisitos abaixo do campo.");
    if (password !== confirmation) return setError("As duas senhas precisam ser iguais.");
    submission.current = true;
    setLoading(true);
    setError("");
    try {
      await confirmPasswordReset(auth, oobCode, password);
      setPassword("");
      setConfirmation("");
      setCompleted(true);
    } catch (caught) {
      const code = getFirebaseAuthErrorCode(caught);
      if (["auth/invalid-action-code", "auth/expired-action-code"].includes(code)) {
        setEmail("");
        setPassword("");
        setConfirmation("");
        setError("Este link venceu ou já foi usado. Peça outro para continuar.");
      } else {
        setError(firebaseAuthErrorMessage(caught, "Não foi possível salvar a senha. Confira a conexão e tente novamente."));
      }
    } finally {
      submission.current = false;
      setLoading(false);
    }
  }

  async function continueToLogin() {
    setLoading(true);
    setError("");
    try {
      await auth.authStateReady();
      if (auth.currentUser) await signOut(auth);
      query.set("passwordReset", "1");
      router.replace(`/cliente/login?${query}`);
    } catch {
      setError("Não foi possível encerrar a sessão atual. Tente de novo para entrar com a nova senha.");
      setLoading(false);
    }
  }

  const title = completed ? "Senha atualizada" : checking || email ? "Crie uma nova senha" : "Não foi possível usar este link";
  return (
    <ClientAccessShell title={title}>
      {checking ? <p role="status" className={styles.progress}><Loader2 size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> Conferindo seu link…</p>
        : completed ? <div className={styles.stack}>
          <p className={styles.body}>Use a nova senha para entrar na Cyprian.</p>
          {error && <p role="alert" className={styles.feedback}>{error}</p>}
          <button type="button" className={styles.primary} disabled={loading} onClick={() => void continueToLogin()}>Entrar com a nova senha</button>
        </div> : email ? <form onSubmit={submit} className={styles.form}>
          <p className={styles.email}>{email}</p>
          <PasswordField id="new-password" label="Nova senha" value={password} onChange={setPassword} describedBy="password-requirements" />
          <ul id="password-requirements" className={styles.checklist}>
            {([[checks.length, "8 caracteres"], [checks.upper && checks.lower, "Maiúscula e minúscula"], [checks.number, "Um número"], [checks.special, "Um símbolo"]] as const).map(([met, label]) =>
              <li key={label} data-met={met || undefined}><span aria-hidden="true">{met ? "✓" : "○"}</span> {label}</li>)}
          </ul>
          <PasswordField id="confirm-password" label="Confirme a nova senha" value={confirmation} onChange={setConfirmation} />
          {error && <p role="alert" className={styles.feedback}>{error}</p>}
          <button type="submit" className={styles.primary} disabled={loading}>{loading ? "Salvando…" : "Salvar nova senha"}</button>
        </form> : <div className={styles.stack}>
          <p role="alert" className={styles.feedback}>{error}</p>
          <Link href={newLinkHref} className={styles.primary}>Solicitar novo link</Link>
        </div>}
    </ClientAccessShell>
  );
}

function PasswordField({ id, label, value, onChange, describedBy }: {
  id: string; label: string; value: string; onChange: (value: string) => void; describedBy?: string;
}) {
  const [shown, setShown] = useState(false);
  return <div className={styles.field}>
    <label htmlFor={id}>{label}</label>
    <div className={styles.inputGroup}>
      <input id={id} aria-describedby={describedBy} required type={shown ? "text" : "password"} autoComplete="new-password"
        value={value} onChange={event => onChange(event.target.value)} />
      <button type="button" className={styles.iconButton} onClick={() => setShown(value => !value)}
        aria-label={`${shown ? "Ocultar" : "Mostrar"} ${id === "new-password" ? "nova senha" : "confirmação da senha"}`}>
        {shown ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
      </button>
    </div>
  </div>;
}
