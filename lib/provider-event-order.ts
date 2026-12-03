/** Pure resource-order decision. Caller must authenticate and bind the resource,
 * then read/commit its cursor in the same transaction as the business effects.
 * Local arrival time and lexical event IDs are never provider order. */
export type ProviderClock = { occurredAtMs: number | null; clockDomain: string };
export type ProviderFact = ProviderClock & { fingerprint: string; state: string };
export type ProviderOrderCursor = { binding: string; status: "observed" | "reconciliation_required"; fact: ProviderFact | null };
export type ProviderOrderDecision = {
  decision: "apply" | "same_fact" | "stale" | "reconcile";
  reason: string;
  nextFact: ProviderFact | null;
};
function known(clock: ProviderClock): clock is ProviderClock & { occurredAtMs: number } {
  return typeof clock.occurredAtMs === "number" && Number.isFinite(clock.occurredAtMs) && clock.occurredAtMs > 0
    && typeof clock.clockDomain === "string" && clock.clockDomain !== "unknown" && Boolean(clock.clockDomain);
}
export function decideProviderEventOrder(input: {
  binding: string; incoming: ProviderFact; previous: ProviderOrderCursor | null; legacyState?: string | null;
}): ProviderOrderDecision {
  const { previous } = input;
  const incoming = known(input.incoming) ? input.incoming : { ...input.incoming, occurredAtMs: null, clockDomain: "unknown" };
  const hold = (reason: string): ProviderOrderDecision => ({ decision: "reconcile", reason, nextFact: null });
  if (!input.binding || !incoming.fingerprint || !incoming.state) return hold("invalid_resource_fact");
  if (!previous) {
    // A default pending stub is not evidence of a provider event. A proven
    // legacy business state without its clock cannot be reversed by guessing.
    if (input.legacyState && input.legacyState !== incoming.state) return hold("legacy_state_without_provider_order");
    return { decision: "apply", reason: "first_verified_fact", nextFact: { ...incoming } };
  }
  if (previous.binding !== input.binding) return hold("resource_binding_changed");
  if (previous.status !== "observed") return hold("existing_reconciliation_required");
  const old = previous.fact;
  if (!old || !old.fingerprint || !old.state) return hold("invalid_previous_fact");
  const comparable = known(old) && known(incoming) && old.clockDomain === incoming.clockDomain;
  if (comparable && incoming.occurredAtMs! < old.occurredAtMs!) return { decision: "stale", reason: "older_provider_timestamp", nextFact: null };
  if (old.fingerprint === incoming.fingerprint) {
    if (old.state !== incoming.state) return hold("inconsistent_fact_fingerprint");
    // Same fact can be observed on another transport/clock, without replacing
    // an established clock anchor with an incomparable or missing one.
    const next = comparable && incoming.occurredAtMs! > old.occurredAtMs! || !known(old) && known(incoming) ? incoming : old;
    return { decision: "same_fact", reason: "same_verified_fact", nextFact: { ...next } };
  }
  if (!known(old) || !known(incoming)) return hold("missing_provider_order");
  if (old.clockDomain !== incoming.clockDomain) return hold("incomparable_provider_clocks");
  if (incoming.occurredAtMs === old.occurredAtMs) return hold("conflicting_same_provider_timestamp");
  return { decision: "apply", reason: "newer_verified_fact", nextFact: { ...incoming } };
}
