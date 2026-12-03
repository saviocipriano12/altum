import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { refreshCreativeJob, type MediaConnection } from "@/lib/server/agent-os/creative-executor";
import { mediaConnectionAvailability } from "@/lib/server/agent-os/creative-model-router";

type JobRouteData = {
  connectionId?: unknown;
  fallbackConnectionIds?: unknown;
  capability?: unknown;
  tenantId?: unknown;
  providerId?: unknown;
};

type StoredConnection = MediaConnection & { status?: unknown; capabilities?: unknown; scope?: unknown; tenantId?: unknown; health?: unknown };

function authorized(connection: StoredConnection, job: JobRouteData) {
  const tenantId = typeof job.tenantId === "string" ? job.tenantId : "";
  const scoped = connection.scope === "platform" || (connection.scope === "tenant"
    && tenantId !== "platform" && connection.tenantId === tenantId);
  return Boolean(tenantId && scoped && connection.credential
    && Array.isArray(connection.capabilities) && connection.capabilities.includes(job.capability)
    && mediaConnectionAvailability({ status: String(connection.status || "pending_config"), health: connection.health }).available);
}

function unavailable(): never {
  throw new RouteAuthError(409, "media_connection_not_authorized", "A conexão desta geração não está disponível com a autorização atual.");
}

export async function refreshStoredCreativeJob(
  job: JobRouteData & { providerJobId?: unknown; providerStatusUrl?: unknown },
  assertPollCurrent?: () => Promise<void>,
) {
  if (typeof job.connectionId !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(job.connectionId)) return unavailable();
  const ref = adminDb.collection("tool_connections").doc(job.connectionId);
  const original = await ref.get();
  const connection = original.data() as StoredConnection | undefined;
  if (!connection || !authorized(connection, job) || (job.providerId && job.providerId !== connection.providerId)) return unavailable();
  const assertCurrent = async () => {
    await assertPollCurrent?.();
    const current = await ref.get();
    if (!current.updateTime || !original.updateTime?.isEqual(current.updateTime)) return unavailable();
  };
  return refreshCreativeJob(connection, job, assertCurrent);
}

/** Resolves the immutable route order saved with a creative job. Credentials
 * remain in Firestore and are never copied into the job or returned to a UI. */
export async function loadCreativeExecutionCandidates(job: JobRouteData) {
  const ids = [
    typeof job.connectionId === "string" ? job.connectionId : "",
    ...(Array.isArray(job.fallbackConnectionIds) ? job.fallbackConnectionIds.filter((value): value is string => typeof value === "string") : []),
  ].filter((id, index, all) => /^[A-Za-z0-9_-]{1,180}$/.test(id) && all.indexOf(id) === index).slice(0, 8);
  const snapshots = await Promise.all(ids.map((id) => adminDb.collection("tool_connections").doc(id).get()));
  return snapshots.flatMap((snapshot) => {
    if (!snapshot.exists) return [];
    const connection = snapshot.data()! as StoredConnection;
    if (!authorized(connection, job)) return [];
    return [{ id: snapshot.id, connection, refreshConnection: async () => {
      const current = (await snapshot.ref.get()).data() as StoredConnection | undefined;
      if (!current || !authorized(current, job) || current.providerId !== connection.providerId) return unavailable();
      return current;
    } }];
  });
}
