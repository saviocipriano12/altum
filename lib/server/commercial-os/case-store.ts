import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { buildManualQueuePatch } from "@/lib/server/chat-operations";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";
import { assertAutomaticContactConsent } from "@/lib/server/contact-delivery-consent";
import { getTenantCapabilities, type TenantMembership } from "@/lib/server/tenant";
import { canAccessAssignedCommercialRecord, hasTeamWideCommercialAccess } from "@/lib/commercial-record-access";
import { commercialOsActivationRefs, isCertifiedCommercialOsExecution } from "./activation-readiness";
import { prepareCommercialHandoffNotice } from "./handoff-notice";
import { getOperatingPlanReturnAgent, operatingPlanRefs, type OperatingPlanVersion } from "./operating-plan";
import type { CommercialHandoffPacket } from "./handoff-packet";
import { readCurrentHandoffSources } from "./handoff-evidence";
import { commercialWorkflowPatch, type CommercialCaseWorkflow } from "./case-workflow";
import { matchesCommercialCrmBinding, readCommercialCrmBinding, type CommercialCrmBinding } from "./crm-fields";

export type CaseOwner = { kind: "human" | "agent"; id: string };
export type CaseEventKind = "customer_message" | "human_message" | "assistant_message" | "automation_message" | "system_event";

export type CommercialCase = {
  tenantId: string;
  caseId: string;
  version: number;
  owner: CaseOwner | null;
  crmBinding?: CommercialCrmBinding;
  primaryChatId?: string;
  humanOverride?: boolean;
  workflow?: CommercialCaseWorkflow;
  lastHandoffTransferId?: string;
  agentReturn?: { transferId: string; caseVersion: number; returnedAt: unknown };
  createdAt: unknown;
  updatedAt: unknown;
};

export type RecordedEvent = {
  tenantId: string;
  caseId: string;
  sourceId: string;
  kind: CaseEventKind;
  referenceId: string;
  version: number;
  requiresHumanReview?: true;
  lateProjection?: true;
  crmBinding?: CommercialCrmBinding;
  createdAt: unknown;
};

function identifier(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 240 || trimmed.includes("/")) throw new Error(`invalid_${field}`);
  return trimmed;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function caseRef(db: Firestore, tenantId: string, caseId: string) {
  return db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
}

function checkedCase(data: FirebaseFirestore.DocumentData | undefined, tenantId: string, caseId: string): CommercialCase | null {
  if (!data) return null;
  if (data.tenantId !== tenantId || data.caseId !== caseId) throw new Error("case_scope_conflict");
  if (!Number.isSafeInteger(data.version) || data.version < 1) throw new Error("invalid_case_version");
  return data as CommercialCase;
}

export async function getCommercialCase(
  input: { tenantId: string; caseId: string },
  db: Firestore = adminDb,
): Promise<CommercialCase | null> {
  const tenantId = identifier(input.tenantId, "tenant_id");
  const caseId = identifier(input.caseId, "case_id");
  return checkedCase((await caseRef(db, tenantId, caseId).get()).data(), tenantId, caseId);
}

/** Records a source event once. No external side effect belongs in this transaction. */
export async function recordCommercialEvent(
  input: { tenantId: string; caseId: string; sourceId: string; kind: CaseEventKind; referenceId: string;
    acceptedAtCaseVersion?: number },
  db: Firestore = adminDb,
): Promise<{ status: "created" | "duplicate"; event: RecordedEvent; caseVersion: number }> {
  const tenantId = identifier(input.tenantId, "tenant_id");
  const caseId = identifier(input.caseId, "case_id");
  const sourceId = identifier(input.sourceId, "source_id");
  const referenceId = identifier(input.referenceId, "reference_id");
  if (!["customer_message", "human_message", "assistant_message", "automation_message", "system_event"].includes(input.kind)) throw new Error("invalid_event_kind");
  const ref = caseRef(db, tenantId, caseId);
  const eventRef = ref.collection("events").doc(digest(sourceId));
  const claimRef = db.collection("commercial_source_claims_v1").doc(digest(tenantId, sourceId));
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, eventSnapshot, claimSnapshot] = await Promise.all([tx.get(ref), tx.get(eventRef), tx.get(claimRef)]);
    const current = checkedCase(caseSnapshot.data(), tenantId, caseId);
    const claimed = claimSnapshot.data();
    if (claimed && (claimed.tenantId !== tenantId || claimed.caseId !== caseId || claimed.sourceId !== sourceId)) {
      throw new Error("source_case_conflict");
    }
    if (eventSnapshot.exists) {
      const event = eventSnapshot.data() as RecordedEvent;
      if (event.tenantId !== tenantId || event.caseId !== caseId || event.sourceId !== sourceId ||
          event.kind !== input.kind || event.referenceId !== referenceId) throw new Error("source_event_conflict");
      return { status: "duplicate" as const, event, caseVersion: current?.version ?? event.version };
    }
    const version = (current?.version ?? 0) + 1;
    const now = FieldValue.serverTimestamp();
    const lateProjection = input.kind === "assistant_message" && input.acceptedAtCaseVersion !== undefined &&
      current !== null && current.version > input.acceptedAtCaseVersion;
    const event: RecordedEvent = { tenantId, caseId, sourceId, kind: input.kind, referenceId, version, createdAt: now,
      ...(lateProjection ? { lateProjection: true } : {}) };
    const workflowState = input.kind === "customer_message"
      ? current?.owner?.kind === "human" || current?.humanOverride ? "awaiting_human" : "triage"
      : input.kind === "human_message" || input.kind === "assistant_message" || input.kind === "automation_message"
        ? "awaiting_customer" : current?.workflow?.state || "triage";
    const workflow = lateProjection && current.workflow
      ? commercialWorkflowPatch({ ...current.workflow, caseVersion: version })
      : commercialWorkflowPatch({ state: workflowState, caseVersion: version, sourceKind: "event", sourceId });
    if (current) tx.update(ref, { version, updatedAt: now, ...workflow });
    else tx.create(ref, { tenantId, caseId, version, owner: null, ...workflow,
      createdAt: now, updatedAt: now });
    tx.create(eventRef, event);
    if (!claimed) tx.create(claimRef, { tenantId, caseId, sourceId, kind: input.kind, referenceId, createdAt: now });
    return { status: "created" as const, event, caseVersion: version };
  });
}

/** Ownership uses an expected case version so stale workers cannot take over a conversation. */
export async function readCommercialHandoffRecipient(tx: FirebaseFirestore.Transaction, db: Firestore,
  tenantId: string, userId: string, chat: FirebaseFirestore.DocumentData, lead?: FirebaseFirestore.DocumentData) {
  const [memberSnap, userSnap] = await Promise.all([
    tx.get(db.collection("tenant_users").doc(`${tenantId}_${userId}`)),
    tx.get(db.collection("users").doc(userId)),
  ]);
  const alternate = memberSnap.exists ? null : await tx.get(db.collection("tenant_users")
    .where("tenantId", "==", tenantId).where("userId", "==", userId).limit(1));
  const member = memberSnap.data() ?? alternate?.docs[0]?.data();
  const user = userSnap.data();
  const membership = { role: member?.role, status: member?.status,
    capabilities: Array.isArray(member?.capabilities) ? member.capabilities : [],
    capabilitiesConfigured: Boolean(member && Object.prototype.hasOwnProperty.call(member, "capabilities")),
  } as Pick<TenantMembership, "role" | "status" | "capabilities" | "capabilitiesConfigured">;
  if (member?.tenantId !== tenantId || member.userId !== userId ||
      !["client_owner", "client_admin", "client_agent"].includes(member.role) ||
      !getTenantCapabilities(membership).includes("respond_inbox") || user?.status === "blocked") {
    throw new Error("handoff_recipient_unavailable");
  }
  if (lead && (lead.tenantId !== tenantId || !canAccessAssignedCommercialRecord(membership as TenantMembership, userId, lead))) {
    throw new Error("handoff_recipient_unavailable");
  }
  if (typeof chat.channelId === "string" && chat.channelId) {
    const channel = (await tx.get(db.collection("tenant_channels").doc(chat.channelId))).data();
    if (channel?.tenantId !== tenantId || channel.channelScope === "personal" && channel.ownerUserId !== userId) {
      throw new Error("handoff_channel_access_denied");
    }
  }
  return String(user?.name || member.name || "Pessoa da equipe").slice(0, 140);
}

export async function transferCommercialCase(
  input: { tenantId: string; caseId: string; transferId: string; expectedVersion: number; to: CaseOwner; reason: string;
    expectedPlan?: { versionId: string; revision: number }; handoffPacket?: CommercialHandoffPacket;
    returnFromHuman?: { chatId: string; membership: TenantMembership }; assignHumanEntry?: boolean;
    handoffAction?: { actionId: string; certificateId: string };
    handoffProposalResponse?: { responseId: string } },
  db: Firestore = adminDb,
): Promise<{ status: "transferred" | "duplicate"; caseVersion: number; owner: CaseOwner }> {
  const tenantId = identifier(input.tenantId, "tenant_id");
  const caseId = identifier(input.caseId, "case_id");
  const transferId = identifier(input.transferId, "transfer_id");
  const owner: CaseOwner = { kind: input.to.kind, id: identifier(input.to.id, "owner_id") };
  if (owner.kind !== "human" && owner.kind !== "agent") throw new Error("invalid_owner_kind");
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) throw new Error("invalid_transfer_reason");
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new Error("invalid_expected_version");
  const operator = input.returnFromHuman?.membership;
  if (input.returnFromHuman && (!operator || operator.tenantId !== tenantId || operator.status !== "active" ||
      !getTenantCapabilities(operator).includes("respond_inbox") || owner.kind !== "agent" ||
      !input.expectedPlan || input.handoffPacket)) throw new Error("commercial_return_forbidden");
  if (input.assignHumanEntry && (owner.kind !== "human" || !input.expectedPlan || input.handoffPacket ||
      input.returnFromHuman)) throw new Error("invalid_human_entry_assignment");
  const ref = caseRef(db, tenantId, caseId);
  const eventRef = ref.collection("events").doc(digest(`transfer:${transferId}`));
  const packetRef = input.handoffPacket ? ref.collection("handoffs").doc(digest(transferId)) : null;
  const packetHash = input.handoffPacket ? createHash("sha256")
    .update(JSON.stringify(input.handoffPacket)).digest("hex") : null;
  if (input.handoffPacket && (owner.kind !== "human" ||
      input.handoffPacket.schemaVersion !== 1 || input.handoffPacket.tenantId !== tenantId ||
      input.handoffPacket.caseId !== caseId || input.handoffPacket.transferId !== transferId ||
      input.handoffPacket.caseVersion !== input.expectedVersion ||
      input.handoffPacket.to.kind !== owner.kind || input.handoffPacket.to.id !== owner.id ||
      input.handoffPacket.reason !== reason)) throw new Error("invalid_handoff_packet");
  const packetSourceRef = input.handoffPacket
    ? ref.collection("events").doc(digest(input.handoffPacket.triggerSourceId)) : null;
  const headRef = input.expectedPlan ? operatingPlanRefs(db, tenantId).headRef : null;
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, eventSnapshot, headSnapshot, packetSnapshot, sourceSnapshot] = await Promise.all([
      tx.get(ref), tx.get(eventRef), headRef ? tx.get(headRef) : Promise.resolve(null),
      packetRef ? tx.get(packetRef) : Promise.resolve(null),
      packetSourceRef ? tx.get(packetSourceRef) : Promise.resolve(null),
    ]);
    const current = checkedCase(caseSnapshot.data(), tenantId, caseId);
    if (!current) throw new Error("case_not_found");
    if (eventSnapshot.exists) {
      const previous = eventSnapshot.data();
      if (previous?.tenantId !== tenantId || previous?.caseId !== caseId || previous?.transferId !== transferId ||
          previous?.to?.kind !== owner.kind || previous?.to?.id !== owner.id || previous?.reason !== reason) {
        throw new Error("transfer_event_conflict");
      }
      if ((previous.handoffPacketHash || null) !== packetHash ||
          (packetHash && packetSnapshot?.data()?.handoffPacketHash !== packetHash) ||
          Boolean(previous.assignedHumanEntry) !== Boolean(input.assignHumanEntry)) {
        throw new Error("handoff_packet_conflict");
      }
      if (operator && (previous.actorId !== operator.userId || previous.version !== input.expectedVersion + 1 ||
          current.agentReturn?.transferId !== transferId || current.humanOverride ||
          current.owner?.kind !== "agent" || current.owner.id !== owner.id)) throw new Error("stale_case_version");
      return { status: "duplicate" as const, caseVersion: previous.version as number, owner };
    }
    if (current.version !== input.expectedVersion) throw new Error("stale_case_version");
    if (input.expectedPlan && (headSnapshot?.data()?.tenantId !== tenantId ||
        headSnapshot.data()?.activeVersionId !== input.expectedPlan.versionId ||
        headSnapshot.data()?.revision !== input.expectedPlan.revision)) throw new Error("stale_transfer_plan");
    if (input.handoffAction) {
      const [actionSnap, activationSnap, settingsSnap] = await Promise.all([
        tx.get(ref.collection("actions").doc(digest(identifier(input.handoffAction.actionId, "action_id")))),
        tx.get(commercialOsActivationRefs(db, tenantId).headRef),
        tx.get(db.collection("tenant_settings").doc(tenantId)),
      ]);
      const action = actionSnap.data(), activation = activationSnap.data(), proof = action?.genericHandoffProof;
      const accepted = action?.status === "accepted" || action?.status === "delivered" ||
        (action?.status === "rejected" && action.approvalStatus !== "rejected" && action.providerChannelId);
      if (!input.handoffPacket || action?.tenantId !== tenantId || action.caseId !== caseId ||
          action.actionId !== input.handoffAction.actionId || proof?.transferId !== transferId ||
          proof?.triggerSourceId !== input.handoffPacket.triggerSourceId || proof?.humanId !== owner.id ||
          proof?.reason !== reason || proof?.appointmentRequest !== input.handoffPacket.appointmentRequest?.kind ||
          action.requestedBy?.kind !== current.owner?.kind ||
          action.requestedBy?.id !== current.owner?.id || action.caseVersion + (accepted ? 1 : 0) !== current.version ||
          !["accepted", "delivered", "uncertain", "failed", "rejected"].includes(action.status) ||
          action.approvalStatus === "rejected" ||
          action.activationCertificateId !== input.handoffAction.certificateId ||
          activation?.certificateId !== input.handoffAction.certificateId ||
          !isCertifiedCommercialOsExecution({ settings: settingsSnap.data(), planHead: headSnapshot?.data(), activation })) {
        throw new Error("stale_handoff_action");
      }
    }
    if (input.handoffPacket && (!packetRef || packetSnapshot?.exists ||
        input.handoffPacket.from.kind !== current.owner?.kind ||
        input.handoffPacket.from.id !== current.owner?.id ||
        sourceSnapshot?.data()?.tenantId !== tenantId || sourceSnapshot.data()?.caseId !== caseId ||
        sourceSnapshot.data()?.version > current.version ||
        sourceSnapshot.data()?.sourceId !== input.handoffPacket.triggerSourceId)) {
      throw new Error("invalid_handoff_packet");
    }
    const proposalHandoffRef = input.handoffProposalResponse
      ? db.collection("commercial_os_proposal_responses_v1").doc(identifier(input.handoffProposalResponse.responseId, "response_id")) : null;
    if (proposalHandoffRef) {
      const [responseDoc, active, settings] = await Promise.all([tx.get(proposalHandoffRef),
        tx.get(commercialOsActivationRefs(db, tenantId).headRef), tx.get(db.collection("tenant_settings").doc(tenantId))]);
      const response = responseDoc.data(), activeProposal = caseSnapshot.get("activeProposal");
      const packet = input.handoffPacket;
      if (!packet || !current.primaryChatId || response?.tenantId !== tenantId || response.caseId !== caseId ||
          response.status !== "needs_review" || response.transferStatus !== "pending" ||
          response.assignedTo?.id !== owner.id || response.assignedTo?.kind !== "human" ||
          response.customerSourceId !== packet.triggerSourceId || response.responseId !== proposalHandoffRef.id ||
          response.chatId !== current.primaryChatId || activeProposal?.responseId !== response.responseId ||
          activeProposal?.proposalId !== response.proposalId || activeProposal?.messageId !== response.proposalMessageId ||
          activeProposal?.contentHash !== response.proposalContentHash ||
          active.get("certificateId") !== response.activationCertificateId ||
          !isCertifiedCommercialOsExecution({ settings: settings.data(), planHead: headSnapshot?.data(), activation: active.data() })) {
        throw new Error("proposal_response_context_changed");
      }
      const sources = await readCurrentHandoffSources(tx, db, ref, { tenantId, caseId, chatId: current.primaryChatId,
        caseVersion: current.version }, [response.customerSourceId]);
      const message = sources.get(response.customerSourceId);
      if (message?.kind !== "customer_message" || message.referenceId !== response.customerMessageId ||
          message.text?.slice(0, 6000) !== response.customerMessage) throw new Error("proposal_response_source_unavailable");
    }
    let handoffProjection: { chatRef: FirebaseFirestore.DocumentReference; chatPatch: Record<string, unknown>;
      stateRef: FirebaseFirestore.DocumentReference; leadRef: FirebaseFirestore.DocumentReference | null;
      recipientName: string; humanOwnerUserId: string | null } | null = null;
    let parkedWork: FirebaseFirestore.DocumentReference | null = null;
    if (input.returnFromHuman && operator) {
      const chatId = identifier(input.returnFromHuman.chatId, "chat_id");
      const chatRef = db.collection("chats").doc(chatId);
      const routeRef = db.collection("commercial_conversation_routes_v1").doc(digest(tenantId, chatId));
      const stateRef = db.collection("chat_state").doc(getChatStateDocId(tenantId, chatId));
      const workRef = db.collection("commercial_os_case_work_v1").doc(digest(tenantId, caseId));
      const planRef = operatingPlanRefs(db, tenantId).versionRef(input.expectedPlan!.versionId);
      const [chatSnap, routeSnap, stateSnap, workSnap, settingsSnap, activationSnap, planSnap] = await Promise.all([
        tx.get(chatRef), tx.get(routeRef), tx.get(stateRef), tx.get(workRef),
        tx.get(db.collection("tenant_settings").doc(tenantId)),
        tx.get(commercialOsActivationRefs(db, tenantId).headRef),
        tx.get(planRef),
      ]);
      const chat = chatSnap.data(), route = routeSnap.data(), state = stateSnap.data(), work = workSnap.data();
      if (chat?.opportunityUnlinked === true || route?.unlinkedContactId) throw new Error("commercial_opportunity_unlinked");
      const activation = activationSnap.data();
      if (activation?.tenantId !== tenantId ||
          !isCertifiedCommercialOsExecution({ settings: settingsSnap.data(), planHead: headSnapshot?.data(), activation })) {
        throw new Error("commercial_os_not_exclusive_executor");
      }
      const plan = planSnap.data() as OperatingPlanVersion | undefined;
      if (plan?.tenantId !== tenantId || plan.versionId !== input.expectedPlan!.versionId ||
          getOperatingPlanReturnAgent(plan)?.id !== owner.id) {
        throw new Error("commercial_return_agent_unavailable");
      }
      if (chat?.tenantId !== tenantId || chat.isGroup === true || ["resolved", "archived"].includes(String(chat.status)) ||
          route?.tenantId !== tenantId || route.chatId !== chatId || route.activeCaseId !== caseId ||
          caseSnapshot.data()?.primaryChatId !== chatId || caseSnapshot.data()?.routeActive !== true ||
          state && (state.tenantId !== tenantId || state.chatId !== chatId) ||
          work && (work.tenantId !== tenantId || work.caseId !== caseId)) throw new Error("handoff_conversation_conflict");
      const assignedId = chat.assignedTo || chat.ownerId;
      const humanId = current.owner?.kind === "human" ? current.owner.id : null;
      if (!(humanId || current.humanOverride === true && !current.owner) ||
          assignedId && assignedId !== humanId) throw new Error("commercial_case_not_held_by_human");
      const channel = typeof chat.channelId === "string" && chat.channelId
        ? (await tx.get(db.collection("tenant_channels").doc(chat.channelId))).data() : null;
      if (chat.channelId && channel?.tenantId !== tenantId ||
          !canAccessAssignedCommercialRecord(operator, operator.userId, channel
            ? { ...chat, channelScope: channel.channelScope, channelOwnerUserId: channel.ownerUserId } : chat) ||
          humanId !== operator.userId && !hasTeamWideCommercialAccess(operator)) {
        throw new Error("commercial_return_forbidden");
      }
      if (current.crmBinding && !matchesCommercialCrmBinding(current.crmBinding, await readCommercialCrmBinding(tx, db, tenantId, chat))) {
        throw new Error("commercial_opportunity_binding_changed");
      }
      await assertAutomaticContactConsent({ tenantId, chatId, origin: "ai" }, tx, undefined, db);
      // Keep the CRM owner. The operator releases only the conversation.
      handoffProjection = { chatRef, stateRef, leadRef: null, recipientName: "", humanOwnerUserId: null,
        chatPatch: { assignedTo: null, ownerId: null, ownerName: null, assignedUserName: null,
          ...buildManualQueuePatch({ ...chat, assignedTo: null }), updatedAt: FieldValue.serverTimestamp() } };
      if (work && ["pending", "retry", "processing"].includes(work.status)) parkedWork = workRef;
    } else if (input.handoffPacket || input.assignHumanEntry) {
      const chatId = identifier(String(caseSnapshot.data()?.primaryChatId || ""), "chat_id");
      const chatRef = db.collection("chats").doc(chatId);
      const routeRef = db.collection("commercial_conversation_routes_v1").doc(digest(tenantId, chatId));
      const stateRef = db.collection("chat_state").doc(getChatStateDocId(tenantId, chatId));
      const [chatSnap, routeSnap, stateSnap] = await Promise.all([
        tx.get(chatRef), tx.get(routeRef), tx.get(stateRef),
      ]);
      const chat = chatSnap.data(), route = routeSnap.data();
      if (chat?.tenantId !== tenantId || route?.tenantId !== tenantId || route.chatId !== chatId ||
          route.activeCaseId !== caseId || chat.isGroup === true || (input.handoffPacket && !current.owner) ||
          (chat.assignedTo || chat.ownerId) && (chat.assignedTo || chat.ownerId) !== owner.id ||
          stateSnap.exists && (stateSnap.data()?.tenantId !== tenantId || stateSnap.data()?.chatId !== chatId)) {
        throw new Error("handoff_conversation_conflict");
      }
      if (input.assignHumanEntry) {
        const approvedPlan = (await tx.get(operatingPlanRefs(db, tenantId).versionRef(input.expectedPlan!.versionId))).data();
        if (current.owner || current.humanOverride || approvedPlan?.tenantId !== tenantId ||
            approvedPlan.versionId !== input.expectedPlan!.versionId || approvedPlan.entryAssignment?.assignee?.kind !== "human" ||
            approvedPlan.entryAssignment.assignee.id !== owner.id) throw new Error("invalid_human_entry_assignment");
      }
      const recipientName = await readCommercialHandoffRecipient(tx, db, tenantId, owner.id, chat);
      const leadRef = typeof chat.leadId === "string" && chat.leadId ?
        db.collection("leads").doc(chat.leadId) : null;
      const lead = leadRef ? await tx.get(leadRef) : null;
      if (lead?.exists && lead.data()?.tenantId !== tenantId) throw new Error("handoff_lead_scope_conflict");
      const status = ["resolved", "archived"].includes(String(chat.status || "")) ? "open" : String(chat.status || "open");
      handoffProjection = { chatRef, stateRef, leadRef: lead?.exists ? leadRef : null,
        recipientName, humanOwnerUserId: owner.id,
        chatPatch: { assignedTo: owner.id, ownerId: owner.id,
          ownerName: recipientName, assignedUserName: recipientName, status,
          ...buildManualQueuePatch({ ...chat, status, assignedTo: owner.id }), updatedAt: FieldValue.serverTimestamp() } };
    } else if (current.lastHandoffTransferId && current.owner?.kind === "human" && owner.kind === "agent") {
      const chatId = identifier(String(caseSnapshot.data()?.primaryChatId || ""), "chat_id");
      const chatRef = db.collection("chats").doc(chatId);
      const routeRef = db.collection("commercial_conversation_routes_v1").doc(digest(tenantId, chatId));
      const stateRef = db.collection("chat_state").doc(getChatStateDocId(tenantId, chatId));
      const [chatSnap, routeSnap, stateSnap] = await Promise.all([
        tx.get(chatRef), tx.get(routeRef), tx.get(stateRef) ]);
      const chat = chatSnap.data(), route = routeSnap.data();
      if (chat?.tenantId !== tenantId || route?.tenantId !== tenantId || route.chatId !== chatId ||
          route.activeCaseId !== caseId || (chat.assignedTo || chat.ownerId) !== current.owner.id ||
          stateSnap.exists && (stateSnap.data()?.tenantId !== tenantId || stateSnap.data()?.chatId !== chatId)) {
        throw new Error("handoff_conversation_conflict");
      }
      const leadRef = typeof chat.leadId === "string" && chat.leadId ?
        db.collection("leads").doc(chat.leadId) : null;
      const lead = leadRef ? await tx.get(leadRef) : null;
      if (lead?.exists && lead.data()?.tenantId !== tenantId) throw new Error("handoff_lead_scope_conflict");
      handoffProjection = { chatRef, stateRef, leadRef: lead?.exists ? leadRef : null,
        recipientName: "", humanOwnerUserId: null,
        chatPatch: { assignedTo: null, ownerId: null, ownerName: null, assignedUserName: null,
          ...buildManualQueuePatch({ ...chat, assignedTo: null }), updatedAt: FieldValue.serverTimestamp() } };
    }
    const notice = input.handoffPacket && input.expectedPlan && handoffProjection
      ? await prepareCommercialHandoffNotice({ tenantId, caseId, transferId, chatId: handoffProjection.chatRef.id,
        userId: owner.id, plan: input.expectedPlan }, tx, db) : null;
    const version = current.version + 1;
    const now = FieldValue.serverTimestamp();
    tx.update(ref, { version, owner, humanOverride: owner.kind === "human", updatedAt: now,
      ...(operator ? { agentReturn: { transferId, caseVersion: version, returnedAt: now } } : {}),
      ...commercialWorkflowPatch({ state: operator ? "awaiting_customer" : owner.kind === "human" ? "awaiting_human" : "triage",
        caseVersion: version, sourceKind: "ownership", sourceId: transferId }),
      lastHandoffTransferId: input.handoffPacket ? transferId : FieldValue.delete() });
    tx.create(eventRef, { tenantId, caseId, transferId, kind: "owner_transferred", from: current.owner,
      to: owner, reason, version, ...(operator ? { actorId: operator.userId } : {}),
      ...(input.assignHumanEntry ? { assignedHumanEntry: true } : {}),
      ...(packetHash ? { handoffPacketHash: packetHash } : {}), createdAt: now });
    if (parkedWork) tx.update(parkedWork, { status: "needs_attention", requiresHumanReview: true,
      lastOutcome: "commercial_work_precedes_agent_return", nextAttemptAtMs: FieldValue.delete(),
      leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete(), claimedRevision: FieldValue.delete(),
      updatedAt: now });
    if (packetRef && input.handoffPacket && packetHash) {
      tx.create(packetRef, { ...input.handoffPacket, handoffPacketHash: packetHash,
        transferredCaseVersion: version, createdAt: now });
    }
    if (notice) tx.create(notice.ref, notice.data);
    if (proposalHandoffRef) tx.update(proposalHandoffRef, { transferId, transferStatus: "completed", updatedAt: now });
    if (handoffProjection) {
      tx.update(handoffProjection.chatRef, handoffProjection.chatPatch);
      tx.set(handoffProjection.stateRef, { tenantId, chatId: caseSnapshot.data()!.primaryChatId,
        aiEnabled: false, humanOwnerUserId: handoffProjection.humanOwnerUserId, pausedUntil: null,
        pauseReason: input.handoffPacket ? "commercial_os_handoff" :
          handoffProjection.humanOwnerUserId ? "commercial_os_human_entry" : "commercial_os_return",
        handoffQueueActive: Boolean(input.handoffPacket),
        handoffRequestedAt: input.handoffPacket ? now : FieldValue.delete(),
        handoffQueueVersion: null, handoffQueueReason: input.handoffPacket?.reason || null,
        updatedBy: operator?.userId ?? "commercial_os",
        updatedByName: operator ? "Equipe" : "Altum", updatedAt: now }, { merge: true });
      if (handoffProjection.leadRef) tx.update(handoffProjection.leadRef, {
        ownerId: handoffProjection.humanOwnerUserId, owner: handoffProjection.recipientName || null,
        updatedAt: now });
    }
    return { status: "transferred" as const, caseVersion: version, owner };
  });
}

export async function getCommercialHandoffPacket(input: { tenantId: string; caseId: string; transferId: string },
  db: Firestore = adminDb, tx?: FirebaseFirestore.Transaction): Promise<CommercialHandoffPacket | null> {
  const tenantId = identifier(input.tenantId, "tenant_id"), caseId = identifier(input.caseId, "case_id");
  const transferId = identifier(input.transferId, "transfer_id");
  const ref = caseRef(db, tenantId, caseId).collection("handoffs").doc(digest(transferId));
  const snapshot = tx ? await tx.get(ref) : await ref.get();
  const data = snapshot.data();
  if (!data) return null;
  if (data.tenantId !== tenantId || data.caseId !== caseId || data.transferId !== transferId ||
      data.schemaVersion !== 1) throw new Error("invalid_handoff_packet_scope");
  return data as CommercialHandoffPacket;
}

/** Only the packet linked to the current human owner may be shown to an operator. */
export async function getCurrentCommercialHandoffPacket(input: { tenantId: string; caseId: string },
  db: Firestore = adminDb): Promise<CommercialHandoffPacket | null> {
  const current = await getCommercialCase(input, db);
  if (current?.owner?.kind !== "human" || !current.lastHandoffTransferId) return null;
  const packet = await getCommercialHandoffPacket({ ...input,
    transferId: current.lastHandoffTransferId }, db);
  if (!packet || packet.to.kind !== "human" || packet.to.id !== current.owner.id ||
      packet.caseVersion >= current.version) throw new Error("invalid_current_handoff_packet");
  return packet;
}
