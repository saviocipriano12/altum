"use client";

import { useEffect, useId, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { getPipelineStageLabel, normalizePipelineStageId, type PipelineStageDefinition } from "@/lib/pipeline";
import { inboxStageChoices, inboxStageConfirmation } from "@/lib/inbox-stage-change";
import styles from "./conversations.module.css";

export function ConversationStageControl({ tenantId, leadId, currentStage, stages, loading, error, ready, canMove, onReload, onChanged }: {
  tenantId: string; leadId: string; currentStage: string; stages: PipelineStageDefinition[];
  loading: boolean; error: boolean; ready: boolean; canMove: boolean;
  onReload: () => Promise<void>; onChanged: () => Promise<void>;
}) {
  const id = useId();
  const select = useRef<HTMLSelectElement>(null);
  const pending = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => controller.abort(); }, []);
  const current = normalizePipelineStageId(currentStage);
  const config = JSON.stringify(stages);
  const [intent, setIntent] = useState<{ from: string; to: string; config: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const confirmation = intent && intent.from === current && intent.config === config ? intent : null;
  const blocked = !canMove || !ready || loading || error || saving;

  async function move(to: string) {
    if (blocked || pending.current || to === current || !stages.some(stage => stage.id === to)) return;
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted) return;
    pending.current = true;
    setSaving(true); setIntent(null); setFeedback(null);
    let accepted = false;
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string; code?: string }>(signal => authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(leadId)}/stage`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.any([signal, controller.signal]),
        body: JSON.stringify({ stage: to, expectedStage: current }),
      }));
      if (controller.signal.aborted) return;
      if (!response.ok || payload.error) {
        const message = payload.code === "lead_stage_changed" ? "Outra pessoa mudou a etapa. Confira a situação atual antes de tentar novamente."
          : payload.code === "stage_context_missing" ? "Complete os dados de contato e a qualificação no CRM antes de avançar."
            : payload.code === "invalid_pipeline_stage" ? "Esta etapa saiu do funil da empresa. Confira as etapas atualizadas."
            : "Não foi possível mudar a etapa. Confira o funil e os dados da oportunidade.";
        setFeedback({ error: true, text: message });
        await Promise.allSettled([onReload(), onChanged()]);
        return;
      }
      accepted = true;
      await onChanged();
      if (!controller.signal.aborted) setFeedback({ error: false, text: "Etapa atualizada." });
    } catch {
      if (!controller.signal.aborted) {
        setFeedback({ error: true, text: accepted ? "Etapa salva. Atualize a ficha para conferir."
          : "Não foi possível confirmar a alteração. Atualize a ficha antes de tentar novamente." });
        await Promise.allSettled([onChanged()]);
      }
    } finally {
      pending.current = false;
      if (!controller.signal.aborted) { setSaving(false); select.current?.focus({ preventScroll: true }); }
    }
  }

  return <div>
    <label htmlFor={id}>Etapa do funil</label>
    <select ref={select} id={id} data-inbox-stage-control value={current} disabled={blocked} aria-describedby={`${id}-status`}
      className="min-h-11 w-full min-w-0" onChange={event => {
        const to = event.target.value;
        if (to === current) return;
        setFeedback(null);
        if (inboxStageConfirmation(current, to, stages)) setIntent({ from: current, to, config });
        else void move(to);
      }}>
      {inboxStageChoices(stages, current).map(stage => <option key={stage.id} value={stage.id} disabled={stage.disabled}>{stage.label}</option>)}
    </select>
    <div id={`${id}-status`} aria-live="polite" aria-atomic="true" className={styles.hint}>
      {saving ? "Salvando etapa…" : loading ? "Carregando etapas da empresa…" : error ? "Não foi possível consultar o funil. Atualize as etapas para continuar."
        : !ready ? "Etapa registrada na oportunidade." : feedback?.text}
    </div>
    {error && <button type="button" className={`${styles.textButton} min-h-11`} onClick={() => void onReload()}>Atualizar etapas</button>}
    {feedback?.error && !saving && <button type="button" className={`${styles.textButton} min-h-11`} onClick={() => void onChanged()}>Atualizar ficha</button>}
    {confirmation && <div className="mt-2 rounded-lg border border-[var(--cliente-border)] p-3" role="group" aria-label="Confirmar mudança de etapa">
      <p className="text-sm break-words">De {getPipelineStageLabel(confirmation.from, stages)} para {getPipelineStageLabel(confirmation.to, stages)}.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={`${styles.primaryButton} min-h-11`} disabled={blocked} onClick={() => void move(confirmation.to)}>{inboxStageConfirmation(confirmation.from, confirmation.to, stages)}</button>
        <button type="button" className={`${styles.textButton} min-h-11`} disabled={saving} onClick={() => { setIntent(null); select.current?.focus(); }}>Cancelar</button>
      </div>
    </div>}
  </div>;
}
