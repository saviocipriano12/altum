"use client";

import { createContext, createElement, useCallback, useContext, useEffect, useState, useSyncExternalStore,
  type ReactNode, type SetStateAction } from "react";
import { createInboxMediaDraftStore, emptyInboxMediaDraft, InboxDraftStore, inboxDraftKey, type QueuedMedia } from "@/lib/inbox-drafts";
import { prepareInboxMediaAttempt } from "@/lib/inbox-upload";

export type { QueuedMedia } from "@/lib/inbox-drafts";

const DraftSession = createContext<{
  media: ReturnType<typeof createInboxMediaDraftStore>;
  text: InboxDraftStore;
} | null>(null);
const readEmptyDraft = () => emptyInboxMediaDraft;
const noUnsavedDrafts = () => false;

/** The panel keeps media in memory across routes and releases it when the account scope ends. */
export function InboxDraftSessionProvider({ children }: { children: ReactNode }) {
  const [session] = useState(() => ({
    media: createInboxMediaDraftStore(),
    text: new InboxDraftStore({
      getItem: (key) => window.localStorage.getItem(key),
      setItem: (key, data) => window.localStorage.setItem(key, data),
      removeItem: (key) => window.localStorage.removeItem(key),
    }),
  }));
  const hasFiles = useSyncExternalStore(session.media.subscribe, session.media.hasFiles, noUnsavedDrafts);
  const hasUnpersistedText = useSyncExternalStore(session.text.subscribe, session.text.hasUnpersistedDrafts, noUnsavedDrafts);
  useEffect(() => () => session.media.clear(), [session]);
  useEffect(() => {
    if (!hasFiles && !hasUnpersistedText) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasFiles, hasUnpersistedText]);
  return createElement(DraftSession.Provider, { value: session }, children);
}

export function useInboxDraftSession() {
  const session = useContext(DraftSession);
  if (!session) throw new Error("InboxDraftSessionProvider is missing.");
  return session;
}

export function useInboxMediaDraft(tenantId?: string, userId?: string, chatId?: string | null) {
  const { media } = useInboxDraftSession();
  const key = tenantId && userId && chatId ? inboxDraftKey(tenantId, userId, chatId) : "";
  const read = useCallback(() => media.read(key), [key, media]);
  const { files, transfer } = useSyncExternalStore(media.subscribe, read, readEmptyDraft);

  const setFiles = useCallback((update: SetStateAction<QueuedMedia[]>) => {
    if (!key) return;
    const current = media.read(key);
    const next = typeof update === "function" ? update(current.files) : update;
    media.write(key, { files: next, transfer: next.length || current.transfer?.sending ? current.transfer : undefined });
  }, [key, media]);

  const beginAttempt = useCallback((id: string, input: Parameters<typeof prepareInboxMediaAttempt>[2]) => {
    if (!key) return null;
    const current = media.read(key);
    const result = prepareInboxMediaAttempt(current.files, id, input);
    if (!result) return null;
    media.write(key, { ...current, files: result.files });
    return result.attempt;
  }, [key, media]);

  const beginTransfer = useCallback(() => {
    if (!key || media.inFlight.has(key)) return null;
    const operation = Symbol();
    const isCurrent = () => media.inFlight.get(key) === operation;
    media.inFlight.set(key, operation);
    media.write(key, { files: media.read(key).files, transfer: { sending: true, progress: 0 } });
    return {
      isCurrent,
      checkingReceipt(value: boolean) {
        if (!isCurrent()) return;
        const draft = media.read(key);
        media.write(key, { files: draft.files, transfer: { sending: true, progress: draft.transfer?.progress ?? 0, checkingReceipt: value } });
      },
      progress(value: number) {
        if (isCurrent()) media.write(key, { files: media.read(key).files, transfer: { sending: true, progress: value } });
      },
      finish(error?: string) {
        if (!isCurrent()) return;
        media.inFlight.delete(key);
        const { files } = media.read(key);
        media.write(key, { files, transfer: error && files.length ? { sending: false, progress: 0, error } : undefined });
      },
    };
  }, [key, media]);
  return { files, setFiles, beginAttempt, beginTransfer, transfer };
}
