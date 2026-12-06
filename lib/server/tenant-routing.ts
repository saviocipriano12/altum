import { evaluateInboxAssignment, filterLeadOwners, inboxAssignmentGate, type TenantOperator } from "@/lib/inbox-routing-policy";
export { filterEligibleOperators } from "@/lib/inbox-routing-policy";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getTenantCapabilities, getTenantSettings, type TenantMembership } from "@/lib/server/tenant";
import { inferClientAccessProfile } from "@/lib/client-access-profiles";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import type { RoutingChannel, RoutingDraft, RoutingPreview, RoutingScenario } from "@/lib/inbox-routing-preview";

function clean(value: unknown, max = 180) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function normalizeTeamId(value: unknown) {
  return clean(value, 80).toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
}

function getLocalBusinessDateParts(timezone: string, instant: Date) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || "America/Sao_Paulo",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
  return {
    weekday: String(parts.weekday || "").toLowerCase(),
    minutes: Number(parts.hour || 0) * 60 + Number(parts.minute || 0),
  };
}

function parseHourToMinutes(value: string) {
  const match = value.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function isWithinBusinessHours(settings: Record<string, unknown> | null, instant = new Date()) {
  const raw = (clean(settings?.businessHours, 240) || "Seg-Sex 09:00-18:00").normalize("NFD").replace(/\p{Diacritic}/gu, "");
  const match = raw.match(/(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})/);
  const start = parseHourToMinutes(match?.[1] || "09:00") ?? 9 * 60;
  const end = parseHourToMinutes(match?.[2] || "18:00") ?? 18 * 60;
  let local;
  try {
    local = getLocalBusinessDateParts(clean(settings?.timezone, 80) || "America/Sao_Paulo", instant);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    local = getLocalBusinessDateParts("America/Sao_Paulo", instant);
  }
  const { weekday, minutes } = local;
  const isWeekend = weekday === "sat" || weekday === "sun";
  const weekdaysOnly = /seg\s*[-a]\s*sex|mon\s*[-a]\s*fri/i.test(raw) || !/sab|dom|sat|sun/i.test(raw);
  if (weekdaysOnly && isWeekend) return false;
  return minutes >= start && minutes <= end;
}

export function getInboxRules(settings: Record<string, unknown> | null) {
  const rules =
    settings?.rules && typeof settings.rules === "object"
      ? (settings.rules as Record<string, unknown>)
      : {};
  const inbox =
    rules.inbox && typeof rules.inbox === "object"
      ? (rules.inbox as Record<string, unknown>)
      : {};

  return {
    assignmentMode: clean(inbox.assignmentMode || "manual", 40).toLowerCase(),
    autoAssignOnInbound: inbox.autoAssignOnInbound === true,
    prioritizeHighPriority: inbox.prioritizeHighPriority !== false,
    preferOnlineAgents: inbox.preferOnlineAgents !== false,
    strictChannelRouting: inbox.strictChannelRouting === true,
    fallbackToAnyAgent: inbox.fallbackToAnyAgent !== false,
    businessHoursOnly: inbox.businessHoursOnly === true,
    defaultTeam: normalizeTeamId(inbox.defaultTeam) || "comercial",
    teams: Array.isArray(inbox.teams)
      ? inbox.teams
          .map((item) => {
            const team = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
            return {
              id: normalizeTeamId(team.id || team.name),
              channels: parseStringList(team.channels),
              isDefault: team.isDefault === true,
            };
          })
          .filter((item) => item.id)
          .slice(0, 20)
      : [],
    lastAssignedUserId: clean(inbox.lastAssignedUserId, 140),
  };
}

function parseStringList(value: unknown, maxItems = 8, maxItemLen = 40) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];

  return Array.from(
    new Set(
      source
        .map((item) => clean(item, maxItemLen).toLowerCase())
        .filter(Boolean)
    )
  ).slice(0, maxItems);
}

function normalizeAvailability(value: unknown): TenantOperator["availability"] {
  const availability = clean(value, 20).toLowerCase();
  if (availability === "busy") return "busy";
  if (availability === "offline") return "offline";
  return "online";
}

function isClosedChatStatus(value: unknown) {
  const status = clean(value, 40).toLowerCase();
  return ["resolved", "archived", "closed", "merged"].includes(status);
}

function readOperator(data: Record<string, unknown>, userData: Record<string, unknown>): TenantOperator | null {
  const role = clean(data.role, 40).toLowerCase();
  if (data.status !== "active" || !["client_owner", "client_admin", "client_agent"].includes(role) ||
      userData.status === "blocked" || userData.status === "inactive") return null;
  const capabilities = getTenantCapabilities({
    role: role as TenantMembership["role"], status: "active",
    capabilities: (Array.isArray(data.capabilities) ? data.capabilities : []) as TenantMembership["capabilities"],
    capabilitiesConfigured: Object.prototype.hasOwnProperty.call(data, "capabilities"),
  });
  const userId = clean(data.userId, 140);
  if (!userId || !capabilities.includes("respond_inbox")) return null;
  const limit = Math.round(Number(data.maxOpenChats));
  return {
    userId,
    name: clean(userData.name, 140) || clean(data.name, 140) || "Usuario",
    team: clean(data.team, 80) || "operacao",
    teamId: normalizeTeamId(data.team) || "operacao",
    availability: normalizeAvailability(data.availability),
    allowedChannels: parseStringList(data.allowedChannels),
    maxOpenChats: Number.isFinite(limit) && limit > 0 ? Math.min(200, limit) : null,
    isSeller: inferClientAccessProfile({ role, accessProfile: clean(data.accessProfile, 40), capabilities }).id === "seller",
  };
}

export async function listTenantOperators(tenantId: string): Promise<TenantOperator[]> {
  const snap = await adminDb
    .collection("tenant_users")
    .where("tenantId", "==", tenantId)
    .where("status", "==", "active")
    .limit(80)
    .get();

  const items: Array<TenantOperator | null> = await Promise.all(
    snap.docs.map(async (doc): Promise<TenantOperator | null> => {
      const data = doc.data();
      const userId = clean(data.userId, 140);
      if (!userId || userId.includes("/")) return null;
      const userSnap = await adminDb.collection("users").doc(userId).get();
      return readOperator(data, userSnap.data() || {});
    })
  );

  return items
    .filter((item): item is TenantOperator => Boolean(item))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

async function getActiveLoadMap(tx: FirebaseFirestore.Transaction, tenantId: string, operators: TenantOperator[]) {
  const activeLoads = new Map<string, number>();
  const ownerIds = [...new Set(operators.map(operator => operator.userId))];
  const chats = adminDb.collection("chats").where("tenantId", "==", tenantId);
  const seen = new Set<string>();
  for (let offset = 0; offset < ownerIds.length; offset += 30) {
    const ids = ownerIds.slice(offset, offset + 30);
    const snapshots = await Promise.all(["assignedTo", "ownerId"].map(field => {
      const query = chats.where(field, "in", ids).select("assignedTo", "ownerId", "status");
      return tx.get(query);
    }));
    for (const { docs } of snapshots) {
      for (const doc of docs) {
        if (seen.has(doc.id)) continue;
        seen.add(doc.id);
        const data = doc.data();
        if (isClosedChatStatus(data.status)) continue;
        const ownerId = resolveCommercialAssigneeId(data);
        if (ownerId) activeLoads.set(ownerId, (activeLoads.get(ownerId) || 0) + 1);
      }
    }
  }
  return activeLoads;
}

type AssignmentInput = { channel?: string | null; priority?: string | null; responsibility?: "conversation" | "lead"; requireChannelAccess?: boolean };
const INBOUND_RESERVATION_MS = 5 * 60_000;

async function listAssignmentTeam(tenantId: string, input?: AssignmentInput) {
  const all = await listTenantOperators(tenantId);
  return input?.responsibility === "lead" ? filterLeadOwners(all) : all;
}

export async function loadInboundAssignmentTeam(
  tenantId: string,
  input?: AssignmentInput,
) {
  const settings = await getTenantSettings(tenantId);
  const storedRules = getInboxRules(settings);
  if (inboxAssignmentGate(storedRules, !storedRules.businessHoursOnly || isWithinBusinessHours(settings))) return [];
  return listAssignmentTeam(tenantId, input);
}

function reservationsFor(tenantId: string) {
  return adminDb.collection("tenant_settings").doc(tenantId).collection("inbound_routing_reservations");
}

async function prepareCapacityFence(tx: FirebaseFirestore.Transaction, tenantId: string) {
  const fence = adminDb.collection("tenant_settings").doc(tenantId).collection("inbound_routing_control").doc("capacity");
  await tx.get(fence);
  return () => tx.set(fence, { updatedAt: FieldValue.serverTimestamp() });
}

async function readCapacity(tx: FirebaseFirestore.Transaction, tenantId: string, operators: TenantOperator[], now: Date) {
  const pendingQuery = reservationsFor(tenantId).where("expiresAt", ">", now).select("userId");
  const [open, pending] = await Promise.all([
    getActiveLoadMap(tx, tenantId, operators), tx.get(pendingQuery),
  ]);
  const reserved = new Map<string, number>();
  for (const row of pending.docs) {
    const userId = clean(row.get("userId"), 140);
    if (userId) reserved.set(userId, (reserved.get(userId) || 0) + 1);
  }
  const activeLoads = new Map(operators.map(({ userId }) => [userId, (open.get(userId) || 0) + (reserved.get(userId) || 0)]));
  return { activeLoads, open, reserved };
}

/** Prepare the choice in the transaction that will commit the slot. The
 * caller still has room for its own reads before advancing the cursor. */
export async function prepareInboundAssignment(tx: FirebaseFirestore.Transaction, tenantId: string,
  operators: TenantOperator[], input?: AssignmentInput) {
  if (!operators.length) return null;
  const settingsCollection = adminDb.collection("tenant_settings");
  const canonical = await tx.get(settingsCollection.doc(tenantId));
  const doc = canonical.exists ? canonical : (await tx.get(settingsCollection.where("tenantId", "==", tenantId).limit(1))).docs[0];
  const current = doc?.data();
  if (!current) return null;
  const rules = getInboxRules(current);
  const withinBusinessHours = !rules.businessHoursOnly || isWithinBusinessHours(current);
  if (inboxAssignmentGate(rules, withinBusinessHours)) return null;
  const claimSlot = await prepareCapacityFence(tx, tenantId);
  const { activeLoads } = await readCapacity(tx, tenantId, operators, new Date());
  const { operator } = evaluateInboxAssignment({ operators, activeLoads, ...input, rules, withinBusinessHours });
  if (!operator) return null;
  return {
    operator,
    requiresChannelAccess: rules.strictChannelRouting || input?.requireChannelAccess === true,
    commit: () => {
      claimSlot();
      tx.set(doc.ref, { rules: { inbox: {
        lastAssignedUserId: operator.userId, lastAssignedAt: FieldValue.serverTimestamp(),
      } } }, { merge: true });
    },
  };
}

export async function resolveInboundAssignment(tenantId: string, input?: AssignmentInput) {
  const operators = await loadInboundAssignmentTeam(tenantId, input);
  if (!operators.length) return null;
  return adminDb.runTransaction(async tx => {
    const prepared = await prepareInboundAssignment(tx, tenantId, operators, input);
    prepared?.commit();
    return prepared?.operator || null;
  });
}

/** Hold the slot while intake prepares the CRM record. The caller supplies
 * either the widget chat ID or the external conversation's stable identity. */
export async function reserveInboundAssignment(tenantId: string, conversationKey: string, input: AssignmentInput) {
  const operators = await loadInboundAssignmentTeam(tenantId, input);
  if (!operators.length) return null;
  const reservations = reservationsFor(tenantId);
  const ref = reservations.doc(conversationKey);
  const channel = input.channel || "site_chat";
  return adminDb.runTransaction(async tx => {
    const chats = adminDb.collection("chats");
    const [chat, pending] = await Promise.all([tx.get(chats.doc(conversationKey)), tx.get(ref)]);
    if (chat.exists) return null;
    const previous = pending.data();
    const now = new Date();
    if (previous && previous.expiresAt?.toMillis?.() > now.getTime()) {
      if ((previous.channel || "site_chat") !== channel) return null;
      const existing = operators.find(operator => operator.userId === previous.userId);
      if (existing) return existing;
    }
    if (channel !== "site_chat") {
      const identity = (await tx.get(adminDb.collection("chat_identities").doc(conversationKey))).data();
      const chatId = clean(identity?.chatId, 180);
      if (identity?.tenantId === tenantId && identity.channel === channel && chatId && !chatId.includes("/")) {
        if ((await tx.get(chats.doc(chatId))).get("tenantId") === tenantId) return null;
      }
    }
    const prepared = await prepareInboundAssignment(tx, tenantId, operators, input);
    const expired = await tx.get(reservations.where("expiresAt", "<=", now).limit(8));
    for (const row of expired.docs) {
      if (row.id !== conversationKey || !prepared) tx.delete(row.ref);
    }
    if (!prepared) return null;
    tx.set(ref, {
      userId: prepared.operator.userId, channel,
      requiresChannelAccess: prepared.requiresChannelAccess, responsibility: input.responsibility || "conversation",
      expiresAt: new Date(Date.now() + INBOUND_RESERVATION_MS),
    });
    prepared.commit();
    return prepared.operator;
  });
}

export async function prepareInboundReservationConsumption(tx: FirebaseFirestore.Transaction, tenantId: string,
  conversationKey: string, channel = "site_chat") {
  const ref = reservationsFor(tenantId).doc(conversationKey);
  const pending = (await tx.get(ref)).data();
  if (!pending || (pending.channel || "site_chat") !== channel) return null;
  const claimSlot = await prepareCapacityFence(tx, tenantId);
  const userId = clean(pending?.userId, 140);
  const verified = pending.expiresAt?.toMillis?.() > Date.now() ? await readCurrentOperator(tx, tenantId, userId) : null;
  const operator = verified && verified.availability !== "offline" &&
      (pending.responsibility !== "lead" || verified.isSeller) &&
      (channel !== "site_chat" && !pending.requiresChannelAccess || allowsChannel(verified, channel))
    ? verified : null;
  return {
    operator,
    commit: () => {
      if (operator) claimSlot();
      tx.delete(ref);
    },
  };
}

function allowsChannel(operator: TenantOperator, channel: string) {
  return !operator.allowedChannels.length || operator.allowedChannels.includes(channel);
}

async function readCurrentOperator(tx: FirebaseFirestore.Transaction, tenantId: string, userId: string) {
  if (!userId || userId.includes("/")) return null;
  const [membership, user] = await Promise.all([
    tx.get(adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`)),
    tx.get(adminDb.collection("users").doc(userId)),
  ]);
  const member = membership.data();
  if (member?.tenantId !== tenantId || member.userId !== userId) return null;
  return readOperator(member, user.data() || {});
}

export async function preparePreferredInboundAssignment(tx: FirebaseFirestore.Transaction, tenantId: string, userId: string, channel: string) {
  const operator = await readCurrentOperator(tx, tenantId, userId);
  if (!operator || operator.availability === "offline" || !allowsChannel(operator, channel)) return null;
  if (operator.maxOpenChats === null) return { operator, commit: () => {} };
  const commit = await prepareCapacityFence(tx, tenantId);
  const { activeLoads } = await readCapacity(tx, tenantId, [operator], new Date());
  if ((activeLoads.get(userId) || 0) >= operator.maxOpenChats) return null;
  return { operator, commit };
}

export async function previewInboundAssignment(tenantId: string, draft: RoutingDraft, channel: RoutingChannel, scenario: RoutingScenario): Promise<RoutingPreview> {
  const input: AssignmentInput = channel === "site_chat"
    ? { channel, requireChannelAccess: true } : { channel, responsibility: "lead" };
  const [settings, team] = await Promise.all([getTenantSettings(tenantId), listAssignmentTeam(tenantId, input)]);
  const { activeLoads: currentLoads, open, reserved } = await adminDb.runTransaction(
    tx => readCapacity(tx, tenantId, team, new Date()), { readOnly: true },
  );
  const rules = { ...getInboxRules(settings), ...draft, defaultTeam: normalizeTeamId(draft.defaultTeam) || "comercial" };
  const operators = scenario === "offline"
    ? team.map(operator => ({ ...operator, availability: "offline" as const })) : team;
  const activeLoads = scenario === "at_capacity"
    ? new Map(operators.map(operator => [operator.userId, Math.max(operator.maxOpenChats || 0, currentLoads.get(operator.userId) || 0)])) : currentLoads;
  const { operator, reason } = evaluateInboxAssignment({
    ...input, operators, activeLoads, rules, priority: "medium",
    withinBusinessHours: scenario !== "outside_hours" && (!rules.businessHoursOnly || isWithinBusinessHours(settings)),
  });
  return {
    reason,
    result: operator ? { operator: operator.name, team: operator.team, open: open.get(operator.userId) || 0,
      reserved: reserved.get(operator.userId) || 0, limit: operator.maxOpenChats } : null,
    team: operators.map(operator => ({
      name: operator.name, availability: operator.availability,
      open: scenario === "at_capacity" ? (activeLoads.get(operator.userId) || 0) - (reserved.get(operator.userId) || 0) : open.get(operator.userId) || 0,
      reserved: reserved.get(operator.userId) || 0, limit: operator.maxOpenChats,
    })),
  };
}
