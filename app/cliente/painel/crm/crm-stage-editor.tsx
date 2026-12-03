"use client";

import { useState } from "react";
import { Loader2, Plus, Save, Trash2 } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import type { PipelineStageDefinition } from "@/lib/pipeline";
import { CrmBadge, CrmButton, CrmInput, CrmNotice, CrmPanel, CrmSectionTitle } from "../components/crm-workspace";

export function CrmStageEditor({
  tenantId,
  stages,
  canRemoveStage,
  onClose,
  onSaved,
}: {
  tenantId: string;
  stages: PipelineStageDefinition[];
  canRemoveStage: (id: string) => boolean;
  onClose: () => void;
  onSaved: (stages: PipelineStageDefinition[]) => void;
}) {
  const [draftStages, setDraftStages] = useState(stages);
  const [error, setError] = useState<string | null>(null);
  const [savingStages, setSavingStages] = useState(false);

  function updateDraftStage(stageId: string, patch: Partial<PipelineStageDefinition>) {
    setDraftStages((current) =>
      current.map((stage) => (stage.id === stageId ? { ...stage, ...patch } : stage))
    );
  }

  function addDraftStage() {
    setDraftStages((current) => {
      if (current.length >= 12) return current;
      return [
        ...current,
        {
          id: `etapa_${Date.now()}`,
          label: "Nova etapa",
          description: "Defina o objetivo comercial desta etapa.",
          color: "#2563eb",
          position: current.length,
          isTerminal: false,
          slaHours: 24,
          followUpHours: 12,
        },
      ];
    });
  }

  function removeDraftStage(stageId: string) {
    if (draftStages.length <= 3) {
      setError("O funil precisa ter pelo menos tres etapas.");
      return;
    }
    if (!canRemoveStage(stageId)) {
      setError("Confirme que não há oportunidades nesta etapa antes de removê-la.");
      return;
    }
    setDraftStages((current) =>
      current
        .filter((stage) => stage.id !== stageId)
        .map((stage, index) => ({ ...stage, position: index }))
    );
  }

  async function saveStages() {
    if (savingStages) return;
    if (stages.some((stage) => !draftStages.some((draft) => draft.id === stage.id) && !canRemoveStage(stage.id))) {
      setError("Uma etapa removida ainda tem oportunidades ou não pôde ser conferida.");
      return;
    }
    setSavingStages(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenantId}/pipeline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stages: draftStages }),
      });
      const payload = (await res.json().catch(() => ({}))) as { stages?: PipelineStageDefinition[]; error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Nao foi possivel salvar as etapas.");
      onSaved(payload.stages || draftStages);
      window.dispatchEvent(new CustomEvent("altum:pipeline-updated", { detail: { tenantId } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Nao foi possivel salvar as etapas.");
    } finally {
      setSavingStages(false);
    }
  }

  return (
    <CrmPanel>
      <CrmSectionTitle
        title="Editar etapas"
        description="Defina o nome, a descrição comercial e o prazo de cada etapa."
        action={
          <>
            <CrmButton type="button" onClick={onClose} disabled={savingStages}>Cancelar</CrmButton>
            <CrmButton type="button" onClick={addDraftStage} disabled={savingStages || draftStages.length >= 12}>
              <Plus className="h-4 w-4" />
              Adicionar etapa
            </CrmButton>
            <CrmButton type="button" tone="primary" onClick={() => void saveStages()} disabled={savingStages}>
              {savingStages ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Salvar etapas
            </CrmButton>
          </>
        }
      />
      {error ? <div className="mt-3"><CrmNotice tone="red">{error}</CrmNotice></div> : null}
      <div className="mt-5 grid gap-3 lg:grid-cols-2">
        {draftStages.map((stage) => (
          <div key={stage.id} className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Etapa {stage.position + 1}</p>
              <div className="flex items-center gap-2">
                {stage.isTerminal ? <CrmBadge tone="neutral">final</CrmBadge> : <CrmBadge tone="blue">aberta</CrmBadge>}
                <button
                  type="button"
                  onClick={() => removeDraftStage(stage.id)}
                  disabled={savingStages || draftStages.length <= 3 || !canRemoveStage(stage.id)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-soft)] transition hover:border-[var(--cliente-danger)] hover:text-[var(--cliente-danger)] disabled:cursor-not-allowed disabled:opacity-45"
                  aria-label={`Remover etapa ${stage.label}`}
                  title={!canRemoveStage(stage.id) ? "Confirme que a etapa está vazia antes de remover" : "Remover etapa"}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_120px]">
              <CrmInput
                value={stage.label}
                onChange={(event) => updateDraftStage(stage.id, { label: event.target.value })}
                aria-label="Nome da etapa"
                placeholder="Nome da etapa"
                className="w-full"
              />
              <CrmInput
                type="number"
                value={stage.slaHours ?? ""}
                onChange={(event) => updateDraftStage(stage.id, { slaHours: event.target.value ? Number(event.target.value) : null })}
                min={1}
                aria-label={`Prazo em horas de ${stage.label}`}
                placeholder="Prazo em horas"
                className="w-full"
              />
            </div>
            <CrmInput
              value={stage.description}
              onChange={(event) => updateDraftStage(stage.id, { description: event.target.value })}
              aria-label="Descrição comercial"
              placeholder="Descrição comercial"
              className="mt-2 w-full"
            />
          </div>
        ))}
      </div>
    </CrmPanel>
  );
}
