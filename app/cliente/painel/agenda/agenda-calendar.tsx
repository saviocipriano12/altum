"use client";

import { useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type AgendaCalendarMode, addAgendaDays, agendaDateKey, parseAgendaDate } from "@/lib/agenda-calendar";
import { ClientActionButton, ClientTabs, PanelCard } from "@/app/cliente/painel/components/ui";
import { CrmInput } from "@/app/cliente/painel/components/crm-workspace";

const phoneQuery = "(max-width: 767px)";
const dayLabel = new Intl.DateTimeFormat("pt-BR", { dateStyle: "full" });
const selectedDayLabel = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const weekdayLabel = new Intl.DateTimeFormat("pt-BR", { weekday: "short" });
const rangeLabel = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", year: "numeric" });

function subscribeViewport(onChange: () => void) {
  const media = window.matchMedia(phoneQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function implicitViewportMode() {
  return window.matchMedia(phoneQuery).matches ? "day" : "week";
}

export function useDefaultAgendaMode(): AgendaCalendarMode {
  return useSyncExternalStore(subscribeViewport, implicitViewportMode, () => "week");
}

function formatAgendaDay(date: Date) {
  return dayLabel.format(date);
}

export function AgendaCalendar({
  mode, date, today, week, count, pending, onChange,
}: {
  mode: AgendaCalendarMode;
  date: Date;
  today: Date;
  week: Date[];
  count: (day: Date) => number | null;
  pending: { overdue: number; undated: number } | null;
  onChange: (mode: AgendaCalendarMode, date: Date) => void;
}) {
  const selected = agendaDateKey(date);
  const current = agendaDateKey(today);
  const step = mode === "week" ? 7 : 1;
  const earlier = addAgendaDays(date, -step);
  const later = addAgendaDays(date, step);
  const pendingText = pending && [
    pending.overdue ? `${pending.overdue} em atraso` : "",
    pending.undated ? `${pending.undated} sem data` : "",
  ].filter(Boolean).join(" · ");

  return (
    <PanelCard className="space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset className="min-w-0">
          <legend className="sr-only">Visualização da agenda</legend>
          <ClientTabs
            className="max-sm:[&_button]:min-h-11"
            value={mode}
            onChange={(value) => onChange(value as AgendaCalendarMode, date)}
            items={[
              { value: "day", label: "Dia" },
              { value: "week", label: "Semana" },
              { value: "list", label: "Lista completa" },
            ]}
          />
        </fieldset>
        {mode !== "list" && pendingText ? (
          <ClientActionButton type="button" tone="secondary" onClick={() => onChange("list", date)}>
            {pendingText}
          </ClientActionButton>
        ) : null}
      </div>

      {mode !== "list" ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <ClientActionButton
                type="button"
                tone="secondary"
                aria-label={mode === "week" ? "Semana anterior" : "Dia anterior"}
                disabled={!parseAgendaDate(agendaDateKey(earlier))}
                onClick={() => onChange(mode, earlier)}
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
              </ClientActionButton>
              <ClientActionButton type="button" tone="secondary" onClick={() => onChange(mode, today)}>
                Hoje
              </ClientActionButton>
              <ClientActionButton
                type="button"
                tone="secondary"
                aria-label={mode === "week" ? "Próxima semana" : "Próximo dia"}
                disabled={!parseAgendaDate(agendaDateKey(later))}
                onClick={() => onChange(mode, later)}
              >
                <ChevronRight className="size-4" aria-hidden="true" />
              </ClientActionButton>
            </div>
            <label className="flex min-w-0 items-center gap-2 text-sm text-[var(--cliente-text-muted)]">
              Ir para
              <CrmInput
                aria-label="Escolher data"
                type="date"
                min="0001-01-01"
                max="9999-12-31"
                value={selected}
                onChange={(event) => {
                  const next = parseAgendaDate(event.currentTarget.value);
                  if (next) onChange(mode, next);
                }}
                className="min-h-11 min-w-0 px-2"
              />
            </label>
          </div>

          {mode === "week" ? (
            <div className="space-y-2">
              <p className="text-xs text-[var(--cliente-text-muted)]">
                {rangeLabel.formatRange(week[0], week[week.length - 1])}
              </p>
              <div className="grid grid-cols-7 gap-1 sm:gap-2" role="group" aria-label="Dias da semana">
                {week.map((day) => {
                  const key = agendaDateKey(day);
                  const isSelected = key === selected;
                  const total = count(day);
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={!parseAgendaDate(key)}
                      aria-current={key === current ? "date" : undefined}
                      aria-pressed={isSelected}
                      aria-label={total === null ? formatAgendaDay(day) : `${formatAgendaDay(day)}, ${total} na agenda`}
                      onClick={() => onChange(mode, day)}
                      className={`flex min-h-14 min-w-0 flex-col items-center justify-center rounded-lg border px-0.5 py-1 text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cliente-primary)] ${isSelected
                        ? "border-[var(--cliente-primary)] bg-[var(--cliente-primary-soft)] text-[var(--cliente-text)]"
                        : "border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)]"}`}
                    >
                      <span className="capitalize">{weekdayLabel.format(day).replace(".", "")}</span>
                      <span className="text-sm font-semibold tabular-nums">{day.getDate()}</span>
                      {total !== null ? <span className="tabular-nums">{total}</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <p className="text-sm font-semibold text-[var(--cliente-text)] first-letter:uppercase" role="status">
            {selected === current ? `Hoje, ${selectedDayLabel.format(date)}` : selectedDayLabel.format(date)}
          </p>
        </>
      ) : null}
    </PanelCard>
  );
}
