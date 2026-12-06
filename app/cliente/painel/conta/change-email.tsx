"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import {
  EmailAuthProvider, GoogleAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, reload,
  verifyBeforeUpdateEmail, type User,
} from "firebase/auth";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import { getFirebaseAuthErrorCode } from "@/lib/firebase-auth-errors";

type PendingEmail = { destination: string; previous: string };
const inputClass = "mt-1 min-h-11 w-full rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-base";
const buttonClass = "min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium disabled:opacity-60";

function readPending(key: string): PendingEmail | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    const item = raw ? JSON.parse(raw) : null;
    return typeof item?.destination === "string" && typeof item?.previous === "string" ? item : null;
  } catch { return null; }
}

function cachePending(key: string, pending: PendingEmail | null) {
  try {
    if (pending) window.sessionStorage.setItem(key, JSON.stringify(pending));
    else window.sessionStorage.removeItem(key);
  } catch { /* Pending status remains available in the current page. */ }
}

function emailError(caught: unknown) {
  switch (getFirebaseAuthErrorCode(caught)) {
    case "auth/invalid-credential":
    case "auth/wrong-password": return "A senha atual está incorreta. Confira e tente de novo.";
    case "auth/email-already-in-use": return "Este endereço já está em uso. Escolha outro e-mail.";
    case "auth/user-mismatch": return "Confirme a mesma conta do Google que está conectada à Cyprian.";
    case "auth/popup-closed-by-user": return "A confirmação pelo Google foi fechada. Você pode tentar novamente.";
    case "auth/popup-blocked": return "Permita a janela de confirmação do Google neste navegador.";
    case "auth/network-request-failed": return "Não foi possível confirmar o envio. Verifique a conexão e a caixa de entrada antes de reenviar.";
    case "auth/too-many-requests": return "Muitas tentativas. Aguarde alguns minutos antes de pedir outro link.";
    case "auth/user-token-expired":
    case "auth/invalid-user-token": return "Sua sessão precisa ser renovada. Entre novamente para conferir o endereço.";
    default: return "Não foi possível concluir a solicitação. Confira os dados e tente de novo.";
  }
}

export function ChangeEmail({ user, initialEmail, tenantId, open, setOpen }: {
  user: User; initialEmail: string; tenantId?: string; open: boolean; setOpen: (value: boolean) => void;
}) {
  const searchParams = useSearchParams();
  const cameFromConfirmation = searchParams.get("emailChanged") === "1";
  const expiredLink = searchParams.get("emailLink") === "expired";
  const [email, setEmail] = useState(user.email || initialEmail);
  const [candidate, setCandidate] = useState("");
  const [pending, setPending] = useState<PendingEmail | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const returnHandled = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const formOpen = useRef(open);
  const formId = useId();
  const usesPassword = user.providerData.some((provider) => provider.providerId === "password");
  const usesGoogle = user.providerData.some((provider) => provider.providerId === "google.com");
  const cacheKey = `cyprian-email-pending:${user.uid}`;

  useEffect(() => { setPending(readPending(cacheKey)); }, [cacheKey]);
  useEffect(() => { formOpen.current = open; }, [open]);

  function closeForm() {
    setOpen(false);
    if (formOpen.current) requestAnimationFrame(() => trigger.current?.focus());
  }

  const confirmCurrentAddress = useCallback(async ({ reconcile, showUnchanged }: { reconcile: boolean; showUnchanged: boolean }) => {
    await reload(user);
    if (auth.currentUser?.uid !== user.uid || !user.email) throw new Error("Sessão indisponível");
    const current = user.email;
    setEmail(current);
    const currentPending = readPending(cacheKey);
    const changed = Boolean(currentPending && current !== currentPending.previous);
    if (changed || reconcile) {
      await user.getIdToken(true);
      const response = await authedFetch("/api/client-portal/profile/email", { method: "POST", signal: AbortSignal.timeout(25_000) });
      if (!response.ok) {
        setError("O endereço atual já pode ser usado para entrar. A atualização no cadastro da equipe está pendente. Use Conferir e-mail para tentar novamente.");
        return;
      }
      if (changed || !currentPending || current === currentPending.destination) {
        cachePending(cacheKey, null);
        setPending(null);
        setError("");
      }
      setStatus(changed || !currentPending ? "E-mail da conta conferido e confirmado." : "O endereço ainda aguarda confirmação.");
    } else if (showUnchanged) {
      setStatus("O endereço ainda aguarda confirmação. Confira a caixa de entrada ou solicite outro link.");
    }
  }, [cacheKey, user]);

  useEffect(() => {
    if (!cameFromConfirmation || returnHandled.current) return;
    returnHandled.current = true;
    void confirmCurrentAddress({ reconcile: true, showUnchanged: false }).catch((error) => setError(emailError(error)));
    // Intentionally process the return from the confirmation once per mount.
  }, [cameFromConfirmation, confirmCurrentAddress]);

  useEffect(() => {
    if (!pending) return;
    async function refreshOnReturn() {
      if (document.visibilityState !== "visible" || inFlight.current || formOpen.current) return;
      inFlight.current = true;
      setBusy(true);
      try {
        await confirmCurrentAddress({ reconcile: false, showUnchanged: false });
      } catch (caught) {
        setError(emailError(caught));
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    }
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => document.removeEventListener("visibilitychange", refreshOnReturn);
  }, [confirmCurrentAddress, pending]);

  async function checkStatus() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await confirmCurrentAddress({ reconcile: Boolean(error) || cameFromConfirmation, showUnchanged: true });
    } catch (caught) { setError(emailError(caught)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  async function sendRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !user.email) return;
    const destination = candidate.trim().toLowerCase();
    if (destination === user.email.toLowerCase()) { setError("Informe um endereço diferente do atual."); return; }
    inFlight.current = true;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      if (usesPassword) {
        const password = String(new FormData(event.currentTarget).get("currentPassword") || "");
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
      } else if (usesGoogle) {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        await reauthenticateWithPopup(user, provider);
      }
      if (auth.currentUser?.uid !== user.uid) throw new Error("Sessão indisponível");
      const previous = user.email;
      const returnUrl = new URL("/cliente/painel/conta?emailChanged=1", window.location.origin);
      if (tenantId) returnUrl.searchParams.set("tenantId", tenantId);
      await verifyBeforeUpdateEmail(user, destination, { url: returnUrl.href, handleCodeInApp: false });
      const sent = { destination, previous };
      setPending(sent);
      cachePending(cacheKey, sent);
      if (expiredLink) {
        const address = new URL(window.location.href);
        address.searchParams.delete("emailLink");
        window.history.replaceState(null, "", address);
      }
      closeForm();
      setStatus("Link enviado. Abra a mensagem no novo endereço para confirmar a troca.");
    } catch (caught) {
      setError(emailError(caught));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <div>
    <dl className="text-sm">
      <dt className="text-[var(--cliente-text-soft)]">Endereço usado para entrar</dt>
      <dd className="break-words font-medium">{email || "Não disponível"}</dd>
    </dl>
    {expiredLink && <p role="status" className="mt-3 text-sm">O link que você abriu venceu. Solicite outro para confirmar a troca.</p>}
    {pending && <div className="mt-3 rounded-lg bg-[var(--cliente-panel-soft)] p-3 text-sm">
      <p className="break-words font-medium">Aguardando confirmação de {pending.destination}</p>
      <p className="mt-1 text-[var(--cliente-text-muted)]">Entre com o endereço atual até confirmar o novo. Se você desistir, deixe o link expirar.</p>
      <button type="button" disabled={busy} onClick={() => void checkStatus()} className={`${buttonClass} mt-2`}>Conferir e-mail</button>
    </div>}
    {(usesPassword || usesGoogle) && email && (
      <button ref={trigger} type="button" aria-expanded={open} aria-controls={open ? formId : undefined}
        className={`${buttonClass} mt-3`} onClick={() => {
          if (open) { closeForm(); setError(""); return; }
          setError(""); setStatus(""); setCandidate(pending?.destination || ""); setOpen(true);
        }} disabled={busy}>
        {pending || expiredLink ? "Solicitar outro link" : "Alterar e-mail"}
      </button>
    )}
    {open && <form id={formId} className="mt-4 grid max-w-md gap-3" onSubmit={sendRequest}>
      <label className="text-sm font-medium">Novo e-mail<input value={candidate} onChange={(event) => setCandidate(event.target.value)} type="email" autoComplete="email" inputMode="email"
        autoCapitalize="none" spellCheck={false} maxLength={254} required disabled={busy} className={inputClass} /></label>
      {usesPassword && <label className="text-sm font-medium">Confirme sua senha atual<input name="currentPassword" type="password" autoComplete="current-password" required disabled={busy} className={inputClass} /></label>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className={`${buttonClass} bg-[var(--cliente-primary)] text-[var(--cliente-on-primary)]`}>
          {busy ? "Enviando…" : usesPassword ? "Enviar link de confirmação" : "Confirmar pelo Google e enviar link"}
        </button>
        <button type="button" disabled={busy} onClick={() => { closeForm(); setError(""); }} className={buttonClass}>Cancelar</button>
      </div>
    </form>}
    {status && <p role="status" className="mt-2 text-sm">{status}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-[var(--cliente-danger)]">{error}</p>}
    {error && cameFromConfirmation && !pending && <button type="button" disabled={busy} onClick={() => void checkStatus()} className={`${buttonClass} mt-2`}>Conferir e-mail</button>}
  </div>;
}
