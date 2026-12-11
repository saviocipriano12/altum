"use client";

import { useCallback, useEffect, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import { fetchInboxJson } from "@/lib/inbox-request";
import type { TenantReadinessSnapshot } from "@/lib/server/tenant-readiness";

export type TenantReadinessPayload = TenantReadinessSnapshot & { ok?: boolean };

type Result = {
  readiness: TenantReadinessPayload | null;
  checkedAt: number | null;
  failed: boolean;
  accessDenied: boolean;
};

type ReadinessCacheEntry = {
  result: Result;
  inFlight: Promise<Result> | null;
};

const emptyResult: Result = { readiness: null, checkedAt: null, failed: false, accessDenied: false };
const readinessCache = new Map<string, ReadinessCacheEntry>();
const READINESS_CACHE_TTL_MS = 120_000;

export function tenantReadinessUrl(tenantId: string) {
  return `/api/tenant/${encodeURIComponent(tenantId)}/readiness`;
}

export function isTenantReadiness(payload: Partial<TenantReadinessPayload> | null, tenantId: string): payload is TenantReadinessPayload {
  return payload?.tenantId === tenantId && Array.isArray(payload.checklist) && Boolean(payload.activation?.gateStatus && payload.summary);
}

async function fetchReadinessShared(scope: string, tenantId: string, force: boolean) {
  const entry = readinessCache.get(scope) || { result: emptyResult, inFlight: null };
  if (entry.inFlight) return entry.inFlight;
  if (!force && !entry.result.failed && entry.result.checkedAt !== null &&
    Date.now() - entry.result.checkedAt < READINESS_CACHE_TTL_MS) return entry.result;

  const previous = entry.result;
  entry.inFlight = (async () => {
    try {
      const { response, payload } = await fetchInboxJson<TenantReadinessPayload>(signal =>
        authedFetch(tenantReadinessUrl(tenantId), { signal, cache: "no-store" }), 20_000);
      if (response.status === 401 || response.status === 403) {
        entry.result = { ...emptyResult, failed: true, accessDenied: true };
        return entry.result;
      }
      if (entry.result !== previous) return entry.result;
      if (!response.ok || !isTenantReadiness(payload, tenantId)) {
        entry.result = { ...entry.result, failed: true };
      } else {
        entry.result = { ...emptyResult, readiness: payload, checkedAt: Date.now() };
      }
    } catch {
      if (entry.result === previous) entry.result = { ...entry.result, failed: true };
    } finally {
      entry.inFlight = null;
    }
    return entry.result;
  })();
  readinessCache.set(scope, entry);
  return entry.inFlight;
}

export function useTenantReadiness(tenantId?: string, options?: { enabled?: boolean; userId?: string; refreshOnMount?: boolean }) {
  const enabled = options?.enabled !== false && Boolean(tenantId);
  const refreshOnMount = options?.refreshOnMount === true;
  const scope = JSON.stringify([options?.userId, tenantId]);
  const [view, setView] = useState<{ scope: string; result: Result; loading: boolean } | null>(null);
  const current = view?.scope === scope ? view : null;

  const load = useCallback(async (force: boolean, silent: boolean) => {
    if (!tenantId || !enabled) return null;
    if (!silent) setView(previous => ({
      scope,
      result: previous?.scope === scope ? previous.result : readinessCache.get(scope)?.result || emptyResult,
      loading: true,
    }));
    const result = await fetchReadinessShared(scope, tenantId, force);
    setView({ scope, result, loading: false });
    return result;
  }, [enabled, scope, tenantId]);

  useEffect(() => { void load(refreshOnMount, false); }, [load, refreshOnMount]);
  useAdaptivePolling({
    enabled,
    onTick: () => load(false, true).then(() => undefined),
    fastIntervalMs: 180_000,
    slowIntervalMs: 600_000,
    runOnMount: false,
    source: "topbar-readiness",
  });

  const refresh = useCallback(() => load(true, false), [load]);
  const receiveSnapshot = useCallback((readiness: TenantReadinessPayload) => {
    const result = { ...emptyResult, readiness, checkedAt: Date.now() };
    const entry = readinessCache.get(scope);
    if (entry) entry.result = result;
    else readinessCache.set(scope, { result, inFlight: null });
    setView({ scope, result, loading: false });
  }, [scope]);

  return {
    ...(current?.result || emptyResult),
    loading: enabled && (current?.loading ?? true),
    refresh,
    receiveSnapshot,
  };
}
