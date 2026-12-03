import "server-only";

import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

export const CREATIVE_POLL_LEASE_MS = 90_000;
export class CreativePollLeaseLost extends Error {}

function millis(value: unknown) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") return value.toMillis();
  return 0;
}

export async function claimCreativePoll(
  ref: FirebaseFirestore.DocumentReference,
  options: { scheduled?: boolean; tenantId?: string; createdBy?: string } = {},
) {
  const token = randomUUID();
  return adminDb.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    const now = Date.now();
    if (!current || current.status !== "submitted" || millis(current.pollLockUntil) > now
      || (options.scheduled && millis(current.nextPollAt) > now)
      || (options.tenantId && options.tenantId !== current.tenantId)
      || (options.createdBy && options.createdBy !== current.createdBy)) return null;
    tx.update(ref, { pollLockToken: token, pollLockUntil: new Date(now + CREATIVE_POLL_LEASE_MS), updatedAt: FieldValue.serverTimestamp() });
    return { token, job: current };
  });
}

function owns(current: FirebaseFirestore.DocumentData | undefined, token: string) {
  return current?.status === "submitted" && current.pollLockToken === token && millis(current.pollLockUntil) > Date.now();
}

export async function assertCreativePoll(ref: FirebaseFirestore.DocumentReference, token: string) {
  if (!owns((await ref.get()).data(), token)) throw new CreativePollLeaseLost("creative_poll_lease_lost");
}

export async function commitCreativePoll(
  ref: FirebaseFirestore.DocumentReference,
  token: string,
  write: (tx: FirebaseFirestore.Transaction) => void,
) {
  return adminDb.runTransaction(async tx => {
    if (!owns((await tx.get(ref)).data(), token)) return false;
    write(tx);
    tx.update(ref, { pollLockToken: FieldValue.delete(), pollLockUntil: null });
    return true;
  });
}
