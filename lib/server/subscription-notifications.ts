import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getAuthEmailSender } from "@/lib/auth-email-sender.mjs";
import { getSiteUrl } from "@/lib/schema";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";

const RECEIPT_LEASE_MS = 2 * 60_000;
const RETRY_DELAY_MS = 15 * 60_000;
const RETRY_WINDOW_MS = 23 * 60 * 60_000;
const QUEUE_BATCH_SIZE = 10;

function getReceiptEmailTransport() {
  const key = process.env.RESEND_API_KEY?.trim();
  const sender = getAuthEmailSender(process.env.AUTH_EMAIL_FROM);
  return key && sender ? { key, from: sender.from } : null;
}

export function hasSubscriptionReceiptEmailConfiguration() {
  return Boolean(getReceiptEmailTransport());
}

function cancellationEmail(operation: FirebaseFirestore.DocumentData, email: string, from: string) {
  const result = operation.result || {};
  const access = result.action === "refund_pending" ? "O estorno foi solicitado e depende da confirmacao do Asaas."
    : result.accessEndsAt ? `Seu periodo pago termina em ${String(result.accessEndsAt)}.` : "Seu acesso operacional foi encerrado.";
  return JSON.stringify({
    from,
    to: email,
    reply_to: "suporte.altum@gmail.com",
    subject: "Cancelamento da assinatura Cyprian",
    text: `Recebemos o cancelamento da sua assinatura Cyprian.\nProtocolo: ${String(result.protocol)}\n${access}\nA recorrencia foi encerrada no Asaas.\nConsulte sua assinatura em ${getSiteUrl()}/cliente/assinatura\nDuvidas: suporte.altum@gmail.com`,
  });
}

function closeReceipt(status: "sent" | "needs_review" | "no_email") {
  return {
    emailStatus: status,
    emailLeaseId: FieldValue.delete(),
    emailNextAttemptAt: FieldValue.delete(),
  };
}

export async function deliverSubscriptionReceipts(tenantId?: string) {
  const transport = getReceiptEmailTransport();
  if (!transport) return { sent: 0, configured: false };
  const operations = adminDb.collection("billing_operations");
  const pending = operations.where("emailStatus", "==", "pending");
  const fresh = tenantId ? pending.where("tenantId", "==", tenantId) : pending;
  const [newOperations, retries] = await Promise.all([
    fresh.limit(QUEUE_BATCH_SIZE).get(),
    tenantId ? null : operations.where("emailNextAttemptAt", "<=", Date.now())
      .orderBy("emailNextAttemptAt", "asc").limit(QUEUE_BATCH_SIZE).get(),
  ]);
  const documents = new Map([...newOperations.docs, ...(retries?.docs || [])].map(doc => [doc.id, doc]));
  let sent = 0;

  for (const doc of documents.values()) {
    const actor = doc.get("actorId");
    const validActor = typeof actor === "string" && actor.length > 0 && actor.length <= 128 && !actor.includes("/");
    let email: string | null | undefined = null;
    if (validActor) {
      try {
        email = (await adminAuth.getUser(actor)).email || null;
      } catch (error) {
        email = (error as { code?: string })?.code === "auth/user-not-found" ? null : undefined;
      }
    }

    const leaseId = randomUUID();
    const body = await adminDb.runTransaction(async tx => {
      const operation = (await tx.get(doc.ref)).data();
      const now = Date.now();
      if (!operation || (tenantId && operation.tenantId !== tenantId) ||
        (operation.emailStatus !== "pending" &&
          (operation.emailStatus !== "retrying" || Number(operation.emailNextAttemptAt) > now))) return null;
      const started = Number(operation.emailAttemptedAt || 0);
      if (operation.status !== "completed" || !operation.result?.protocol || !validActor || operation.actorId !== actor ||
        (started && now - started >= RETRY_WINDOW_MS)) {
        tx.update(doc.ref, closeReceipt("needs_review"));
        return null;
      }
      if (email === undefined) {
        tx.update(doc.ref, { emailStatus: "retrying", emailNextAttemptAt: now + RETRY_DELAY_MS,
          emailLeaseId: FieldValue.delete(), emailLastErrorAt: FieldValue.serverTimestamp() });
        return null;
      }
      if (!email) {
        tx.update(doc.ref, closeReceipt(started ? "needs_review" : "no_email"));
        return null;
      }
      const body = cancellationEmail(operation, email, transport.from);
      const fingerprint = createHash("sha256").update(body).digest("hex");
      // Older attempts retain their original key. Subsequent attempts also keep the same payload.
      if (operation.emailFingerprint && operation.emailFingerprint !== fingerprint) {
        tx.update(doc.ref, closeReceipt("needs_review"));
        return null;
      }
      tx.update(doc.ref, { emailStatus: "retrying", emailLeaseId: leaseId, emailNextAttemptAt: now + RECEIPT_LEASE_MS,
        emailAttemptedAt: started || now, emailFingerprint: fingerprint });
      return body;
    });
    if (!body) continue;

    let providerId: string | null = null;
    let retry = true;
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${transport.key}`, "Content-Type": "application/json",
          "Idempotency-Key": `altum-billing-${doc.id}` },
        body,
      });
      const result = await response.json().catch(() => null);
      if (response.ok) {
        providerId = typeof result?.id === "string" && result.id.trim() ? result.id : null;
      } else {
        retry = response.status === 408 || response.status === 429 || response.status >= 500 ||
          (response.status === 409 && result?.name !== "invalid_idempotent_request");
      }
    } catch { /* An interrupted response can be retried with the same key and payload. */ }

    const accepted = await adminDb.runTransaction(async tx => {
      const current = await tx.get(doc.ref);
      if (current.get("emailLeaseId") !== leaseId) return false;
      if (providerId) {
        tx.update(doc.ref, { ...closeReceipt("sent"), emailProviderId: providerId,
          emailSentAt: FieldValue.serverTimestamp() });
        return true;
      }
      tx.update(doc.ref, { ...(retry
        ? { emailNextAttemptAt: Date.now() + RETRY_DELAY_MS, emailLeaseId: FieldValue.delete() }
        : closeReceipt("needs_review")), emailLastErrorAt: FieldValue.serverTimestamp() });
      return false;
    });
    if (accepted) sent++;
  }
  return { sent, configured: true };
}
