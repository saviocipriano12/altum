"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Building2, Clock3, MessageSquare } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { BUSINESS_PROFILES, type BusinessProfileId } from "@/lib/business-profiles";
import { CompanyField, CompanySave, useCompanyForm } from "./company-form";
import {
  businessHoursForRouting, hasCompanyReportChannel, isCompanyHour, isCompanyTimezone, isReportPhone, isStandardCompanyHours,
  readCompanyHours, type CompanyDetails, type CompanyHours, type DailyReportSettings, type ReportChannel,
} from "./company-settings";
import styles from "./company.module.css";

type SectionProps<T> = {
  endpoint: string;
  initial: T;
  active: boolean;
  onSaved: (patch: Partial<T>) => void;
};

const identityFields = [
  { key: "name", label: "Nome da empresa", limit: 180 },
  { key: "niche", label: "Segmento", limit: 120 },
] as const;
const detailsFields = [
  { key: "responsibleName", label: "Nome do responsável", limit: 140, type: "text" },
  { key: "responsibleEmail", label: "E-mail do responsável", limit: 180, type: "email" },
  { key: "phone", label: "Telefone principal", limit: 40, type: "tel" },
  { key: "website", label: "Site", limit: 180, type: "text" },
  { key: "addressLine", label: "Endereço", limit: 180, type: "text" },
  { key: "city", label: "Cidade", limit: 80, type: "text" },
  { key: "state", label: "Estado", limit: 60, type: "text" },
] as const;

export function CompanyIdentity({ endpoint, initial, active, onSaved }: SectionProps<CompanyDetails>) {
  const { draft, edit, save, state, dirty } = useCompanyForm({
    endpoint, initial, onSaved,
    validate: patch => {
      if (patch.name === "") return "Informe o nome da empresa.";
      if (patch.responsibleEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.responsibleEmail)) {
        return "Informe um e-mail válido para o responsável.";
      }
    },
  });
  const profile = BUSINESS_PROFILES[draft.businessProfileId as BusinessProfileId] ?? BUSINESS_PROFILES.generic;

  return <section hidden={!active} className={styles.panel} aria-labelledby="company-identity">
    <header className={styles.heading}>
      <Building2 size={20} aria-hidden="true" />
      <div><h2 id="company-identity">Cadastro</h2><p>Dados da empresa usados no atendimento e nos relatórios.</p></div>
    </header>
    <form onSubmit={save} noValidate>
      <fieldset className={styles.formBody} disabled={state.kind === "saving"}>
        <div className={styles.pair}>
          {identityFields.map(({ key, label, limit }) => <CompanyField key={key} label={label} limit={limit}
            value={draft[key]} edit={value => edit(key, value)} />)}
        </div>
        <label className={styles.field}>
          <span>Perfil comercial</span>
          <select value={draft.businessProfileId || "generic"} onChange={event => edit("businessProfileId", event.target.value)}>
            {Object.values(BUSINESS_PROFILES).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <small>{profile.description}</small>
        </label>
        <details className={styles.details}>
          <summary>Contato e endereço</summary>
          <div className={styles.pair}>
            {detailsFields.map(({ key, label, limit, type }) => <CompanyField key={key} label={label} limit={limit} type={type}
              value={draft[key]} edit={value => edit(key, value)} />)}
          </div>
        </details>
      </fieldset>
      <CompanySave state={state} dirty={dirty} label="Salvar cadastro" />
    </form>
  </section>;
}

type Range = ReturnType<typeof readCompanyHours>;
const brazilianZones = ["America/Sao_Paulo", "America/Manaus", "America/Belem", "America/Bahia", "America/Recife",
  "America/Fortaleza", "America/Cuiaba", "America/Porto_Velho", "America/Rio_Branco", "America/Noronha"];

export function CompanyOfficeHours({ endpoint, initial, active, onSaved, report }: SectionProps<CompanyHours> & { report: DailyReportSettings }) {
  const [range, setRange] = useState(() => readCompanyHours(initial.businessHours));
  const [structured, setStructured] = useState(false);
  const { draft, edit, save, saved, state, dirty } = useCompanyForm({
    endpoint, initial, onSaved,
    validate: patch => {
      if (patch.timezone !== undefined && !isCompanyTimezone(patch.timezone)) return "Informe um fuso horário válido, como America/Sao_Paulo.";
      if (patch.businessHours !== undefined && structured &&
          (!isCompanyHour(range.opening) || !isCompanyHour(range.closing) || range.closing < range.opening)) {
        return "Informe a abertura e o encerramento no mesmo dia, em ordem.";
      }
    },
  });

  function editRange(patch: Partial<Range>) {
    const next = { ...range, ...patch };
    setRange(next);
    setStructured(true);
    edit("businessHours", businessHoursForRouting(next.opening, next.closing, next.weekdays));
  }

  const validRange = isCompanyHour(range.opening) && isCompanyHour(range.closing) && range.closing >= range.opening;
  const hasCustomSchedule = !structured && !isStandardCompanyHours(draft.businessHours);
  const timezoneChanged = saved.timezone !== draft.timezone.trim() && isCompanyTimezone(draft.timezone.trim());

  return <section hidden={!active} className={styles.panel} aria-labelledby="company-hours">
    <header className={styles.heading}>
      <Clock3 size={20} aria-hidden="true" />
      <div><h2 id="company-hours">Expediente</h2><p>Defina o horário da empresa e o fuso usado nas rotinas.</p></div>
    </header>
    <form onSubmit={save} noValidate>
      <fieldset className={styles.formBody} disabled={state.kind === "saving"}>
        <div className={styles.schedule} aria-label="Resumo semanal da distribuição">
          <div><span>Segunda a sexta</span><strong>{validRange ? `${range.opening} às ${range.closing}` : "Horário a revisar"}</strong></div>
          <div><span>Sábado e domingo</span><strong>{range.weekdays ? "Fechado" : validRange ? `${range.opening} às ${range.closing}` : "Horário a revisar"}</strong></div>
        </div>
        {!hasCustomSchedule ? <><div className={styles.pair}>
          <CompanyField label="Abertura" type="time" value={range.opening} edit={value => editRange({ opening: value })} />
          <CompanyField label="Encerramento" type="time" value={range.closing} edit={value => editRange({ closing: value })} />
        </div>
        <label className={styles.checkbox}><input type="checkbox" checked={!range.weekdays}
          onChange={event => editRange({ weekdays: !event.target.checked })} />
          Usar o mesmo horário no sábado e no domingo
        </label></> : <p className={styles.context}>Este expediente tem um texto personalizado. Edite o texto completo para preservar os detalhes.</p>}
        <label className={styles.field}>
          <span>Fuso horário</span>
          <input value={draft.timezone} maxLength={80} list="company-timezones" onChange={event => edit("timezone", event.target.value)} />
          <datalist id="company-timezones">{brazilianZones.map(zone => <option key={zone} value={zone} />)}</datalist>
          <small>Digite o nome do fuso ou escolha uma opção.</small>
        </label>
        {timezoneChanged && report.enabled ? <p className={styles.context}>
          Após salvar, o resumo de {report.sendHour} passa a seguir {draft.timezone.trim()}. O fuso em uso é {saved.timezone}.
        </p> : null}
        <details className={styles.details} open={hasCustomSchedule || undefined}>
          <summary>Texto completo do expediente</summary>
          <label className={styles.field}>
            <span>Horário e observações</span>
            <textarea maxLength={240} rows={3} value={draft.businessHours} onChange={event => {
              const value = event.target.value;
              setStructured(false);
              setRange(readCompanyHours(value));
              edit("businessHours", value);
            }} />
            <small>A distribuição automática considera a primeira faixa de horário. Feriados, intervalos e outras exceções ficam registrados para consulta.</small>
          </label>
        </details>
      </fieldset>
      <CompanySave state={state} dirty={dirty} label="Salvar expediente" />
    </form>
  </section>;
}

type ChannelStatus = "idle" | "loading" | "ready" | "missing" | "unknown";

export function CompanyDailyReport({ endpoint, initial, active, onSaved, timezone, company, channelsHref }: SectionProps<DailyReportSettings> & {
  timezone: string; company: CompanyDetails; channelsHref?: string;
}) {
  const [channelStatus, setChannelStatus] = useState<ChannelStatus>("idle");
  const [retry, setRetry] = useState(0);
  const { draft, edit, save, state, dirty } = useCompanyForm({
    endpoint, initial, onSaved,
    wrap: patch => ({ dailyReport: patch }),
    validate: patch => {
      if (patch.ownerPhone && !isReportPhone(patch.ownerPhone)) return "Informe um WhatsApp com DDD ou código do país.";
      if (patch.sendHour !== undefined && !isCompanyHour(patch.sendHour)) return "Informe um horário válido para o resumo.";
      if (patch.templateName === "") return "Mantenha o nome do modelo ou informe o nome do novo modelo aprovado.";
    },
  });

  useEffect(() => {
    if (!active || !draft.enabled) return;
    const controller = new AbortController();
    setChannelStatus("loading");
    void (async () => {
      try {
        const response = await authedFetch(endpoint.replace(/\/settings$/, "/channels"),
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
        const json = response.ok ? await response.json() as { items?: ReportChannel[] } : null;
        if (!controller.signal.aborted) {
          setChannelStatus(Array.isArray(json?.items) ? hasCompanyReportChannel(json.items) ? "ready" : "missing" : "unknown");
        }
      } catch {
        if (!controller.signal.aborted) setChannelStatus("unknown");
      }
    })();
    return () => controller.abort();
  }, [active, endpoint, draft.enabled, retry]);

  const previewName = draft.ownerName.trim() || company.responsibleName || "Responsável pela empresa";
  const previewPhone = draft.ownerPhone.trim() || company.phone;

  return <section hidden={!active} className={styles.panel} aria-labelledby="company-daily">
    <header className={styles.heading}>
      <MessageSquare size={20} aria-hidden="true" />
      <div><h2 id="company-daily">Resumo diário</h2><p>Receba o fechamento da operação por WhatsApp.</p></div>
    </header>
    <form onSubmit={save} noValidate>
      <fieldset className={styles.formBody} disabled={state.kind === "saving"}>
        <label className={styles.checkbox}><input type="checkbox" checked={draft.enabled}
          onChange={event => edit("enabled", event.target.checked)} /> Enviar resumo diário</label>
        <div className={styles.reportLayout}>
          <aside className={styles.preview} aria-label="Prévia do resumo diário">
            <h3>{draft.enabled ? "Prévia do envio" : "Envio pausado"}</h3>
            <dl>
              <div><dt>Destinatário</dt><dd>{previewName}{previewPhone ? ` · ${previewPhone}` : ""}</dd></div>
              <div><dt>Horário previsto</dt><dd>{draft.sendHour || "A definir"}</dd></div>
              <div><dt>Fuso da empresa</dt><dd>{timezone}</dd></div>
            </dl>
            <p>O fechamento inclui resultados, alertas e prioridades para o dia seguinte.</p>
            {timezone !== "America/Sao_Paulo" && <p className={styles.reportNote}>
              O horário do envio segue esse fuso. Os números do resumo consideram o dia em UTC.
            </p>}
          </aside>
          <div className={styles.reportFields}>
            <CompanyField label="Nome do destinatário" limit={140} value={draft.ownerName} edit={value => edit("ownerName", value)}
              description={company.responsibleName ? `Se ficar vazio, usa ${company.responsibleName}.` : "Se ficar vazio, usa o responsável cadastrado na empresa."} />
            <CompanyField label="WhatsApp do destinatário" type="tel" limit={40} value={draft.ownerPhone} edit={value => edit("ownerPhone", value)}
              description="Deixe vazio para usar o telefone já cadastrado na empresa, se estiver disponível." />
            <CompanyField label="Horário de envio" type="time" value={draft.sendHour} edit={value => edit("sendHour", value)} />
          </div>
        </div>
        {draft.enabled ? <div className={styles.channel} aria-live="polite">
          {channelStatus === "loading" || channelStatus === "idle" ? <p>Conferindo o WhatsApp da empresa…</p> : null}
          {channelStatus === "ready" ? <p>Há um WhatsApp da empresa marcado como disponível para envio.</p> : null}
          {channelStatus === "missing" ? <><p>O resumo precisa de um WhatsApp da empresa habilitado para envio.</p>
            {channelsHref ? <Link href={channelsHref} onNavigate={event => {
              if (dirty && !window.confirm("Sair do resumo diário sem salvar as alterações?")) event.preventDefault();
            }}>Abrir canais da empresa</Link> : <p>Peça a quem gerencia os canais para conferir a conexão.</p>}</> : null}
          {channelStatus === "unknown" ? <><p>Não foi possível conferir o canal neste momento.</p>
            <button type="button" onClick={() => setRetry(value => value + 1)}>Conferir novamente</button></> : null}
        </div> : null}
        <details className={styles.details}>
          <summary>Modelo da mensagem</summary>
          <CompanyField label="Nome do modelo aprovado" limit={120} value={draft.templateName} edit={value => edit("templateName", value)}
            description={`O WhatsApp Business precisa aprovar o modelo no idioma ${draft.templateLanguage}.`} />
        </details>
      </fieldset>
      <CompanySave state={state} dirty={dirty} label="Salvar resumo diário" />
    </form>
  </section>;
}
