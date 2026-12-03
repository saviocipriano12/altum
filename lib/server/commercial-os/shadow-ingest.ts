import type { Firestore, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { recordRoutedCommercialEvent } from "./case-routing";
import { hasCertifiedCommercialOsExecution, isCommercialOsManaged } from "./activation-readiness";

export function commercialObservationEnabled(settings: FirebaseFirestore.DocumentData | undefined) {
  return isCommercialOsManaged(settings) ||
    (process.env.COMMERCIAL_OS_SHADOW_ENABLED === "1" && settings?.commercialOs?.shadowEnabled === true);
}

async function observationMode(tenantId: string, db: Firestore): Promise<"disabled" | "shadow" | "execution" | "suspended"> {
  const settings = await db.collection("tenant_settings").doc(tenantId).get();
  const data = settings.data();
  if (isCommercialOsManaged(data)) {
    if (data!.commercialOs.activation.status === "active" && process.env.COMMERCIAL_OS_EXECUTION_ENABLED === "1" &&
        await hasCertifiedCommercialOsExecution(tenantId, db)) return "execution";
    return "suspended";
  }
  return commercialObservationEnabled(data) ? "shadow" : "disabled";
}

/** Records an inbound event; execution-mode tenants also receive one durable work item. */
export async function observePersistedInboundMessage(
  input: { tenantId: string; chatId: string; messageId: string; admittedCertificateId?: string | null; requireHumanReview?: boolean;
    inboundSource?: { eventKey: string; createdAt: Timestamp; chatCreatedAt: Timestamp } },
  db: Firestore = adminDb,
): Promise<"disabled" | "created" | "duplicate" | { status: "queued"; caseId: string }> {
  const mode = await observationMode(input.tenantId, db);
  if (mode === "disabled") return "disabled";

  const result = await recordRoutedCommercialEvent({
    tenantId: input.tenantId,
    chatId: input.chatId,
    sourceId: `message:${input.messageId}`,
    kind: "customer_message",
    referenceId: input.messageId,
    queueWork: mode === "execution" || mode === "suspended",
    requireHumanReview: mode === "suspended" || input.requireHumanReview === true,
    ...(mode === "execution" ? { admittedCertificateId: input.admittedCertificateId } : {}),
    inboundSource: input.inboundSource,
  }, db);
  return mode === "execution" && !result.requiresHumanReview ? { status: "queued", caseId: result.caseId } : result.status;
}

export async function observePersistedOutboundMessage(
  input: { tenantId: string; chatId: string; messageId: string; kind: "human_message" | "assistant_message" | "automation_message" },
  db: Firestore = adminDb,
): Promise<"disabled" | "created" | "duplicate"> {
  const mode = await observationMode(input.tenantId, db);
  if (mode === "disabled") return "disabled";
  const result = await recordRoutedCommercialEvent({ tenantId: input.tenantId, chatId: input.chatId,
    sourceId: `message:${input.messageId}`, kind: input.kind, referenceId: input.messageId,
    humanTakeover: (mode === "execution" || mode === "suspended") && input.kind === "human_message" }, db);
  return result.status;
}
