"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { normalizePipelineStages, validateCustomizedPipelineStages, type PipelineStageDefinition } from "@/lib/pipeline";

/** Configuration only: never infer a company's stages from the sampled board. */
export function useTenantPipeline(tenantId?: string, userId?: string, enabled = true) {
  const scope = enabled && tenantId && userId ? JSON.stringify([tenantId, userId]) : "";
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<{ scope: string; stages: PipelineStageDefinition[]; loading: boolean; error: boolean } | null>(null);
  const refresh = useCallback(async () => {
    if (!scope || !tenantId) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const current = () => activeScope.current === scope && !controller.signal.aborted;
    // Returning to the tab must not close an open native stage picker. Keep a
    // valid configuration usable during background revalidation; an actual
    // failure disables changes until the configuration is read successfully.
    setState(previous => ({ scope, stages: previous?.scope === scope ? previous.stages : [],
      loading: !(previous?.scope === scope && previous.stages.length && !previous.error), error: false }));
    try {
      const { response, payload } = await fetchInboxJson<{ stages?: unknown; error?: string }>(signal =>
        authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/pipeline?view=stages`, { signal: AbortSignal.any([signal, controller.signal]) }));
      if (!response.ok || payload.error || validateCustomizedPipelineStages(payload.stages)) throw new Error("pipeline_unavailable");
      if (current()) setState({ scope, stages: normalizePipelineStages(payload.stages), loading: false, error: false });
    } catch {
      if (current()) setState(previous => ({ scope, stages: previous?.scope === scope ? previous.stages : [], loading: false, error: true }));
    }
  }, [scope, tenantId]);

  useEffect(() => {
    if (!scope) return;
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const onSaved = (event: Event) => {
      if ((event as CustomEvent<{ tenantId?: string }>).detail?.tenantId === tenantId) void refresh();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("altum:pipeline-updated", onSaved);
    return () => {
      request.current?.abort();
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("altum:pipeline-updated", onSaved);
    };
  }, [scope, tenantId, refresh]);

  const visible = scope && state?.scope === scope ? state : null;
  return { stages: visible?.stages || [], loading: Boolean(scope && (!visible || visible.loading)),
    error: visible?.error || false, ready: Boolean(visible && !visible.loading && !visible.error), refresh };
}
