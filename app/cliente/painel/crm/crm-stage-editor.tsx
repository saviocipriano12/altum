"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import type { PipelineStageDefinition } from "@/lib/pipeline";
import { changePipelineStageKind, pipelineStageKind, pipelineEditorValidation, readPipelineSave, rememberPipelineSave, finishPipelineSave, type PipelineSaveAttempt, type PipelineStageKind } from "@/lib/pipeline-editor";
import { fetchInboxJson } from "@/lib/inbox-request";
import { CrmButton, CrmInput, CrmSelect, CrmNotice, CrmPanel, CrmSectionTitle } from "../components/crm-workspace";

export function CrmStageEditor({
  tenantId,
  userId,
  stages,
  canRemoveStage,
  onClose,
  onSaved,
}: {
  tenantId: string;
  userId: string;
  stages: PipelineStageDefinition[];
  canRemoveStage: (id: string) => boolean;
  onClose: () => void;
  onSaved: (stages: PipelineStageDefinition[], message?: string) => void;
}) {
  const [draftStages, setDraftStages] = useState(stages);
  const [error, setError] = useState<string | null>(null);
  const [savingStages, setSavingStages] = useState(false);
  const [pending, setPending] = useState<PipelineSaveAttempt | null>(null);
  const [ready, setReady] = useState(false);
  const [baseStages, setBaseStages] = useState(stages);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const mutation = useRef(false), alive = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const editorRoot = useRef<HTMLElement>(null);
  const stageElements = useRef(new Map<string, HTMLDivElement>());
  const focusStage = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    editorRoot.current?.focus();
    try {
      const saved = readPipelineSave(sessionStorage, tenantId, userId);
      if (saved) { setPending(saved); setDraftStages(saved.stages); setBaseStages(saved.expectedStages); }
      setReady(true);
    } catch { setError("Não foi possível conferir a tentativa anterior no navegador. Preserve sua edição antes de tentar novamente."); }
    return () => { alive.current = false; controller.current?.abort(); };
  }, [tenantId, userId]);
  useEffect(() => { if (error) feedback.current?.focus(); }, [error]);
  useEffect(() => {
    if (focusStage.current) { stageElements.current.get(focusStage.current)?.querySelector("input")?.focus(); focusStage.current = null; }
  }, [draftStages]);

  function updateDraftStage(stageId: string, patch: Partial<PipelineStageDefinition>) {
    setDraftStages((current) =>
      current.map((stage) => (stage.id === stageId ? { ...stage, ...patch } : stage))
    );
  }

  function addDraftStage() {
    const id = `etapa_${crypto.randomUUID()}`;
    focusStage.current = id;
    setDraftStages((current) => {
      if (current.length >= 12) return current;
      return [
        ...current,
        {
          id,
          label: "Nova etapa",
          description: "Defina o objetivo comercial desta etapa.",
          color: "#ff7900",
          position: current.length,
          isTerminal: false,
          slaHours: 24,
          followUpHours: 12,
        },
      ];
    });
  }

  function moveStage(id: string, offset: number) {
    setDraftStages(current => {
      const next = [...current], index = next.findIndex(stage => stage.id === id), target = index + offset;
      if (index < 0 || target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next.map((stage, position) => ({ ...stage, position }));
    });
  }

  function changeKind(id: string, kind: PipelineStageKind) {
    try {
      const next = changePipelineStageKind(draftStages, id, kind, baseStages.map(stage => stage.id), `etapa_${crypto.randomUUID()}`);
      const index = draftStages.findIndex(stage => stage.id === id);
      if (next[index]?.id !== id) focusStage.current = next[index]?.id || null;
      setDraftStages(next); setError(null);
    }
    catch (error) { setError(error instanceof Error ? error.message : "Não foi possível mudar o tipo da etapa."); }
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
    const index = draftStages.findIndex(stage => stage.id === stageId);
    focusStage.current = draftStages[index - 1]?.id || draftStages[index + 1]?.id || null;
    setDraftStages((current) =>
      current
        .filter((stage) => stage.id !== stageId)
        .map((stage, index) => ({ ...stage, position: index }))
    );
  }

  async function saveStages() {
    if (mutation.current || pending || !ready) return;
    const invalid = pipelineEditorValidation(draftStages);
    if (invalid) { setError(invalid); return; }
    if (stages.some((stage) => !draftStages.some((draft) => draft.id === stage.id) && !canRemoveStage(stage.id))) {
      setError("Uma etapa removida ainda tem oportunidades ou não pôde ser conferida.");
      return;
    }
    const changedClosures = baseStages.filter(stage => draftStages.some(next => next.id === stage.id && pipelineStageKind(stage) !== pipelineStageKind(next)));
    if (changedClosures.some(stage => !canRemoveStage(stage.id))) { setError("Mova as oportunidades da etapa antes de mudar seu tipo. O histórico de cada negócio precisa ser preservado."); return; }
    try {
      const attempt = rememberPipelineSave(sessionStorage, tenantId, userId, { requestId: crypto.randomUUID(), stages: draftStages, expectedStages: baseStages });
      setPending(attempt); await submit(attempt);
    } catch { setError("Não foi possível preservar a tentativa. Nenhum novo pedido foi enviado; mantenha sua edição aberta."); }
  }

  async function submit(attempt: PipelineSaveAttempt) {
    if (mutation.current) return;
    mutation.current = true; setSavingStages(true); setError(null); setNotice(null);
    const lifetime = new AbortController(); controller.current = lifetime;
    try {
      const { response, payload } = await fetchInboxJson<{ stages?: PipelineStageDefinition[]; error?: string; code?: string; isCurrent?: boolean }>(signal => authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/pipeline`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(attempt), signal: AbortSignal.any([signal, lifetime.signal]),
      }), 20_000);
      if (!alive.current || lifetime.signal.aborted) return;
      if (!response.ok || payload.error) {
        if (response.status >= 400 && response.status < 500 && ![401, 403, 408, 429].includes(response.status) && payload.code !== "pipeline_attempt_mismatch") {
          finishPipelineSave(sessionStorage, tenantId, userId, attempt); setPending(null);
          if (["pipeline_changed", "pipeline_current_unavailable"].includes(payload.code || "")) setConflict(true);
        }
        setError(response.status >= 500 ? "A gravação não foi confirmada. Confira a mesma tentativa antes de fazer outra alteração." : payload.error || "Não foi possível salvar o funil.");
        return;
      }
      if (!payload.stages) throw new Error("missing_confirmation");
      finishPipelineSave(sessionStorage, tenantId, userId, attempt); setPending(null); setConflict(false);
      setNotice(payload.isCurrent === false ? "O salvamento anterior foi confirmado, mas o funil mudou depois. A versão atual está abaixo." : "Etapas salvas.");
      setDraftStages(payload.stages); setBaseStages(payload.stages);
      onSaved(payload.stages, payload.isCurrent === false ? "O salvamento anterior foi confirmado. O funil foi alterado depois e a versão atual foi carregada." : "Etapas salvas.");
      window.dispatchEvent(new CustomEvent("altum:pipeline-updated", { detail: { tenantId } }));
    } catch { if (alive.current && !lifetime.signal.aborted) setError("Não foi possível confirmar a resposta. Use Conferir salvamento para retomar a mesma tentativa."); }
    finally { mutation.current = false; if (alive.current && !lifetime.signal.aborted) setSavingStages(false); }
  }

  async function reviewCurrent() {
    if (mutation.current || pending || !window.confirm("Abrir a versão atual e substituir sua edição? Copie antes qualquer alteração que deseja manter.")) return;
    mutation.current = true; setSavingStages(true);
    try {
      const { response, payload } = await fetchInboxJson<{ stages?: PipelineStageDefinition[]; error?: string }>(signal => authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/pipeline?view=stages`, { signal }), 20_000);
      if (!alive.current) return;
      if (!response.ok || !payload.stages || pipelineEditorValidation(payload.stages)) throw new Error(payload.error || "Não foi possível conferir a versão atual.");
      setDraftStages(payload.stages); setBaseStages(payload.stages); setConflict(false); setError(null);
    } catch (error) { if (alive.current) setError(error instanceof Error ? error.message : "Não foi possível conferir o funil."); }
    finally { mutation.current = false; if (alive.current) setSavingStages(false); }
  }

  return (
    <section ref={editorRoot} tabIndex={-1} aria-label="Editar etapas do funil">
    <CrmPanel>
      <CrmSectionTitle
        title="Editar etapas"
        description="Defina o caminho da negociação."
        action={
          <div className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <CrmButton type="button" onClick={() => { if (JSON.stringify(draftStages) === JSON.stringify(baseStages) || window.confirm("Sair sem salvar as alterações das etapas?")) onClose(); }} disabled={savingStages || Boolean(pending)}>Fechar</CrmButton>
            <CrmButton type="button" onClick={addDraftStage} disabled={!ready || savingStages || Boolean(pending) || draftStages.length >= 12}>
              <Plus className="h-4 w-4" />
              Adicionar
            </CrmButton>
            <CrmButton type="button" tone="primary" className="order-first col-span-2 sm:order-none" onClick={() => void saveStages()} disabled={!ready || savingStages || Boolean(pending) || conflict}>
              {savingStages ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Salvar etapas
            </CrmButton>
          </div>
        }
      />
      {error || pending || notice ? <div ref={feedback} tabIndex={-1} className="mt-3" role={error ? "alert" : "status"}>
        <CrmNotice tone={error ? "red" : "neutral"}>{error || (pending ? "Há um salvamento aguardando confirmação. Sua tentativa foi preservada nesta aba." : notice)}</CrmNotice>
        {pending ? <CrmButton type="button" className="mt-2" disabled={savingStages} onClick={() => void submit(pending)}>Conferir salvamento</CrmButton> : null}
        {conflict ? <CrmButton type="button" className="mt-2" disabled={savingStages} onClick={() => void reviewCurrent()}>Revisar versão atual</CrmButton> : null}
      </div> : null}
      <details className="mt-3 text-sm text-[var(--cliente-card-text-soft)]"><summary className="min-h-11 cursor-pointer py-3 font-medium">Como os resultados funcionam</summary>
        <p>Mudar o nome mantém os vínculos da etapa. Venda ganha e venda perdida têm resultados próprios; encerrar sem venda apenas retira a negociação da carteira em andamento.</p>
        <p className="mt-2">Para registrar ganho ou perda, use a etapa desse resultado ou adicione uma nova. Os registros existentes mantêm seus vínculos.</p>
        <p className="mt-2">Antes de mudar o tipo ou remover uma etapa, mova suas oportunidades. Isso preserva as decisões e o histórico de cada negócio.</p>
      </details>
      <fieldset disabled={!ready || savingStages || Boolean(pending)} className="mt-5 grid min-w-0 gap-3 lg:grid-cols-2">
        {draftStages.map((stage, index) => {
          const kind = pipelineStageKind(stage), persisted = baseStages.some(item => item.id === stage.id);
          return (
          <div key={stage.id} ref={element => { if (element) stageElements.current.set(stage.id, element); else stageElements.current.delete(stage.id); }} className="min-w-0 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Etapa {stage.position + 1}</p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" aria-label={`Mover ${stage.label} para cima`} disabled={index === 0} onClick={() => moveStage(stage.id, -1)} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--cliente-border)] disabled:opacity-40"><ArrowUp className="h-4 w-4" /></button>
                <button type="button" aria-label={`Mover ${stage.label} para baixo`} disabled={index === draftStages.length - 1} onClick={() => moveStage(stage.id, 1)} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--cliente-border)] disabled:opacity-40"><ArrowDown className="h-4 w-4" /></button>
                <button
                  type="button"
                  onClick={() => removeDraftStage(stage.id)}
                  disabled={savingStages || draftStages.length <= 3 || !canRemoveStage(stage.id)}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-soft)] transition hover:border-[var(--cliente-danger)] hover:text-[var(--cliente-danger)] disabled:cursor-not-allowed disabled:opacity-45"
                  aria-label={`Remover etapa ${stage.label}`}
                  title={!canRemoveStage(stage.id) ? "Confirme que a etapa está vazia antes de remover" : "Remover etapa"}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <label className="mt-3 block text-xs font-medium">Nome
              <CrmInput
                value={stage.label}
                onChange={(event) => updateDraftStage(stage.id, { label: event.target.value })}
                aria-label="Nome da etapa"
                placeholder="Nome da etapa"
                className="w-full"
                maxLength={60}
              />
            </label>
            <label className="mt-3 block text-xs font-medium">Tipo da etapa
              <CrmSelect className="mt-1 w-full" aria-label={`Tipo de ${stage.label}`} value={kind} disabled={persisted && (["won", "lost"].includes(kind) || !canRemoveStage(stage.id))} title={persisted && !canRemoveStage(stage.id) ? "Mova as oportunidades antes de mudar o tipo da etapa" : undefined} onChange={event => changeKind(stage.id, event.target.value as PipelineStageKind)}>
                <option value="open">Em andamento</option>
                <option value="closed">Encerrada sem venda</option>
                <option value="won" disabled={persisted && kind !== "won" || draftStages.some(item => item.id !== stage.id && pipelineStageKind(item) === "won")}>Venda ganha</option>
                <option value="lost" disabled={persisted && kind !== "lost" || draftStages.some(item => item.id !== stage.id && pipelineStageKind(item) === "lost")}>Venda perdida</option>
              </CrmSelect>
            </label>
            {persisted && ["won", "lost"].includes(kind) ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">O resultado é preservado. Você pode mudar o nome e a posição desta etapa.</p> : null}
            {kind === "open" ? <label className="mt-3 block text-xs font-medium">Prazo de atendimento, em horas
              <CrmInput
                type="number"
                value={stage.slaHours ?? ""}
                onChange={(event) => updateDraftStage(stage.id, { slaHours: event.target.value ? Number(event.target.value) : null })}
                min={0}
                max={720}
                aria-label={`Prazo em horas de ${stage.label}`}
                placeholder="Prazo em horas"
                className="w-full"
              />
            </label> : null}
            <label className="mt-3 block text-xs font-medium">Objetivo da etapa
            <CrmInput
              value={stage.description}
              onChange={(event) => updateDraftStage(stage.id, { description: event.target.value })}
              aria-label="Descrição comercial"
              placeholder="Descrição comercial"
              className="mt-1 w-full"
              maxLength={180}
            />
            </label>
          </div>
        ); })}
      </fieldset>
    </CrmPanel>
    </section>
  );
}
