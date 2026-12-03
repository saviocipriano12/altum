import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commerceSnapshotDigest } from "./event-identity";
import { commerceResourceClock } from "@/lib/commerce-event-clock";
import { decideProviderEventOrder, type ProviderFact, type ProviderOrderCursor } from "@/lib/provider-event-order";
import { CommerceResourceDeferred } from "@/lib/commerce-resource-deferred";

type Row = FirebaseFirestore.DocumentData;
type Resource = { kind: "order" | "cart"; id: string; data: Row; ref: FirebaseFirestore.DocumentReference };
type Part = { resource: Resource; ref: FirebaseFirestore.DocumentReference; before: Row | null; canonicalBefore: string;
  binding: string; incoming: ProviderFact; canWrite: boolean; decision: "apply" | "same_fact" | "stale" | "reconcile"; reason: string; nextFact: ProviderFact | null };
type Input = { tenantId: string; connectionId: string; provider: string; sourceEventId: string; payload: unknown;
  order?: Row; cart?: Row; readAuthority: (tx: FirebaseFirestore.Transaction) => Promise<Row> };
const collection = "commerce_resource_state_internal";
const millis = (v: unknown) => v && typeof v === "object" && "toMillis" in v && typeof v.toMillis === "function" ? v.toMillis() : 0;
function validFact(v: unknown): v is ProviderFact {
  if (!v || typeof v !== "object") return false;
  const r = v as Row;
  return /^[a-f0-9]{64}$/.test(String(r.fingerprint)) && typeof r.state === "string" && typeof r.clockDomain === "string"
    && (r.occurredAtMs === null || typeof r.occurredAtMs === "number" && Number.isFinite(r.occurredAtMs) && r.occurredAtMs > 0);
}
function resourceRef(input: Input, kind: Resource["kind"], id: string) {
  const key = createHash("sha256").update([input.tenantId, input.connectionId, id].map(v => v.trim().slice(0, 500)).join("|")).digest("hex").slice(0, 32);
  return adminDb.collection(kind === "order" ? "ecommerce_orders" : "ecommerce_abandoned_carts").doc(key);
}
/** Serializes the complete original order/cart handler, including CRM/actions.
 * A lease is execution exclusion, not provider order. An expired/partially
 * executed turn is held; it is never automatically stolen by another event. */
type Progress = { businessCommitted: boolean; receipt: string; shouldApply: (kind: Resource["kind"]) => boolean; assertActive: (tx?: FirebaseFirestore.Transaction) => Promise<void> };
export async function withCommerceResourceTurn(input: Input, execute: (progress: Progress) => Promise<Record<string, unknown>>) {
  const resources: Resource[] = [];
  for (const kind of ["order", "cart"] as const) {
    const data = input[kind], id = String(data?.[kind === "order" ? "externalOrderId" : "externalCartId"] || "");
    if (data && id) resources.push({ kind, id, data, ref: resourceRef(input, kind, id) });
  }
  if (!resources.length) return execute({ businessCommitted: false, receipt: "", shouldApply: () => true, assertActive: async () => {} });
  const token = randomUUID(), deadline = Date.now() + 3_000;
  const claimOnce = () => adminDb.runTransaction(async tx => {
    const connection = await input.readAuthority(tx), parts: Part[] = [];
    let busy = false, expired = false;
    for (const resource of resources) {
      const ref = adminDb.collection(collection).doc(commerceSnapshotDigest([input.tenantId, input.connectionId, input.provider, resource.kind, resource.id]));
      const before = (await tx.get(ref)).data() || null, canonical = (await tx.get(resource.ref)).data() || null;
      if (canonical && (canonical.tenantId !== input.tenantId || canonical.connectionId !== input.connectionId
        || canonical.provider !== input.provider || canonical[resource.kind === "order" ? "externalOrderId" : "externalCartId"] !== resource.id)) throw new Error("COMMERCE_RESOURCE_IDENTITY_CHANGED");
      const binding = commerceSnapshotDigest([input.tenantId, input.connectionId, input.provider, resource.kind, resource.id, connection.storeId || null, connection.storeUrl || null]);
      const incoming: ProviderFact = { ...commerceResourceClock(input.provider, input.payload, resource.kind),
        fingerprint: commerceSnapshotDigest(resource.data), state: "resource_snapshot" };
      const valid = !before || before.protocolVersion === 1 && before.tenantId === input.tenantId && before.connectionId === input.connectionId
        && before.provider === input.provider && before.kind === resource.kind && before.resourceId === resource.id && before.binding === binding
        && ["observed", "processing", "reconciliation_required"].includes(before.status)
        && (before.fact === null || validFact(before.fact) && before.fact.state === "resource_snapshot"
          && ["unknown", "commerce:" + input.provider + ":absolute"].includes(before.fact.clockDomain))
        && (before.status !== "observed" || validFact(before.fact) && typeof before.sourceEventId === "string" && before.sourceEventId.length > 0);
      const isProcessing = valid && before?.status === "processing";
      if (isProcessing && millis(before.leaseUntil) > Date.now()) busy = true;
      if (isProcessing && millis(before.leaseUntil) <= Date.now()) expired = true;
      const previous: ProviderOrderCursor | null = before ? { binding: before.binding, status: before.status === "processing" ? "reconciliation_required" : before.status, fact: before.fact } : null;
      const legacy = canonical && Object.fromEntries(Object.keys(resource.data).map(key => [key, canonical[key]]));
      const decision = !valid ? { decision: "reconcile" as const, reason: "resource_cursor_identity_or_protocol", nextFact: null }
        : isProcessing ? { decision: "reconcile" as const, reason: "expired_or_unconfirmed_resource_turn", nextFact: null }
        : decideProviderEventOrder({ binding, incoming, previous,
          legacyState: canonical && !before && commerceSnapshotDigest(legacy) !== incoming.fingerprint ? "unversioned_legacy_resource" : null });
      parts.push({ resource, ref, before, canonicalBefore: commerceSnapshotDigest(canonical), binding, incoming, canWrite: valid, ...decision });
    }
    // Never write a hold for an ordinary live contender, nor acquire a subset.
    if (busy) return { status: "busy" as const, parts };
    const stale = parts.some(p => p.decision === "stale");
    const held = expired || parts.some(p => p.decision === "reconcile") || stale && parts.some(p => p.decision === "apply");
    const unchanged = parts.every(p => p.decision === "same_fact");
    if (held || stale || unchanged) {
      for (const p of parts) {
        if (held && p.canWrite) {
          tx.set(p.ref, { ...(p.before || identity(p, input)), status: "reconciliation_required", fact: p.before?.fact || null,
            reason: expired ? "expired_or_unconfirmed_resource_turn" : p.reason, conflictingFact: p.incoming,
            conflictingSourceEventId: input.sourceEventId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        } else if (!held && p.decision === "same_fact") tx.set(p.ref, { fact: p.nextFact,
          sourceEventId: commerceSnapshotDigest(p.before?.fact) === commerceSnapshotDigest(p.nextFact) ? p.before!.sourceEventId : input.sourceEventId,
          lastObservedSourceEventId: input.sourceEventId }, { merge: true });
      }
      const status = held ? "reconcile" : stale ? "stale" : "same_fact";
      tx.set(adminDb.collection("ecommerce_events").doc(input.sourceEventId), { resourceOrdering: Object.fromEntries(parts.map(p => [p.resource.kind, { decision: status, reason: p.reason, cursorId: p.ref.id }])) }, { merge: true });
      return { status, parts };
    }
    for (const p of parts) tx.set(p.ref, { ...(p.before || identity(p, input)), status: "processing", fact: p.before?.fact || null,
      claimToken: token, sourceEventId: input.sourceEventId, pendingFact: p.nextFact,
      leaseUntil: new Date(Date.now() + 120_000), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { status: "claimed" as const, parts };
  });
  let claim = await claimOnce();
  while (claim.status === "busy" && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    claim = await claimOnce();
  }
  if (claim.status === "busy") throw new CommerceResourceDeferred();
  if (claim.status !== "claimed") return { orderApplied: false, cartApplied: false,
    requiresReconciliation: claim.status === "reconcile", resourceOrdering: Object.fromEntries(claim.parts.map(p => [p.resource.kind, { decision: claim.status, reason: p.reason, cursorId: p.ref.id }])) };
  const verify = async (tx: FirebaseFirestore.Transaction) => {
    await input.readAuthority(tx);
    const reads = await Promise.all(claim.parts.map(p => tx.get(p.ref)));
    if (reads.some(s => s.data()?.claimToken !== token || s.data()?.status !== "processing" || millis(s.data()?.leaseUntil) <= Date.now())) throw new Error("COMMERCE_RESOURCE_TURN_LOST");
  };
  const progress: Progress = { businessCommitted: false, receipt: commerceSnapshotDigest(token),
    shouldApply: kind => claim.parts.some(p => p.resource.kind === kind && p.decision === "apply"),
    assertActive: tx => tx ? verify(tx) : adminDb.runTransaction(verify) };
  try {
    const result = await execute(progress);
    await adminDb.runTransaction(async tx => {
      await verify(tx);
      for (const p of claim.parts) tx.set(p.ref, { ...identity(p, input), status: "observed", fact: p.nextFact, sourceEventId: input.sourceEventId,
        claimToken: FieldValue.delete(), leaseUntil: FieldValue.delete(), pendingFact: FieldValue.delete(), completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(adminDb.collection("ecommerce_events").doc(input.sourceEventId), { resourceOrdering: Object.fromEntries(claim.parts.map(p => [p.resource.kind, { decision: p.decision, reason: p.reason, cursorId: p.ref.id }])) }, { merge: true });
    });
    return { ...result, resourceOrdering: { ...(result.resourceOrdering as Record<string, unknown> || {}),
      ...Object.fromEntries(claim.parts.map(p => [p.resource.kind, { decision: p.decision, reason: p.reason, cursorId: p.ref.id }])) } };
  } catch (error) {
    // A failed first atomic write may safely release execution exclusion only
    // if no later effect began and the durable canonical state is unchanged.
    // Lost acknowledgements and any uncertainty remain held.
    await adminDb.runTransaction(async tx => {
      const snapshots = await Promise.all(claim.parts.flatMap(p => [tx.get(p.ref), tx.get(p.resource.ref)]));
      const pristine = !progress.businessCommitted && claim.parts.every((p, i) => commerceSnapshotDigest(snapshots[i * 2 + 1].data() || null) === p.canonicalBefore);
      for (const [i, p] of claim.parts.entries()) {
        const current = snapshots[i * 2].data();
        if (current?.claimToken !== token || current?.status !== "processing") continue;
        if (pristine) { if (p.before) tx.set(p.ref, p.before); else tx.delete(p.ref); }
        else tx.set(p.ref, { status: "reconciliation_required", reason: "resource_effects_not_confirmed", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
    }).catch(() => { /* Unchanged processing lease expires into a hold. */ });
    throw error;
  }
}
function identity(p: Part, input: Input) {
  return { protocolVersion: 1, tenantId: input.tenantId, connectionId: input.connectionId, provider: input.provider,
    kind: p.resource.kind, resourceId: p.resource.id, binding: p.binding, createdAt: p.before?.createdAt || FieldValue.serverTimestamp() };
}
