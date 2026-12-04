"use client";

import { ClientActionButton, PanelCard } from "@/app/cliente/painel/components/ui";
import { googleAdDestination } from "@/lib/client-google-review";
import type { GoogleAdsKeyword, GoogleAdsOperatorReport } from "@/lib/server/growth/google-ads-operator";

export const googleReportLevels = {
  campaigns: "Campanhas",
  keywords: "Palavras-chave",
  terms: "Termos pesquisados",
  ads: "Anúncios",
} as const;

export type GoogleReportLevel = keyof typeof googleReportLevels;

const columns: Record<GoogleReportLevel, string[]> = {
  campaigns: ["Estado", "Orçamento por dia", "Investimento", "Cliques", "Conversões", "Retorno"],
  keywords: ["Correspondência", "Qualidade", "Investimento", "Conversões"],
  terms: ["Cliques", "Investimento", "Conversões"],
  ads: ["Qualidade", "Impressões", "Cliques", "Investimento", "Conversões"],
};
const googleStatus: Record<string, string> = {
  ENABLED: "Ativa", PAUSED: "Pausada", REMOVED: "Removida",
  GOOD: "Boa", EXCELLENT: "Excelente", AVERAGE: "Média", POOR: "Baixa",
};
const matchType: Record<string, string> = { EXACT: "Exata", PHRASE: "De frase", BROAD: "Ampla" };

type DisplayRow = {
  id: string;
  title: string;
  context: string;
  metrics: string[];
  description?: string;
  destination?: string;
  keyword?: GoogleAdsKeyword;
};

function createRows(report: GoogleAdsOperatorReport, level: GoogleReportLevel, campaign: string) {
  const matches = (id: string) => !campaign || campaign === id;
  const number = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  const money = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: report.currency });
  switch (level) {
    case "campaigns":
      return report.campaigns.filter(item => matches(item.id)).map((item): DisplayRow => ({
        id: item.id,
        title: item.name,
        context: item.channelType === "SEARCH" ? "Rede de pesquisa" : item.channelType === "PERFORMANCE_MAX" ? "Performance Max" : "",
        metrics: [googleStatus[item.status] || "A conferir", money(item.dailyBudget), money(item.spend), number(item.clicks),
          number(item.conversions), item.conversions > 0 && item.spend > 0 ? `${number(item.roas)}x` : "—"],
      }));
    case "keywords":
      return report.keywords.filter(item => matches(item.campaignId)).map((item): DisplayRow => ({
        id: `${item.campaignId}/${item.adGroupId}/${item.criterionId}`,
        title: item.text,
        context: [item.campaignName, item.adGroupName].filter(Boolean).join(" · "),
        metrics: [matchType[item.matchType] || "A conferir", item.qualityScore ? `${item.qualityScore}/10` : "—", money(item.spend), number(item.conversions)],
        keyword: item,
      }));
    case "terms":
      return report.searchTerms.filter(item => matches(item.campaignId)).map((item, index): DisplayRow => ({
        id: `${item.campaignId}/${item.adGroupId}/${item.term}/${index}`,
        title: item.term,
        context: [item.campaignName, item.adGroupName].filter(Boolean).join(" · "),
        metrics: [number(item.clicks), money(item.spend), number(item.conversions)],
      }));
    case "ads":
      return report.ads.filter(item => matches(item.campaignId)).map((item): DisplayRow => ({
        id: `${item.campaignId}/${item.adGroupId}/${item.id}`,
        title: item.headlines[0] || `Anúncio ${item.id}`,
        context: [item.campaignName, item.adGroupName].filter(Boolean).join(" · "),
        description: item.descriptions[0],
        destination: googleAdDestination(item.finalUrls?.[0]),
        metrics: [googleStatus[item.strength] || "A conferir", number(item.impressions), number(item.clicks), money(item.spend), number(item.conversions)],
      }));
  }
}

export function GoogleReportExplorer({ report, level, campaign, onLevel, onCampaign, onPause, busy }: {
  report: GoogleAdsOperatorReport;
  level: GoogleReportLevel;
  campaign: string;
  onLevel: (level: GoogleReportLevel) => void;
  onCampaign: (id: string) => void;
  onPause?: (keyword: GoogleAdsKeyword) => void;
  busy: boolean;
}) {
  const activeCampaign = report.campaigns.some(item => item.id === campaign) ? campaign : "";
  const rows = createRows(report, level, activeCampaign);
  const labels = columns[level];
  const note = level === "keywords" ? "Palavras que você adicionou à campanha para acionar anúncios."
    : level === "terms" ? "Buscas feitas pelas pessoas que acionaram seus anúncios." : null;

  return <PanelCard className="min-w-0 overflow-hidden">
    <div className="border-b border-[var(--cliente-border)] p-4">
      <h2 className="text-lg font-semibold">Resultados do Google Ads</h2>
      <label className="mt-3 block max-w-xs text-sm font-medium">Campanha da análise
        <select aria-label="Campanha da análise" value={activeCampaign} onChange={event => onCampaign(event.target.value)}
          className="client-input mt-1 block min-h-11 w-full rounded-lg border px-2 text-sm">
          <option value="">Todas as campanhas</option>
          {report.campaigns.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <div role="group" aria-label="Nível de análise" className="mt-3 flex flex-wrap gap-1">
        {(Object.entries(googleReportLevels) as [GoogleReportLevel, string][]).map(([key, label]) =>
          <ClientActionButton key={key} type="button" aria-pressed={key === level} tone={key === level ? "primary" : undefined}
            onClick={() => onLevel(key)}>{label}</ClientActionButton>)}
      </div>
      {note ? <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{note}</p> : null}
      {level === "terms" && report.coverage.searchTermsExcludePerformanceMax
        ? <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Os termos de Performance Max ficam fora desta consulta.</p> : null}
    </div>
    {rows.length ? <>
      <ul className="divide-y divide-[var(--cliente-border)] md:hidden">
        {rows.map(row => <li key={row.id} className="space-y-2 p-4">
          <RowTitle row={row} />
          <dl className="grid grid-cols-2 gap-2 text-sm">
            {labels.map((label, index) => <div key={label}><dt className="text-xs text-[var(--cliente-card-text-muted)]">{label}</dt>
              <dd className="font-medium">{row.metrics[index]}</dd></div>)}
          </dl>
          <RowAction row={row} onPause={onPause} busy={busy} />
        </li>)}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="min-w-full text-left text-sm">
          <caption className="sr-only">{googleReportLevels[level]} no relatório salvo</caption>
          <thead className="border-b border-[var(--cliente-border)]">
            <tr><th scope="col" className="p-3">{googleReportLevels[level]}</th>
              {labels.map(label => <th key={label} scope="col" className="p-3">{label}</th>)}
              {onPause && level === "keywords" ? <th scope="col" className="p-3">Ação</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--cliente-border)]">{rows.map(row => <tr key={row.id} className="align-top">
            <th scope="row" className="p-3 text-left"><RowTitle row={row} /></th>
            {row.metrics.map((metric, index) => <td key={labels[index]} className="p-3">{metric}</td>)}
            {onPause && level === "keywords" ? <td className="p-3"><RowAction row={row} onPause={onPause} busy={busy} /></td> : null}
          </tr>)}</tbody>
        </table>
      </div>
    </> : <p className="p-4 text-sm text-[var(--cliente-card-text-muted)]">O relatório salvo não retornou itens para esta seleção.</p>}
  </PanelCard>;
}

function RowTitle({ row }: { row: DisplayRow }) {
  return <div className="min-w-0 [overflow-wrap:anywhere]">
    <p className="font-semibold">{row.title}</p>
    {row.context ? <p className="mt-1 text-sm font-normal text-[var(--cliente-card-text-muted)]">{row.context}</p> : null}
    {row.description ? <p className="mt-1 text-sm font-normal">{row.description}</p> : null}
    {row.destination ? <a href={row.destination} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm font-medium underline">
      Abrir destino do anúncio
    </a> : null}
  </div>;
}

function RowAction({ row, onPause, busy }: { row: DisplayRow; onPause?: (keyword: GoogleAdsKeyword) => void; busy: boolean }) {
  const keyword = row.keyword;
  if (!onPause || !keyword || keyword.status !== "ENABLED") return null;
  return <ClientActionButton type="button" disabled={busy} onClick={() => onPause(keyword)}>Pausar</ClientActionButton>;
}
