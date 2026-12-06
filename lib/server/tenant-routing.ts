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

export async function listTenantOperators(tenantId: string): Promise<TenantOperator[]> {
  const snap = await adminDb
    .collection("tenant_users")
    .where("tenantId", "==", tenantId)
    .where("status", "==", "active")
    .limit(80)
    .get();

  const items: Array<TenantOperator | null> = await Promise.all(
    snap.docs.map(async (doc): Promise<TenantOperator | null> => {
      const data = doc.data() as Record<string, unknown>;
      const role = clean(data.role, 40).toLowerCase();
      if (!["client_owner", "client_admin", "client_agent"].includes(role)) return null;

      const capabilities = getTenantCapabilities({
        role: role as TenantMembership["role"], status: "active",
        capabilities: (Array.isArray(data.capabilities) ? data.capabilities : []) as TenantMembership["capabilities"],
        capabilitiesConfigured: Object.prototype.hasOwnProperty.call(data, "capabilities"),
      });
      if (!capabilities.includes("respond_inbox")) return null;

      const userId = clean(data.userId, 140);
      if (!userId) return null;

      const userSnap = await adminDb.collection("users").doc(userId).get();
      const userData = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : {};

      if (userData.status === "blocked") return null;

      return {
        userId,
        name: clean(userData.name, 140) || clean(data.name, 140) || "Usuario",
        team: clean(data.team, 80) || "operacao",
        teamId: normalizeTeamId(data.team) || "operacao",
        availability: normalizeAvailability(data.availability),
        allowedChannels: parseStringList(data.allowedChannels),
        maxOpenChats: (() => {
          const parsed = Number(data.maxOpenChats);
          return Number.isFinite(parsed) && parsed > 0 ? Math.min(200, Math.round(parsed)) : null;
        })(),
        isSeller: inferClientAccessProfile({
          role,
          accessProfile: clean(data.accessProfile, 40),
          capabilities,
        }).id === "seller",
      } satisfies TenantOperator;
    })
  );

  return items
    .filter((item): item is TenantOperator => Boolean(item))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

async function getActiveLoadMap(tenantId: string, operators: TenantOperator[]) {
  const activeLoads = new Map<string, number>();
  const ownerIds = [...new Set(operators.map(operator => operator.userId))];
  const chats = adminDb.collection("chats").where("tenantId", "==", tenantId);
  const seen = new Set<string>();
  for (let offset = 0; offset < ownerIds.length; offset += 30) {
    const ids = ownerIds.slice(offset, offset + 30);
    const snapshots = await Promise.all(["assignedTo", "ownerId"].map(field =>
      chats.where(field, "in", ids).select("assignedTo", "ownerId", "status").get()));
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

async function loadAssignmentTeam(tenantId: string, input?: AssignmentInput) {
  const all = await listTenantOperators(tenantId);
  const operators = input?.responsibility === "lead" ? filterLeadOwners(all) : all;
  return { operators, activeLoads: await getActiveLoadMap(tenantId, operators) };
}

export async function resolveInboundAssignment(
  tenantId: string,
  input?: AssignmentInput,
) {
  const settings = await getTenantSettings(tenantId);
  const storedRules = getInboxRules(settings);
  if (inboxAssignmentGate(storedRules, !storedRules.businessHoursOnly || isWithinBusinessHours(settings))) return null;
  const team = await loadAssignmentTeam(tenantId, input);
  if (!team.operators.length) return null;

  const settingsCollection = adminDb.collection("tenant_settings");
  return adminDb.runTransaction(async tx => {
    const canonical = await tx.get(settingsCollection.doc(tenantId));
    const doc = canonical.exists ? canonical : (await tx.get(settingsCollection.where("tenantId", "==", tenantId).limit(1))).docs[0];
    const current = doc?.data();
    if (!current) return null;
    const rules = getInboxRules(current);
    const { operator } = evaluateInboxAssignment({
      ...team, ...input, rules, withinBusinessHours: !rules.businessHoursOnly || isWithinBusinessHours(current),
    });
    if (!operator) return null;
    tx.set(doc.ref, { rules: { inbox: {
      lastAssignedUserId: operator.userId, lastAssignedAt: FieldValue.serverTimestamp(),
    } } }, { merge: true });
    return operator;
  });
}

export async function previewInboundAssignment(tenantId: string, draft: RoutingDraft, channel: RoutingChannel, scenario: RoutingScenario): Promise<RoutingPreview> {
  const input: AssignmentInput = channel === "site_chat"
    ? { channel, requireChannelAccess: true } : { channel, responsibility: "lead" };
  const [settings, team] = await Promise.all([getTenantSettings(tenantId), loadAssignmentTeam(tenantId, input)]);
  const rules = { ...getInboxRules(settings), ...draft, defaultTeam: normalizeTeamId(draft.defaultTeam) || "comercial" };
  const operators = scenario === "offline"
    ? team.operators.map(operator => ({ ...operator, availability: "offline" as const })) : team.operators;
  const activeLoads = scenario === "at_capacity"
    ? new Map(operators.map(operator => [operator.userId, Math.max(operator.maxOpenChats || 0, team.activeLoads.get(operator.userId) || 0)])) : team.activeLoads;
  const { operator, reason } = evaluateInboxAssignment({
    ...input, operators, activeLoads, rules, priority: "medium",
    withinBusinessHours: scenario !== "outside_hours" && (!rules.businessHoursOnly || isWithinBusinessHours(settings)),
  });
  return {
    reason,
    result: operator ? { operator: operator.name, team: operator.team, open: activeLoads.get(operator.userId) || 0, limit: operator.maxOpenChats } : null,
    team: operators.map(operator => ({
      name: operator.name, availability: operator.availability, open: activeLoads.get(operator.userId) || 0, limit: operator.maxOpenChats,
    })),
  };
}
