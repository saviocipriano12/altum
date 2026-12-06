import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";
import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import { assertPublicRateLimit } from "@/lib/server/public-abuse";
import {
  CLIENT_SUPPORT_EMAIL, redactSupportText, type SupportDeliveryReceipt, type SupportHandoffReceipt, type SupportRequestEntry,
} from "@/lib/client-support";

const SEND_LEASE = 30_000;
// Resend retains idempotency keys for 24 hours. Stop retries before that window ends.
const RETRY_WINDOW = 23 * 60 * 60 * 1000;

type HandoffRecord = {
  summary?: string; receipt: SupportHandoffReceipt; delivery?: SupportDeliveryReceipt["delivery"];
  requestedAt?: FirebaseFirestore.Timestamp; deliveryLease?: { id: string; expiresAt: number };
  deliveryStartedAt?: number; envelope?: string;
};

export class SupportDeliveryError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function listSupportRequests(user: PortalRequestUser): Promise<SupportRequestEntry[]> {
  const requests = await adminDb.collection("client_support_requests")
    .where("tenantId", "==", user.tenantId).where("userId", "==", user.uid)
    .orderBy("requestedAt", "desc").limit(10).get();
  return requests.docs.flatMap(doc => {
    const data = doc.data() as HandoffRecord;
    if (!data.receipt || !data.delivery || typeof data.summary !== "string") return [];
    const elapsed = data.deliveryStartedAt && Date.now() - data.deliveryStartedAt >= RETRY_WINDOW;
    return [{ ...data.receipt, summary: data.summary, requestedAt: data.requestedAt?.toDate().toISOString() || null,
      delivery: data.delivery === "pending" && elapsed ? "review" : data.delivery }];
  });
}

export async function prepareSupportRequest(req: Request, user: PortalRequestUser, summary: string, submit: boolean) {
  const id = createHash("sha256").update(JSON.stringify([user.tenantId, user.uid, summary])).digest("hex");
  const document = adminDb.collection("client_support_requests").doc(id);
  const previous = (await document.get()).data() as HandoffRecord | undefined;
  if (!submit && previous?.receipt) return previous.receipt;
  if (submit && previous?.receipt && (previous.delivery === "sent" || previous.delivery === "review")) {
    return { ...previous.receipt, delivery: previous.delivery };
  }
  if (submit && previous?.receipt && previous.deliveryLease && previous.deliveryLease.expiresAt > Date.now()) {
    return { ...previous.receipt, delivery: "pending" } as const;
  }

  const reference = "CY-" + id.slice(0, 12).toUpperCase();
  const draft: SupportHandoffReceipt = {
    reference,
    message: `Olá, preciso de ajuda com a Cyprian.\nProtocolo ${reference}\nEmpresa: ${redactSupportText(user.tenantName)}\n\n${summary}`,
  };
  await assertPublicRateLimit(req, { scope: submit ? "client-support-send" : "client-support-handoff",
    subject: user.uid, limit: 10, windowMs: 300_000 });
  if (!submit) {
    return adminDb.runTransaction(async tx => {
      const current = (await tx.get(document)).data() as HandoffRecord | undefined;
      if (current?.receipt) return current.receipt;
      tx.create(document, { tenantId: user.tenantId, userId: user.uid, reference, summary, receipt: draft,
        status: "prepared", createdAt: FieldValue.serverTimestamp() });
      return draft;
    });
  }

  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) throw new SupportDeliveryError(503, "O envio direto está indisponível. Use o WhatsApp ou o e-mail com o seu resumo.");

  const account = previous?.envelope ? null : await adminAuth.getUser(user.uid);
  const replyTo = account?.emailVerified && account.email ? account.email : null;
  const leaseId = randomUUID();
  const claim = await adminDb.runTransaction(async tx => {
    const current = (await tx.get(document)).data() as HandoffRecord | undefined;
    const receipt = current?.receipt || draft;
    const now = Date.now();
    if (current?.delivery === "sent" || current?.delivery === "review") {
      return { receipt, delivery: current.delivery, payload: null };
    }
    if (current?.deliveryLease && current.deliveryLease.expiresAt > now) {
      return { receipt, delivery: "pending", payload: null } as const;
    }
    if (current?.deliveryStartedAt && now - current.deliveryStartedAt >= RETRY_WINDOW) {
      tx.update(document, { delivery: "review", deliveryLease: FieldValue.delete(), envelope: FieldValue.delete() });
      return { receipt, delivery: "review", payload: null } as const;
    }
    // Retries reuse the original envelope even if the company name or account email changes.
    let payload = current?.envelope;
    if (!payload) {
      if (!replyTo) throw new SupportDeliveryError(409, "Confirme o e-mail da sua conta para receber uma resposta, ou fale pelo WhatsApp.");
      payload = JSON.stringify({
        from: process.env.AUTH_EMAIL_FROM?.trim() || "Cyprian <conta@altumia.com.br>",
        to: CLIENT_SUPPORT_EMAIL, reply_to: replyTo, subject: `Pedido de suporte Cyprian · ${reference}`,
        text: receipt.message,
      });
    }
    tx.set(document, {
      tenantId: user.tenantId, userId: user.uid, reference, summary, receipt, status: "prepared",
      delivery: "pending", envelope: payload, deliveryLease: { id: leaseId, expiresAt: now + SEND_LEASE },
      deliveryStartedAt: current?.deliveryStartedAt || now,
      ...(!current ? { createdAt: FieldValue.serverTimestamp() } : {}),
      ...(!current?.requestedAt ? { requestedAt: FieldValue.serverTimestamp() } : {}),
    }, { merge: true });
    return { receipt, delivery: "pending", payload } as const;
  });
  if (!claim.payload) return { ...claim.receipt, delivery: claim.delivery };

  let accepted = false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", cache: "no-store",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
        "Idempotency-Key": `cyprian-support/${id}` },
      body: claim.payload, signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const result = await response.json();
      accepted = typeof result?.id === "string" && Boolean(result.id);
    }
  } catch { /* An interrupted response can be retried with the same envelope and key. */ }

  const delivery = await adminDb.runTransaction(async tx => {
    const current = (await tx.get(document)).data() as HandoffRecord | undefined;
    if (current?.deliveryLease?.id !== leaseId) return current?.delivery || "pending";
    tx.update(document, {
      delivery: accepted ? "sent" : "pending", deliveryLease: FieldValue.delete(),
      ...(accepted ? { sentAt: FieldValue.serverTimestamp(), envelope: FieldValue.delete() } : {}),
    });
    return accepted ? "sent" : "pending";
  });
  return { ...claim.receipt, delivery };
}

export async function readSupportJson(req: Request, maxBytes: number): Promise<unknown> {
  if (!req.body || Number(req.headers.get("content-length") || 0) > maxBytes) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
