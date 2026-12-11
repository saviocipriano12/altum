import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { fetchInboxJson } from "@/lib/inbox-request";
import type { getProposalAcceptanceReceipt } from "@/lib/server/commercial-os/proposal-outcome-review";

type Acceptance = { outcomeReviewId: string; decisionId: string };
type Receipt = Awaited<ReturnType<typeof getProposalAcceptanceReceipt>>;

export function useProposalAcceptanceReceipt(tenantId: string, userId: string) {
  const key = JSON.stringify(["cyprian-proposal-acceptance", tenantId, userId]);
  const [pending, setPending] = useState<Acceptance | null>(null);
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const attempt = useRef<Acceptance | null>(null);
  const attempts = useRef<Acceptance[]>([]);
  const request = useRef<AbortController | null>(null);

  const check = useCallback(async () => {
    const current = attempt.current;
    if (!current || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(false);
    const currentScope = () => attempt.current === current && !controller.signal.aborted;
    try {
      const query = new URLSearchParams({ outcomeReviewId: current.outcomeReviewId, receiptDecisionId: current.decisionId });
      const { response, payload } = await fetchInboxJson<{ receipt?: Receipt }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations?${query}`, {
          signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
        }));
      if (!currentScope()) return;
      if (response.status === 401 || response.status === 403) {
        setReceipt(null);
        return;
      }
      if (!response.ok || payload.receipt === undefined) throw new Error("acceptance_receipt_unavailable");
      setReceipt(payload.receipt);
    } catch {
      if (currentScope()) setError(true);
    } finally {
      if (request.current === controller) request.current = null;
      if (currentScope()) setLoading(false);
    }
  }, [tenantId]);

  function remember(value: Acceptance | null) {
    request.current?.abort();
    request.current = null;
    const readId = value?.outcomeReviewId ?? attempt.current?.outcomeReviewId;
    const others = attempts.current.filter(item => item.outcomeReviewId !== readId);
    attempts.current = value ? [value, ...others] : others;
    attempt.current = attempts.current[0] ?? null;
    setPending(attempt.current);
    setReceipt(undefined);
    setError(false);
    setLoading(false);
    try {
      if (attempts.current.length) sessionStorage.setItem(key, JSON.stringify(attempts.current));
      else sessionStorage.removeItem(key);
    } catch { /* The receipt remains available in this page if storage is blocked. */ }
    if (!value && attempt.current) void check();
  }

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null");
      attempts.current = Array.isArray(saved) ? saved.filter((item): item is Acceptance =>
        Boolean(commercialRecordId(item?.outcomeReviewId) && commercialRecordId(item?.decisionId))) : [];
      const [value] = attempts.current;
      if (value) {
        attempt.current = value;
        setPending(value);
        void check();
      }
    } catch { /* Storage can be unavailable. */ }
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [check, key]);

  const waiting = receipt?.status === "waiting" || receipt?.status === "processing";
  useEffect(() => {
    if (!pending || !waiting && !error) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [check, error, pending, waiting]);

  return { pending, receipt, loading, error, check, remember };
}
