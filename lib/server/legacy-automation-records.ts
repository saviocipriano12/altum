import { FieldValue } from "firebase-admin/firestore";
import { isDeepStrictEqual } from "node:util";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { withCommercialTaskIndex } from "@/lib/crm-task-index";
import { normalizeAutomationDoc, type TenantAutomationAction } from "@/lib/server/automations";
import { assertAutomationOperationalAuthority } from "@/lib/server/automation-operational-authority";
import { AutomationInternalEffectAuthorizationError } from "@/lib/server/automation-internal-effect";

/** Legacy records have no causal replay receipt. Preserve that limitation,
 * while binding each actual mutation to current tenant/config/source authority. */
export async function commitLegacyAutomationRecords(input: {
  tenantId: string; leadId: string; automationId: string; automationName: string; trigger: string;
  action: TenantAutomationAction; leadName: string; leadPriority: string;
  actorId?: string | null; actorName?: string | null; scheduledJobId?: string; schedulerClaimToken?: string;
}) {
  const { action } = input;
  if (!["create_task", "follow_up", "alert_human", "add_note"].includes(action.type)) throw new AutomationInternalEffectAuthorizationError("Efeito legado sem contrato de registros.");
  const taskRef = adminDb.collection("lead_tasks").doc(), noteRef = adminDb.collection("lead_notes").doc();
  return adminDb.runTransaction(async tx => {
    await assertAutomationOperationalAuthority(input.tenantId, tx);
    const [lead, config] = await Promise.all([tx.get(adminDb.collection("leads").doc(input.leadId)), tx.get(adminDb.collection("automations").doc(input.automationId))]);
    const row = config.data();
    if (!lead.exists || lead.data()?.tenantId !== input.tenantId || !row || row.tenantId !== input.tenantId || row.enabled === false || row.status === "paused") throw new AutomationInternalEffectAuthorizationError("Fonte/configuracao do efeito legado revogada.");
    const plan = normalizeAutomationDoc(input.automationId, row);
    if (plan.trigger !== input.trigger || !plan.actions.some(candidate => isDeepStrictEqual(candidate, action))) throw new AutomationInternalEffectAuthorizationError("Plano do efeito legado alterado.");
    if (input.scheduledJobId) {
      const source = await tx.get(adminDb.collection("jobs").doc(input.scheduledJobId)), scheduled = source.data();
      if (!scheduled || scheduled.type !== "automation_scheduled_action" || scheduled.tenantId !== input.tenantId || scheduled.leadId !== input.leadId ||
          scheduled.automationId !== input.automationId || scheduled.status !== "processing" || !input.schedulerClaimToken || scheduled.claimToken !== input.schedulerClaimToken ||
          typeof scheduled.leaseUntil?.toMillis !== "function" || scheduled.leaseUntil.toMillis() <= Date.now() || !isDeepStrictEqual(scheduled.action, action)) throw new AutomationInternalEffectAuthorizationError("Agendamento do efeito legado revogado.");
    }
    const dueInHours = Math.max(0, Math.min(24 * 30, Number(action.dueInHours || 0))), due = dueInHours ? new Date(Date.now() + dueInHours * 3600000) : null;
    const stamps = { createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    const taskBase = { tenantId: input.tenantId, leadId: input.leadId, status: "pending", source: "tenant_automation", automationId: input.automationId,
      automationName: input.automationName, createdBy: input.actorId || "automation", createdByName: input.actorName || input.automationName, ...stamps };
    const noteBase = { tenantId: input.tenantId, leadId: input.leadId, text: action.text, authorId: "automation", authorName: input.automationName, automationId: input.automationId, ...stamps };
    if ((action.type === "create_task" || action.type === "follow_up") && (action.title || action.type === "follow_up")) {
      const title = action.title || `Follow-up automatico para ${input.leadName}`;
      tx.create(taskRef, withCommercialTaskIndex({ ...taskBase, title, type: action.type === "follow_up" ? "follow_up" : action.taskType || "follow_up",
        priority: action.priority || input.leadPriority || "medium", dueAt: due, reasonCode: action.reasonCode || (action.type === "follow_up" ? "follow_up_due" : "automation_task") }));
      return { executed: true, event: { type: "automation_task_created", title: "Automacao criou tarefa", detail: title } };
    }
    if (action.type === "alert_human") {
      const title = action.title || `Handoff humano para ${input.leadName}`;
      tx.create(taskRef, withCommercialTaskIndex({ ...taskBase, title, type: "alerta_humano", priority: action.priority || "high", dueAt: due || new Date(),
        reasonCode: action.reasonCode || "human_alert", ownerUserId: action.ownerUserId || null, ownerName: action.ownerName || null }));
      if (action.text) tx.create(noteRef, { ...noteBase, reasonCode: action.reasonCode || "human_alert" });
      return { executed: true, event: { type: "automation_human_alerted", title: "Automacao alertou humano", detail: title } };
    }
    if (action.type === "add_note" && action.text) {
      tx.create(noteRef, noteBase);
      return { executed: true, event: { type: "automation_note_added", title: "Automacao adicionou nota", detail: action.text.slice(0, 240) } };
    }
    return { executed: false, event: null };
  });
}
