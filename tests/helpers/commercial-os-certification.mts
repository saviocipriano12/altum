import { randomUUID } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialOsActivationRefs } from "@/lib/server/commercial-os/activation-readiness";
import { operatingPlanRefs } from "@/lib/server/commercial-os/operating-plan";

/** Test fixture only. Real code must use certifyAndEnableCommercialOs and its readiness checks. */
export async function seedCommercialOsExecutionCertificate(tenantId: string) {
  const plan = (await operatingPlanRefs(adminDb, tenantId).headRef.get()).data();
  if (!plan?.activeVersionId || !Number.isSafeInteger(plan.revision)) throw new Error("test_active_plan_missing");
  const certificateId = `test-certificate-${randomUUID()}`;
  const activation = { tenantId, activationId: certificateId, certificateId, status: "active",
    requestedBy: "test-fixture", planVersionId: plan.activeVersionId, planRevision: plan.revision };
  await Promise.all([
    commercialOsActivationRefs(adminDb, tenantId).headRef.set(activation),
    adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false }, commercialOs: {
      executionEnabled: true, executor: "commercial_os", activation: { certificateId, status: "active",
        planVersionId: plan.activeVersionId, planRevision: plan.revision } } }, { merge: true }),
  ]);
}
