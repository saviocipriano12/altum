import Link from "next/link";
import { ArrowDownRight, ArrowRight, CalendarDays, Check, ChevronRight, Clock3, MessageSquare, RefreshCw, Users } from "lucide-react";
import { StateBadge, type BadgeTone, type StatStripItem } from "./components/ui";
import styles from "./home.module.css";

export type HomePriority = {
  id: string;
  title: string;
  detail: string;
  href: string;
  badge: string;
  tone: BadgeTone;
};

type UpcomingMeeting = {
  id: string;
  title: string;
  detail: string;
  time: string;
  href: string;
};

type Props = {
  workspaceName: string;
  canViewTeam: boolean;
  today: string;
  lastUpdated: string | null;
  refreshing: boolean;
  unavailableSections: string[];
  onRefresh: () => void;
  inboxHref?: string;
  clientsHref?: string;
  agendaHref?: string;
  createActivityHref?: string;
  priorities: HomePriority[];
  meetings: UpcomingMeeting[];
  scheduledToday: number;
  metrics: StatStripItem[];
};

function PriorityLink({ item, first = false }: { item: HomePriority; first?: boolean }) {
  const Icon = item.href.includes("/inbox") ? MessageSquare : item.href.includes("/crm") ? Users : Clock3;
  return (
    <li>
      <Link href={item.href} className={styles.actionRow + (first ? ` ${styles.firstAction}` : "")}>
        <span className={styles.actionIcon}><Icon size={17} aria-hidden="true" /></span>
        <span className="min-w-0 break-words">
          <span className="block text-sm font-semibold sm:text-[15px]">{item.title}</span>
          <span className="mt-0.5 block text-xs leading-relaxed text-[var(--cliente-text-muted)]">{item.detail}</span>
        </span>
        <span className="flex flex-col items-end gap-0.5 sm:flex-row sm:items-center sm:gap-2">
          <StateBadge label={item.badge} tone={item.tone} />
          <ChevronRight size={16} aria-hidden="true" />
        </span>
      </Link>
    </li>
  );
}

export default function HomeToday({
  workspaceName, canViewTeam, today, lastUpdated, refreshing, unavailableSections, onRefresh,
  inboxHref, clientsHref, agendaHref, createActivityHref, priorities, meetings, scheduledToday, metrics,
}: Props) {
  return (
    <>
      <header className={styles.hero}>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-[#c6d7fa] sm:text-sm">
            <CalendarDays size={15} aria-hidden="true" /> <span className="first-letter:uppercase">{today}</span>
          </p>
          <h1 className={styles.title}>{canViewTeam ? "Sua operação, hoje" : "Minha rotina, hoje"}</h1>
          <p className="mt-2 max-w-[54ch] break-words text-sm text-[#cfddf8] sm:text-base">{workspaceName}</p>
          <nav aria-label="Atalhos do Início" className="mt-4 hidden flex-wrap gap-2 sm:mt-6 sm:flex">
            {inboxHref && <Link href={inboxHref} className={`${styles.shortcut} ${styles.shortcutMain}`}><MessageSquare size={16} aria-hidden="true" /> Conversas</Link>}
            {clientsHref && <Link href={clientsHref} className={styles.shortcut}><Users size={16} aria-hidden="true" /> Clientes</Link>}
            {agendaHref && <Link href={agendaHref} className={styles.shortcut}><CalendarDays size={16} aria-hidden="true" /> Agenda</Link>}
          </nav>
        </div>
        <div className={styles.heroFooter}>
          {lastUpdated && <span>Atualizado às {lastUpdated}</span>}
          <button type="button" onClick={onRefresh} disabled={refreshing} aria-label="Atualizar o Início" className={styles.shortcut}>
            <RefreshCw size={15} aria-hidden="true" className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} />
            {refreshing ? "Atualizando" : "Atualizar"}
          </button>
        </div>
      </header>

      {unavailableSections.length > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-warning-soft)] px-4 py-2 text-sm text-[var(--cliente-text)]">
          <p>Atualização indisponível em {unavailableSections.join(", ")}.{lastUpdated ? ` Última atualização parcial às ${lastUpdated}.` : ""}</p>
          <button type="button" onClick={onRefresh} disabled={refreshing} className="min-h-11 px-1 font-semibold underline">Tentar novamente</button>
        </div>
      )}

      <div className={styles.overview}>
        <section className={`${styles.panel} ${styles.priority}`} aria-labelledby="home-priorities">
          <div className={styles.panelHeader}>
            <h2 id="home-priorities" className={styles.panelTitle}>Precisa de atenção</h2>
            {priorities.length > 0 && <span className="text-sm text-[var(--cliente-text-muted)]">{priorities.length} {priorities.length === 1 ? "prioridade" : "prioridades"}</span>}
          </div>
          {priorities.length ? (
            <div className="px-2.5 pb-3 sm:px-3">
              <ul className="space-y-1.5">
                {priorities.slice(0, 3).map((item, index) => <PriorityLink key={item.id} item={item} first={index === 0} />)}
              </ul>
              {priorities.length > 3 && (
                <details className="mt-1.5 border-t border-[var(--cliente-border)]">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-sm font-semibold text-[var(--cliente-primary)]">
                    <ArrowDownRight size={16} aria-hidden="true" /> Ver mais prioridades ({priorities.length - 3})
                  </summary>
                  <ul>{priorities.slice(3).map(item => <PriorityLink key={item.id} item={item} />)}</ul>
                </details>
              )}
            </div>
          ) : (
            <div className="flex gap-3 px-4 pb-5 pt-2">
              <span className={styles.actionIcon}><Check size={17} aria-hidden="true" /></span>
              <p className="self-center text-sm text-[var(--cliente-text-muted)]">
                {unavailableSections.length ? "Sem prioridades nos dados disponíveis." : "Nenhuma prioridade urgente agora."}
              </p>
            </div>
          )}
        </section>

        {agendaHref && (
          <section className={`${styles.panel} ${styles.agenda}`} aria-labelledby="home-agenda">
            <div className={styles.panelHeader}>
              <h2 id="home-agenda" className={styles.panelTitle}>Sua agenda</h2>
              {!unavailableSections.includes("Agenda") && <span className="text-sm text-[var(--cliente-text-muted)]">{scheduledToday} hoje</span>}
            </div>
            {meetings.length ? (
              <ul className="px-2.5 sm:px-3">
                {meetings.map(meeting => (
                  <li key={meeting.id}>
                    <Link href={meeting.href} className="flex min-h-14 items-center gap-3 rounded-xl px-2.5 py-2 hover:bg-[var(--cliente-surface-hover)]">
                      <span className={styles.agendaTime}>{meeting.time}</span>
                      <span className="min-w-0 flex-1 break-words">
                        <span className="block text-sm font-semibold text-[var(--cliente-text)]">{meeting.title}</span>
                        <span className="mt-0.5 block text-xs text-[var(--cliente-text-muted)]">{meeting.detail}</span>
                      </span>
                      <ChevronRight size={15} aria-hidden="true" className="shrink-0 text-[var(--cliente-text-muted)]" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p className="px-4 pb-4 text-sm text-[var(--cliente-text-muted)]">{unavailableSections.includes("Agenda") ? "Dados da agenda indisponíveis." : "Nenhum compromisso próximo."}</p>}
            <Link href={priorities.length === 0 && createActivityHref ? createActivityHref : agendaHref} className="mx-3 my-2.5 flex min-h-11 items-center justify-between rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-semibold text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)]">
              {priorities.length === 0 && createActivityHref ? "Criar atividade" : "Abrir agenda"} <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </section>
        )}

        {metrics.length > 0 && (
          <section className={`${styles.panel} ${styles.metrics}`} aria-labelledby="home-metrics">
            <div className={styles.panelHeader}>
              <h2 id="home-metrics" className={styles.panelTitle}>Indicadores</h2>
              <span className="text-xs text-[var(--cliente-text-muted)]">{canViewTeam ? "Da empresa" : "Da sua carteira"}</span>
            </div>
            <dl className={styles.metricsList}>
              {metrics.map(metric => (
                <div className={styles.metric} key={metric.label}>
                  <dt>{metric.label}</dt>
                  <dd><span className={styles.metricNumber}>{metric.value}</span>{metric.detail && <span className="mt-0.5 block break-words text-xs text-[var(--cliente-text-muted)]">{metric.detail}</span>}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </div>
    </>
  );
}
