"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { applyActionCode, checkActionCode, reload, signOut } from "firebase/auth";
import { Loader2 } from "lucide-react";
import { ClientAccessShell } from "@/app/cliente/components/client-access-shell";
import styles from "@/app/cliente/components/client-access.module.css";
import { auth } from "@/firebaseConfig";
import { clientAccessQuery, clientLoginHref, clientVerificationHref } from "@/lib/client-access";
import { firebaseAuthErrorMessage, getFirebaseAuthErrorCode } from "@/lib/firebase-auth-errors";

type Result =
  | { kind: "working" }
  | { kind: "review"; email: string }
  | { kind: "success"; wrongAccount?: boolean; email?: string }
  | { kind: "invalid"; message: string; expired?: boolean };

function invalidLink(caught: unknown, emailChange: boolean): Result {
  const code = getFirebaseAuthErrorCode(caught);
  if (code === "auth/expired-action-code") {
    return { kind: "invalid", expired: true, message: emailChange
      ? "Este link venceu. Entre com seu endereço atual para solicitar outro."
      : "Este link venceu. Solicite um novo e-mail para continuar." };
  }
  if (code === "auth/invalid-action-code") {
    return { kind: "invalid", message: emailChange
      ? "Este link é inválido ou já foi usado. Entre com o endereço ativo para conferir em Minha conta."
      : "Este link é inválido ou já foi usado." };
  }
  return { kind: "invalid", message: firebaseAuthErrorMessage(caught, "Não foi possível conferir este link. Se já concluiu a ação, entre para continuar.") };
}

async function processAction(mode: string, oobCode: string): Promise<Result> {
  try {
    const action = await checkActionCode(auth, oobCode);
    if (mode === "verifyAndChangeEmail" && action.operation === "VERIFY_AND_CHANGE_EMAIL" && action.data.email) {
      return { kind: "review", email: action.data.email };
    }
    const expected = mode === "verifyEmail" ? "VERIFY_EMAIL" : mode === "recoverEmail" ? "RECOVER_EMAIL"
      : mode === "revertSecondFactorAddition" ? "REVERT_SECOND_FACTOR_ADDITION" : null;
    if (!expected || action.operation !== expected) return { kind: "invalid", message: "Este link não corresponde à ação solicitada." };
    await applyActionCode(auth, oobCode);
    await auth.authStateReady();
    const current = auth.currentUser;
    const wrongAccount = Boolean(mode === "verifyEmail" && current && action.data.email &&
      current.email?.toLowerCase() !== action.data.email.toLowerCase());
    if (current && !wrongAccount) {
      await reload(current).catch(() => undefined);
      if (mode === "verifyEmail" && current.emailVerified && auth.currentUser?.uid === current.uid) {
        const token = await current.getIdToken(true).catch(() => "");
        if (token) void fetch("/api/auth/verification", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
      }
    }
    return { kind: "success", wrongAccount };
  } catch (caught) {
    return invalidLink(caught, mode === "verifyAndChangeEmail" || mode === "recoverEmail");
  }
}

export function AcaoEmailClient({ mode, oobCode, tenantId, next }: { mode: string; oobCode: string; tenantId: string; next: string | null }) {
  const router = useRouter();
  const [result, setResult] = useState<Result>({ kind: "working" });
  const [leaving, setLeaving] = useState(false);
  const [exitError, setExitError] = useState("");
  const request = useRef<Promise<Result> | null>(null);
  const applyingChange = useRef(false);
  const changingEmail = mode === "verifyAndChangeEmail";
  const emailChange = changingEmail || mode === "recoverEmail";
  const verifying = mode === "verifyEmail";
  const success = result.kind === "success";
  const accountParams = new URLSearchParams({ secao: "acesso" });
  if (success && emailChange) accountParams.set("emailChanged", "1");
  if (changingEmail && result.kind === "invalid" && result.expired) accountParams.set("emailLink", "expired");
  const loginHref = clientLoginHref(emailChange ? `/cliente/painel/conta?${accountParams}` : next, tenantId);

  useEffect(() => {
    if (mode === "resetPassword" && oobCode) {
      const query = clientAccessQuery(next, tenantId);
      query.set("oobCode", oobCode);
      router.replace(`/cliente/redefinir-senha?${query}`);
      return;
    }
    if (!oobCode || !["verifyEmail", "recoverEmail", "verifyAndChangeEmail", "revertSecondFactorAddition"].includes(mode)) {
      setResult({ kind: "invalid", message: "Este link está incompleto ou não é reconhecido." });
      return;
    }
    let active = true;
    request.current ??= processAction(mode, oobCode);
    void request.current.then(value => { if (active) setResult(value); });
    return () => { active = false; };
  }, [mode, next, oobCode, router, tenantId]);

  async function confirmNewEmail() {
    if (result.kind !== "review" || applyingChange.current) return;
    const destination = result.email;
    applyingChange.current = true;
    setResult({ kind: "working" });
    try {
      await applyActionCode(auth, oobCode);
      setResult({ kind: "success", email: destination });
    } catch (caught) {
      setResult(invalidLink(caught, true));
    }
  }

  async function enterWithDifferentAccount() {
    setLeaving(true);
    try {
      await signOut(auth);
      router.replace(loginHref);
    } catch {
      setLeaving(false);
      setExitError("Não foi possível sair da conta aberta. Tente novamente.");
    }
  }

  const title = result.kind === "working" ? (applyingChange.current ? "Confirmando novo e-mail" : "Conferindo seu link")
    : result.kind === "review" ? "Confirme o novo e-mail"
    : result.kind === "invalid" ? "Não foi possível usar este link"
    : changingEmail ? "E-mail atualizado" : verifying ? "E-mail confirmado"
    : emailChange ? "E-mail recuperado" : "Alteração concluída";

  return (
    <ClientAccessShell title={title}>
      {result.kind === "working" && <p role="status" className={styles.progress}><Loader2 size={18} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> Aguarde um momento…</p>}
      {result.kind === "review" && <div className={styles.stack}>
        <p className={styles.body}>Este será o endereço usado para entrar na sua conta.</p>
        <p className={styles.email}>{result.email}</p>
        <button type="button" className={styles.primary} onClick={() => void confirmNewEmail()}>Confirmar novo e-mail</button>
      </div>}
      {result.kind === "success" && <div className={styles.stack}>
        <p className={styles.body}>{changingEmail ? "Entre com o novo endereço para acessar a Cyprian."
          : result.wrongAccount ? "Há outra conta aberta neste navegador. Troque de conta para continuar com o e-mail confirmado."
          : verifying ? "Continue para acessar sua empresa." : "Entre na Cyprian para continuar."}</p>
        {result.email && <p className={styles.email}>{result.email}</p>}
        {exitError && <p role="alert" className={styles.feedback}>{exitError}</p>}
        {result.wrongAccount || emailChange ? <button type="button" className={styles.primary} onClick={() => void enterWithDifferentAccount()} disabled={leaving}>
          {result.wrongAccount ? "Trocar de conta" : "Entrar na Cyprian"}
        </button> : <Link href={loginHref} className={styles.primary}>{verifying ? "Continuar na Cyprian" : "Entrar na Cyprian"}</Link>}
      </div>}
      {result.kind === "invalid" && <div className={styles.stack}>
        <p role="status" className={styles.feedback}>{result.message}</p>
        <Link href={loginHref} className={styles.primary}>{emailChange && result.expired ? "Entrar para pedir outro link"
          : emailChange ? "Entrar em Minha conta" : "Entrar na Cyprian"}</Link>
        {verifying && <Link href={clientVerificationHref(next, tenantId)} className={styles.link}>Conferir confirmação de e-mail</Link>}
        {mode === "resetPassword" && <Link href="/cliente/esqueci-senha" className={styles.link}>Pedir outro link de senha</Link>}
      </div>}
    </ClientAccessShell>
  );
}
