import { createHash } from "node:crypto";
import { FieldValue, type DocumentData, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone } from "@/app/lib/server/phone";
import { getTenantCapabilities, type TenantMembership } from "@/lib/server/tenant";
import { isEvolutionWhatsAppProvider } from "@/lib/server/messaging/registry";
import type { CommercialHandoffDestination } from "@/lib/commercial-operating-plan";

export function handoffDestinationRef(tenantId: string, db: Firestore = adminDb) {
  return db.collection("commercial_os_handoff_destinations_v1").doc(createHash("sha256").update(tenantId).digest("hex"));
}

export function readHandoffDestination(data: DocumentData | undefined, tenantId: string) {
  if (!data) return { revision: 0, destination: null };
  if (data.tenantId !== tenantId || !Number.isSafeInteger(data.revision) || data.revision < 1) {
    throw new Error("invalid_handoff_destination_scope");
  }
  return { revision: data.revision as number, destination: data.destination as CommercialHandoffDestination | null };
}

export function isHandoffResponder(member: DocumentData | undefined, tenantId: string, userId?: string) {
  return Boolean(member && member.tenantId === tenantId && (!userId || member.userId === userId) &&
    typeof member.userId === "string" && ["client_owner", "client_admin", "client_agent"].includes(member.role) &&
    getTenantCapabilities({ role: member.role, status: member.status,
      capabilities: Array.isArray(member.capabilities) ? member.capabilities : [],
      capabilitiesConfigured: Object.prototype.hasOwnProperty.call(member, "capabilities") } as TenantMembership)
      .includes("respond_inbox"));
}

export function isHandoffWhatsAppChannel(channel: DocumentData | undefined, tenantId: string): boolean {
  return Boolean(channel && channel.tenantId === tenantId && channel.type === "whatsapp" &&
    channel.status === "active" && channel.channelScope === "shared" &&
    isEvolutionWhatsAppProvider(channel.provider));
}

export async function configureHandoffDestination(input: { tenantId: string; actorId: string; revision: number;
  destination: CommercialHandoffDestination | null }) {
  const { tenantId, actorId, revision } = input;
  const ref = handoffDestinationRef(tenantId);
  const destination = input.destination && { ...input.destination, phone: normalizePhone(input.destination.phone) };
  if (destination && (!/^[1-9][0-9]{9,14}$/.test(destination.phone) ||
    !/^[+0-9().\s-]+$/.test(input.destination!.phone))) throw new Error("invalid_handoff_phone");
  return adminDb.runTransaction(async (tx) => {
    const stored = readHandoffDestination((await tx.get(ref)).data(), tenantId);
    if (stored.revision !== revision) throw new Error("stale_handoff_destination");
    if (destination) {
      const [members, channel, user] = await Promise.all([
        tx.get(adminDb.collection("tenant_users").where("tenantId", "==", tenantId).where("userId", "==", destination.userId).limit(1)),
        tx.get(adminDb.collection("tenant_channels").doc(destination.channelId)),
        tx.get(adminDb.collection("users").doc(destination.userId)),
      ]);
      if (!isHandoffResponder(members.docs[0]?.data(), tenantId, destination.userId) || user.get("status") === "blocked") {
        throw new Error("human_assignment_unavailable");
      }
      if (!isHandoffWhatsAppChannel(channel.data(), tenantId) ||
          normalizePhone(channel.get("phoneNumber")) === destination.phone) throw new Error("handoff_channel_unavailable");
    }
    tx.set(ref, { tenantId, destination, revision: revision + 1, updatedBy: actorId, updatedAt: FieldValue.serverTimestamp() });
    return { revision: revision + 1 };
  });
}
