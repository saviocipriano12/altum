import "server-only";

import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isSupportReference, isSupportTeamReplyId, supportRequestHref } from "@/lib/client-support";

const NOTICE_LIMIT = 12;

function recipientInbox(tenantId: string, userId: string) {
  const key = createHash("sha256").update(JSON.stringify([tenantId, userId])).digest("hex");
  return adminDb.collection("client_support_notice_inboxes").doc(key);
}

function storedReplies(data: FirebaseFirestore.DocumentData | undefined, tenantId: string, userId: string) {
  if (data?.tenantId !== tenantId || data.userId !== userId) return [];
  const replies: Array<{ reference: string; replyId: string; at: Timestamp }> = [];
  for (const [reference, item] of Object.entries<Record<string, unknown>>(data.replies || {})) {
    if (isSupportReference(reference) && isSupportTeamReplyId(item?.replyId) && item.at instanceof Timestamp) {
      replies.push({ reference, replyId: item.replyId, at: item.at });
    }
  }
  return replies.sort((left, right) => right.at.toMillis() - left.at.toMillis());
}

export async function recordSupportReplyNotice(tx: FirebaseFirestore.Transaction, tenantId: string, userId: string,
  reference: string, replyId: string) {
  const inbox = recipientInbox(tenantId, userId);
  const previous = storedReplies((await tx.get(inbox)).data(), tenantId, userId);
  const retained = previous.filter(item => item.reference !== reference).slice(0, NOTICE_LIMIT - 1);
  const replies = Object.fromEntries(retained.map(item => [item.reference, { replyId: item.replyId, at: item.at }]));
  tx.set(inbox, { tenantId, userId,
    replies: { ...replies, [reference]: { replyId, at: FieldValue.serverTimestamp() } },
  });
}

export async function listSupportReplyNotices(tenantId: string, userId: string) {
  const inbox = await recipientInbox(tenantId, userId).get();
  return storedReplies(inbox.data(), tenantId, userId).slice(0, NOTICE_LIMIT).map(item => ({
    id: `support:${item.reference}:${item.replyId}`,
    category: "support" as const,
    title: "O suporte respondeu",
    description: `Abrir o protocolo ${item.reference}.`,
    href: supportRequestHref(tenantId, item.reference, item.replyId),
    tone: "info" as const,
    occurredAt: item.at.toDate().toISOString(),
  }));
}
