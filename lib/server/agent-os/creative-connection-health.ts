import "server-only";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CreativeExecutionAttempt } from "@/lib/server/agent-os/creative-executor";

/**
 * Execution evidence is the authoritative health signal for media providers.
 * A saved key is not enough: a provider is cooled down after an actual quota,
 * validation or availability failure, and earns its healthy state back only
 * when it accepts a real approved job.
 */
export async function recordCreativeConnectionAttempts(attempts: CreativeExecutionAttempt[]) {
  if (!attempts.length) return;
  const now = Date.now();
  const updates = attempts.filter(attempt => attempt.connectionId && attempt.tenantId && attempt.status !== "started");
  if (!updates.length) return;
  await adminDb.runTransaction(async transaction => {
    const snapshots = await transaction.getAll(...updates.map(attempt => adminDb.collection("tool_connections").doc(attempt.connectionId)));
    for (const [index, attempt] of updates.entries()) {
      const snapshot = snapshots[index];
      const connection = snapshot.data();
      const scoped = connection?.scope === "platform" || (connection?.scope === "tenant" && connection.tenantId === attempt.tenantId);
      if (!connection || !scoped || connection.providerId !== attempt.providerId
        || !["configured_unapproved", "approved", "healthy", "degraded"].includes(connection.status)
        || ["disabled", "revoked"].includes(connection.health?.status)) continue;
      const ref = snapshot.ref;
      if (attempt.status === "submitted" || attempt.status === "completed") {
        transaction.set(ref, {
          status: "healthy",
          health: {
            status: "healthy",
            lastSucceededAt: FieldValue.serverTimestamp(),
            lastExecutionStatus: attempt.status,
            cooldownUntil: null,
            consecutiveFailures: 0,
          },
          lastHealthAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        continue;
      }
      if (attempt.status === "failed") {
        // A short circuit breaker keeps an exhausted provider out of new routes.
        transaction.set(ref, {
          status: "degraded",
          health: {
            status: "degraded",
            lastFailedAt: FieldValue.serverTimestamp(),
            lastExecutionStatus: "failed",
            lastFailureReason: (attempt.reason || "provider_unavailable").slice(0, 500),
            cooldownUntil: new Date(now + 2 * 60_000),
            consecutiveFailures: FieldValue.increment(1),
          },
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
    }
  });
}
