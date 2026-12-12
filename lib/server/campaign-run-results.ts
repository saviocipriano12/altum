import { adminDb } from "@/app/lib/server/firebase-admin";
import { confirmedCampaignFailureNumber, isCampaignComplianceBlockCode, isCampaignRecordId, type CampaignRecipientException, type CampaignRecipientResponse, type CampaignRunResults, type ScheduledCampaignRun } from "@/lib/campaign-run-results";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { isConversationMessageId } from "@/lib/conversation-source-link";
import { canAccessAssignedCommercialRecord } from "@/lib/commercial-record-access";
import { currentChatAuthority, loadCurrentChatChannels } from "./current-chat-authority";
import { observationSnapshotVersion } from "./crm/observation-receipt-identity";
import type { TenantMembership } from "./tenant";
import { isFutureCampaignRun, readCampaignRunPlan } from "./campaign-run-admission";
import { campaignDeliveryId } from "./campaign-recipient-contract";
import { readTimestampMs } from "./whatsapp-compliance";

function documentId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 180 && !value.includes("/");
}

function displayName(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 160) : "";
}

export async function listScheduledCampaignRuns(tenantId: string): Promise<ScheduledCampaignRun[]> {
  const snapshot = await adminDb.collection("outbound_campaign_runs")
    .where("tenantId", "==", tenantId)
    .where("status", "==", "scheduled")
    .select("campaignId", "campaignName", "scheduledAt")
    .get();
  const now = Date.now();
  const items: ScheduledCampaignRun[] = snapshot.docs.flatMap(doc => {
    const { campaignId, campaignName, scheduledAt } = doc.data();
    if (!isCampaignRecordId(campaignId) || !isCampaignRecordId(doc.id)) return [];
    const time = readTimestampMs(scheduledAt);
    const date = time === null ? null : new Date(time);
    return [{
      runId: doc.id, campaignId,
      campaignName: displayName(campaignName) || "Campanha sem nome",
      scheduledAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null,
      due: time !== null && time <= now,
    }];
  });
  return items.sort((left, right) => (left.scheduledAt ?? "~").localeCompare(right.scheduledAt ?? "~") || left.runId.localeCompare(right.runId));
}

type Outcome = Pick<CampaignRunResults["recipients"][number], "status" | "reason">;

function receiptOutcome(receipt: FirebaseFirestore.DocumentData | undefined): Outcome | null {
  if (!receipt) return null;
  const state = receipt.deliveryStatus || receipt.status;
  const accepted = Boolean(receipt.metaMessageId || readTimestampMs(receipt.sentAt));
  if (!accepted && (state === "skipped" || state === "failed") && isCampaignComplianceBlockCode(receipt.deliveryErrorCode)) {
    return { status: "skipped", reason: "compliance" };
  }
  if (state === "failed") return { status: "failed", reason: "delivery_failed" };
  if (state === "pending_confirmation" || state === "confirmation_pending") return { status: "pending_confirmation", reason: null };
  if (state === "queued") return { status: "queued", reason: null };
  if (!accepted) return null;
  if (state === "delivered" || state === "read") return { status: state, reason: null };
  if (state === "sent") return { status: "sent", reason: null };
  return null;
}

function campaignResponse(receipt: FirebaseFirestore.DocumentData | undefined): CampaignRecipientResponse | undefined {
  const kind = receipt?.responseAttribution;
  const at = readTimestampMs(receipt?.respondedAt);
  if ((kind !== "quoted" && kind !== "conversation") || at === null) return undefined;
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return undefined;
  return { kind, at: date.toISOString() };
}

async function accessibleReplyChats(tenantId: string, receipts: Iterable<FirebaseFirestore.DocumentData>, viewer?: TenantMembership) {
  if (viewer?.tenantId !== tenantId || viewer.status !== "active") return new Map<string, string>();
  const ids = new Set<string>();
  for (const receipt of receipts) {
    const id = commercialRecordId(receipt.chatId);
    if (id && campaignResponse(receipt) && isConversationMessageId(receipt.responseMessageId)) ids.add(id);
  }
  if (!ids.size) return new Map<string, string>();
  const chats = await adminDb.getAll(...[...ids].map(id => adminDb.collection("chats").doc(id)), { fieldMask: [
    "tenantId", "channelId", "channelScope", "channelOwnerUserId", "ownerId", "ownerUserId", "assignedTo", "assignedUserId", "responsavelId",
    "status", "deletedAt", "mergedIntoChatId",
  ] });
  const channels = await loadCurrentChatChannels(tenantId, chats.filter(doc => doc.exists).map(doc => doc.data()!));
  const accessible = new Map<string, string>();
  for (const doc of chats) {
    const data = doc.data();
    const chat = data && currentChatAuthority(tenantId, data, channels);
    if (chat && !chat.deletedAt && !chat.mergedIntoChatId && chat.status !== "merged" &&
        canAccessAssignedCommercialRecord(viewer, viewer.userId, chat)) {
      accessible.set(doc.id, observationSnapshotVersion(doc.createTime));
    }
  }
  return accessible;
}

export async function getCampaignRunResults(
  input: { tenantId: string; campaignId: string; runId: string },
  { includeRecipientNames = true, responseViewer }: { includeRecipientNames?: boolean; responseViewer?: TenantMembership } = {},
): Promise<CampaignRunResults | null> {
  const { tenantId, campaignId, runId } = input;
  if (![tenantId, campaignId, runId].every(documentId)) return null;
  const run = (await adminDb.collection("outbound_campaign_runs").doc(runId).get()).data();
  if (!run || run.tenantId !== tenantId || run.campaignId !== campaignId) return null;
  const plan = readCampaignRunPlan(run);
  const leadIds = plan?.jobs.flatMap(job => job.leadIds) || [];
  const batchRefs = plan?.jobs.map((_, index) => adminDb.collection("outbound_campaign_jobs").doc(`${runId}_${index}`)) || [];
  const cancelled = run.status === "cancelled";
  const activeRun = !cancelled && !["completed", "failed"].includes(run.status);
  const deliveries = adminDb.collection("outbound_campaign_deliveries");
  const receiptFields = ["tenantId", "runId", "campaignId", "leadId", "status", "deliveryStatus", "deliveryErrorCode", "metaMessageId", "sentAt", "phone"];
  if (includeRecipientNames) receiptFields.push("leadName", "respondedAt", "responseAttribution", "chatId",
    "responseMessageId", "responseMessageGeneration", "responseChatGeneration");

  const [receipts, batches, leads] = await Promise.all([
    plan ? adminDb.getAll(...leadIds.map(id => deliveries.doc(campaignDeliveryId(tenantId, runId, id))), { fieldMask: receiptFields })
      : deliveries.where("tenantId", "==", tenantId).where("runId", "==", runId)
        .select(...receiptFields).limit(500).get().then(result => result.docs),
    batchRefs.length ? adminDb.getAll(...batchRefs, { fieldMask: [
      "tenantId", "runId", "campaignId", "admissionPlanHash", "status", "dueAt", "pendingLeadIds",
      "recipientExceptions",
    ] }) : [],
    includeRecipientNames && leadIds.length
      ? adminDb.getAll(...leadIds.map(id => adminDb.collection("leads").doc(id)), { fieldMask: ["tenantId", "nome"] }) : [],
  ]);
  const receiptByLead = new Map<string, FirebaseFirestore.DocumentData>();
  for (const doc of receipts) {
    const record = doc.data();
    if (record?.tenantId === tenantId && record.runId === runId && record.campaignId === campaignId && documentId(record.leadId) &&
      (!plan || doc.id === campaignDeliveryId(tenantId, runId, record.leadId))) {
      receiptByLead.set(record.leadId, record);
    }
  }
  const batchById = new Map(batches.map(batch => [batch.id, batch.data()]));
  const accessible = await accessibleReplyChats(tenantId, receiptByLead.values(), responseViewer);
  const names = new Map(leads.filter(lead => lead.get("tenantId") === tenantId).map(lead => [lead.id, displayName(lead.get("nome"))]));

  const row = (id: string, receipt: FirebaseFirestore.DocumentData | undefined, outcome: Outcome) => {
    const response = campaignResponse(receipt);
    const chatGeneration = accessible.get(receipt?.chatId);
    if (response && receipt && chatGeneration && chatGeneration === receipt.responseChatGeneration &&
        isConversationMessageId(receipt.responseMessageId) && typeof receipt.responseMessageGeneration === "string" &&
        /^\d{12}:\d{9}$/.test(receipt.responseMessageGeneration)) {
      response.reference = { chatId: receipt.chatId, messageId: receipt.responseMessageId, generation: receipt.responseMessageGeneration };
    }
    return { id, name: displayName(receipt?.leadName) || names.get(id) || "Contato sem nome", ...outcome,
      ...(response ? { response } : {}) };
  };
  const now = Date.now();
  const recipients = plan ? plan.jobs.flatMap((planned, index) => {
    const stored = batchById.get(`${runId}_${index}`);
    const batch = stored?.tenantId === tenantId && stored.runId === runId && stored.campaignId === campaignId &&
      stored.admissionPlanHash === run.admissionPlanHash ? stored : undefined;
    const exceptions = new Map<string, CampaignRecipientException>();
    if (Array.isArray(batch?.recipientExceptions)) {
      for (const candidate of batch.recipientExceptions) {
        if (!candidate || !documentId(candidate.leadId)) continue;
        if ((candidate.status === "skipped" && ["phone_changed", "contact_unavailable", "compliance", "recovery_changed"].includes(candidate.reason)) ||
          (candidate.status === "failed" && candidate.reason === "delivery_failed")) exceptions.set(candidate.leadId, candidate);
      }
    }
    const pending = new Set<string>(Array.isArray(batch?.pendingLeadIds) ? batch.pendingLeadIds : []);
    const dueAt = (batch?.status === "processing" ? null : readTimestampMs(batch?.dueAt)) ?? new Date(planned.dueAt).getTime();
    const waiting = batch ? ["staging", "ready", "processing"].includes(batch.status) : activeRun && run.activationComplete !== true;

    return planned.leadIds.map(id => {
      const receipt = receiptByLead.get(id);
      const confirmed = receiptOutcome(receipt);
      if (confirmed) return row(id, receipt, confirmed);
      const exception = exceptions.get(id);
      if (exception) return row(id, receipt, { status: exception.status, reason: exception.reason });
      const status = pending.has(id) ? "pending_confirmation"
        : cancelled ? "cancelled" : batch?.status === "paused" && activeRun ? "paused"
          : waiting && activeRun ? (dueAt > now ? "scheduled" : "queued")
            : "unavailable";
      return row(id, receipt, { status, reason: null });
    });
  }) : Array.from(receiptByLead, ([id, receipt]) => row(id, receipt, receiptOutcome(receipt) || { status: "unavailable", reason: null }));

  const recovery = plan && !plan.campaign.recovery && !activeRun && !cancelled
    ? {
        eligibleCount: leadIds.filter(leadId => confirmedCampaignFailureNumber(receiptByLead.get(leadId), { ...input, leadId })).length,
        started: Boolean(run.recoveryRunId),
      }
    : null;
  return {
    tenantId, runId, campaignId, campaignName: displayName(run.campaignName) || displayName(plan?.campaign.name),
    preflightExcluded: plan?.summary.skipped ?? null, preflightExclusions: plan?.audienceExclusions ?? null,
    audienceKnown: Boolean(plan),
    cancelled, cancelScheduledAt: plan && isFutureCampaignRun(run, plan) ? plan.scheduledAt : null, recovery, recipients,
  };
}
