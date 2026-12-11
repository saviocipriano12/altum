import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";
import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import { getAuthEmailSender } from "@/lib/auth-email-sender.mjs";
import { getPublicSiteUrl } from "@/lib/server/auth-email";
import { assertPublicRateLimit } from "@/lib/server/public-abuse";
import { recordSupportReplyNotice } from "@/lib/server/client-support-notices";
import {
  CLIENT_SUPPORT_EMAIL, redactSupportText, type SupportDeliveryReceipt, type SupportHandoffReceipt,
  isSupportReference, isSupportTeamReplyId, SUPPORT_TEAM_PATH, type ClientSupportCase, type SupportCaseActivity, type SupportChargeReference, type SupportRequestPage,
  type SupportRequestUpdate, type SupportTeamCase, type SupportTeamQueue, type SupportTeamReply,
} from "@/lib/client-support";

const SEND_LEASE = 30_000;
// Resend retains idempotency keys for 24 hours. Stop retries before that window ends.
const RETRY_WINDOW = 23 * 60 * 60 * 1000;

type HandoffRecord = {
  summary?: string; receipt: SupportHandoffReceipt; delivery?: SupportDeliveryReceipt["delivery"];
  requestedAt?: FirebaseFirestore.Timestamp; deliveryLease?: { id: string; expiresAt: number };
  deliveryStartedAt?: number; envelope?: string; lastTeamReplyAt?: FirebaseFirestore.Timestamp;
};

export class SupportDeliveryError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function deliveryState(data: HandoffRecord) {
  const expired = data.deliveryStartedAt && Date.now() - data.deliveryStartedAt >= RETRY_WINDOW;
  return data.delivery === "pending" && expired ? "review" : data.delivery;
}

function supportRequests(user: PortalRequestUser) {
  return adminDb.collection("client_support_requests").where("tenantId", "==", user.tenantId).where("userId", "==", user.uid);
}

export async function listSupportRequests(user: PortalRequestUser, cursor: string | null): Promise<SupportRequestPage> {
  const pageSize = 10;
  let query = supportRequests(user).orderBy("requestedAt", "desc").orderBy(FieldPath.documentId(), "desc");
  if (cursor !== null) {
    const previous = await findSupportRequest(user, cursor);
    const requestedAt = previous.get("requestedAt");
    if (!(requestedAt instanceof Timestamp)) throw new SupportDeliveryError(404, "Pedido de suporte não encontrado.");
    query = query.startAfter(requestedAt, previous.id);
  }
  const page = await query.limit(pageSize + 1).get();
  const visible = page.docs.slice(0, pageSize);
  const requests = visible.flatMap(doc => {
    const data = doc.data() as HandoffRecord;
    const delivery = deliveryState(data);
    if (!data.receipt || !delivery || typeof data.summary !== "string") return [];
    return [{ ...data.receipt, summary: data.summary, requestedAt: data.requestedAt?.toDate().toISOString() || null,
      delivery, ...(data.lastTeamReplyAt ? { lastTeamReplyAt: data.lastTeamReplyAt.toDate().toISOString() } : {}) }];
  });
  const lastReference = visible.at(-1)?.get("reference");
  return { requests, nextCursor: page.size > pageSize && typeof lastReference === "string" ? lastReference : null };
}

function requireOwnedRequest(data: FirebaseFirestore.DocumentData | undefined, user: PortalRequestUser, reference: string) {
  if (!data || data.tenantId !== user.tenantId || data.userId !== user.uid || data.reference !== reference) {
    throw new SupportDeliveryError(404, "Pedido de suporte não encontrado.");
  }
  return data;
}

function requireSubmittedRequest(data: FirebaseFirestore.DocumentData | undefined, user: PortalRequestUser, reference: string) {
  const owned = requireOwnedRequest(data, user, reference);
  if (!owned.requestedAt) {
    throw new SupportDeliveryError(409, "Envie o pedido antes de acrescentar informações.");
  }
}

async function findSupportRequest(user: PortalRequestUser, reference: string) {
  if (!isSupportReference(reference)) throw new SupportDeliveryError(404, "Pedido de suporte não encontrado.");
  const matches = await supportRequests(user).where("reference", "==", reference).limit(2).get();
  if (matches.size !== 1) throw new SupportDeliveryError(404, "Pedido de suporte não encontrado.");
  const [request] = matches.docs;
  requireOwnedRequest(request.data(), user, reference);
  return request;
}

export async function findSubmittedSupportCaseStatus(user: PortalRequestUser, reference: string | null) {
  const request = reference === null
    ? (await supportRequests(user).orderBy("requestedAt", "desc").orderBy(FieldPath.documentId(), "desc")
      .select("reference", "requestedAt", "lastTeamReplyAt", "lastTeamReplyId").limit(1).get()).docs[0]
    : await findSupportRequest(user, reference).catch(error => {
      if (error instanceof SupportDeliveryError && error.status === 404) return undefined;
      throw error;
    });
  if (!request || !isSupportReference(request.get("reference")) || !(request.get("requestedAt") instanceof Timestamp)) return null;
  const replied = request.get("lastTeamReplyAt") instanceof Timestamp;
  const replyId = request.get("lastTeamReplyId");
  return { reference: request.get("reference") as string, replied, ...(replied && isSupportTeamReplyId(replyId) ? { replyId } : {}) };
}

function publicUpdate(doc: FirebaseFirestore.DocumentSnapshot): SupportRequestUpdate | null {
  const data = doc.data() as HandoffRecord | undefined;
  const delivery = data && deliveryState(data);
  if (!delivery || typeof data?.summary !== "string") return null;
  return { id: doc.id, summary: data.summary, delivery, requestedAt: data.requestedAt?.toDate().toISOString() || null };
}

function publicTeamReply(doc: FirebaseFirestore.DocumentSnapshot): SupportTeamReply | null {
  const data = doc.data();
  if (data?.source !== "team" || typeof data.summary !== "string") return null;
  return { id: doc.id, source: "team", summary: data.summary, requestedAt: data.requestedAt?.toDate().toISOString() || null };
}

async function supportCaseActivity(parent: FirebaseFirestore.DocumentReference, cursor: string | null): Promise<SupportCaseActivity> {
  const activity = parent.collection("updates");
  let query = activity.orderBy("requestedAt", "desc").orderBy(FieldPath.documentId(), "desc");
  if (cursor !== null) {
    if (!/^(?:[a-f0-9]{64}|team_[a-f0-9-]{36})$/.test(cursor)) {
      throw new SupportDeliveryError(404, "Mensagem não encontrada neste pedido.");
    }
    const previous = await activity.doc(cursor).get();
    const requestedAt = previous.get("requestedAt");
    if (!(requestedAt instanceof Timestamp)) throw new SupportDeliveryError(404, "Mensagem não encontrada neste pedido.");
    query = query.startAfter(requestedAt, previous.id);
  }
  const page = await query.limit(11).get();
  return {
    updates: page.docs.slice(0, 10).map(doc => publicTeamReply(doc) || publicUpdate(doc)).filter(update => update !== null),
    nextUpdateCursor: page.size > 10 ? page.docs[9].id : null,
  };
}

export async function listSupportUpdates(user: PortalRequestUser, reference: string, cursor: string | null,
  focusedReplyId: string | null): Promise<ClientSupportCase> {
  const parent = await findSupportRequest(user, reference);
  requireSubmittedRequest(parent.data(), user, reference);
  const [activity, highlightedReply] = await Promise.all([
    supportCaseActivity(parent.ref, cursor),
    isSupportTeamReplyId(focusedReplyId)
      ? parent.ref.collection("updates").doc(focusedReplyId).get().then(publicTeamReply)
      : Promise.resolve(null),
  ]);
  return { ...activity, report: String(parent.get("summary") || ""), highlightedReply };
}

async function findTeamSupportCase(reference: string) {
  if (!isSupportReference(reference)) throw new SupportDeliveryError(404, "Pedido de suporte não encontrado.");
  const matches = await adminDb.collection("client_support_requests").where("reference", "==", reference).limit(2).get();
  const [request] = matches.docs;
  if (matches.size !== 1 || !(request.get("requestedAt") instanceof Timestamp)) {
    throw new SupportDeliveryError(404, "Pedido encaminhado ao suporte não encontrado.");
  }
  return request;
}

export async function listTeamSupportRequests(cursor: string | null): Promise<SupportTeamQueue> {
  const pageSize = 20;
  let query = adminDb.collection("client_support_requests").orderBy("requestedAt", "desc").orderBy(FieldPath.documentId(), "desc");
  if (cursor !== null) {
    const previous = await findTeamSupportCase(cursor);
    query = query.startAfter(previous.get("requestedAt"), previous.id);
  }
  const page = await query.limit(pageSize + 1).get();
  const visible = page.docs.slice(0, pageSize);
  const requests = visible.flatMap(doc => {
    const { reference, summary, requestedAt, lastTeamReplyAt } = doc.data();
    if (!isSupportReference(reference) || typeof summary !== "string" || !(requestedAt instanceof Timestamp)) return [];
    return [{ reference, summary: redactSupportText(summary), requestedAt: requestedAt.toDate().toISOString(), hasReply: Boolean(lastTeamReplyAt) }];
  });
  const lastReference = visible.at(-1)?.get("reference");
  return { requests, nextCursor: page.size > pageSize && isSupportReference(lastReference) ? lastReference : null };
}

export async function readTeamSupportCase(reference: string, cursor: string | null): Promise<SupportTeamCase> {
  const request = await findTeamSupportCase(reference);
  return { reference, report: String(request.get("receipt.message") || request.get("summary") || ""),
    ...await supportCaseActivity(request.ref, cursor) };
}

export async function publishTeamSupportReply(reference: string, actorId: string, replyId: string, summary: string) {
  const request = await findTeamSupportCase(reference);
  const document = request.ref.collection("updates").doc("team_" + replyId);
  await adminDb.runTransaction(async tx => {
    const [current, previous, actor] = await tx.getAll(request.ref, document, adminDb.collection("users").doc(actorId));
    if (!actor.exists || actor.get("status") === "blocked" || !["agency_owner", "agency_admin", "admin"].includes(actor.get("role"))) {
      throw new SupportDeliveryError(403, "Seu acesso ao atendimento mudou. Entre novamente.");
    }
    if (current.get("reference") !== reference || !current.get("requestedAt")) {
      throw new SupportDeliveryError(404, "Pedido encaminhado ao suporte não encontrado.");
    }
    if (previous.exists) {
      if (previous.get("actorId") !== actorId || previous.get("summary") !== summary || previous.get("source") !== "team") {
        throw new SupportDeliveryError(409, "Esta confirmação já foi usada. Atualize o pedido e tente novamente.");
      }
      return;
    }
    const tenantId = current.get("tenantId");
    const userId = current.get("userId");
    if (typeof tenantId !== "string" || !tenantId || typeof userId !== "string" || !userId) {
      throw new SupportDeliveryError(404, "Pedido encaminhado ao suporte não encontrado.");
    }
    await recordSupportReplyNotice(tx, tenantId, userId, reference, document.id);
    tx.create(document, { source: "team", actorId, summary, requestedAt: FieldValue.serverTimestamp() });
    tx.update(request.ref, { lastTeamReplyAt: FieldValue.serverTimestamp(), lastTeamReplyId: document.id });
  });
  return publicTeamReply(await document.get());
}

function supportTeamLink(reference: string) {
  let origin = "https://cyprian.company";
  try { origin = getPublicSiteUrl(); }
  catch { /* A malformed site setting must not block the request email. */ }
  return new URL(SUPPORT_TEAM_PATH + "?" + new URLSearchParams({ protocolo: reference }), origin).href;
}

export async function sendSupportUpdate(req: Request, user: PortalRequestUser, reference: string, summary: string) {
  const parent = await findSupportRequest(user, reference);
  requireSubmittedRequest(parent.data(), user, reference);
  const id = createHash("sha256").update(JSON.stringify([parent.id, summary])).digest("hex");
  const document = parent.ref.collection("updates").doc(id);
  const receipt = { reference,
    message: `Complemento ao pedido de suporte da Cyprian.\nProtocolo ${reference}\nEmpresa: ${redactSupportText(user.tenantName)}\n\n${summary}` };
  await deliverSupportRequest(req, user, summary, document, receipt, `Complemento ao pedido de suporte Cyprian · ${reference}`, { parent: parent.ref });
  const update = publicUpdate(await document.get());
  if (!update) throw new SupportDeliveryError(503, "Não foi possível consultar o envio do complemento agora.");
  return update;
}

export async function retrySupportRequest(req: Request, user: PortalRequestUser, reference: string) {
  const request = await findSupportRequest(user, reference);
  const data = request.data() as HandoffRecord;
  if (!data.delivery || !data.requestedAt || typeof data.summary !== "string" || data.receipt?.reference !== reference) {
    throw new SupportDeliveryError(409, "Confirme o primeiro envio no formulário do pedido.");
  }
  return deliverSupportRequest(req, user, data.summary, request.ref, data.receipt, `Pedido de suporte Cyprian · ${reference}`, { retry: true });
}

export async function prepareSupportRequest(req: Request, user: PortalRequestUser, summary: string, submit: boolean, charge?: SupportChargeReference | null) {
  const identity = [user.tenantId, user.uid, summary];
  if (charge) identity.push(charge.kind, charge.id);
  const id = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const document = adminDb.collection("client_support_requests").doc(id);
  const reference = "CY-" + id.slice(0, 12).toUpperCase();
  const context = charge ? `\nRegistro comercial (${charge.kind === "finance" ? "recebimento" : "revisão de cobrança"}): ${charge.id}` : "";
  const draft: SupportHandoffReceipt = {
    reference,
    message: `Olá, preciso de ajuda com a Cyprian.\nProtocolo ${reference}\nEmpresa: ${redactSupportText(user.tenantName)}${context}\n\n${summary}`,
  };
  if (submit) return deliverSupportRequest(req, user, summary, document, draft, `Pedido de suporte Cyprian · ${reference}`);

  const previous = (await document.get()).data() as HandoffRecord | undefined;
  if (previous?.receipt) return previous.receipt;
  await assertPublicRateLimit(req, { scope: "client-support-handoff",
    subject: user.uid, limit: 10, windowMs: 300_000 });
  return adminDb.runTransaction(async tx => {
    const current = (await tx.get(document)).data() as HandoffRecord | undefined;
    if (current?.receipt) return current.receipt;
    tx.create(document, { tenantId: user.tenantId, userId: user.uid, reference, summary, receipt: draft,
      status: "prepared", createdAt: FieldValue.serverTimestamp() });
    return draft;
  });
}

async function deliverSupportRequest(req: Request, user: PortalRequestUser, summary: string,
  document: FirebaseFirestore.DocumentReference, draft: SupportHandoffReceipt, subject: string,
  options: { parent?: FirebaseFirestore.DocumentReference; retry?: true } = {}): Promise<SupportDeliveryReceipt> {
  const { reference } = draft;
  const { parent, retry } = options;
  const previous = (await document.get()).data() as HandoffRecord | undefined;
  if (retry) requireOwnedRequest(previous, user, reference);
  const previousDelivery = previous && deliveryState(previous);
  if (previous?.receipt && (previousDelivery === "sent" || previousDelivery === "review")) {
    return { ...previous.receipt, delivery: previousDelivery };
  }
  if (previous?.receipt && previous.deliveryLease && previous.deliveryLease.expiresAt > Date.now()) {
    return { ...previous.receipt, delivery: "pending" };
  }
  await assertPublicRateLimit(req, { scope: parent ? "client-support-update" : "client-support-send",
    subject: user.uid, limit: 10, windowMs: 300_000 });

  const key = process.env.RESEND_API_KEY?.trim();
  const sender = getAuthEmailSender(process.env.AUTH_EMAIL_FROM);
  const account = key && sender && !previous?.envelope ? await adminAuth.getUser(user.uid).catch(() => null) : null;
  const replyTo = account?.emailVerified && account.email ? account.email : null;
  const leaseId = randomUUID();
  const claim = await adminDb.runTransaction(async tx => {
    if (parent) requireSubmittedRequest((await tx.get(parent)).data(), user, reference);
    const current = (await tx.get(document)).data() as HandoffRecord | undefined;
    if (retry) requireOwnedRequest(current, user, reference);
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
    // The panel receives the request even when an email notification cannot be sent.
    const record = {
      tenantId: user.tenantId, userId: user.uid, reference, summary, receipt, status: "prepared", delivery: "pending",
      ...(!current ? { createdAt: FieldValue.serverTimestamp() } : {}),
      ...(!current?.requestedAt ? { requestedAt: FieldValue.serverTimestamp() } : {}),
    };
    // Retries keep the original notification body and deduplication key.
    const payload = current?.envelope ?? (key && sender && replyTo ? JSON.stringify({
      from: sender.from, to: CLIENT_SUPPORT_EMAIL, reply_to: replyTo, subject,
      text: receipt.message + `\n\nResponder no painel da Cyprian: ${supportTeamLink(reference)}`,
    }) : null);
    if (!key || !payload) {
      if (!current?.requestedAt) tx.set(document, record, { merge: true });
      return { receipt, delivery: "pending", payload: null } as const;
    }
    tx.set(document, {
      ...record, envelope: payload, deliveryLease: { id: leaseId, expiresAt: now + SEND_LEASE },
      deliveryStartedAt: current?.deliveryStartedAt || now,
    }, { merge: true });
    return { receipt, delivery: "pending", payload } as const;
  });
  if (!claim.payload) return { ...claim.receipt, delivery: claim.delivery };

  let accepted = false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", cache: "no-store",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
        "Idempotency-Key": `${parent ? "cyprian-support-update" : "cyprian-support"}/${document.id}` },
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
