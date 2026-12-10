"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { onAuthStateChanged, reload, signOut, type User } from "firebase/auth";
import { Loader2 } from "lucide-react";
import { ClientAccessShell } from "@/app/cliente/components/client-access-shell";
import styles from "@/app/cliente/components/client-access.module.css";
import { auth } from "@/firebaseConfig";
import { AUTH_EMAIL_TEMPORARILY_UNAVAILABLE, clientAccessContext, clientLoginHref } from "@/lib/client-access";
import { firebaseAuthErrorMessage } from "@/lib/firebase-auth-errors";

type Notice = { success?: boolean; text: string };

const unavailable = { text: "Não foi possível verificar seu e-mail agora. Confira a conexão e tente novamente." };

function readCooldown(key: string) {
  try { return Number(sessionStorage.getItem(key)) || 0; } catch { return 0; }
}

export default function VerificarEmailPage() {
  const router = useRouter();
  const query = useSearchParams();
  const { next, tenantId } = clientAccessContext(query.get("next"), query.get("tenantId"));
  const sent = query.get("sent");
  const isNewAccount = sent === "1" || sent === "0";
  const loginHref = clientLoginHref(next, tenantId);
  const destination = next || (tenantId ? `/cliente/painel?tenantId=${encodeURIComponent(tenantId)}` : null) ||
    (isNewAccount ? "/cliente/painel?welcome=1&emailVerified=1" : "/cliente/painel");
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState<"check" | "send" | "exit" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(sent === "0" ? {
    text: "O primeiro envio falhou. Use Reenviar e-mail para pedir outro link.",
  } : null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const task = useRef<Promise<boolean> | null>(null);
  const leaving = useRef(false);

  const finishVerification = useCallback((current: User) => {
    if (task.current) return task.current;
    const run = (async () => {
      await reload(current);
      if (!current.emailVerified || auth.currentUser?.uid !== current.uid || leaving.current) return false;
      const token = await current.getIdToken(true);
      if (auth.currentUser?.uid !== current.uid || leaving.current) return false;
      void fetch("/api/auth/verification", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
      router.replace(destination);
      return true;
    })();
    task.current = run;
    const clear = () => { if (task.current === run) task.current = null; };
    void run.then(clear, clear);
    return run;
  }, [destination, router]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, current => {
      if (!current) {
        router.replace(loginHref);
        return;
      }
      setUser(current);
      setNow(Date.now());
      setResendAt(readCooldown(`cyprian:verification-resend:${current.uid}`));
      setChecking(false);
      if (current.emailVerified) void finishVerification(current).catch(() => setNotice(unavailable));
    });
    return unsubscribe;
  }, [finishVerification, loginHref, router]);

  useEffect(() => {
    if (!user) return;
    const checkWhenVisible = () => {
      if (document.visibilityState === "visible" && !leaving.current) void finishVerification(user).catch(() => undefined);
    };
    window.addEventListener("focus", checkWhenVisible);
    document.addEventListener("visibilitychange", checkWhenVisible);
    return () => {
      window.removeEventListener("focus", checkWhenVisible);
      document.removeEventListener("visibilitychange", checkWhenVisible);
    };
  }, [finishVerification, user]);

  const seconds = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const waitingToResend = seconds > 0;
  useEffect(() => {
    if (!waitingToResend) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [waitingToResend]);

  async function verify() {
    if (!user || busy) return;
    setBusy("check");
    setNotice(null);
    try {
      if (!await finishVerification(user)) setNotice({ text: "A confirmação ainda não apareceu. Abra o link do e-mail e volte para cá." });
    } catch {
      setNotice(unavailable);
    } finally {
      setBusy(null);
    }
  }

  async function resend() {
    if (!user || busy || resendAt > Date.now()) return;
    setBusy("send");
    setNotice(null);
    try {
      const token = await user.getIdToken(true);
      const response = await fetch("/api/auth/email/verification", {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20_000), body: JSON.stringify({ next, tenantId }),
      });
      const result = await response.json().catch(() => ({})) as { alreadyVerified?: boolean };
      if (result.alreadyVerified) {
        await finishVerification(user);
        return;
      }
      if (response.ok || response.status === 429) {
        const delay = response.ok ? 60 : Math.max(1, Math.min(900, Number(response.headers.get("Retry-After")) || 60));
        const timestamp = Date.now();
        const availableAt = timestamp + delay * 1000;
        setNow(timestamp);
        setResendAt(availableAt);
        try { sessionStorage.setItem(`cyprian:verification-resend:${user.uid}`, String(availableAt)); } catch { /* Cooldown remains active in this page. */ }
        setNotice(response.ok ? { success: true, text: "Enviamos um novo link para o seu e-mail." }
          : { text: "Aguarde o tempo indicado para pedir outro link." });
        return;
      }
      setNotice({ text: response.status === 503 ? AUTH_EMAIL_TEMPORARILY_UNAVAILABLE : "Não foi possível enviar o link agora. Tente novamente em alguns instantes." });
    } catch (error) {
      setNotice({ text: firebaseAuthErrorMessage(error, "Não foi possível enviar o link agora. Confira a conexão e tente novamente.") });
    } finally {
      setBusy(null);
    }
  }

  async function switchAccount() {
    setBusy("exit");
    leaving.current = true;
    try {
      await signOut(auth);
      router.replace(loginHref);
    } catch {
      leaving.current = false;
      setBusy(null);
      setNotice({ text: "Não foi possível sair desta conta. Tente novamente." });
    }
  }

  return (
    <ClientAccessShell title="Confirme seu e-mail" description={sent === "0" ? "Envie um link para confirmar o endereço da sua conta." : "Abra a mensagem da Cyprian e use o link para continuar."}>
      {checking ? <p className={styles.progress} role="status"><Loader2 size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> Conferindo sua conta…</p>
        : <div className={styles.stack}>
          {user?.email && <p className={styles.email}>{user.email}</p>}
          {notice ? <p role="status" className={styles.feedback} data-success={notice.success || undefined}>{notice.text}</p> : null}
          <button type="button" disabled={busy !== null} onClick={() => void verify()} className={styles.primary}>{busy === "check" ? "Conferindo…" : "Já confirmei meu e-mail"}</button>
          <div className={styles.row}>
            <button type="button" className={styles.link} disabled={busy !== null || waitingToResend} onClick={() => void resend()}>
              {busy === "send" ? "Reenviando…" : waitingToResend ? `Reenviar em ${seconds}s` : "Reenviar e-mail"}
            </button>
            <button type="button" className={styles.link} disabled={busy !== null} onClick={() => void switchAccount()}>Usar outro e-mail</button>
          </div>
          <details className={styles.details}><summary>Não encontrou a mensagem?</summary>
            <p className={styles.body}>Procure por Cyprian e confira as pastas Spam, Lixo eletrônico e Promoções.</p>
          </details>
        </div>}
    </ClientAccessShell>
  );
}
