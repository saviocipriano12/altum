import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getTenantCapabilities, type TenantMembership } from "@/lib/server/tenant";
import { humanObservationJobRef } from "./observation-job";
import { commercialWorkflowPatch } from "./case-workflow";
import { commercialOsActivationRefs, isCertifiedCommercialOsExecution, isCommercialOsSuspended } from "./activation-readiness";
import { operatingPlanRefs } from "./operating-plan";

function hash(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function id(value: string, field: string) {
  const result = value.trim();
  if (!result || result.length > 240 || result.includes("/")) throw new Error(`invalid_${field}`);
  return result;
}

/** Pauses a routed AI case before a human call to the messaging provider. */
export async function beginHumanCommercialReply(input: {
  tenantId: string; chatId: string; messageId: string; actorId: string;
}, db: Firestore = adminDb): Promise<"disabled" | "unrouted" | "created" | "duplicate"> {
  const tenantId = id(input.tenantId, "tenant_id"), chatId = id(input.chatId, "chat_id");
  const messageId = id(input.messageId, "message_id"), actorId = id(input.actorId, "actor_id");
  const routeRef = db.collection("commercial_conversation_routes_v1").doc(hash(tenantId, chatId));
  const settingsRef = db.collection("tenant_settings").doc(tenantId);
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1" &&
      !isCommercialOsSuspended((await settingsRef.get()).data())) return "disabled";
  const chatRef = db.collection("chats").doc(chatId);
  const memberRef = db.collection("tenant_users").doc(`${tenantId}_${actorId}`);
  const planHeadRef = operatingPlanRefs(db, tenantId).headRef;
  const activationHeadRef = commercialOsActivationRefs(db, tenantId).headRef;
  return db.runTransaction(async (tx) => {
    const [settings, route, chat, memberSnapshot, planHead, activation] = await Promise.all([
      tx.get(settingsRef), tx.get(routeRef), tx.get(chatRef), tx.get(memberRef),
      tx.get(planHeadRef), tx.get(activationHeadRef),
    ]);
    const config = settings.data();
    if (!isCommercialOsSuspended(config) && !isCertifiedCommercialOsExecution({ settings: config, planHead: planHead.data(),
      activation: activation.data() })) return "disabled";
    if (chat.data()?.tenantId !== tenantId) throw new Error("human_reply_chat_scope_conflict");
    if (!route.exists) return "unrouted";
    const routed = route.data()!;
    if (routed.tenantId !== tenantId || routed.chatId !== chatId ||
        typeof routed.activeCaseId !== "string" || !routed.activeCaseId) {
      throw new Error("human_reply_route_conflict");
    }
    const member = memberSnapshot.data();
    const membership = { role: member?.role, status: member?.status,
      capabilities: Array.isArray(member?.capabilities) ? member.capabilities : [],
      capabilitiesConfigured: Boolean(member && Object.prototype.hasOwnProperty.call(member, "capabilities")),
    } as Pick<TenantMembership, "role" | "status" | "capabilities" | "capabilitiesConfigured">;
    if (member?.tenantId !== tenantId || member.userId !== actorId ||
        !["client_owner", "client_admin", "client_agent"].includes(member.role) ||
        !getTenantCapabilities(membership).includes("respond_inbox")) {
      throw new Error("human_reply_actor_unavailable");
    }
    const caseId = id(routed.activeCaseId, "case_id");
    const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
    const sourceId = `human_reply_intent:${messageId}`;
    const eventRef = caseRef.collection("events").doc(hash(sourceId));
    const [caseSnapshot, eventSnapshot] = await Promise.all([tx.get(caseRef), tx.get(eventRef)]);
    const current = caseSnapshot.data();
    if (!current || current.tenantId !== tenantId || current.caseId !== caseId ||
        current.primaryChatId !== chatId || current.routeActive !== true ||
        !Number.isSafeInteger(current.version) || current.version < 1) {
      throw new Error("human_reply_case_conflict");
    }
    if (eventSnapshot.exists) {
      const event = eventSnapshot.data();
      if (event?.tenantId !== tenantId || event.caseId !== caseId || event.sourceId !== sourceId ||
          event.actorId !== actorId || event.referenceId !== messageId) throw new Error("human_reply_intent_conflict");
      return "duplicate";
    }
    const now = FieldValue.serverTimestamp(), version = current.version + 1;
    const jobRef = humanObservationJobRef({ tenantId, messageId }, db);
    tx.update(caseRef, { version, owner: null, humanOverride: true,
      ...commercialWorkflowPatch({ state: "awaiting_human", caseVersion: version,
        sourceKind: "event", sourceId }),
      lastHandoffTransferId: FieldValue.delete(), updatedAt: now });
    tx.create(eventRef, { tenantId, caseId, sourceId, kind: "system_event", referenceId: messageId,
      actorId, reason: "human_reply_started", version, createdAt: now });
    tx.create(jobRef, { tenantId, chatId, messageId, kind: "human_message", status: "pending",
      attempts: 0, dueAtMs: Date.now() + 30_000, createdAt: now, updatedAt: now });
    return "created";
  });
}
