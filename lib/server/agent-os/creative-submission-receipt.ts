import "server-only";

import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { CREATIVE_POLL_LEASE_MS, CreativePollLeaseLost } from "./creative-poll-lease";
import { CreativeSubmissionDenied } from "./creative-mission-admission";
import type { RoutedCreativeExecutionResult } from "./creative-executor";

type JobRef = FirebaseFirestore.DocumentReference;

export async function beginCreativeSubmission(
  ref: JobRef,
  connectionId: string,
  providerId: string,
  authorize?: (write: (tx: FirebaseFirestore.Transaction) => void) => Promise<void>,
) {
  const token = randomUUID();
  const reserve = (tx: FirebaseFirestore.Transaction) => {
    tx.update(ref, {
      status: "needs_reconciliation", submissionToken: token, submissionState: "in_flight",
      submissionConnectionId: connectionId, submissionProviderId: providerId,
      failureReason: "creative_submission_outcome_unknown", updatedAt: FieldValue.serverTimestamp(),
    });
  };
  if (authorize) await authorize(reserve);
  else await adminDb.runTransaction(async tx => {
    if ((await tx.get(ref)).get("status") !== "running") throw new CreativeSubmissionDenied("creative_submission_claim_changed");
    reserve(tx);
  });
  return token;
}

export async function rejectCreativeSubmission(ref: JobRef, token: string) {
  await adminDb.runTransaction(async tx => {
    const job = await tx.get(ref);
    if (job.get("status") !== "needs_reconciliation" || job.get("submissionToken") !== token) {
      throw new CreativeSubmissionDenied("creative_submission_claim_changed");
    }
    tx.update(ref, { status: "running", submissionState: "rejected", failureReason: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
  });
}

export async function acknowledgeCreativeSubmission(
  ref: JobRef,
  token: string,
  receipt: RoutedCreativeExecutionResult,
  pollable: boolean,
) {
  await adminDb.runTransaction(async tx => {
    const job = await tx.get(ref);
    if (job.get("submissionToken") !== token || job.get("submissionState") !== "in_flight") {
      throw new CreativeSubmissionDenied("creative_submission_claim_changed");
    }
    const recoverable = pollable && job.get("status") === "needs_reconciliation";
    tx.update(ref, {
      submissionState: "accepted", providerJobId: receipt.providerJobId, providerStatusUrl: receipt.providerStatusUrl,
      assetUrl: receipt.assetUrl, connectionId: receipt.connectionId, providerId: receipt.providerId,
      executionAttempts: receipt.attempts,
      ...(recoverable ? {
        status: "submitted", nextPollAt: new Date(Date.now() + 15_000), pollAttempts: 0,
        pollLockToken: token, pollLockUntil: new Date(Date.now() + CREATIVE_POLL_LEASE_MS),
      } : {}),
      ...(job.get("status") === "needs_reconciliation" ? {
        failureReason: recoverable ? FieldValue.delete() : "creative_submission_requires_reconciliation",
      } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export async function commitCreativeSubmission(ref: JobRef, token: string, write: (tx: FirebaseFirestore.Transaction) => void) {
  await adminDb.runTransaction(async tx => {
    const job = await tx.get(ref);
    const status = job.get("status");
    const ownsPoll = status === "submitted" && job.get("pollLockToken") === token
      && job.get("pollLockUntil")?.toMillis() > Date.now();
    if (job.get("submissionToken") !== token || job.get("submissionState") !== "accepted"
      || (status !== "needs_reconciliation" && !ownsPoll)) {
      throw new CreativePollLeaseLost("creative_submission_claim_changed");
    }
    tx.update(ref, { failureReason: FieldValue.delete(), pollLockToken: FieldValue.delete(), pollLockUntil: null });
    write(tx);
  });
}

export async function recordCreativeSubmissionFailure(ref: JobRef, reason: string) {
  return adminDb.runTransaction(async tx => {
    const job = await tx.get(ref);
    if (job.get("status") === "submitted" && job.get("submissionState") === "accepted"
      && job.get("pollLockToken") === job.get("submissionToken")) {
      tx.update(ref, { nextPollAt: new Date(Date.now() + 15_000), pollLockToken: FieldValue.delete(), pollLockUntil: null, updatedAt: FieldValue.serverTimestamp() });
      return "submitted" as const;
    }
    if (job.get("status") !== "running") return null;
    tx.update(ref, { status: "failed", failureReason: reason, failedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return "failed" as const;
  });
}
