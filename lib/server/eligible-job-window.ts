import "server-only";

import { FieldPath, FieldValue, type DocumentReference, type Query, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

/** Advance only past rows visited before the work limit. A bounded scan of
 * ineligible rows still makes progress for the next tick. */
export async function readEligibleJobWindow(input: {
  query: Query;
  cursorRef: DocumentReference;
  limit: number;
  pageSize: number;
  eligible: (doc: QueryDocumentSnapshot) => boolean;
}) {
  const checkpoint = await input.cursorRef.get();
  const saved = checkpoint.get("lastDocumentId");
  const previous = typeof saved === "string" && saved && !saved.includes("/") ? saved : null;
  const query = input.query.orderBy(FieldPath.documentId()).limit(input.pageSize);
  const docs: QueryDocumentSnapshot[] = [];
  let next = previous;
  scan: for (let page = 0; page < 4; page++) {
    const batch = await (next ? query.startAfter(next) : query).get();
    for (const doc of batch.docs) {
      next = doc.id;
      if (input.eligible(doc)) docs.push(doc);
      if (docs.length >= input.limit) break scan;
    }
    if (batch.size < input.pageSize) {
      next = null;
      break;
    }
  }

  async function advance() {
    if (next === previous) return;
    await adminDb.runTransaction(async tx => {
      const current = await tx.get(input.cursorRef);
      if (current.exists !== checkpoint.exists
        || (checkpoint.updateTime && !checkpoint.updateTime.isEqual(current.updateTime!))) return;
      tx.set(input.cursorRef, { lastDocumentId: next, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
  }

  return { docs, advance };
}
