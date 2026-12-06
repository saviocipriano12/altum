import "server-only";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import {
  loadInboundAssignmentTeam,
  prepareInboundAssignment,
  prepareInboundReservationConsumption,
  preparePreferredInboundAssignment,
  reserveInboundAssignment,
} from "@/lib/server/tenant-routing";
import type { InboundOpportunityScope } from "./inbound-chat-lead";

type ExternalChannel = InboundOpportunityScope["channel"];
type Owner = { userId: string; name: string | null };

export type ExternalInboxRouting = {
  identityId: string;
  leadId: string | null;
  allowAutomatic: boolean;
  priority?: "medium" | "high";
  preferredOwnerId?: string | null;
  personalOwner?: Owner | null;
};

const clean = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 180) : "";
const leadOwner = (lead: FirebaseFirestore.DocumentData | undefined) => clean(lead?.ownerId || lead?.assignedTo || lead?.ownerUserId);

export function reserveExternalInboxAssignment(scope: InboundOpportunityScope, priority: "medium" | "high" = "medium") {
  return reserveInboundAssignment(scope.tenantId, scope.identityId, { channel: scope.channel, priority, responsibility: "lead" });
}

/** A personal channel or a current conversation owner takes precedence over intake. */
export async function prepareExternalInboxAssignment(
  tx: FirebaseFirestore.Transaction,
  tenantId: string,
  channel: ExternalChannel,
  current: FirebaseFirestore.DocumentData,
  routing: ExternalInboxRouting,
) {
  const slot = await prepareInboundReservationConsumption(tx, tenantId, routing.identityId, channel);
  const currentId = resolveCommercialAssigneeId(current);
  if (routing.personalOwner || currentId) {
    let known = routing.personalOwner;
    if (!known) {
      let name = clean(current.assignedUserName || current.ownerName);
      if (!name && !currentId.includes("/")) {
        name = clean((await tx.get(adminDb.collection("users").doc(currentId))).get("name"));
      }
      known = { userId: currentId, name: name || null };
    }
    return { owner: known, commit: () => slot?.commit() };
  }

  const leadId = current.opportunityUnlinked ? "" : clean(current.leadId) || clean(routing.leadId);
  const leadRef = leadId && !leadId.includes("/") ? adminDb.collection("leads").doc(leadId) : null;
  const lead = leadRef ? (await tx.get(leadRef)).data() : undefined;
  const currentLead = lead?.tenantId === tenantId ? lead : undefined;
  const currentLeadOwner = leadOwner(currentLead);
  // A reservation already occupies a slot. Check it before using the CRM
  // preference, which may be the owner selected by that very reservation.
  const reserved = routing.allowAutomatic && !current.opportunityUnlinked ? slot?.operator : null;
  const preferredId = current.opportunityUnlinked ? "" : currentLeadOwner || clean(routing.preferredOwnerId);
  const preferred = !reserved && preferredId ? await preparePreferredInboundAssignment(tx, tenantId, preferredId, channel) : null;
  const rules = { channel, responsibility: "lead" as const, priority: routing.priority || "medium" };
  const automatic = !reserved && !preferred && routing.allowAutomatic && !current.opportunityUnlinked
    ? await prepareInboundAssignment(tx, tenantId, await loadInboundAssignmentTeam(tenantId, rules), rules) : null;
  const owner = reserved || preferred?.operator || automatic?.operator || null;
  return {
    owner,
    commit: () => {
      slot?.commit();
      preferred?.commit();
      automatic?.commit();
      if (owner && leadRef && currentLead && !currentLeadOwner && routing.allowAutomatic) {
        tx.update(leadRef, { ownerId: owner.userId, owner: owner.name, updatedAt: FieldValue.serverTimestamp() });
      }
    },
  };
}
