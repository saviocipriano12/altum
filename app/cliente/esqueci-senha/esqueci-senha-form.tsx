"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, KeyRound, Loader2, Mail, ShieldCheck } from "lucide-react";

export function EsqueciSenhaForm({ initialEmail }: { initialEmail: string }) {
  const [email, setEmail] = useState(initialEmail);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const response = await fetch("/api/auth/email/password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Nao foi possivel enviar o link agora.");
      setSent(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Nao foi possivel enviar o link agora.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main data-altum-surface="auth" className="flex min-h-screen flex-col items-center justify-center px-4 py-10 sm:px-6">
      <Link href="/" className="mb-6 inline-flex min-h-11 items-center gap-2 text-sm font-bold tracking-wider text-slate-950">
        <ShieldCheck className="h-5 w-5 text-blue-600" /> CYPRIAN
      </Link>
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
        <div className="mb-6">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
            <KeyRound className="h-3.5 w-3.5" /> Recuperação segura
          </div>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-950">Redefina sua senha</h1>
          <p className="mt-1.5 text-sm leading-6 text-slate-600">Enviaremos um link de uso único para confirmar sua identidade e criar uma nova senha.</p>
        </div>

        {sent ? (
          <div>
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-emerald-100 text-emerald-700"><CheckCircle2 className="h-6 w-6" /></span>
            <h2 className="mt-5 text-xl font-bold text-slate-950">Confira seu e-mail</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">Se existir uma conta para <strong>{email.trim().toLowerCase()}</strong>, enviaremos as instruções. Confira também Spam, Lixo eletrônico e Promoções.</p>
            <button type="button" onClick={() => setSent(false)} className="mt-5 text-sm font-semibold text-blue-700 hover:text-blue-900">Usar outro e-mail</button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label htmlFor="reset-email" className="text-sm font-semibold text-slate-700">E-mail da sua conta</label>
              <div className="mt-2 flex min-h-12 items-center gap-3 rounded-xl border border-slate-300 bg-white px-3 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-100">
                <Mail className="h-4 w-4 shrink-0 text-slate-400" />
                <input id="reset-email" required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className="min-w-0 w-full bg-transparent py-3 text-base text-slate-950 outline-none" placeholder="voce@empresa.com" />
              </div>
            </div>
            {error ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-6 text-red-700">{error}</p> : null}
            <button disabled={loading} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />} Enviar link de redefinição
            </button>
          </form>
        )}
        <div className="mt-6 pt-5 border-t border-slate-100">
          <Link href="/cliente/login" className="flex min-h-11 items-center justify-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900"><ArrowLeft className="h-4 w-4" /> Voltar para o login</Link>
        </div>
      </section>
    </main>
  );
}
