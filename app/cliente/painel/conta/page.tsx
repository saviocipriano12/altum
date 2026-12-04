"use client";

import Link from "next/link";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { useClienteShell } from "@/app/cliente/painel/components/cliente-shell";
import { auth } from "@/firebaseConfig";
import { ChangePassword } from "./change-password";
import { ChangeEmail } from "./change-email";
import { EditProfile } from "./edit-profile";

const selectClass = "mt-2 min-h-11 w-full rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-base text-[var(--cliente-text)]";

export default function MinhaContaPage() {
  const { tenant } = useClienteTenant();
  const { theme, setTheme, density, setDensity } = useClienteShell();
  const user = auth.currentUser?.uid === tenant?.userId ? auth.currentUser : null;
  const email = user?.email || tenant?.userEmail;
  const usesPassword = user?.providerData.some((provider) => provider.providerId === "password");
  const recoveryHref = email
    ? `/cliente/esqueci-senha?email=${encodeURIComponent(email)}`
    : "/cliente/esqueci-senha";
  const sectionClass = "rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 sm:p-5";

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header>
        <h1 className="text-2xl font-semibold">Minha conta</h1>
        <p className="mt-1 text-sm text-[var(--cliente-text-muted)]">Dados da sua conta e preferências deste dispositivo.</p>
      </header>
      <section className={sectionClass} aria-labelledby="client-profile">
        <h2 id="client-profile" className="text-base font-semibold">Perfil</h2>
        <EditProfile />
      </section>
      <section className={sectionClass} aria-labelledby="client-access">
        <h2 id="client-access" className="text-base font-semibold">Acesso</h2>
        {user ? <ChangeEmail key={user.uid} user={user} initialEmail={email || ""} tenantId={tenant?.tenantId} /> : <dl className="mt-3 text-sm">
          <dt className="text-[var(--cliente-text-soft)]">E-mail da conta</dt>
          <dd className="break-words">{email || "Não disponível"}</dd>
        </dl>}
        {user && usesPassword && <ChangePassword user={user} />}
        <Link href={recoveryHref} className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-[var(--cliente-primary)] underline underline-offset-4">
          Solicitar redefinição de senha por e-mail
        </Link>
      </section>
      <section className={sectionClass} aria-labelledby="client-preferences">
        <h2 id="client-preferences" className="text-base font-semibold">Preferências</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium">
            Aparência
            <select className={selectClass} value={theme} onChange={(event) => setTheme(event.target.value === "dark" ? "dark" : "light")}>
              <option value="light">Clara</option>
              <option value="dark">Escura</option>
            </select>
          </label>
          <label className="text-sm font-medium">
            Espaçamento
            <select className={selectClass} value={density} onChange={(event) => setDensity(event.target.value === "compact" ? "compact" : "comfortable")}>
              <option value="comfortable">Confortável</option>
              <option value="compact">Compacto</option>
            </select>
          </label>
        </div>
      </section>
      <div className={sectionClass}><ClienteHelp /></div>
    </div>
  );
}
