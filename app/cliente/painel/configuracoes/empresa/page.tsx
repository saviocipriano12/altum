"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CompanyDailyReport, CompanyIdentity, CompanyOfficeHours } from "./company-sections";
import type { CompanyDetails, CompanyHours, CompanySettings, DailyReportSettings } from "./company-settings";
import styles from "./company.module.css";

const path = "/cliente/painel/configuracoes/empresa";
const sections = [
  { key: "cadastro", label: "Cadastro" },
  { key: "expediente", label: "Expediente" },
  { key: "resumo", label: "Resumo diário" },
] as const;

export default function ClienteEmpresaPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <CompanySettingsWorkspace key={tenant.tenantId} tenantId={tenant.tenantId}
    canManageChannels={hasCapability("manage_channels")} />;
}

function CompanySettingsWorkspace({ tenantId, canManageChannels }: { tenantId: string; canManageChannels: boolean }) {
  const search = useSearchParams();
  const active = sections.find(section => section.key === search.get("secao"))?.key ?? "cadastro";
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/settings`;

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(false);
    void (async () => {
      try {
        const response = await authedFetch(endpoint, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
        const json = response.ok ? await response.json() as { settings?: CompanySettings } : null;
        if (!controller.signal.aborted) {
          if (json?.settings) setSettings(json.settings);
          else setLoadError(true);
        }
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      }
    })();
    return () => controller.abort();
  }, [endpoint, retry]);

  function sectionHref(section: string) {
    const query = new URLSearchParams(search.toString());
    query.set("tenantId", tenantId);
    query.set("secao", section);
    return `${path}?${query}`;
  }

  function updateDetails(patch: Partial<CompanyDetails | CompanyHours>) {
    setSettings(current => current ? { ...current, ...patch } : current);
  }

  function updateReport(patch: Partial<DailyReportSettings>) {
    setSettings(current => current ? { ...current, dailyReport: { ...current.dailyReport, ...patch } } : current);
  }

  const channelQuery = new URLSearchParams({ tenantId, from: "company-report" });
  if (search.get("from") === "settings") {
    channelQuery.set("settingsGroup", search.get("settingsGroup") || "empresa-assinatura");
    const query = search.get("settingsSearch");
    if (query) channelQuery.set("settingsSearch", query);
  }

  return <div className={styles.page}>
    <header className={styles.header}><h1>Dados da empresa</h1></header>
    {!settings ? (
      <div className={styles.placeholder}>
        {loadError ? <>
          <p role="alert">Não foi possível abrir os dados da empresa.</p>
          <button type="button" className={styles.secondary} onClick={() => setRetry(value => value + 1)}>Tentar novamente</button>
        </> : <p role="status">Carregando dados da empresa…</p>}
      </div>
    ) : (
      <div className={styles.layout}>
        <nav className={styles.navigation} aria-label="Ajustes da empresa">
          {sections.map(section => <Link key={section.key} href={sectionHref(section.key)} scroll={false}
            aria-current={active === section.key ? "page" : undefined}>{section.label}</Link>)}
        </nav>
        <div className={styles.content}>
          <CompanyIdentity endpoint={endpoint} initial={identityFrom(settings)} active={active === "cadastro"} onSaved={updateDetails} />
          <CompanyOfficeHours endpoint={endpoint} initial={{ timezone: settings.timezone, businessHours: settings.businessHours }}
            active={active === "expediente"} onSaved={updateDetails} report={settings.dailyReport} />
          <CompanyDailyReport endpoint={endpoint} initial={settings.dailyReport} active={active === "resumo"} onSaved={updateReport}
            timezone={settings.timezone} company={settings} channelsHref={canManageChannels
              ? `/cliente/painel/configuracoes/canais?${channelQuery}` : undefined} />
        </div>
      </div>
    )}
  </div>;
}

function identityFrom(settings: CompanySettings): CompanyDetails {
  const { name, niche, businessProfileId, responsibleName, responsibleEmail, phone, website, addressLine, city, state } = settings;
  return { name, niche, businessProfileId, responsibleName, responsibleEmail, phone, website, addressLine, city, state };
}
