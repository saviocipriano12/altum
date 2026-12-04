"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword, type User } from "firebase/auth";
import { auth } from "@/firebaseConfig";
import { clientPasswordChecks } from "@/lib/client-password-checks";
import { getFirebaseAuthErrorCode } from "@/lib/firebase-auth-errors";

const fieldClass = "mt-1 min-h-11 w-full rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-base";

export function ChangePassword({ user, open, setOpen }: { user: User; open: boolean; setOpen: (value: boolean) => void }) {
  const [saving, setSaving] = useState(false);
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const formOpen = useRef(open);
  const formId = useId();
  const passwordType = visible ? "text" : "password";

  useEffect(() => { formOpen.current = open; }, [open]);

  function closeForm() {
    setOpen(false);
    setVisible(false);
    setError("");
    if (formOpen.current) requestAnimationFrame(() => trigger.current?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const fields = new FormData(event.currentTarget);
    const current = String(fields.get("current") || "");
    const next = String(fields.get("next") || "");
    const confirm = String(fields.get("confirm") || "");
    if (next !== confirm) return setError("As novas senhas precisam ser iguais.");
    if (current === next) return setError("Escolha uma senha diferente da atual.");
    if (!Object.values(clientPasswordChecks(next)).every(Boolean)) return setError("Confira os requisitos da nova senha.");
    if (!user.email || auth.currentUser?.uid !== user.uid) {
      setError("Sua sessão mudou. Entre novamente para alterar a senha.");
      return;
    }
    pending.current = true;
    setSaving(true);
    setError("");
    let confirmed = false;
    try {
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
      confirmed = true;
      if (auth.currentUser?.uid !== user.uid) {
        setError("Sua sessão mudou. Entre novamente para alterar a senha.");
        return;
      }
      await updatePassword(user, next);
      closeForm();
      setResult("Senha atualizada.");
    } catch (caught) {
      const code = getFirebaseAuthErrorCode(caught);
      if (!confirmed && ["auth/invalid-credential", "auth/wrong-password", "auth/invalid-login-credentials"].includes(code)) {
        setError("A senha atual está incorreta.");
      } else if (code === "auth/network-request-failed") {
        setError(confirmed
          ? "A alteração pode ter sido concluída. Use a redefinição por e-mail para recuperar o acesso com segurança."
          : "Sem conexão para conferir a senha atual. Tente novamente.");
      } else if (code === "auth/too-many-requests") {
        setError("Muitas tentativas. Aguarde alguns minutos e tente novamente.");
      } else if (code === "auth/weak-password" || code === "auth/password-does-not-meet-requirements") {
        setError("A nova senha não atende aos requisitos da sua conta.");
      } else {
        setError("Não foi possível alterar a senha. Tente novamente ou solicite a redefinição por e-mail.");
      }
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <div>
      <button ref={trigger} type="button" aria-expanded={open} aria-controls={open ? formId : undefined}
        className="inline-flex min-h-11 items-center rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium disabled:opacity-60"
        disabled={saving} onClick={() => { if (open) closeForm(); else { setResult(""); setOpen(true); } }}>
        Alterar senha
      </button>
      {result && <div role="status" className="mt-2 text-sm">
        <p>{result}</p>
        <p className="text-[var(--cliente-text-muted)]">Use a nova senha se precisar entrar novamente.</p>
      </div>}
      {open && <form id={formId} onSubmit={submit} className="mt-4 max-w-md space-y-4">
        <label className="block text-sm font-medium">
          Senha atual
          <input className={fieldClass} type={passwordType} name="current" autoComplete="current-password" required disabled={saving} />
        </label>
        <div>
          <label htmlFor={`${formId}-next`} className="block text-sm font-medium">Nova senha</label>
          <input id={`${formId}-next`} className={fieldClass} type={passwordType} name="next" autoComplete="new-password" aria-describedby={`${formId}-rules`} minLength={8} required disabled={saving} />
          <span id={`${formId}-rules`} className="mt-1 block text-xs font-normal text-[var(--cliente-text-muted)]">
            Use pelo menos 8 caracteres, com maiúscula, minúscula, número e símbolo.
          </span>
        </div>
        <label className="block text-sm font-medium">
          Confirme a nova senha
          <input className={fieldClass} type={passwordType} name="confirm" autoComplete="new-password" minLength={8} required disabled={saving} />
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={visible} onChange={(event) => setVisible(event.target.checked)} /> Mostrar senhas
        </label>
        {error && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving} className="min-h-11 rounded-lg bg-[var(--cliente-primary)] px-3 text-sm font-semibold text-white disabled:opacity-60">
            {saving ? "Salvando…" : "Salvar nova senha"}
          </button>
          <button type="button" disabled={saving} onClick={closeForm} className="min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 text-sm">
            Cancelar
          </button>
        </div>
      </form>}
    </div>
  );
}
