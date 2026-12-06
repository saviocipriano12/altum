import type { TenantMembership } from './server/tenant';

function clean(value: unknown, max = 180) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export function hasTeamWideCommercialAccess(membership: { role?: string; capabilities: readonly string[] }) {
  if (
    membership.role === "client_owner" ||
    membership.role === "client_admin" ||
    membership.role === "agency_owner" ||
    membership.role === "agency_admin" ||
    membership.role === "agency_agent"
  ) {
    return true;
  }

  return (
    membership.capabilities.includes("view_team_records") ||
    membership.capabilities.includes("manage_users") ||
    membership.capabilities.includes("manage_settings")
  );
}

/** Canonical presence is authoritative, including an explicit unassignment.
 * Legacy aliases are consulted only without assignedTo; the first nonempty
 * alias wins. Invalid types fail closed. IDs are compared exactly, as in Rules.
 */
export function resolveCommercialAssigneeId(record: Record<string, unknown>): string {
  if (Object.prototype.hasOwnProperty.call(record, "assignedTo")) {
    return typeof record.assignedTo === "string" ? record.assignedTo : "";
  }
  for (const field of ["ownerId", "ownerUserId", "assignedUserId", "responsavelId"]) {
    const value = record[field];
    if (value !== undefined && value !== null && value !== "") {
      return typeof value === "string" ? value : "";
    }
  }
  return "";
}

export function projectChatAssigneeName<T extends Record<string, unknown>>(chat: T, names: ReadonlyMap<string, string>) {
  const id = resolveCommercialAssigneeId(chat);
  if (!id && Object.prototype.hasOwnProperty.call(chat, "assignedTo")) {
    return { ...chat, ownerId: null, ownerName: null, assignedUserName: null };
  }
  const name = names.get(id);
  return name ? { ...chat, ownerName: name, assignedUserName: name } : chat;
}

export function isOpenUnassignedConversation(chat: Record<string, unknown>) {
  const status = typeof chat.status === "string" ? chat.status.trim().toLowerCase() : "";
  return !["resolved", "archived", "closed", "merged"].includes(status) && !resolveCommercialAssigneeId(chat);
}

export function canAccessAssignedCommercialRecord(
  membership: TenantMembership,
  userId: string,
  record: Record<string, unknown>
) {
  if (hasTeamWideCommercialAccess(membership)) return true;

  const currentUserId = typeof userId === "string" ? userId : "";
  const channelScope = clean(record.channelScope, 40).toLowerCase();
  const channelOwnerUserId = clean(record.channelOwnerUserId, 140);
  if (channelScope === "personal") {
    return Boolean(currentUserId && channelOwnerUserId === currentUserId);
  }
  const ownerId = resolveCommercialAssigneeId(record);

  return Boolean(currentUserId && ownerId === currentUserId);
}

export function canManagePersonalChannel(
  membership: TenantMembership,
  userId: string,
  channel: Record<string, unknown>
) {
  if (hasTeamWideCommercialAccess(membership)) return true;
  if (!membership.capabilities.includes("manage_personal_channel")) return false;
  return clean(channel.channelScope, 40).toLowerCase() === "personal" && clean(channel.ownerUserId, 140) === clean(userId, 140);
}
