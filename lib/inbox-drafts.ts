import { normalizePostSaleDraftProof, samePostSaleDraftProof, type PostSaleDraftProof } from "./post-sale-draft-proof";
import { normalizeAppointmentNoticeProof, sameAppointmentNoticeProof, type AppointmentNoticeProof } from "./appointment-notice-proof";
import type { InboxMediaAttempt } from "./inbox-upload";

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type InboxDraft = {
  version: 1;
  text: string;
  updatedAt: number;
  postSaleProof?: PostSaleDraftProof;
  appointmentNoticeProof?: AppointmentNoticeProof;
  attempt?: { id: string; text: string; replyToId: string | null; channelId?: string | null;
    postSaleProof?: PostSaleDraftProof; appointmentNoticeProof?: AppointmentNoticeProof };
};
type DraftSnapshot = { draft: InboxDraft; persisted: boolean };
export const INBOX_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function inboxDraftKey(tenantId: string, userId: string, conversationId: string) {
  return `altum:inbox-draft:v1:${[tenantId, userId, conversationId].map(encodeURIComponent).join(":")}`;
}

/** Local drafts never enqueue or resend a message automatically. */
export class InboxDraftStore {
  private memory = new Map<string, DraftSnapshot>();
  private listeners = new Set<(key: string, draft: InboxDraft, persisted: boolean) => void>();

  subscribe = (listener: (key: string, draft: InboxDraft, persisted: boolean) => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  constructor(private storage: DraftStorage, private now = () => Date.now()) {}

  read(key: string): InboxDraft {
    return this.readSnapshot(key).draft;
  }

  hasUnpersistedDrafts = () => {
    const cutoff = this.now() - INBOX_DRAFT_TTL_MS;
    for (const { draft, persisted } of this.memory.values()) {
      if (!persisted && draft.updatedAt > cutoff && (draft.text || draft.attempt)) return true;
    }
    return false;
  };

  readSnapshot(key: string): DraftSnapshot {
    const cached = this.memory.get(key);
    if (cached && this.now() - cached.draft.updatedAt < INBOX_DRAFT_TTL_MS) return cached;
    this.memory.delete(key);
    try {
      const data = JSON.parse(this.storage.getItem(key) || "null") as InboxDraft | null;
      if (data?.version === 1 && typeof data.text === "string" && Number.isFinite(data.updatedAt)
        && data.updatedAt <= this.now() && this.now() - data.updatedAt < INBOX_DRAFT_TTL_MS
        && (data.postSaleProof === undefined || normalizePostSaleDraftProof(data.postSaleProof))
        && (data.appointmentNoticeProof === undefined || normalizeAppointmentNoticeProof(data.appointmentNoticeProof))
        && (!data.attempt || (typeof data.attempt.id === "string" && typeof data.attempt.text === "string"
          && (data.attempt.postSaleProof === undefined || normalizePostSaleDraftProof(data.attempt.postSaleProof))
          && (data.attempt.appointmentNoticeProof === undefined || normalizeAppointmentNoticeProof(data.attempt.appointmentNoticeProof))
          && (data.attempt.replyToId === null || typeof data.attempt.replyToId === "string")
          && (data.attempt.channelId === undefined || data.attempt.channelId === null || typeof data.attempt.channelId === "string")))) {
        const snapshot = { draft: data, persisted: true };
        this.memory.set(key, snapshot);
        return snapshot;
      }
      this.storage.removeItem(key);
    } catch { /* Restricted storage must not prevent composing a message. */ }
    return { draft: { version: 1, text: "", updatedAt: this.now() }, persisted: true };
  }

  private save(key: string, draft: InboxDraft) {
    let persisted = true;
    try {
      if (!draft.text && !draft.attempt) this.storage.removeItem(key);
      else this.storage.setItem(key, JSON.stringify(draft));
    } catch { persisted = false; }
    this.memory.set(key, { draft, persisted });
    this.listeners.forEach((listener) => listener(key, draft, persisted));
    return persisted;
  }

  setText(key: string, text: string, proof?: PostSaleDraftProof, appointmentProof?: AppointmentNoticeProof) {
    const current = this.read(key);
    const postSaleProof = text.trim() && !appointmentProof ? proof ?? current.postSaleProof : undefined;
    const appointmentNoticeProof = text.trim() && !proof ? appointmentProof ?? current.appointmentNoticeProof : undefined;
    const draft: InboxDraft = { version: 1, text, updatedAt: this.now(),
      ...(current.attempt ? { attempt: current.attempt } : {}), ...(postSaleProof ? { postSaleProof } : {}),
      ...(appointmentNoticeProof ? { appointmentNoticeProof } : {}) };
    return { draft, persisted: this.save(key, draft) };
  }

  beginAttempt(key: string, text: string, replyToId: string | null, createId: () => string, options?: { channelId: string | null }) {
    const draft = this.read(key);
    // After a reload, reuse the original reply target and request ID when the
    // same unacknowledged message is retried without selecting another reply.
    const previous = draft.attempt;
    const attempt = previous && previous.text === text && (!replyToId || previous.replyToId === replyToId)
      && samePostSaleDraftProof(draft.postSaleProof, previous.postSaleProof)
      && sameAppointmentNoticeProof(draft.appointmentNoticeProof, previous.appointmentNoticeProof)
      ? previous : { id: createId(), text, replyToId, ...(options ? { channelId: options.channelId } : {}),
        ...(draft.postSaleProof ? { postSaleProof: draft.postSaleProof } : {}),
        ...(draft.appointmentNoticeProof ? { appointmentNoticeProof: draft.appointmentNoticeProof } : {}) };
    const next = { ...draft, attempt, updatedAt: this.now() };
    return { attempt, reused: attempt === previous, persisted: this.save(key, next) };
  }

  acknowledge(key: string, attemptId: string, accepted = true) {
    const draft = this.read(key);
    if (draft.attempt?.id !== attemptId) return draft;
    const sentCurrent = accepted && draft.text.trim() === draft.attempt.text && samePostSaleDraftProof(draft.postSaleProof, draft.attempt.postSaleProof) &&
      sameAppointmentNoticeProof(draft.appointmentNoticeProof, draft.attempt.appointmentNoticeProof);
    const next: InboxDraft = { version: 1, updatedAt: this.now(), text: sentCurrent ? "" : draft.text,
      ...(!sentCurrent && draft.postSaleProof ? { postSaleProof: draft.postSaleProof } : {}),
      ...(!sentCurrent && draft.appointmentNoticeProof ? { appointmentNoticeProof: draft.appointmentNoticeProof } : {}) };
    this.save(key, next);
    return next;
  }

  completeLeadStart(key: string, targetKey: string, attemptId: string, sent: boolean) {
    const draft = this.read(key);
    if (draft.attempt?.id !== attemptId || key === targetKey) return { applied: false, moved: false, persisted: true };
    const remaining = sent ? this.acknowledge(key, attemptId) : draft;
    const target = this.read(targetKey);
    if (!remaining.text) return { applied: true, moved: true, persisted: true };
    // Never replace a draft (or uncertain send) already present in the destination.
    if (target.text && target.text !== remaining.text) return { applied: true, moved: false, persisted: true };
    const saved = this.setText(targetKey, remaining.text);
    if (!saved.persisted) return { applied: true, moved: false, persisted: false };
    const persisted = this.save(key, { version: 1, text: "", updatedAt: this.now() });
    return { applied: true, moved: true, persisted };
  }
}

export type QueuedMedia = { id: string; file: File; previewUrl: string; caption?: string; recorded?: true; attempt?: InboxMediaAttempt };
type MediaDraft = { files: QueuedMedia[]; transfer?: { sending: boolean; progress: number; checkingReceipt?: boolean; error?: string } };

export const emptyInboxMediaDraft: MediaDraft = { files: [] };

export function createInboxMediaDraftStore() {
  const drafts = new Map<string, MediaDraft>();
  const listeners = new Set<() => void>();
  const inFlight = new Map<string, symbol>();
  return {
    inFlight,
    read: (key: string) => drafts.get(key) ?? emptyInboxMediaDraft,
    hasFiles() {
      for (const draft of drafts.values()) if (draft.files.length) return true;
      return false;
    },
    write(key: string, draft: MediaDraft) {
      if (draft.files.length || draft.transfer) drafts.set(key, draft);
      else drafts.delete(key);
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clear() {
      for (const { files } of drafts.values()) {
        for (const file of files) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
      }
      drafts.clear();
      inFlight.clear();
    },
  };
}
