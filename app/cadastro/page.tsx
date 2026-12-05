"use client";

import "../cliente/client-design-system.css";
import { type FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from "firebase/auth";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { ClientAccessShell } from "@/app/cliente/components/client-access-shell";
import styles from "@/app/cliente/components/client-access.module.css";
import { auth } from "@/firebaseConfig";
import { clientAccessQuery, clientVerificationHref } from "@/lib/client-access";
import { billingDashboardHref } from "@/lib/client-billing-redirect";
import { clientPasswordChecks } from "@/lib/client-password-checks";
import {
  REGISTRATION_LOGIN_HREF,
  clearRegistrationDraft,
  readRegistrationDraft,
  registrationPlan,
  saveRegistrationDraft,
} from "@/lib/client-registration";
import { workspaceChooserHref } from "@/lib/client-workspaces";
import { firebaseAuthErrorMessage, getFirebaseAuthErrorCode } from "@/lib/firebase-auth-errors";
import { fetchInboxJson, InboxRequestTimeoutError } from "@/lib/inbox-request";
import { getDefaultPlatformPlan, PLATFORM_TRIAL_DAYS, type PlatformPlanId } from "@/lib/platform-plans";

type AccountCheck = "checking" | "ready" | "failed";
type RegistrationStep = "access" | "company" | "verification" | "switch";
type RegistrationNotice = { text: string; signIn?: "link" | "again" };
type Workspace = { id: string; access?: string };

async function registrationRequest<T>(user: User, path: string, init?: RequestInit) {
  return fetchInboxJson<T>(async deadline => {
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    const token = await user.getIdToken();
    signal.throwIfAborted();
    if (auth.currentUser?.uid !== user.uid) throw new Error("A sessão mudou. Entre novamente para continuar.");
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetch(path, { ...init, headers, signal, cache: "no-store" });
  }, 20_000);
}

async function existingRegistrationDestination(user: User, signal?: AbortSignal) {
  const { response, payload } = await registrationRequest<{ workspaces?: Workspace[] }>(user, "/api/client-portal/workspaces", { signal });
  if (!response.ok || !Array.isArray(payload.workspaces)) {
    throw new Error("Não foi possível conferir se sua empresa já existe. Confira a conexão e tente novamente.");
  }
  if (payload.workspaces.length > 1) return workspaceChooserHref();
  const workspace = payload.workspaces[0];
  if (!workspace) return null;
  return workspace.access === "verify_email"
    ? clientVerificationHref(null, workspace.id)
    : billingDashboardHref(null, workspace.id);
}

export default function CadastroPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [check, setCheck] = useState<AccountCheck>("checking");
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [step, setStep] = useState<RegistrationStep | null>(null);
  const [notice, setNotice] = useState<RegistrationNotice | null>(null);
  const [name, setName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<PlatformPlanId>("essencial");
  const [showPassword, setShowPassword] = useState(false);
  const submission = useRef(false);
  const restoredIdentity = useRef<string | null>(null);
  const checks = clientPasswordChecks(password);
  const busy = step !== null;

  useEffect(() => {
    setSelectedPlanId(registrationPlan(new URLSearchParams(window.location.search).get("plan")));
  }, []);

  useEffect(() => {
    let active = true;
    let request: AbortController | undefined;
    const timer = window.setTimeout(() => setCheck("failed"), 12_000);
    const unsubscribe = onAuthStateChanged(auth, current => {
      if (!active) return;
      window.clearTimeout(timer);
      request?.abort();
      setUser(current);
      if (submission.current) return;
      if (!current) {
        if (restoredIdentity.current) {
          setName("");
          setCompanyName("");
          setEmail("");
          setPassword("");
          setShowPassword(false);
          setAcceptedTerms(false);
          setNotice(null);
          setSelectedPlanId(registrationPlan(new URLSearchParams(window.location.search).get("plan")));
        }
        restoredIdentity.current = null;
        setCheck("ready");
        return;
      }
      if (restoredIdentity.current !== current.uid) {
        restoredIdentity.current = current.uid;
        const draft = readRegistrationDraft(current.uid);
        setName(current.displayName || "");
        setCompanyName(draft?.companyName || "");
        setSelectedPlanId(draft?.planId ?? registrationPlan(new URLSearchParams(window.location.search).get("plan")));
        setAcceptedTerms(false);
        setPassword("");
        setShowPassword(false);
        setNotice(null);
      }
      setCheck("checking");
      const controller = new AbortController();
      request = controller;
      void existingRegistrationDestination(current, controller.signal).then(destination => {
        if (!active || controller.signal.aborted || auth.currentUser?.uid !== current.uid) return;
        if (destination) {
          clearRegistrationDraft(current.uid);
          router.replace(destination);
        } else {
          setCheck("ready");
        }
      }).catch(() => {
        if (active && !controller.signal.aborted) setCheck("failed");
      });
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      request?.abort();
      unsubscribe();
    };
  }, [checkAttempt, router]);

  async function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (submission.current || check !== "ready" || auth.currentUser?.uid !== user?.uid) return;
    const google = !event;
    const enteredName = name.trim();
    const company = companyName.trim();
    if (!company || (!google && !enteredName)) {
      setNotice({ text: google ? "Informe o nome da empresa." : "Informe seu nome e o nome da empresa." });
      return;
    }
    if (!acceptedTerms) {
      setNotice({ text: "Aceite os termos para continuar." });
      return;
    }
    if (!google && !user && !Object.values(checks).every(Boolean)) {
      setNotice({ text: "Crie uma senha que atenda a todos os requisitos." });
      return;
    }

    submission.current = true;
    setStep(user ? "company" : "access");
    setNotice(null);
    let current = user;
    let navigating = false;
    try {
      if (!current) {
        if (google) {
          const provider = new GoogleAuthProvider();
          provider.setCustomParameters({ prompt: "select_account" });
          current = (await signInWithPopup(auth, provider)).user;
        } else {
          current = (await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), password)).user;
        }
        setUser(current);
      }
      restoredIdentity.current = current.uid;
      setPassword("");
      setShowPassword(false);

      const resolvedName = enteredName || current.displayName || "Responsável";
      setName(resolvedName);
      saveRegistrationDraft(current.uid, { companyName: company, planId: selectedPlanId });
      setStep("company");

      if (user || google) {
        const existing = await existingRegistrationDestination(current);
        if (auth.currentUser?.uid !== current.uid) return;
        if (existing) {
          clearRegistrationDraft(current.uid);
          navigating = true;
          router.replace(existing);
          return;
        }
      }
      if (current.displayName !== resolvedName) void updateProfile(current, { displayName: resolvedName }).catch(() => undefined);

      const { response, payload } = await registrationRequest<{ ok?: boolean; tenantId?: string; error?: string; code?: string }>(
        current, "/api/auth/bootstrap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: resolvedName, companyName: company, acceptedTerms, selectedPlanId }),
        },
      );
      if (auth.currentUser?.uid !== current.uid) return;
      if (response.status === 401) {
        setNotice({ text: "Confirme sua sessão para concluir o cadastro. O nome da empresa foi preservado neste navegador quando disponível.", signIn: "again" });
        return;
      }
      if (!response.ok || payload.ok !== true || !payload.tenantId) {
        throw new Error(payload.error || "Não foi possível confirmar a criação da empresa.");
      }

      const destination = billingDashboardHref("/cliente/painel?welcome=1", payload.tenantId);
      if (current.emailVerified || !current.providerData.some(provider => provider.providerId === "password")) {
        clearRegistrationDraft(current.uid);
        navigating = true;
        router.replace(destination);
        return;
      }

      setStep("verification");
      let sent = false;
      try {
        const verification = await registrationRequest(current, "/api/auth/email/verification", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ next: destination, tenantId: payload.tenantId }),
        });
        sent = verification.response.ok;
      } catch {
        // A próxima tela permite reenviar com a mesma empresa.
      }
      if (auth.currentUser?.uid !== current.uid) return;
      clearRegistrationDraft(current.uid);
      const query = clientAccessQuery(destination, payload.tenantId);
      query.set("sent", sent ? "1" : "0");
      navigating = true;
      router.replace(`/cliente/verificar-email?${query}`);
    } catch (error) {
      if (current && auth.currentUser?.uid !== current.uid) return;
      if (getFirebaseAuthErrorCode(error) === "auth/email-already-in-use") {
        setNotice({ text: "Já existe um acesso com esse e-mail. Entre para conferir ou retomar o cadastro.", signIn: "link" });
      } else if (current) {
        setNotice({ text: error instanceof InboxRequestTimeoutError
          ? "A confirmação da empresa demorou. Ao continuar, a Cyprian confere se ela já foi criada."
          : firebaseAuthErrorMessage(error, "Seu acesso já existe. Confira a conexão e continue o cadastro.") });
      } else {
        setNotice({ text: firebaseAuthErrorMessage(error, "Não foi possível criar seu acesso. Tente novamente.") });
      }
    } finally {
      if (!navigating) {
        submission.current = false;
        setStep(null);
        if (current && auth.currentUser?.uid !== current.uid) {
          setCheck("checking");
          setCheckAttempt(value => value + 1);
        }
      }
    }
  }

  async function signInAgain() {
    if (submission.current) return;
    submission.current = true;
    setStep("switch");
    try {
      await signOut(auth);
      router.replace(REGISTRATION_LOGIN_HREF);
    } catch {
      setNotice({ text: "Não foi possível sair. Tente novamente.", signIn: "again" });
      submission.current = false;
      setStep(null);
    }
  }

  const actionLabel = step === "access" ? "Criando seu acesso…" : step === "company" ? "Preparando sua empresa…"
    : step === "verification" ? "Preparando a confirmação…" : user ? "Concluir cadastro" : "Criar minha conta";

  return (
    <ClientAccessShell
      title={user ? "Concluir cadastro" : "Criar conta"}
      description={user ? "Seu acesso já foi criado. Confira os dados da empresa para continuar."
        : `Comece com ${PLATFORM_TRIAL_DAYS} dias grátis, sem cadastrar cartão.`}
      footer={!user && check === "ready" ? <>Já tem conta? <Link href="/cliente/login" className={styles.link}>Entrar</Link></> : undefined}
    >
      {check === "checking" ? (
        <p role="status" className={styles.progress}><Loader2 size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> Conferindo seu acesso…</p>
      ) : check === "failed" ? (
        <div className={styles.stack}>
          <p role="alert" className={styles.feedback}>Não foi possível conferir seu acesso agora.</p>
          <button type="button" className={styles.primary} onClick={() => { setCheck("checking"); setCheckAttempt(value => value + 1); }}>Tentar novamente</button>
          <Link href={REGISTRATION_LOGIN_HREF} className={styles.secondary}>Entrar para retomar</Link>
        </div>
      ) : (
        <div className={styles.stack}>
          <p className={styles.body}>Plano de interesse <strong>{getDefaultPlatformPlan(selectedPlanId)?.name}</strong>. Você pode trocar antes de assinar.</p>
          {user?.email && <p className={styles.email}>{user.email}</p>}
          <form onSubmit={submit} className={styles.form}>
            <div className={styles.field}>
              <label htmlFor="signup-name">Seu nome</label>
              <input id="signup-name" required disabled={busy} maxLength={140} value={name} onChange={event => setName(event.target.value)} autoComplete="name" className={styles.input} />
            </div>
            <div className={styles.field}>
              <label htmlFor="signup-company">Nome da empresa</label>
              <input id="signup-company" required disabled={busy} maxLength={180} value={companyName} onChange={event => setCompanyName(event.target.value)} autoComplete="organization" className={styles.input} />
            </div>
            {!user && <>
              <div className={styles.field}>
                <label htmlFor="signup-email">E-mail profissional</label>
                <input id="signup-email" required disabled={busy} type="email" maxLength={180} value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" className={styles.input} />
              </div>
              <div className={styles.field}>
                <label htmlFor="signup-password">Senha</label>
                <div className={styles.inputGroup}>
                  <input id="signup-password" required disabled={busy} minLength={8} type={showPassword ? "text" : "password"} value={password}
                    onChange={event => setPassword(event.target.value)} autoComplete="new-password" aria-describedby="signup-password-rules" />
                  <button type="button" disabled={busy} onClick={() => setShowPassword(value => !value)} className={styles.iconButton}
                    aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}>
                    {showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                  </button>
                </div>
                <div id="signup-password-rules" className={styles.checklist}>
                  {([[checks.length, "8 caracteres"], [checks.upper && checks.lower, "Maiúscula e minúscula"],
                    [checks.number, "Um número"], [checks.special, "Um símbolo"]] as const).map(([met, label]) => (
                    <span key={label} data-met={met || undefined}><span aria-hidden="true">{met ? "✓ " : "○ "}</span>{label}</span>
                  ))}
                </div>
              </div>
            </>}
            <label className="flex min-h-11 items-start gap-2 text-sm leading-relaxed">
              <input required disabled={busy} type="checkbox" checked={acceptedTerms} onChange={event => setAcceptedTerms(event.target.checked)} className="mt-1 size-4 shrink-0 accent-[var(--cliente-primary)]" />
              <span>Li e aceito os <Link href="/termos" target="_blank" rel="noopener noreferrer" className="underline">Termos de Uso</Link> e a <Link href="/politica-de-privacidade" target="_blank" rel="noopener noreferrer" className="underline">Política de Privacidade</Link>.</span>
            </label>
            {notice && <p role="alert" className={styles.feedback}>{notice.text}</p>}
            {notice?.signIn === "link" && <Link href={REGISTRATION_LOGIN_HREF} className={styles.secondary}>Entrar com esse e-mail</Link>}
            {notice?.signIn === "again"
              ? <button type="button" disabled={busy} onClick={() => void signInAgain()} className={styles.primary}>{step === "switch" ? "Saindo…" : "Entrar novamente"}</button>
              : <button type="submit" disabled={busy} className={styles.primary}>
                  {busy && <Loader2 size={17} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                  {actionLabel}
                </button>}
          </form>
          {!user && <button type="button" disabled={busy} onClick={() => void submit()} className={styles.secondary}>Continuar com Google</button>}
        </div>
      )}
    </ClientAccessShell>
  );
}
