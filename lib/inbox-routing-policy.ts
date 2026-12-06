export type TenantOperator = {
  userId: string;
  name: string;
  team: string;
  teamId: string;
  availability: "online" | "busy" | "offline";
  allowedChannels: string[];
  maxOpenChats: number | null;
  isSeller?: boolean;
};

export type InboxRoutingRules = {
  defaultTeam: string;
  teams: { id: string; channels: string[] }[];
  preferOnlineAgents: boolean;
  strictChannelRouting: boolean;
  fallbackToAnyAgent: boolean;
};

export type InboxAssignmentSettings = InboxRoutingRules & {
  assignmentMode: string;
  autoAssignOnInbound: boolean;
  prioritizeHighPriority: boolean;
  businessHoursOnly: boolean;
  lastAssignedUserId: string;
};

export type InboxAssignmentReason = "manual" | "outside_hours" | "no_operators" | "offline" | "at_capacity" | "channel" | "team";
export type InboxAssignmentDecision =
  | { operator: TenantOperator; reason: null }
  | { operator: null; reason: InboxAssignmentReason };

type EligibilityInput = {
  operators: TenantOperator[];
  activeLoads: Map<string, number>;
  channel?: string | null;
  rules: InboxRoutingRules;
  requireChannelAccess?: boolean;
};
function clean(value: unknown, max = 180) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function eligibleOperators(input: EligibilityInput): { items: TenantOperator[]; reason: InboxAssignmentReason | null } {
  const channel = clean(input.channel, 40).toLowerCase();
  const coversChannel = (item: TenantOperator) => !channel || item.allowedChannels.length === 0 || item.allowedChannels.includes(channel);
  if (input.operators.length === 0) return { items: [], reason: "no_operators" };
  const permitted = input.rules.strictChannelRouting || input.requireChannelAccess
    ? input.operators.filter(coversChannel) : input.operators;
  if (permitted.length === 0) return { items: [], reason: "channel" };
  const available = permitted.filter(item => item.availability !== "offline");
  if (available.length === 0) return { items: [], reason: "offline" };
  let eligible = available.filter(item => !item.maxOpenChats || (input.activeLoads.get(item.userId) || 0) < item.maxOpenChats);
  if (eligible.length === 0) return { items: [], reason: "at_capacity" };
  const channelTeamIds = channel
    ? input.rules.teams.filter((team) => team.channels.length === 0 || team.channels.includes(channel)).map((team) => team.id)
    : [];
  const preferredTeamIds = channelTeamIds.length > 0 ? channelTeamIds : [input.rules.defaultTeam].filter(Boolean);
  const teamMatched = eligible.filter((item) => preferredTeamIds.includes(item.teamId));
  if (teamMatched.length > 0) {
    eligible = teamMatched;
  } else if (!input.rules.fallbackToAnyAgent) return { items: [], reason: "team" };

  if (channel) {
    const channelMatched = eligible.filter(coversChannel);
    if (channelMatched.length > 0) eligible = channelMatched;
  }

  if (input.rules.preferOnlineAgents) {
    const online = eligible.filter((item) => item.availability === "online");
    if (online.length > 0) eligible = online;
  }
  return { items: eligible, reason: null };
}

export function filterEligibleOperators(input: EligibilityInput) {
  return eligibleOperators(input).items;
}

export function inboxAssignmentGate(rules: InboxAssignmentSettings, withinBusinessHours: boolean) {
  if (!rules.autoAssignOnInbound || !["round_robin", "least_loaded"].includes(rules.assignmentMode)) return "manual";
  if (rules.businessHoursOnly && !withinBusinessHours) return "outside_hours";
  return null;
}

export function evaluateInboxAssignment(input: EligibilityInput & {
  rules: InboxAssignmentSettings;
  withinBusinessHours: boolean;
  priority?: string | null;
}): InboxAssignmentDecision {
  const gate = inboxAssignmentGate(input.rules, input.withinBusinessHours);
  if (gate) return { operator: null, reason: gate };
  const { items, reason } = eligibleOperators(input);
  if (reason) return { operator: null, reason };

  const compareName = (a: TenantOperator, b: TenantOperator) => a.name.localeCompare(b.name, "pt-BR") || a.userId.localeCompare(b.userId);
  if (input.rules.assignmentMode === "round_robin") {
    items.sort(compareName);
    const previous = items.findIndex(item => item.userId === input.rules.lastAssignedUserId);
    return { operator: items[(previous + 1) % items.length], reason: null };
  }
  const preferAvailable = input.rules.prioritizeHighPriority && clean(input.priority, 20).toLowerCase() === "high";
  items.sort((a, b) => {
    const load = (input.activeLoads.get(a.userId) || 0) - (input.activeLoads.get(b.userId) || 0);
    const availability = preferAvailable ? Number(b.availability === "online") - Number(a.availability === "online") : 0;
    return load || availability || compareName(a, b);
  });
  return { operator: items[0], reason: null };
}

export function filterLeadOwners(operators: TenantOperator[]) {
  return operators.filter((operator) => operator.isSeller === true);
}

