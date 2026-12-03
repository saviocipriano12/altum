import { createHash } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialWorkflowPatch } from "./case-workflow";
import { commercialOsActivationRefs, isCertifiedCommercialOsExecution, isCommercialOsSuspended } from "./activation-readiness";
import { operatingPlanRefs } from "./operating-plan";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Mirrors an operator's manual Inbox assignment into the active commercial case. */
export async function stageManualCommercialAssignment(input: {
  tenantId: string; chatId: string; ownerId: string | null; actorId: string;
}, tx: Transaction, db: Firestore = adminDb): Promise<"disabled" | "unrouted" | "unchanged" | "transferred"> {
  const settings = (await tx.get(db.collection("tenant_settings").doc(input.tenantId))).data();
  if (!isCommercialOsSuspended(settings)) {
    if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") return "disabled";
    const [planHead, activation] = await Promise.all([
      tx.get(operatingPlanRefs(db, input.tenantId).headRef),
      tx.get(commercialOsActivationRefs(db, input.tenantId).headRef),
    ]);
    if (!isCertifiedCommercialOsExecution({ settings, planHead: planHead.data(), activation: activation.data() })) return "disabled";
  }
  const routeRef = db.collection("commercial_conversation_routes_v1")
    .doc(digest(input.tenantId, input.chatId));
  const route = (await tx.get(routeRef)).data();
  if (!route) return "unrouted";
  if (route.tenantId !== input.tenantId || route.chatId !== input.chatId ||
      typeof route.activeCaseId !== "string" || !route.activeCaseId) {
    throw new Error("manual_assignment_route_conflict");
  }
  const caseId = route.activeCaseId as string;
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, caseId));
  const snapshot = await tx.get(caseRef);
  const current = snapshot.data();
  if (!current || current.tenantId !== input.tenantId || current.caseId !== caseId ||
      current.primaryChatId !== input.chatId || current.routeActive !== true ||
      !Number.isSafeInteger(current.version) || current.version < 1) {
    throw new Error("manual_assignment_case_conflict");
  }
  const nextOwner = input.ownerId ? { kind: "human" as const, id: input.ownerId } : null;
  if (current.humanOverride === true &&
      current.owner?.kind === nextOwner?.kind && current.owner?.id === nextOwner?.id) return "unchanged";
  const version = current.version + 1;
  const transferId = `manual:${input.chatId}:${version}`;
  const eventRef = caseRef.collection("events").doc(digest(`transfer:${transferId}`));
  const now = FieldValue.serverTimestamp();
  tx.update(caseRef, { version, owner: nextOwner, humanOverride: true,
    ...commercialWorkflowPatch({ state: "awaiting_human", caseVersion: version,
      sourceKind: "ownership", sourceId: transferId }),
    lastHandoffTransferId: FieldValue.delete(), updatedAt: now });
  tx.create(eventRef, { tenantId: input.tenantId, caseId, transferId, kind: "owner_transferred",
    from: current.owner || null, to: nextOwner, reason: "Atribuição manual na Inbox",
    actorId: input.actorId, version, createdAt: now });
  return "transferred";
}
