export type CampaignRecipientStatus =
  | "scheduled" | "queued" | "paused" | "pending_confirmation"
  | "sent" | "delivered" | "read" | "skipped" | "failed" | "unavailable";

export type CampaignRecipientReason =
  | "phone_changed" | "contact_unavailable" | "compliance" | "delivery_failed";

export type CampaignRecipientException = {
  leadId: string;
  status: "skipped" | "failed";
  reason: CampaignRecipientReason;
};

export type CampaignRunResults = {
  tenantId: string;
  runId: string;
  campaignId: string;
  preflightExcluded: number | null;
  audienceKnown: boolean;
  recipients: Array<{
    id: string;
    name: string;
    status: CampaignRecipientStatus;
    reason: CampaignRecipientReason | null;
  }>;
};
