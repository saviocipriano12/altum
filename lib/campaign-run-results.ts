export type CampaignRecipientStatus =
  | "scheduled" | "queued" | "paused" | "cancelled" | "pending_confirmation"
  | "sent" | "delivered" | "read" | "skipped" | "failed" | "unavailable";

export type CampaignRecipientReason =
  | "phone_changed" | "contact_unavailable" | "compliance" | "delivery_failed" | "recovery_changed";

export type CampaignRecipientException = {
  leadId: string;
  status: "skipped" | "failed";
  reason: CampaignRecipientReason;
};

export type CampaignRecoverySource = { sourceCampaignId: string; sourceRunId: string };

const audienceExclusionLabels = {
  blockedByConsent: "Recusaram o recebimento",
  missingConsent: "Sem autorização registrada",
  blockedByFrequency: "Receberam campanha recentemente",
  missingPhone: "Sem WhatsApp válido",
  duplicatePhone: "Com número repetido",
} as const;

export type CampaignAudienceExclusions = Record<keyof typeof audienceExclusionLabels, number>;

export function campaignAudienceExclusionRows(counts: CampaignAudienceExclusions) {
  return (Object.keys(audienceExclusionLabels) as Array<keyof CampaignAudienceExclusions>)
    .map(key => ({ label: audienceExclusionLabels[key], value: counts[key] }))
    .filter(item => item.value > 0);
}

export function isCampaignRecordId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 180 &&
    value.trim() === value && !value.includes("/");
}

export function readCampaignRecoverySource(value: unknown): CampaignRecoverySource | null {
  if (!value || typeof value !== "object") return null;
  const { sourceCampaignId, sourceRunId } = value as Record<string, unknown>;
  if (!isCampaignRecordId(sourceCampaignId) || !isCampaignRecordId(sourceRunId)) return null;
  return { sourceCampaignId, sourceRunId };
}

export function confirmedCampaignFailureNumber(receipt: Record<string, unknown> | undefined, scope: {
  tenantId: string; campaignId: string; runId: string; leadId: string;
}) {
  if (!receipt || receipt.tenantId !== scope.tenantId || receipt.campaignId !== scope.campaignId ||
    receipt.runId !== scope.runId || receipt.leadId !== scope.leadId || receipt.status !== "failed" ||
    (receipt.deliveryStatus != null && receipt.deliveryStatus !== "failed") || isCampaignComplianceBlockCode(receipt.deliveryErrorCode)) return null;
  return typeof receipt.phone === "string" && /^\d{10,15}$/.test(receipt.phone) ? receipt.phone : null;
}

export function isCampaignComplianceBlockCode(code: unknown) {
  return code === "CONTACT_OPT_OUT" || code === "CAMPAIGN_CONTACT_BLOCKED";
}

export type CampaignRunResults = {
  tenantId: string;
  runId: string;
  campaignId: string;
  campaignName: string;
  preflightExcluded: number | null;
  preflightExclusions: CampaignAudienceExclusions | null;
  audienceKnown: boolean;
  cancelled: boolean;
  cancelScheduledAt: string | null;
  recovery: { eligibleCount: number; started: boolean } | null;
  recipients: Array<{
    id: string;
    name: string;
    status: CampaignRecipientStatus;
    reason: CampaignRecipientReason | null;
  }>;
};

export type ScheduledCampaignRun = {
  runId: string;
  campaignId: string;
  campaignName: string;
  scheduledAt: string | null;
  due: boolean;
};

export function scheduledCampaignsHref(tenantId: string, run?: Pick<ScheduledCampaignRun, "campaignId" | "runId">) {
  const params = new URLSearchParams({ tenantId });
  if (run) {
    params.set("campanha", run.campaignId);
    params.set("envio", run.runId);
  }
  return `/cliente/painel/disparos/agendados?${params}`;
}
