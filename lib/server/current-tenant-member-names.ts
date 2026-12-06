import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";

/** Resolve display names for visible records only, from the same company. */
export async function loadCurrentTenantMemberNames(tenantId: string, userIds: string[]) {
  const ids = [...new Set(userIds.filter(id => id && id.length <= 180 && id.trim() === id && !id.includes("/")))];
  const memberships = adminDb.collection("tenant_users");
  const batches = [];
  for (let offset = 0; offset < ids.length; offset += 30) {
    batches.push(memberships.where("tenantId", "==", tenantId)
      .where("userId", "in", ids.slice(offset, offset + 30)).select("userId", "name", "status").get());
  }

  const names = new Map<string, string>();
  try {
    for (const { docs } of await Promise.all(batches)) {
      const canonicalIds = new Set(docs.filter(doc => doc.id === `${tenantId}_${doc.get("userId")}`).map(doc => doc.get("userId")));
      for (const doc of docs) {
        const { userId, name, status } = doc.data();
        if (canonicalIds.has(userId) && doc.id !== `${tenantId}_${userId}`) continue;
        if (status != null && status !== "active") continue;
        if (typeof name === "string" && name.trim() && !names.has(userId)) names.set(userId, name.trim().slice(0, 180));
      }
    }
  } catch {
    console.warn("Não foi possível atualizar os nomes dos responsáveis da empresa.");
  }
  return names;
}
