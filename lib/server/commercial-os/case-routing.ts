import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertTenantCapability, getTenantCapabilities, type TenantMembership } from "@/lib/server/tenant";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { assertAssignedCommercialRecordAccess, hasTeamWideCommercialAccess } from "@/lib/server/commercial-access";
import { createOpportunityForUnlinkedConversation, readVerifiedConversationOpportunity } from "@/lib/server/crm/opportunities";
import { inboundMessageTime } from "@/lib/server/messaging/inbound-message-timing";
import { CANONICAL_INBOUND_EVENT_VERSION, shouldAdvanceConversationCursor } from "@/lib/server/messaging/inbound-event";
import { commercialOsActivationRefs, isCommercialOsManaged } from "./activation-readiness";
import type { CaseEventKind, CommercialCase, RecordedEvent } from "./case-store";
import { commercialWorkflowPatch } from "./case-workflow";
import { commercialCrmGeneration, matchesCommercialCrmBinding, readCommercialCrmBinding, type CommercialCrmBinding } from "./crm-fields";
import { commercialProviderDispatchFenceRef } from "./provider-dispatch-fence";
import { conversationSelectionRecord } from "@/lib/server/crm/conversation-selection-record";

export type ConversationCaseRoute = {
  tenantId: string;
  chatId: string;
  activeCaseId: string;
  version: number;
  unlinkedContactId?: string;
  lastOpportunitySwitchAt?: Timestamp;
  createdAt: unknown;
  updatedAt: unknown;
};

function id(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 240 || normalized.includes("/")) throw new Error(`invalid_${name}`);
  return normalized;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function atOrBefore(value: Timestamp, deadline: Timestamp) {
  return value.seconds < deadline.seconds || value.seconds === deadline.seconds && value.nanoseconds <= deadline.nanoseconds;
}

export function conversationCaseRouteRef(db: Firestore, tenantId: string, chatId: string) {
  return db.collection("commercial_conversation_routes_v1").doc(digest(tenantId, chatId));
}

function refs(db: Firestore, tenantId: string, chatId: string) {
  return { routeRef: conversationCaseRouteRef(db, tenantId, chatId),
    caseRef: (caseId: string) => db.collection("commercial_cases_v1").doc(digest(tenantId, caseId)) };
}

function routeData(data: FirebaseFirestore.DocumentData | undefined, tenantId: string, chatId: string): ConversationCaseRoute | null {
  if (!data) return null;
  if (data.tenantId !== tenantId || data.chatId !== chatId || !Number.isSafeInteger(data.version) || data.version < 1) {
    throw new Error("invalid_conversation_route");
  }
  return data as ConversationCaseRoute;
}

function caseData(data: FirebaseFirestore.DocumentData | undefined, tenantId: string, caseId: string): CommercialCase | null {
  if (!data) return null;
  if (data.tenantId !== tenantId || data.caseId !== caseId || !Number.isSafeInteger(data.version) || data.version < 1) {
    throw new Error("invalid_routed_case");
  }
  return data as CommercialCase;
}

export async function getConversationCaseRoute(
  input: { tenantId: string; chatId: string }, db: Firestore = adminDb,
): Promise<ConversationCaseRoute | null> {
  const tenantId = id(input.tenantId, "tenant_id"), chatId = id(input.chatId, "chat_id");
  const { routeRef } = refs(db, tenantId, chatId);
  return routeData((await routeRef.get()).data(), tenantId, chatId);
}

/** Resolve the current human operator from both the Inbox assignment and the case. */
export function getOpportunitySwitchHandler(chat: Record<string, unknown>, commercialCase: CommercialCase,
  userId: string, membership: TenantMembership): string | null {
  const assigned = chat.assignedTo || chat.ownerId;
  if (typeof assigned !== "string" || !assigned || assigned !== userId && !hasTeamWideCommercialAccess(membership)) return null;
  const { owner, humanOverride } = commercialCase;
  return owner?.kind === "human" && owner.id === assigned || !owner && humanOverride ? assigned : null;
}

/** Atomically resolves the active case. A replay remains attached to its original case after a switch. */
export async function recordRoutedCommercialEvent(input: {
  tenantId: string; chatId: string; sourceId: string; kind: CaseEventKind; referenceId: string;
  queueWork?: boolean; humanTakeover?: boolean; requireHumanReview?: boolean; admittedCertificateId?: string | null;
  inboundSource?: { eventKey: string; createdAt: Timestamp; chatCreatedAt: Timestamp };
}, db: Firestore = adminDb): Promise<{ status: "created" | "duplicate"; caseId: string; caseVersion: number;
  event: RecordedEvent; requiresHumanReview?: true }> {
  const tenantId = id(input.tenantId, "tenant_id"), chatId = id(input.chatId, "chat_id");
  const sourceId = id(input.sourceId, "source_id"), referenceId = id(input.referenceId, "reference_id");
  if (!["customer_message", "human_message", "assistant_message", "automation_message", "system_event"].includes(input.kind)) throw new Error("invalid_event_kind");
  if (input.queueWork && input.kind !== "customer_message") throw new Error("invalid_queued_event_kind");
  if (input.humanTakeover && input.kind !== "human_message") throw new Error("invalid_human_takeover_kind");
  const { routeRef, caseRef } = refs(db, tenantId, chatId);
  const claimRef = db.collection("commercial_source_claims_v1").doc(digest(tenantId, sourceId));
  return db.runTransaction(async (tx) => {
    const [routeSnapshot, claimSnapshot, chatSnapshot, messageSnapshot] = await Promise.all([
      tx.get(routeRef), tx.get(claimRef), tx.get(db.collection("chats").doc(chatId)),
      input.kind === "system_event" ? Promise.resolve(null) : tx.get(db.collection("messages").doc(referenceId)),
    ]);
    if (chatSnapshot.data()?.tenantId !== tenantId) throw new Error("invalid_routed_chat_scope");
    const message = messageSnapshot?.data();
    const senderMatches = input.kind === "customer_message" ? message?.sender === "client"
      : input.kind === "human_message" ? message?.sender === "agent" && message?.aiGenerated !== true && message?.automationGenerated !== true
      : input.kind === "assistant_message" ? message?.sender === "agent" && message?.aiGenerated === true
      : input.kind === "automation_message" ? message?.sender === "agent" && message?.automationGenerated === true
      : true;
    if (input.kind !== "system_event" && (message?.tenantId !== tenantId || message?.chatId !== chatId || !senderMatches)) {
      throw new Error("invalid_routed_message_scope");
    }
    if (input.inboundSource && (!chatSnapshot.createTime?.isEqual(input.inboundSource.chatCreatedAt) ||
      message?.inboundEventKey !== input.inboundSource.eventKey ||
      !messageSnapshot?.createTime?.isEqual(input.inboundSource.createdAt) || message.deletedAt ||
      message.deleted === true || message.isDeleted === true)) throw new Error("invalid_routed_message_scope");
    const route = routeData(routeSnapshot.data(), tenantId, chatId);
    const claim = claimSnapshot.data();
    if (claim && (claim.tenantId !== tenantId || claim.sourceId !== sourceId || claim.referenceId !== referenceId ||
        claim.kind !== input.kind || claim.chatId !== chatId && claim.chatId !== undefined)) throw new Error("source_event_conflict");
    const persistedAt = messageSnapshot?.createTime;
    const routeTime = inboundMessageTime(message, persistedAt);
    // The three inbound webhooks persist createdAt from the normalized conversation cursor.
    const outOfOrder = input.kind === "customer_message" && message?.inboundCanonicalVersion === CANONICAL_INBOUND_EVENT_VERSION &&
      (message.source === "whatsapp_history_recovery" && message.recoveredForHistory === true ||
        message.createdAt instanceof Timestamp && !shouldAdvanceConversationCursor({
        previousOccurredAtMs: chatSnapshot.get("lastInboundOccurredAtMs"), incomingOccurredAtMs: message.createdAt.toMillis(),
      }));
    let historicalAfterSwitch = claim?.historicalAfterOpportunitySwitch === true;
    let caseId = claim ? id(claim.caseId, "case_id") : route?.activeCaseId ?? chatId;
    if (!claim && routeTime && route?.lastOpportunitySwitchAt instanceof Timestamp && atOrBefore(routeTime, route.lastOpportunitySwitchAt)) {
      const changes = await tx.get(routeRef.collection("switches").where("opportunitySwitchedAt", ">=", routeTime)
        .orderBy("opportunitySwitchedAt").limit(1));
      const boundary = changes.docs[0]?.data();
      if (!boundary || boundary.tenantId !== tenantId || boundary.chatId !== chatId || typeof boundary.fromCaseId !== "string") {
        throw new Error("invalid_opportunity_switch_history");
      }
      caseId = id(boundary.fromCaseId, "case_id");
      historicalAfterSwitch = true;
    }
    const knownHistorical = historicalAfterSwitch || (claim ?
      claim.outOfOrder === true || claim.historicalBeforeAgentReturn === true : outOfOrder);
    const currentRef = caseRef(caseId), eventId = digest(sourceId);
    const historicalEvents = currentRef.collection("historical_events");
    const initialEventRef = (knownHistorical ? historicalEvents : currentRef.collection("events")).doc(eventId);
    const workRef = db.collection("commercial_os_case_work_v1").doc(digest(tenantId, caseId));
    const [caseSnapshot, initialEvent, workSnapshot, activationSnapshot] = await Promise.all([
      tx.get(currentRef), tx.get(initialEventRef), input.queueWork ? tx.get(workRef) : Promise.resolve(null),
      input.queueWork ? tx.get(commercialOsActivationRefs(db, tenantId).headRef) : Promise.resolve(null),
    ]);
    const current = caseData(caseSnapshot.data(), tenantId, caseId);
    if (historicalAfterSwitch && !current) throw new Error("invalid_opportunity_switch_history");
    const returnTime = current?.agentReturn?.returnedAt;
    const precedesReturn = input.kind === "customer_message" && returnTime instanceof Timestamp &&
      (!persistedAt || atOrBefore(persistedAt, returnTime));
    // A trusted provider timestamp can put a newly imported message before the
    // handback, even when it does not precede the active chat's inbound cursor.
    const historicalBeforeReturn = !claim && !initialEvent.exists && input.kind === "customer_message" &&
      routeTime && persistedAt && returnTime instanceof Timestamp &&
      !atOrBefore(persistedAt, returnTime) && atOrBefore(routeTime, returnTime);
    const historical = knownHistorical || historicalBeforeReturn;
    const eventSnapshot = !knownHistorical && historicalBeforeReturn ? await tx.get(historicalEvents.doc(eventId)) : initialEvent;
    const eventRef = eventSnapshot.ref;
    const intentionallyUnlinked = typeof route?.unlinkedContactId === "string";
    const canBindCrm = !intentionallyUnlinked && !historical && !claim && !eventSnapshot.exists && ["customer_message", "human_message"].includes(input.kind);
    const freshBinding = canBindCrm ? await readCommercialCrmBinding(tx, db, tenantId, chatSnapshot.data()) : null;
    const changedOpportunity = canBindCrm && current?.crmBinding && !matchesCommercialCrmBinding(current.crmBinding, freshBinding);
    const crmBinding = changedOpportunity ? null : freshBinding;
    const activation = activationSnapshot?.data();
    const admissionChanged = input.admittedCertificateId !== undefined &&
      (!input.admittedCertificateId || activation?.certificateId !== input.admittedCertificateId);
    const needsHuman = intentionallyUnlinked || historical || outOfOrder || input.requireHumanReview === true ||
      admissionChanged || activation?.status === "suspended" || precedesReturn || Boolean(changedOpportunity);
    const queueFor = (version: number, manualReview: boolean) => {
      if (!input.queueWork || intentionallyUnlinked || historical || outOfOrder || precedesReturn ||
          current?.agentReturn && version <= current.agentReturn.caseVersion) return;
      const previous = workSnapshot?.data();
      if (previous && (previous.tenantId !== tenantId || previous.caseId !== caseId ||
          !Number.isSafeInteger(previous.revision) || previous.revision < 1)) throw new Error("invalid_case_work_scope");
      if (previous && previous.latestEventVersion >= version) return;
      const leaseActive = previous?.status === "processing" && Number(previous.leaseUntilMs) > Date.now();
      tx.set(workRef, { tenantId, caseId, latestSourceId: sourceId, latestEventVersion: version,
        revision: (previous?.revision || 0) + 1,
        status: leaseActive ? "processing" : manualReview ? "needs_attention" : "pending",
        activationCertificateId: activation?.certificateId ?? FieldValue.delete(),
        requiresHumanReview: manualReview ? true : FieldValue.delete(),
        lastOutcome: manualReview ? "commercial_os_suspended" : FieldValue.delete(),
        attempts: 0, nextAttemptAtMs: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
        ...(previous ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
    };
    if (claim && !eventSnapshot.exists) throw new Error("incomplete_source_claim");
    if (eventSnapshot.exists) {
      const event = eventSnapshot.data() as RecordedEvent;
      if (event.tenantId !== tenantId || event.caseId !== caseId || event.sourceId !== sourceId ||
          event.kind !== input.kind || event.referenceId !== referenceId) throw new Error("source_event_conflict");
      if (!route) tx.create(routeRef, { tenantId, chatId, activeCaseId: caseId, version: 1,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      const manualReview = needsHuman || event.requiresHumanReview === true ||
        (workSnapshot?.data()?.requiresHumanReview === true && workSnapshot.data()?.latestEventVersion === event.version);
      queueFor(event.version, manualReview);
      return { status: "duplicate" as const, caseId, caseVersion: current?.version ?? event.version, event,
        ...(manualReview ? { requiresHumanReview: true as const } : {}) };
    }
    const now = FieldValue.serverTimestamp();
    if (historical) {
      // Keep delayed material available for review without invalidating current work or feeding it to the agent.
      const version = current?.version ?? 1;
      if (!current) tx.create(currentRef, { tenantId, caseId, primaryChatId: chatId, routeActive: true,
        version, owner: null, createdAt: now, updatedAt: now });
      if (!route) tx.create(routeRef, { tenantId, chatId, activeCaseId: caseId, version: 1, createdAt: now, updatedAt: now });
      const event: RecordedEvent = { tenantId, caseId, sourceId, kind: input.kind, referenceId,
        version, createdAt: now, requiresHumanReview: true };
      tx.create(eventRef, { ...event, originalMessagePersistedAt: persistedAt, messageRoutingTime: routeTime,
        ...(historicalBeforeReturn ? { historicalBeforeAgentReturn: true } : {}),
        ...(outOfOrder ? { outOfOrder: true } : {}) });
      tx.create(claimRef, { tenantId, chatId, caseId, sourceId, kind: input.kind, referenceId,
        ...(historicalAfterSwitch ? { historicalAfterOpportunitySwitch: true } : {}),
        ...(historicalBeforeReturn ? { historicalBeforeAgentReturn: true } : {}),
        ...(outOfOrder ? { outOfOrder: true } : {}), createdAt: now });
      return { status: "created" as const, caseId, caseVersion: version, event, requiresHumanReview: true as const };
    }
    let takeoverOwner = current?.owner?.kind === "human" ? current.owner : null;
    if (input.humanTakeover && !takeoverOwner) {
      const chat = chatSnapshot.data()!;
      const candidates = [...new Set([message?.senderId, chat.assignedTo, chat.ownerId]
        .filter((value): value is string => typeof value === "string" && value.length > 0))];
      for (const candidate of candidates) {
        const member = (await tx.get(db.collection("tenant_users").doc(`${tenantId}_${candidate}`))).data();
        const membership = { role: member?.role, status: member?.status,
          capabilities: Array.isArray(member?.capabilities) ? member.capabilities : [],
          capabilitiesConfigured: Boolean(member && Object.prototype.hasOwnProperty.call(member, "capabilities")),
        } as Pick<TenantMembership, "role" | "status" | "capabilities" | "capabilitiesConfigured">;
        if (member?.tenantId === tenantId && member.userId === candidate &&
            ["client_owner", "client_admin", "client_agent"].includes(member.role) &&
            getTenantCapabilities(membership).includes("respond_inbox")) {
          takeoverOwner = { kind: "human", id: candidate };
          break;
        }
      }
    }
    const version = (current?.version ?? 0) + 1;
    const event: RecordedEvent = { tenantId, caseId, sourceId, kind: input.kind, referenceId, version, createdAt: now,
      ...(crmBinding ? { crmBinding } : {}),
      ...(needsHuman ? { requiresHumanReview: true } : {}) };
    const workflowState = precedesReturn ? current?.workflow?.state || "awaiting_customer" : input.kind === "customer_message"
      ? needsHuman || current?.owner?.kind === "human" || current?.humanOverride ? "awaiting_human" : "triage"
      : input.kind === "human_message" || input.kind === "assistant_message" || input.kind === "automation_message"
        ? "awaiting_customer" : current?.workflow?.state || "triage";
    const workflow = commercialWorkflowPatch({ state: workflowState, caseVersion: version,
      sourceKind: "event", sourceId });
    if (current) tx.update(currentRef, { version, updatedAt: now, ...workflow,
      ...(crmBinding && !current.crmBinding ? { crmBinding } : {}),
      ...(input.humanTakeover ? { owner: takeoverOwner, humanOverride: true,
        ...(current.owner?.kind === "human" && current.owner.id === takeoverOwner?.id ? {} :
          { lastHandoffTransferId: FieldValue.delete() }) } : {}) });
    else tx.create(currentRef, { tenantId, caseId, primaryChatId: chatId, routeActive: true,
      version, owner: takeoverOwner, ...workflow,
      ...(crmBinding ? { crmBinding } : {}),
      ...(input.humanTakeover ? { humanOverride: true } : {}), createdAt: now, updatedAt: now });
    if (!route) tx.create(routeRef, { tenantId, chatId, activeCaseId: caseId, version: 1, createdAt: now, updatedAt: now });
    tx.create(eventRef, event);
    tx.create(claimRef, { tenantId, chatId, caseId, sourceId, kind: input.kind, referenceId, createdAt: now });
    queueFor(version, needsHuman);
    return { status: "created" as const, caseId, caseVersion: version, event,
      ...(needsHuman ? { requiresHumanReview: true as const } : {}) };
  });
}

/** A case switch invalidates pending actions on the former case before future messages are routed. */
export async function switchActiveCommercialCase(input: {
  tenantId: string; chatId: string; switchId: string; expectedRouteVersion: number; toCaseId: string; reason: string;
}, db: Firestore = adminDb): Promise<{ status: "switched" | "duplicate"; routeVersion: number; activeCaseId: string }> {
  const tenantId = id(input.tenantId, "tenant_id"), chatId = id(input.chatId, "chat_id");
  const switchId = id(input.switchId, "switch_id"), toCaseId = id(input.toCaseId, "case_id");
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) throw new Error("invalid_switch_reason");
  if (!Number.isSafeInteger(input.expectedRouteVersion) || input.expectedRouteVersion < 1) throw new Error("invalid_expected_route_version");
  const { routeRef, caseRef } = refs(db, tenantId, chatId);
  const receiptRef = routeRef.collection("switches").doc(digest(switchId));
  return db.runTransaction(async (tx) => {
    const [routeSnapshot, receiptSnapshot, chatSnapshot] = await Promise.all([
      tx.get(routeRef), tx.get(receiptRef), tx.get(db.collection("chats").doc(chatId)),
    ]);
    if (chatSnapshot.data()?.tenantId !== tenantId) throw new Error("invalid_routed_chat_scope");
    const route = routeData(routeSnapshot.data(), tenantId, chatId);
    if (!route) throw new Error("conversation_route_not_found");
    if (receiptSnapshot.exists) {
      const receipt = receiptSnapshot.data();
      if (receipt?.tenantId !== tenantId || receipt?.chatId !== chatId || receipt?.switchId !== switchId ||
          receipt?.toCaseId !== toCaseId || receipt?.reason !== reason) throw new Error("switch_id_conflict");
      return { status: "duplicate" as const, routeVersion: receipt.routeVersion as number, activeCaseId: toCaseId };
    }
    if (route.version !== input.expectedRouteVersion) throw new Error("stale_route_version");
    if (route.activeCaseId === toCaseId) throw new Error("case_already_active");
    const oldRef = caseRef(route.activeCaseId), nextRef = caseRef(toCaseId);
    const [oldSnapshot, nextSnapshot] = await Promise.all([tx.get(oldRef), tx.get(nextRef)]);
    const oldCase = caseData(oldSnapshot.data(), tenantId, route.activeCaseId);
    const nextCase = caseData(nextSnapshot.data(), tenantId, toCaseId);
    if (!oldCase) throw new Error("active_case_not_found");
    if (oldSnapshot.data()?.primaryChatId && oldSnapshot.data()?.primaryChatId !== chatId) throw new Error("case_conversation_conflict");
    if (nextCase && nextSnapshot.data()?.primaryChatId !== chatId) throw new Error("case_conversation_conflict");
    const now = FieldValue.serverTimestamp(), version = route.version + 1;
    tx.update(routeRef, { activeCaseId: toCaseId, version, updatedAt: now });
    tx.update(oldRef, { version: oldCase.version + 1, routeActive: false, updatedAt: now });
    if (nextCase) tx.update(nextRef, { version: nextCase.version + 1, routeActive: true, updatedAt: now,
      ...commercialWorkflowPatch({ state: nextCase.owner?.kind === "human" || nextCase.humanOverride
        ? "awaiting_human" : "triage", caseVersion: nextCase.version + 1,
      sourceKind: "case_switch", sourceId: switchId }) });
    else tx.create(nextRef, { tenantId, caseId: toCaseId, primaryChatId: chatId, routeActive: true,
      version: 1, owner: null, ...commercialWorkflowPatch({ state: "new", caseVersion: 1,
        sourceKind: "case_switch", sourceId: switchId }), createdAt: now, updatedAt: now });
    tx.create(receiptRef, { tenantId, chatId, switchId, fromCaseId: route.activeCaseId, toCaseId, reason, routeVersion: version, createdAt: now });
    return { status: "switched" as const, routeVersion: version, activeCaseId: toCaseId };
  });
}

/** The inbox uses a verified CRM record, not a caller-supplied case ID, to switch opportunities. */
export async function switchConversationOpportunity(input: {
  tenantId: string; chatId: string; userId: string; userName: string; switchId: string;
  targetLeadId: string | null; expectedLeadId: string | null; expectedRouteVersion: number; expectedCaseVersion: number;
  createTitle?: string;
}) {
  const tenantId = id(input.tenantId, "tenant_id"), chatId = id(input.chatId, "chat_id");
  const switchId = id(input.switchId, "switch_id");
  const targetLeadId = input.targetLeadId === null ? null : id(input.targetLeadId, "target_lead_id");
  const { routeRef, caseRef } = refs(adminDb, tenantId, chatId);
  const receipt = routeRef.collection("switches").doc(digest(switchId));
  const chatRef = adminDb.collection("chats").doc(chatId);
  return adminDb.runTransaction(async (tx) => {
    const [membership, chatSnap, routeSnap, prior, settings, fence] = await Promise.all([
      assertTransactionalTenantAuthority(tx, { tenantId, userId: input.userId, module: "inbox", capability: "respond_inbox" }),
      tx.get(chatRef), tx.get(routeRef), tx.get(receipt), tx.get(adminDb.collection("tenant_settings").doc(tenantId)),
      tx.get(commercialProviderDispatchFenceRef({ tenantId, chatId })),
    ]);
    assertTenantCapability(membership, "edit_leads");
    const chat = chatSnap.data(), route = routeData(routeSnap.data(), tenantId, chatId);
    if (!chat || chat.tenantId !== tenantId || chat.isGroup === true || chat.groupJid || !route ||
        !isCommercialOsManaged(settings.data())) throw new Error("opportunity_chat_unavailable");
    const channel = typeof chat.channelId === "string" && chat.channelId
      ? await tx.get(adminDb.collection("tenant_channels").doc(chat.channelId)) : null;
    if (channel && channel.get("tenantId") !== tenantId) throw new Error("opportunity_chat_unavailable");
    assertAssignedCommercialRecordAccess(membership, input.userId, channel ? { ...chat,
      channelScope: channel.get("channelScope"), channelOwnerUserId: channel.get("ownerUserId") } : chat);
    if (prior.exists) {
      if (prior.get("tenantId") !== tenantId || prior.get("chatId") !== chatId ||
          prior.get("targetLeadId") !== targetLeadId || prior.get("actorId") !== input.userId ||
          prior.get("createTitle") !== input.createTitle) throw new Error("switch_id_conflict");
      return { status: "duplicate" as const, ...(typeof prior.get("opportunityId") === "string" ? { opportunityId: prior.get("opportunityId") as string } : {}) };
    }
    if (route.version !== input.expectedRouteVersion || chat.leadId !== input.expectedLeadId) throw new Error("stale_route_version");
    const isUnlinked = input.expectedLeadId === null;
    if (isUnlinked !== Boolean(route.unlinkedContactId) || isUnlinked !== (chat.opportunityUnlinked === true)) throw new Error("opportunity_case_conflict");
    if (input.createTitle ? !isUnlinked || targetLeadId !== null : isUnlinked && targetLeadId === null) throw new Error("case_already_active");
    if (["resolved", "archived"].includes(chat.status)) throw new Error("opportunity_chat_unavailable");
    if (["dispatching", "uncertain"].includes(fence.get("status")) && Number(fence.get("expiresAtMs")) > Date.now()) {
      throw new Error("opportunity_send_in_progress");
    }
    const oldRef = caseRef(route.activeCaseId), oldSnap = await tx.get(oldRef);
    const old = caseData(oldSnap.data(), tenantId, route.activeCaseId);
    if (!old || oldSnap.get("primaryChatId") !== chatId || oldSnap.get("routeActive") !== true ||
        old.version !== input.expectedCaseVersion) throw new Error("stale_case_version");
    const handler = getOpportunitySwitchHandler(chat, old, input.userId, membership);
    if (!handler) throw new Error("opportunity_requires_takeover");

    if (isUnlinked && old.crmBinding) throw new Error("opportunity_case_conflict");
    if (input.createTitle && route.unlinkedContactId) {
      const opportunityId = await createOpportunityForUnlinkedConversation(tx, { tenantId, chatId, contactId: route.unlinkedContactId,
        userId: input.userId, userName: input.userName, ownerId: handler, title: input.createTitle, requestId: switchId });
      tx.create(receipt, { tenantId, chatId, switchId, actorId: input.userId, targetLeadId: null, createTitle: input.createTitle,
        opportunityId, createdAt: FieldValue.serverTimestamp() });
      return { status: "created" as const, opportunityId };
    }
    const { from, target, contactId } = await readVerifiedConversationOpportunity(tx, { tenantId, userId: input.userId,
      userName: input.userName, sourceLeadId: old.crmBinding?.leadId || input.expectedLeadId,
      unlinkedContactId: route.unlinkedContactId }, targetLeadId);
    const contact = await tx.get(adminDb.collection("contacts").doc(contactId));
    if (!contact.exists || contact.get("tenantId") !== tenantId) throw new Error("opportunity_case_conflict");
    const oldGeneration = from && commercialCrmGeneration(from), generation = target && commercialCrmGeneration(target);
    if ((from && !oldGeneration) || (target && !generation)) throw new Error("opportunity_chat_unavailable");
    const fromBinding: CommercialCrmBinding | null = from && oldGeneration ? { leadId: from.id, generation: oldGeneration } : null;
    const binding: CommercialCrmBinding | null = target && generation ? { leadId: target.id, generation } : null;
    if (old.crmBinding && !matchesCommercialCrmBinding(old.crmBinding, fromBinding)) throw new Error("opportunity_record_replaced");
    if (matchesCommercialCrmBinding(fromBinding, binding)) throw new Error("case_already_active");

    const opportunityCases = routeRef.collection("opportunity_cases");
    const oldMapRef = fromBinding && opportunityCases.doc(digest(fromBinding.leadId, fromBinding.generation));
    const nextMapRef = binding && opportunityCases.doc(digest(binding.leadId, binding.generation));
    const [oldMap, nextMap] = await Promise.all([oldMapRef && tx.get(oldMapRef), nextMapRef && tx.get(nextMapRef)]);
    if (oldMap?.exists && (oldMap.get("caseId") !== old.caseId || oldMap.get("tenantId") !== tenantId)) {
      throw new Error("opportunity_case_conflict");
    }
    if (nextMap?.exists && (nextMap.get("tenantId") !== tenantId || typeof nextMap.get("caseId") !== "string")) {
      throw new Error("opportunity_case_conflict");
    }
    const nextId = nextMap?.exists ? id(nextMap.get("caseId"), "case_id") : binding
      ? `opportunity-${digest(tenantId, chatId, binding.leadId, binding.generation)}`
      : `conversation-${digest(tenantId, chatId, switchId)}`;
    if (nextId === old.caseId) throw new Error("opportunity_case_conflict");
    const nextRef = caseRef(nextId), nextSnap = await tx.get(nextRef), next = caseData(nextSnap.data(), tenantId, nextId);
    if ((nextMap?.exists && !next) || next && (nextSnap.get("primaryChatId") !== chatId ||
        nextSnap.get("routeActive") !== false || !matchesCommercialCrmBinding(next.crmBinding, binding))) {
      throw new Error("opportunity_case_conflict");
    }
    const workCaseIds = [old.caseId, nextId];
    const work = await tx.getAll(...workCaseIds.map((caseId) =>
      adminDb.collection("commercial_os_case_work_v1").doc(digest(tenantId, caseId))));
    if (work.some((item, i) => item.exists && (item.get("tenantId") !== tenantId || item.get("caseId") !== workCaseIds[i]))) {
      throw new Error("opportunity_case_conflict");
    }
    const now = FieldValue.serverTimestamp(), routeVersion = route.version + 1;
    const version = (next?.version || 0) + 1;
    const activated = { tenantId, caseId: nextId, primaryChatId: chatId, routeActive: true, ...(binding ? { crmBinding: binding } : {}),
      version, owner: { kind: "human", id: handler }, humanOverride: true,
      ...commercialWorkflowPatch({ state: "awaiting_human", caseVersion: version, sourceKind: "case_switch", sourceId: switchId }),
      updatedAt: now };
    if (next) tx.update(nextRef, { ...activated, lastHandoffTransferId: FieldValue.delete() });
    else tx.create(nextRef, { ...activated, createdAt: now });
    if (oldMapRef && !oldMap?.exists) tx.create(oldMapRef, { tenantId, caseId: old.caseId, crmBinding: fromBinding });
    if (nextMapRef && !nextMap?.exists) tx.create(nextMapRef, { tenantId, caseId: nextId, crmBinding: binding });
    tx.update(oldRef, { ...(fromBinding ? { crmBinding: fromBinding } : {}), routeActive: false, version: old.version + 1, updatedAt: now });
    tx.update(routeRef, { activeCaseId: nextId, version: routeVersion, lastOpportunitySwitchAt: now,
      unlinkedContactId: binding ? FieldValue.delete() : contactId, updatedAt: now });
    const selected = conversationSelectionRecord({ tenantId, chat: chatSnap, target, contact, actorId: input.userId,
      actorName: input.userName, requestId: `managed:${switchId}`, requestHash: digest("managed", switchId, targetLeadId || ""), beforeLeadId: from?.id || null });
    tx.create(selected.eventRef, selected.event);
    tx.update(chatRef, { leadId: targetLeadId, commercialContext: selected.selection,
      opportunityUnlinked: binding ? FieldValue.delete() : true, updatedAt: now });
    for (const item of work) if (item.exists && ["pending", "retry", "processing"].includes(item.get("status"))) {
      tx.update(item.ref, { requiresHumanReview: true, ...(item.get("status") === "processing" ? {} : { status: "needs_attention" }),
        lastOutcome: "opportunity_switched", updatedAt: now });
    }
    tx.create(receipt, { tenantId, chatId, switchId, fromCaseId: old.caseId, toCaseId: nextId, actorId: input.userId,
      fromLeadId: from?.id ?? null, targetLeadId, routeVersion, opportunitySwitchedAt: now, createdAt: now });
    return { status: "switched" as const };
  });
}
