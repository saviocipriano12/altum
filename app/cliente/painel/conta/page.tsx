"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Building2, ChevronRight, CreditCard, LockKeyhole, Settings2, UserRound } from "lucide-react";
import { useState } from "react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { auth } from "@/firebaseConfig";
import { workspaceChooserHref } from "@/lib/client-workspaces";
import { ChangePassword } from "./change-password";
import { ChangeEmail } from "./change-email";
import { EditProfile } from "./edit-profile";
import { AccountPreferences } from "./account-preferences";
import styles from "./account.module.css";

const sections = [
  { key: "perfil", title: "Perfil", Icon: UserRound },
  { key: "acesso", title: "Acesso", Icon: LockKeyhole },
  { key: "preferencias", title: "Preferências", Icon: Settings2 },
] as const;

function AccessSettings() {
  const { tenant } = useClienteTenant();
  const user = auth.currentUser?.uid === tenant?.userId ? auth.currentUser : null;
  const email = user?.email || tenant?.userEmail || "";
  const usesPassword = user?.providerData.some(provider => provider.providerId === "password");
  const usesGoogle = user?.providerData.some(provider => provider.providerId === "google.com");
  const [activeForm, setActiveForm] = useState<"email" | "password" | null>(null);
  const recoveryHref = email ? `/cliente/esqueci-senha?email=${encodeURIComponent(email)}` : "/cliente/esqueci-senha";

  return (
    <div className={styles.groups}>
      <section className={styles.group} aria-labelledby="client-email">
        <h3 id="client-email">E-mail</h3>
        {user ? <ChangeEmail key={user.uid} user={user} initialEmail={email} tenantId={tenant?.tenantId}
          open={activeForm === "email"} setOpen={value => setActiveForm(current => value ? "email" : current === "email" ? null : current)} /> :
          <dl className={styles.fields}><div><dt>E-mail da conta</dt><dd>{email || "Indisponível neste momento"}</dd></div></dl>}
      </section>
      <section className={styles.group} aria-labelledby="client-password">
        <h3 id="client-password">Senha</h3>
        {user && usesPassword ? <>
          <ChangePassword key={user.uid} user={user} open={activeForm === "password"}
            setOpen={value => setActiveForm(current => value ? "password" : current === "password" ? null : current)} />
          <Link href={recoveryHref} className={styles.textLink}>Redefinir senha por e-mail</Link>
        </> : user ? <p>{usesGoogle ? "Você entra com o Google. Para mudar sua senha, acesse a segurança da sua Conta do Google."
          : "A senha é gerenciada pelo provedor que você usa para entrar."}</p> : <p>As opções de acesso estarão disponíveis quando a sessão for confirmada.</p>}
      </section>
    </div>
  );
}

export default function MinhaContaPage() {
  const { tenant } = useClienteTenant();
  const search = useSearchParams();
  const section = sections.find(entry => entry.key === search.get("secao")) ??
    (search.get("emailChanged") === "1" ? sections[1] : sections[0]);
  const titleId = section.key === "perfil" ? "client-profile" : `client-${section.key}`;
  const tenantId = tenant?.tenantId;
  const canManageBilling = tenant?.tenantRole === "client_owner" || tenant?.tenantRole === "client_admin";
  function sectionHref(key: string) {
    const query = new URLSearchParams({ secao: key });
    if (tenantId) query.set("tenantId", tenantId);
    if (search.get("from") === "settings") {
      query.set("from", "settings");
      for (const label of ["settingsGroup", "settingsSearch"]) {
        const value = search.get(label);
        if (value) query.set(label, value);
      }
    }
    return `/cliente/painel/conta?${query}`;
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Minha conta</h1>
      </header>
      <div className={styles.layout}>
        <nav className={styles.navigation} aria-label="Configurações da sua conta">
          <ul>
            {sections.map(({ key, title, Icon }) => <li key={key}>
              <Link href={sectionHref(key)} aria-current={section.key === key ? "page" : undefined}>
                <Icon size={17} aria-hidden="true" /><span>{title}</span>
              </Link>
            </li>)}
          </ul>
        </nav>
        <div className={styles.content}>
          <section className={styles.panel} aria-labelledby={titleId}>
            <h2 id={titleId}>{section.title}</h2>
            {section.key === "perfil" ? <EditProfile /> : section.key === "acesso" ? <AccessSettings /> : <AccountPreferences />}
          </section>
          <div className={styles.shortcuts} aria-label="Mais opções da conta">
            <Link className={styles.shortcut} href={workspaceChooserHref(tenantId, sectionHref(section.key))}>
              <Building2 size={18} aria-hidden="true" /><span>Trocar empresa</span>
            </Link>
            {canManageBilling ? <Link className={styles.shortcut} href={tenantId
              ? `/cliente/painel/configuracoes/faturamento?tenantId=${encodeURIComponent(tenantId)}`
              : "/cliente/painel/configuracoes/faturamento"}>
              <CreditCard size={18} aria-hidden="true" /><span>Plano e faturamento</span><ChevronRight size={16} aria-hidden="true" />
            </Link> : null}
            <ClienteHelp label="Falar com suporte" />
          </div>
        </div>
      </div>
    </div>
  );
}
