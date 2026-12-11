"use client";

import { useEffect, useRef, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import { readInboxEventStream } from "@/lib/inbox-event-stream";
import { createInboxLiveQueue } from "@/lib/inbox-live-queue";

const START_TIMEOUT_MS = 10_000;
// The server sends a heartbeat every 15 seconds.
const SILENCE_TIMEOUT_MS = 40_000;

/** Push invalidations through the authenticated server. Direct browser
 * Firestore permissions never determine whether the Inbox receives updates. */
export function useInboxLiveMessages(input: { tenantId?: string; chatId: string | null; oldestMs: number; onChange: (ids: string[]) => Promise<void>; onChatsChange?: () => Promise<void> }) {
  const callback = useRef(input.onChange);
  callback.current = input.onChange;
  const chatsCallback = useRef(input.onChatsChange);
  chatsCallback.current = input.onChatsChange;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    setConnected(false);
    if (!input.tenantId) return;
    let active = true;
    let controller: AbortController | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let activityTimer: ReturnType<typeof setTimeout> | undefined;
    let streamReady = false;
    let reconnectAttempts = 0;
    let authRejected = false;
    let readFailed = false;
    const canConnect = () => active && Boolean(auth.currentUser) && !authRejected &&
      navigator.onLine !== false && document.visibilityState === "visible";

    const queue = createInboxLiveQueue({
      messages: async ids => {
        await callback.current(ids);
        readFailed = false;
        if (active && streamReady) setConnected(true);
      },
      chats: async () => { await chatsCallback.current?.(); },
      failed: () => {
        readFailed = true;
        if (active) setConnected(false);
      },
    });

    const stopStream = () => {
      clearTimeout(activityTimer);
      const current = controller;
      controller = undefined;
      streamReady = false;
      current?.abort();
    };
    const stopRetry = () => {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    };

    const connect = async () => {
      if (!canConnect() || controller || retryTimer) return;
      const streamController = new AbortController();
      controller = streamController;
      const finish = () => {
        if (!active || controller !== streamController) return;
        stopStream();
        setConnected(false);
        if (!canConnect()) return;
        const wait = Math.min(30_000, 1000 * 2 ** Math.min(reconnectAttempts++, 5));
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          void connect();
        }, wait);
      };
      const watchActivity = (timeout: number) => {
        clearTimeout(activityTimer);
        activityTimer = setTimeout(finish, timeout);
      };
      watchActivity(START_TIMEOUT_MS);

      try {
        const params = new URLSearchParams(); if (input.chatId) params.set("chatId", input.chatId);
        if (input.oldestMs) params.set("oldestMs", String(input.oldestMs));
        const response = await authedFetch(`/api/tenant/${input.tenantId}/chats/events?${params}`, { signal: streamController.signal });
        if (controller !== streamController) {
          await response.body?.cancel().catch(() => undefined);
          return;
        }
        if (!response.ok || !response.body) {
          authRejected = response.status === 401 || response.status === 403;
          return;
        }
        await readInboxEventStream(response.body, event => {
          if (controller !== streamController) return;
          if (event.kind === "ready") {
            streamReady = true;
            reconnectAttempts = 0;
            watchActivity(SILENCE_TIMEOUT_MS);
            setConnected(!readFailed);
          }
          if (event.kind === "closed") { finish(); return; }
          if (event.kind === "messages") queue.messages(event.ids);
          if (event.kind === "chats") queue.chats();
        }, () => {
          if (controller === streamController && streamReady) watchActivity(SILENCE_TIMEOUT_MS);
        });
      } catch { /* Polling remains available while the stream reconnects. */ }
      finally { finish(); }
    };
    const onEnvironmentChange = () => {
      if (canConnect()) { void connect(); return; }
      stopRetry();
      stopStream();
      setConnected(false);
    };
    const unsubscribeAuth = onAuthStateChanged(auth, user => {
      if (!active) return;
      authRejected = false;
      readFailed = false;
      reconnectAttempts = 0;
      stopRetry();
      stopStream();
      setConnected(false);
      if (user) void connect();
    });
    document.addEventListener("visibilitychange", onEnvironmentChange);
    window.addEventListener("offline", onEnvironmentChange);
    window.addEventListener("online", onEnvironmentChange);
    return () => {
      active = false;
      unsubscribeAuth();
      stopRetry();
      stopStream();
      queue.stop();
      document.removeEventListener("visibilitychange", onEnvironmentChange);
      window.removeEventListener("offline", onEnvironmentChange);
      window.removeEventListener("online", onEnvironmentChange);
    };
  }, [input.tenantId, input.chatId, input.oldestMs]);
  return connected;
}
