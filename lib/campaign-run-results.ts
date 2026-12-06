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

export function readCampaignRecoverySource(value: unknown): CampaignRecoverySource | null {
  if (!value || typeof value !== "object") return null;
  const { sourceCampaignId, sourceRunId } = value as Record<string, unknown>;
  if (typeof sourceCampaignId !== "string" || typeof sourceRunId !== "string" ||
    ![sourceCampaignId, sourceRunId].every(id => id.length > 0 && id.length <= 180 && id.trim() === id && !id.includes("/"))) return null;
  return { sourceCampaignId, sourceRunId };
}

export function confirmedCampaignFailureNumber(receipt: Record<string, unknown> | undefined, scope: {
  tenantId: string; campaignId: string; runId: string; leadId: string;
}) {
  if (!receipt || receipt.tenantId !== scope.tenantId || receipt.campaignId !== scope.campaignId ||
    receipt.runId !== scope.runId || receipt.leadId !== scope.leadId || receipt.status !== "failed" ||
    (receipt.deliveryStatus != null && receipt.deliveryStatus !== "failed")) return null;
  return typeof receipt.phone === "string" && /^\d{10,15}$/.test(receipt.phone) ? receipt.phone : null;
}

export type CampaignRunResults = {
  tenantId: string;
  runId: string;
  campaignId: string;
  preflightExcluded: number | null;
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
