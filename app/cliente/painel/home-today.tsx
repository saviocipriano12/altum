import Link from "next/link";
import { ArrowRight, CalendarDays, Check, ChevronDown, ChevronRight, CircleAlert, Clock3, MessageSquare, Plus, RefreshCw, Users } from "lucide-react";
import { StateBadge, type BadgeTone, type StatStripItem } from "./components/ui";
import styles from "./home.module.css";

export type HomePriority = {
  id: string;
  title: string;
  detail?: string;
  href: string;
  badge?: string;
  tone: BadgeTone;
};

type UpcomingMeeting = {
  id: string;
  title: string;
  detail: string;
  time: string;
  href: string;
};

export type HomeMetric = StatStripItem & { detailsHref?: string };

type Props = {
  workspaceName: string;
  canViewTeam: boolean;
  metricsScope: "team" | "own";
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
  prioritiesPending: boolean;
  prioritiesAvailability: "available" | "partial" | "unavailable";
  agendaPending: boolean;
  meetings: UpcomingMeeting[];
  scheduledToday: number;
  metrics: HomeMetric[];
  setup?: { href: string; resumed: boolean };
};

function PriorityLink({ item }: { item: HomePriority }) {
  const Icon = item.href.includes("/inbox") ? MessageSquare : item.href.includes("/crm") ? Users : Clock3;
  return (
    <li>
      <Link href={item.href} data-tone={item.tone} className={styles.actionRow}>
        <span className={styles.actionIcon}><Icon size={17} aria-hidden="true" /></span>
        <span className="min-w-0 break-words">
          <span className="block text-sm font-semibold sm:text-[15px]">{item.title}</span>
          {item.detail ? <span className="mt-0.5 block text-xs leading-relaxed text-[var(--cliente-text-muted)]">{item.detail}</span> : null}
        </span>
        <span className={styles.actionStatus}>
          {item.badge ? <StateBadge label={item.badge} tone={item.tone} /> : null}
          <ChevronRight size={16} aria-hidden="true" />
        </span>
      </Link>
    </li>
  );
}

const priorityActionLabels: Partial<Record<string, string>> = {
  sla: "Ver fila de atrasos",
  waiting: "Ver conversas",
  unassigned: "Ver conversas sem responsável",
  followups: "Ver retornos",
  stale: "Ver no funil",
};

function PriorityFocus({ item }: { item: HomePriority }) {
  return (
    <Link href={item.href} className={styles.priorityFocus} data-tone={item.tone}>
      <span className={styles.focusIcon}>
        {item.href.includes("/inbox") ? <MessageSquare size={19} aria-hidden="true" /> : <Clock3 size={19} aria-hidden="true" />}
      </span>
      <span className={styles.focusCopy}>
        {item.badge ? <StateBadge label={item.badge} tone={item.tone} /> : null}
        <span className={styles.focusTitle}>{item.title}</span>
        {item.detail ? <span className={styles.focusDetail}>{item.detail}</span> : null}
        <span className={styles.focusAction}>{priorityActionLabels[item.id] ?? "Ver detalhes"}</span>
      </span>
      <span className={styles.focusArrow}><ArrowRight size={18} aria-hidden="true" /></span>
    </Link>
  );
}

export default function HomeToday({
  workspaceName, canViewTeam, metricsScope, today, lastUpdated, refreshing, unavailableSections, onRefresh,
  inboxHref, clientsHref, agendaHref, createActivityHref, priorities, prioritiesPending, prioritiesAvailability, agendaPending, meetings, scheduledToday, metrics, setup,
}: Props) {
  const [firstPriority, ...otherPriorities] = priorities;
  const partialUpdate = prioritiesPending || agendaPending || unavailableSections.length > 0;
  const prioritiesMessage = {
    available: "Nenhuma prioridade urgente agora.",
    partial: "Sem prioridades nos dados disponíveis.",
    unavailable: "Não foi possível consultar as prioridades.",
  }[prioritiesAvailability];

  return (
    <>
      <header className={styles.pageHeader}>
        <div className="min-w-0">
          <h1 className={styles.title}>{canViewTeam ? "Sua operação, hoje" : "Minha rotina, hoje"}</h1>
          <p className={styles.pageContext}>
            <span className={styles.workspaceName}>{workspaceName}</span>
            <span className={styles.todayDate}><CalendarDays size={14} aria-hidden="true" /> <span className="first-letter:uppercase">{today}</span></span>
          </p>
        </div>
        <div className={styles.headerActions}>
          {lastUpdated && <span className={styles.timestamp}>{partialUpdate ? "Parcial às" : "Atualizado às"} {lastUpdated}</span>}
          <button type="button" onClick={onRefresh} disabled={refreshing} aria-label={refreshing ? "Atualizando o Início" : "Atualizar o Início"} className={styles.refreshButton}>
            <RefreshCw size={15} aria-hidden="true" className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} />
            <span>{refreshing ? "Atualizando" : "Atualizar"}</span>
          </button>
        </div>
      </header>

      {setup && <Link href={setup.href} className={styles.setupLink}>
        <span><strong>{setup.resumed ? "Continuar preparação" : "Preparar minha empresa"}</strong>
          <span>{setup.resumed ? "Retome as respostas salvas para revisar e aplicar o plano." : "Conte o que sua empresa vende e revise a estrutura inicial."}</span>
        </span>
        <ArrowRight size={19} aria-hidden="true" />
      </Link>}

      {unavailableSections.length > 0 && (
        <div className="flex flex-wrap items-start justify-between gap-x-3 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-warning-soft)] px-4 py-2 text-sm text-[var(--cliente-text)]">
          <div className="min-w-0 flex-1 self-center py-1">
            <p role="status">{unavailableSections.length === 1 ? `Atualização indisponível em ${unavailableSections[0]}.` : "Alguns dados não puderam ser atualizados."}</p>
            {unavailableSections.length > 1 && (
              <details className="mt-1 text-xs text-[var(--cliente-text-muted)]">
                <summary className="flex min-h-8 cursor-pointer items-center gap-1 font-medium">
                  <ChevronDown size={14} aria-hidden="true" /> Ver dados indisponíveis
                </summary>
                <p className="pb-1">{unavailableSections.join(", ")}.</p>
              </details>
            )}
          </div>
          <button type="button" onClick={onRefresh} disabled={refreshing} className="min-h-11 shrink-0 px-1 font-semibold underline">Tentar novamente</button>
        </div>
      )}

      <div className={styles.overview} data-has-agenda={Boolean(agendaHref)}>
        <section className={styles.workSection} aria-labelledby="home-priorities">
          <div className={styles.panelHeader}>
            <h2 id="home-priorities" className={styles.panelTitle}>Precisa de atenção</h2>
            {priorities.length > 0 && <span className="text-sm text-[var(--cliente-text-muted)]">{priorities.length} {priorities.length === 1 ? "prioridade" : "prioridades"}</span>}
          </div>
          {prioritiesPending && <p role="status" className="px-4 pb-3 text-sm text-[var(--cliente-text-muted)]">
            {firstPriority ? "Conferindo outras pendências…" : "Buscando prioridades…"}
          </p>}
          {firstPriority ? (
            <div className={styles.queueContent}>
              <PriorityFocus item={firstPriority} />
              {otherPriorities.length > 0 && (
                <ul className={styles.actionList}>
                  {otherPriorities.slice(0, 2).map(item => <PriorityLink key={item.id} item={item} />)}
                </ul>
              )}
              {otherPriorities.length > 2 && (
                <details className={styles.morePriorities}>
                  <summary className={styles.textLink}>
                    <ChevronDown size={16} aria-hidden="true" /> Ver mais prioridades ({priorities.length - 3})
                  </summary>
                  <ul className={styles.actionList}>{otherPriorities.slice(2).map(item => <PriorityLink key={item.id} item={item} />)}</ul>
                </details>
              )}
            </div>
          ) : !prioritiesPending ? (
            <div className="flex gap-3 px-4 pb-5 pt-2">
              {prioritiesAvailability === "available"
                ? <span className={styles.emptyIcon}><Check size={17} aria-hidden="true" /></span>
                : <span className={styles.actionIcon}><CircleAlert size={17} aria-hidden="true" /></span>}
              <p className="self-center text-sm text-[var(--cliente-text-muted)]">{prioritiesMessage}</p>
            </div>
          ) : null}
          {!firstPriority && (inboxHref || clientsHref) && (
            <nav className={styles.panelActions} aria-label="Atalhos de operação">
              {inboxHref && <Link href={inboxHref} className={styles.textLink}><MessageSquare size={16} aria-hidden="true" /> Abrir conversas</Link>}
              {clientsHref && <Link href={clientsHref} className={styles.textLink}><Users size={16} aria-hidden="true" /> Ver clientes</Link>}
            </nav>
          )}
        </section>

        {agendaHref && (
          <section className={styles.workSection} aria-labelledby="home-agenda">
            <div className={styles.panelHeader}>
              <h2 id="home-agenda" className={styles.panelTitle}>Sua agenda</h2>
              {!unavailableSections.includes("Agenda") && scheduledToday > 0 ? <span className="text-sm text-[var(--cliente-text-muted)]">{scheduledToday} {scheduledToday === 1 ? "restante" : "restantes"} hoje</span> : null}
            </div>
            {meetings.length ? (
              <ul className={styles.appointments}>
                {meetings.map(meeting => (
                  <li key={meeting.id}>
                    <Link href={meeting.href} className={styles.meetingLink}>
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
            ) : agendaPending ? <p role="status" className="px-4 pb-4 text-sm text-[var(--cliente-text-muted)]">Consultando sua agenda…</p>
              : <p className="px-4 pb-4 text-sm text-[var(--cliente-text-muted)]">{unavailableSections.includes("Agenda") ? "Dados da agenda indisponíveis." : "Nenhum compromisso próximo."}</p>}
            <div className={styles.panelActions}>
              {createActivityHref && <Link href={createActivityHref} className={styles.newActivity}><Plus size={16} aria-hidden="true" /> Agendar reunião</Link>}
              <Link href={agendaHref} className={styles.textLink}>Abrir agenda <ArrowRight size={16} aria-hidden="true" /></Link>
            </div>
          </section>
        )}

      </div>
      {metrics.length > 0 ? (
        <section className={styles.panel} aria-labelledby="home-metrics">
          <div className={styles.panelHeader}>
            <h2 id="home-metrics" className={styles.panelTitle}>Indicadores</h2>
            <span className="text-xs text-[var(--cliente-text-muted)]">{metricsScope === "team" ? "Da empresa" : "Da sua carteira"}</span>
          </div>
          <dl className={styles.metricsList}>
            {metrics.map(metric => (
              <div className={styles.metric} key={metric.label}>
                <dt>{metric.detailsHref ? <Link href={metric.detailsHref} className={styles.metricLink}>{metric.label} <ArrowRight size={12} aria-hidden="true" /></Link> : metric.label}</dt>
                <dd>
                  <span className={styles.metricNumber}>{metric.value}</span>
                  {metric.detail ? <span className={styles.metricDetail}>{metric.detail}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </>
  );
}
