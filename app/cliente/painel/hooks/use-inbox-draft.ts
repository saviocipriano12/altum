"use client";

import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import { inboxDraftKey, type InboxDraft } from "@/lib/inbox-drafts";
import { useInboxDraftSession } from "./use-inbox-media-draft";
import type { PostSaleDraftProof } from "@/lib/post-sale-draft-proof";

export function useInboxDraft(tenantId?: string, userId?: string, conversationId?: string | null) {
  const key = tenantId && userId && conversationId ? inboxDraftKey(tenantId, userId, conversationId) : "";
  const { text: store } = useInboxDraftSession();
  const [view, setView] = useState<{ key: string; text: string; persisted: boolean; postSaleProof?: PostSaleDraftProof; attempt?: InboxDraft["attempt"] }>({
    key: "", text: "", persisted: true,
  });
  const activeKeyRef = useRef("");

  useEffect(() => {
    activeKeyRef.current = key;
    const draft = key ? store.read(key) : null;
    setView({ key, text: draft?.text ?? "", postSaleProof: draft?.postSaleProof, attempt: draft?.attempt, persisted: true });
    const unsubscribe = store.subscribe((scope, change, persisted) => {
      if (scope === key) setView({ key, text: change.text, postSaleProof: change.postSaleProof, attempt: change.attempt, persisted });
    });
    return () => {
      activeKeyRef.current = "";
      unsubscribe();
    };
  }, [key, store]);

  const setText = useCallback((value: SetStateAction<string>, proof?: PostSaleDraftProof) => {
    if (!key) return;
    const current = store.read(key).text;
    if (proof && current.trim()) return;
    store.setText(key, typeof value === "function" ? value(current) : value, proof);
  }, [key, store]);

  const beginAttempt = useCallback((text: string, replyToId: string | null, options?: { channelId: string | null }) => {
    if (!key) throw new Error("Conversa indisponivel para envio.");
    const result = store.beginAttempt(key, text, replyToId, () => typeof crypto.randomUUID === "function"
      ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`, options);
    return { ...result.attempt, draftKey: key, reused: result.reused };
  }, [key, store]);

  const readAttempt = useCallback((draftKey: string) => store.read(draftKey).attempt, [store]);

  const acknowledge = useCallback((draftKey: string, attemptId: string, accepted = true) => {
    store.acknowledge(draftKey, attemptId, accepted);
  }, [store]);

  const isActive = useCallback((draftKey: string) => activeKeyRef.current === draftKey, []);
  const completeLeadStart = useCallback((draftKey: string, attemptId: string, chatId: string, sent: boolean) => {
    if (!tenantId || !userId) return { applied: false, moved: false, persisted: true };
    const result = store.completeLeadStart(draftKey, inboxDraftKey(tenantId, userId, `chat:${chatId}`), attemptId, sent);
    if (activeKeyRef.current === draftKey) setView({ key: draftKey, text: store.read(draftKey).text, persisted: result.persisted });
    return result;
  }, [store, tenantId, userId]);

  return { text: view.key === key ? view.text : "", postSaleProof: view.key === key ? view.postSaleProof : undefined,
    attempt: view.key === key ? view.attempt : undefined,
    setText, beginAttempt, readAttempt, acknowledge, completeLeadStart, isActive,
    persistenceFailed: view.key === key && !view.persisted };
}
