"use client";

import { useId } from "react";
import { getPipelineStageLabel, type PipelineStageDefinition } from "@/lib/pipeline";

export function AutomationStageFilters({ stages, selected, disabled, onChange }: {
  stages: PipelineStageDefinition[]; selected: string[]; disabled: boolean; onChange: (stages: string[]) => void;
}) {
  const id = useId();
  const ids = [...new Set([...stages.map(stage => stage.id), ...selected])];
  return <fieldset className="min-w-0 space-y-2 text-xs text-[var(--cliente-card-text-soft)]" disabled={disabled}>
    <legend>Etapas alvo</legend>
    <details className="rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)]">
      <summary className="min-h-11 cursor-pointer break-words px-3 py-3" aria-describedby={`${id}-hint`}>
        {selected.length ? `${selected.length} ${selected.length === 1 ? "etapa selecionada" : "etapas selecionadas"}` : "Todas as etapas"}
      </summary>
      <div className="space-y-1 border-t border-[var(--cliente-border)] p-2">
        {ids.map(stage => <label key={stage} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2">
          <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--cliente-selection)]" checked={selected.includes(stage)}
            onChange={event => onChange(event.target.checked ? [...selected, stage] : selected.filter(value => value !== stage))} />
          <span className="min-w-0 break-words">{getPipelineStageLabel(stage, stages)}{stages.length && !stages.some(item => item.id === stage) ? " · etapa anterior" : ""}</span>
        </label>)}
        {selected.length > 0 && <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => onChange([])}>Usar todas as etapas</button>}
      </div>
    </details>
    <p id={`${id}-hint`}>Sem seleção, o fluxo considera todas as etapas.</p>
  </fieldset>;
}
