"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  GoogleAuthProvider, onAuthStateChanged, signInWithEmailAndPassword, signInWithPopup, signOut, type User,
} from "firebase/auth";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { ClientAccessShell } from "@/app/cliente/components/client-access-shell";
import styles from "@/app/cliente/components/client-access.module.css";
import { billingDashboardHref, billingEntryHref, getClientBillingRedirect } from "@/lib/client-billing-redirect";
import { clientAccessContext, clientAccessQuery, clientVerificationHref, isClientMcpConsentTarget } from "@/lib/client-access";
import { readRegistrationDraft } from "@/lib/client-registration";
import { isWorkspaceChooserRoute, readActiveWorkspace, workspaceAccessRecoveryHref } from "@/lib/client-workspaces";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import { firebaseAuthErrorMessage, getFirebaseAuthErrorCode } from "@/lib/firebase-auth-errors";

type AccessResponse = { code?: string; tenantId?: string; portalUser?: { tenantId?: string } };
type AccessNotice = { text: string; retry?: boolean };

export default function ClienteLoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState<"password" | "google" | "retry" | "exit" | null>(null);
  const [notice, setNotice] = useState<AccessNotice | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const signInProgress = useRef(false);
  const restoreGoogleFocus = useRef(false);
  const googleButton = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const access = clientAccessContext(searchParams.get("next"), searchParams.get("tenantId"));
  const { tenantId } = access;
  const next = billingEntryHref(searchParams.get("next"), tenantId || undefined) || access.next;
  const passwordReset = searchParams.get("passwordReset") === "1";
  const resumeRegistration = searchParams.get("retomarCadastro") === "1";
  const resumeExpiredSession = searchParams.get("reason") === "session-expired";
  const returnToConversation = resumeExpiredSession && next?.split(/[?#]/, 1)[0] === "/cliente/painel/inbox";

  const enter = useCallback(async (user: User, source?: "password" | "google", signal?: AbortSignal): Promise<AccessNotice | null> => {
    const isCurrent = () => !signal?.aborted && auth.currentUser?.uid === user.uid;
    if (!isCurrent()) return null;
    if (!next && !tenantId && (resumeRegistration || readRegistrationDraft(user.uid))) {
      router.replace("/cadastro");
      return null;
    }
    if (!user.emailVerified && (source === "password" || user.providerData.some(provider => provider.providerId === "password"))) {
      router.replace(clientVerificationHref(next, tenantId));
      return null;
    }
    if (next && (isWorkspaceChooserRoute(next) || isClientMcpConsentTarget(next))) {
      router.replace(next);
      return null;
    }

    const timeLimit = AbortSignal.timeout(20_000);
    const company = tenantId || (billingEntryHref(next) ? readActiveWorkspace(user.uid) : "");
    const route = company ? `/api/client-portal/me?tenantId=${encodeURIComponent(company)}` : "/api/client-portal/me";
    const response = await authedFetch(route, { signal: signal ? AbortSignal.any([timeLimit, signal]) : timeLimit });
    const data = await response.json().catch(() => ({})) as AccessResponse;
    if (!isCurrent()) return null;

    if (data.code === "email_not_verified") {
      router.replace(clientVerificationHref(next, tenantId));
      return null;
    }
    const redirect = getClientBillingRedirect(data, response.status, next ?? undefined)
      || workspaceAccessRecoveryHref(response.status, data.code, company);
    if (redirect) {
      router.replace(redirect);
      return null;
    }
    if (response.ok && data.portalUser?.tenantId) {
      const destination = billingEntryHref(next, data.portalUser.tenantId) || billingDashboardHref(next, data.portalUser.tenantId);
      router.replace(destination);
      return null;
    }
    if (source === "google" && !next && !tenantId && data.code === "portal_user_not_found") {
      router.push("/cadastro?google=1");
      return null;
    }
    if (data.code === "blocked_portal_user") return { text: "Seu acesso está bloqueado. Fale com o suporte ou use outra conta." };
    if (response.status === 401) {
      await signOut(auth);
      return { text: "Sua sessão expirou. Entre novamente para continuar." };
    }
    if (response.status === 403) return { text: "Esta conta ainda não tem acesso à Cyprian. Se recebeu um convite, confira o e-mail usado ou fale com quem enviou." };
    return { text: "Não foi possível carregar seu acesso. Tente novamente.", retry: true };
  }, [next, resumeRegistration, router, tenantId]);

  useEffect(() => {
    let active = true;
    let request: AbortController | undefined;
    const unsub = onAuthStateChanged(auth, user => {
      if (!active) return;
      setSessionReady(Boolean(user));
      request?.abort();
      if (signInProgress.current) return;
      if (!user) {
        setChecking(false);
        return;
      }
      request = new AbortController();
      const currentRequest = request;
      setChecking(true);
      enter(user, undefined, currentRequest.signal).then(result => {
        if (active && !currentRequest.signal.aborted && result) {
          setNotice(result);
          setChecking(false);
        }
      }).catch(() => {
        if (active && !currentRequest.signal.aborted) {
          setNotice({ text: "Não foi possível carregar seu acesso. Confira a conexão e tente novamente.", retry: true });
          setChecking(false);
        }
      });
    });
    return () => { active = false; request?.abort(); unsub(); };
  }, [enter]);

  useEffect(() => {
    if (busy || !restoreGoogleFocus.current) return;
    restoreGoogleFocus.current = false;
    googleButton.current?.focus();
  }, [busy]);

  async function signIn(method: "password" | "google" | "retry") {
    if (signInProgress.current) return;
    signInProgress.current = true;
    setBusy(method);
    setNotice(null);
    try {
      let user = auth.currentUser;
      if (method === "password") user = (await signInWithEmailAndPassword(auth, email.trim(), password)).user;
      if (method === "google") {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        user = (await signInWithPopup(auth, provider)).user;
      }
      if (!user) {
        setSessionReady(false);
        return;
      }
      setSessionReady(true);
      setPassword("");
      const result = await enter(user, method === "retry" ? undefined : method);
      if (result) setNotice(result);
    } catch (caught) {
      restoreGoogleFocus.current = method === "google" && ["auth/popup-closed-by-user", "auth/popup-blocked", "auth/cancelled-popup-request"].includes(getFirebaseAuthErrorCode(caught));
      setNotice({
        text: firebaseAuthErrorMessage(caught, auth.currentUser ? "Não foi possível carregar seu acesso. Confira a conexão e tente novamente." : "Não foi possível entrar. Confira seus dados e tente novamente."),
        retry: Boolean(auth.currentUser),
      });
    } finally {
      signInProgress.current = false;
      setBusy(null);
      setChecking(false);
    }
  }

  async function switchAccount() {
    setBusy("exit");
    try {
      await signOut(auth);
      setSessionReady(false);
      setNotice(null);
    } catch {
      setNotice({ text: "Não foi possível sair desta conta. Tente novamente." });
    } finally {
      setBusy(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void signIn("password");
  }

  const resetQuery = clientAccessQuery(next, tenantId);
  if (email.trim()) resetQuery.set("email", email.trim());
  const resetHref = resetQuery.size ? `/cliente/esqueci-senha?${resetQuery}` : "/cliente/esqueci-senha";
  const description = resumeExpiredSession
    ? "Sua sessão expirou. Entre novamente para voltar ao seu trabalho."
    : resumeRegistration ? "Entre para continuar o cadastro da sua empresa." : "Acesse o espaço de trabalho da sua empresa.";

  return (
    <ClientAccessShell title="Entre na sua conta" description={description}
      footer={!checking && !sessionReady ? <>Ainda não tem conta? <Link href="/cadastro" className={styles.link}>Criar conta</Link></> : undefined}>
      {returnToConversation ? <p className={styles.description}>
        Entre com a mesma conta para recuperar o rascunho salvo neste navegador. Se havia anexos ou gravações em edição, adicione-os novamente.
      </p> : null}
      {checking ? <p className={styles.progress} role="status"><Loader2 size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> Abrindo sua conta…</p>
        : sessionReady && notice ? <div className={styles.stack}>
          <p role="alert" className={styles.feedback}>{notice.text}</p>
          {notice.retry ? <button type="button" className={styles.primary} disabled={busy !== null} onClick={() => void signIn("retry")}>{busy === "retry" ? "Conferindo acesso…" : "Tentar novamente"}</button> : null}
          <button type="button" className={styles.link} disabled={busy !== null} onClick={() => void switchAccount()}>Usar outra conta</button>
        </div> : <div className={styles.stack}>
          <form onSubmit={submit} className={styles.form}>
            <div className={styles.field}>
              <label htmlFor="client-email">E-mail</label>
              <input id="client-email" className={styles.input} type="email" inputMode="email" autoCapitalize="none" spellCheck={false} required autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} />
            </div>
            <div className={styles.field}>
              <label htmlFor="client-password">Senha</label>
              <div className={styles.inputGroup}>
                <input id="client-password" type={showPassword ? "text" : "password"} required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
                <button type="button" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"} className={styles.iconButton}>{showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}</button>
              </div>
            </div>
            {passwordReset && !notice ? <p role="status" className={styles.feedback} data-success>Senha atualizada. Entre com sua nova senha.</p> : null}
            {notice ? <p role="alert" className={styles.feedback}>{notice.text}</p> : null}
            <button type="submit" disabled={busy !== null} className={styles.primary}>{busy === "password" ? "Entrando…" : "Entrar"}</button>
            <Link href={resetHref} className={styles.link}>Esqueci minha senha</Link>
          </form>
          <button ref={googleButton} type="button" onClick={() => void signIn("google")} disabled={busy !== null} className={styles.secondary}>
            <span aria-hidden="true">G</span> {busy === "google" ? "Abrindo Google…" : "Continuar com Google"}
          </button>
        </div>}
    </ClientAccessShell>
  );
}
