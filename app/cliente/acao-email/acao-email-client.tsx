"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { applyActionCode, checkActionCode, reload } from "firebase/auth";
import { CheckCircle2, Loader2, MailCheck, ShieldCheck, TriangleAlert } from "lucide-react";
import { auth } from "@/firebaseConfig";
import { firebaseAuthErrorMessage, getFirebaseAuthErrorCode } from "@/lib/firebase-auth-errors";

type State = "working" | "review" | "success" | "error";

function changeEmailError(caught: unknown) {
  const code = getFirebaseAuthErrorCode(caught);
  if (code === "auth/invalid-action-code" || code === "auth/expired-action-code") {
    return "Este link venceu ou já foi usado. Entre com seu endereço atual para pedir outro em Minha conta.";
  }
  return firebaseAuthErrorMessage(caught, "Não foi possível confirmar o endereço. Confira sua conta antes de tentar novamente.");
}

export function AcaoEmailClient({ mode, oobCode, tenantId }: { mode: string; oobCode: string; tenantId: string }) {
  const router = useRouter();
  const [state, setState] = useState<State>("working");
  const [message, setMessage] = useState("Validando sua solicitação…");
  const request = useRef<{ key: string; promise: Promise<void> } | null>(null);
  const [destination, setDestination] = useState("");
  const changingEmail = mode === "verifyAndChangeEmail";
  const emailChange = mode === "verifyAndChangeEmail" || mode === "recoverEmail";
  const accountParams = new URLSearchParams({ secao: "acesso" });
  if (state === "success") accountParams.set("emailChanged", "1");
  if (tenantId) accountParams.set("tenantId", tenantId);
  const emailChangeReturn = `/cliente/login?${new URLSearchParams({ next: `/cliente/painel/conta?${accountParams}`, ...(tenantId ? { tenantId } : {}) })}`;

  useEffect(() => {
    let active = true;
    if (mode === "resetPassword") {
      router.replace(`/cliente/redefinir-senha?oobCode=${encodeURIComponent(oobCode)}`);
      return;
    }
    if (!oobCode || !["verifyEmail", "recoverEmail", "verifyAndChangeEmail", "revertSecondFactorAddition"].includes(mode)) {
      setState("error");
      setMessage("Este link de segurança está incompleto ou não é reconhecido.");
      return;
    }
    if (changingEmail) {
      void checkActionCode(auth, oobCode).then((action) => {
        if (!active) return;
        if (action.operation !== "VERIFY_AND_CHANGE_EMAIL" || !action.data.email) {
          setState("error");
          setMessage("Este link não confirma uma alteração de e-mail.");
          return;
        }
        setDestination(action.data.email);
        setState("review");
      }).catch((caught) => {
        if (!active) return;
        setState("error");
        setMessage(changeEmailError(caught));
      });
      return () => { active = false; };
    }

    const key = JSON.stringify([mode, oobCode]);
    if (request.current?.key !== key) {
      const promise = applyActionCode(auth, oobCode).then(async () => {
        const user = auth.currentUser;
        if (user) {
          await reload(user).catch(() => undefined);
          const token = await user.getIdToken(true).catch(() => "");
          if (token && mode === "verifyEmail") {
            await fetch("/api/auth/verification", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
          }
        }
      });
      request.current = { key, promise };
    }
    request.current.promise
      .then(() => {
        if (!active) return;
        setState("success");
        if (mode === "recoverEmail") setMessage("Seu endereço de e-mail foi recuperado.");
        else if (mode === "verifyEmail") setMessage("Seu e-mail foi confirmado.");
        else setMessage("A alteração de segurança foi concluída.");
      })
      .catch((caught) => {
        if (!active) return;
        setState("error");
        setMessage(firebaseAuthErrorMessage(caught, "Este link e invalido ou expirou. Solicite um novo e-mail."));
      });
    return () => {
      active = false;
    };
  }, [changingEmail, mode, oobCode, router]);

  async function confirmNewEmail() {
    if (state !== "review" || request.current) return;
    setState("working");
    setMessage("Confirmando o novo endereço…");
    const promise = applyActionCode(auth, oobCode);
    request.current = { key: oobCode, promise };
    try {
      await promise;
      setState("success");
      setMessage("Seu e-mail foi atualizado. Use o novo endereço para entrar na Cyprian.");
    } catch (caught) {
      setState("error");
      setMessage(changeEmailError(caught));
    }
  }

  const Icon = state === "working" ? Loader2 : state === "success" ? CheckCircle2 : state === "review" ? MailCheck : TriangleAlert;
  return (
    <main data-altum-surface="auth" className="grid place-items-center px-4 py-10 text-slate-950">
      <section className="w-full max-w-lg overflow-hidden rounded-[30px] border border-slate-200 bg-white shadow-[0_32px_100px_-50px_rgba(15,23,42,.5)]">
        <div className="bg-[linear-gradient(135deg,#0f172a,#172554_58%,#5b21b6)] px-7 py-8 text-white sm:px-9">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-bold"><ShieldCheck className="h-4 w-4" aria-hidden="true" /> Segurança Cyprian</span>
          <MailCheck className="mt-7 h-10 w-10 text-blue-100" />
          <h1 className="mt-5 text-3xl font-black tracking-tight">Confirmação de segurança</h1>
        </div>
        <div className="p-8 text-center">
          <span className={`mx-auto grid h-14 w-14 place-items-center rounded-2xl ${state === "success" ? "bg-emerald-100 text-emerald-700" : state === "error" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"}`}><Icon className={`h-7 w-7 ${state === "working" ? "animate-spin" : ""}`} /></span>
          {state === "review" ? <>
            <p className="mt-5 break-words text-sm leading-6 text-slate-700">Confirme <strong>{destination}</strong> como endereço de acesso à sua conta.</p>
            <button type="button" onClick={() => void confirmNewEmail()} className="mt-6 flex min-h-12 w-full items-center justify-center rounded-xl bg-blue-600 text-sm font-semibold text-white hover:bg-blue-700">Confirmar novo e-mail</button>
          </> : <p role="status" className="mt-5 text-sm font-semibold leading-6 text-slate-700">{message}</p>}
          {state === "success" || state === "error" ? <Link href={emailChange ? emailChangeReturn : state === "success" ? "/cliente/login" : "/cliente/esqueci-senha"} className="mt-6 flex h-12 w-full items-center justify-center rounded-xl bg-blue-600 text-sm font-black text-white hover:bg-blue-700">{state === "success" ? "Entrar na Cyprian" : emailChange ? "Entrar para pedir outro link" : "Solicitar novo link"}</Link> : null}
        </div>
      </section>
    </main>
  );
}
