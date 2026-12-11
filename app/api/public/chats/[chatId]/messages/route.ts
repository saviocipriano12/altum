import { after, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { enqueueIncomingMessageJob, processAiJobAfterSettle, readIncomingMessageAdmission, triggerAiQueueWorker } from "@/lib/server/ai/queue";
import { runLeadAutomations } from "@/lib/server/automations";
import { buildIncomingChatOperationalPatch, resolveFirstResponseSlaMinutes } from "@/lib/server/chat-operations";
import { cancelScheduledFollowUpsForReply } from "@/lib/server/crm/scheduled-follow-up-reply";
import { getTenantSettings } from "@/lib/server/tenant";
import { loadInboundAssignmentTeam, prepareInboundAssignment } from "@/lib/server/tenant-routing";
import { assertPublicRateLimit, PublicRateLimitError } from "@/lib/server/public-abuse";
import { decodeConversationCursor, encodeConversationCursor } from "@/lib/server/conversation-pagination";

type Body = {
  token?: string;
  text?: string;
  requestId?: string;
};

const publicDeliveryStates = new Set(["sent", "delivered", "read"]);
const siteRequestId = /^[a-z0-9-]{24,48}$/i;

function siteMessageId(tenantId: string, chatId: string, requestId: string) {
  return `site_${createHash("sha256").update(JSON.stringify([tenantId, chatId, requestId])).digest("hex")}`;
}

function clean(value: unknown, max = 4000) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

async function getChat(chatId: string, token: string) {
  const chatRef = adminDb.collection("chats").doc(chatId);
  const chatSnap = await chatRef.get();
  if (!chatSnap.exists) return null;

  const data = chatSnap.data() as Record<string, unknown>;
  if (String(data.publicAccessToken || "") !== token.trim()) return null;
  if (typeof data.tenantId !== "string" || !data.tenantId.trim()) return null;

  return { chatRef, data };
}

function toIso(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000).toISOString();
  }
  return null;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ chatId: string }> }
) {
  try {
    const { chatId } = await context.params;
    const params = new URL(req.url).searchParams;
    const token = params.get("token") || "";
    if (!token.trim()) {
      return NextResponse.json({ error: "Token obrigatorio." }, { status: 400 });
    }

    const chat = await getChat(chatId, token);
    if (!chat) {
      return NextResponse.json({ error: "Chat nao encontrado." }, { status: 404 });
    }

    const tenantId = String(chat.data.tenantId);
    const before = params.get("before");
    const cursor = before ? decodeConversationCursor(before) : null;
    if (before && !cursor) return NextResponse.json({ error: "Histórico indisponível para esse ponto." }, { status: 400 });
    const pageSize = params.get("limit") === "40" ? 40 : 120;
    const query = adminDb
      .collection("messages")
      .where("tenantId", "==", tenantId)
      .where("chatId", "==", chatId)
      .where("sender", "in", ["client", "agent"])
      .orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc");
    const page = cursor ? query.startAfter(
      cursor.version === 2 ? new Timestamp(cursor.seconds, cursor.nanoseconds) : Timestamp.fromMillis(cursor.timestampMs),
      cursor.documentId,
    ) : query;
    const pending = params.get("pending");
    const pendingMessageId = pending && siteRequestId.test(pending) ? siteMessageId(tenantId, chatId, pending) : null;
    const [{ docs }, receipt] = await Promise.all([
      page.limit(pageSize + 1).get(),
      pendingMessageId ? readIncomingMessageAdmission({ tenantId, chatId, messageId: pendingMessageId }) : null,
    ]);
    const rows = docs.slice(0, pageSize);
    const oldest = rows.at(-1);

    const items = rows.reverse().flatMap((doc) => {
      const data = doc.data() as Record<string, unknown>;
      if (data.tenantId !== tenantId || data.chatId !== chatId) return [];
      if (data.sender === "agent") {
        const delivery = String(data.deliveryStatus || data.status || "");
        if ((delivery || data.outboundJobId) && !publicDeliveryStates.has(delivery)) return [];
      }
      return [{
        id: doc.id,
        sender: data.sender,
        ...(data.sender === "agent" ? { author: data.aiGenerated === true || data.senderId === "altum_ai" ? "assistant" : "service" } : {}),
        text: String(data.text || ""),
        createdAt: toIso(data.createdAt),
        ...(data.sender === "client" && typeof data.siteClientRequestId === "string" && data.siteProcessingQueuedAt
          ? { requestId: data.siteClientRequestId } : {}),
      }];
    });

    return NextResponse.json({
      ok: true, chatId, items,
      ...(receipt ? { confirmedRequestId: pending } : {}),
      olderCursor: docs.length > pageSize && oldest ? encodeConversationCursor(oldest.get("createdAt"), oldest.id) : null,
    });
  } catch (error) {
    console.error("Erro ao listar mensagens publicas:", error);
    return NextResponse.json({ error: "Falha ao carregar mensagens." }, { status: 500 });
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ chatId: string }> }
) {
  try {
    const { chatId } = await context.params;
    const body = (await req.json()) as Body;
    const token = clean(body.token, 240);
    const text = clean(body.text, 4000);
    const requestId = body.requestId;

    await assertPublicRateLimit(req, { scope: "public_chat_message", subject: `${chatId}:${token}`, limit: 30, windowMs: 10 * 60 * 1000 });

    if (!token) {
      return NextResponse.json({ error: "Token obrigatorio." }, { status: 400 });
    }
    if (!text) {
      return NextResponse.json({ error: "Campo obrigatorio: text." }, { status: 400 });
    }
    if (requestId !== undefined && (typeof requestId !== "string" || !siteRequestId.test(requestId))) {
      return NextResponse.json({ error: "Identificação de mensagem inválida." }, { status: 400 });
    }

    const chat = await getChat(chatId, token);
    if (!chat) {
      return NextResponse.json({ error: "Chat nao encontrado." }, { status: 404 });
    }
    const tenantId = String(chat.data.tenantId || "");
    const tenantSettings = await getTenantSettings(tenantId);
    const slaMinutes = resolveFirstResponseSlaMinutes(tenantSettings as Record<string, unknown> | null);
    const messages = adminDb.collection("messages");
    const messageRef = requestId ? messages.doc(siteMessageId(tenantId, chatId, requestId)) : messages.doc();
    const needsAssignment = !chat.data.assignedTo && !chat.data.ownerId && !(requestId && (await messageRef.get()).exists);
    const routing = { channel: "site_chat", requireChannelAccess: true };
    const operators = needsAssignment ? await loadInboundAssignmentTeam(tenantId, routing) : [];
    const receivedAt = Date.now();
    const accepted = await adminDb.runTransaction(async (tx) => {
      const [chatRecord, existingMessage] = await Promise.all([
        tx.get(chat.chatRef), requestId ? tx.get(messageRef) : null,
      ]);
      const current = chatRecord.data();
      if (!current || current.tenantId !== tenantId || current.publicAccessToken !== token) return null;
      const prior = existingMessage?.data();
      if (prior) {
        if (prior.tenantId !== tenantId || prior.chatId !== chatId || prior.sender !== "client" || prior.text !== text) {
          return { status: "conflict" } as const;
        }
        return { status: "accepted", leadId: clean(prior.leadId, 140), replay: true, legacyReceipt: Boolean(prior.siteProcessingQueuedAt) } as const;
      }
      const currentAssignee = clean(current.assignedTo || current.ownerId, 140);
      const selection = currentAssignee ? null : await prepareInboundAssignment(tx, tenantId, operators, routing);
      const inboundAssignee = selection?.operator;
      const assignedTo = currentAssignee || inboundAssignee?.userId || null;
      const leadId = clean(current.leadId, 140);
      await cancelScheduledFollowUpsForReply(tx, tenantId, current, receivedAt);
      selection?.commit();
      tx.create(messageRef, {
        chatId,
        tenantId,
        leadId,
        sender: "client",
        text,
        type: "text",
        status: "received",
        channel: "site_chat",
        ...(requestId ? { siteClientRequestId: requestId } : {}),
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.update(chat.chatRef, {
        lastMessage: text,
        lastMessageTime: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        ...(!currentAssignee && inboundAssignee ? {
          assignedTo,
          ownerId: assignedTo,
          ownerName: inboundAssignee.name,
          assignedUserName: inboundAssignee.name,
        } : {}),
        ...buildIncomingChatOperationalPatch({
          status: "open",
          assignedTo,
          slaMinutes,
          lastClientMessageAt: current.lastClientMessageAt,
          lastAgentMessageAt: current.lastAgentMessageAt,
          slaDueAt: current.slaDueAt,
        }),
      });
      return { status: "accepted", leadId, replay: false, legacyReceipt: false } as const;
    });
    if (!accepted) return NextResponse.json({ error: "Chat nao encontrado." }, { status: 404 });
    if (accepted.status === "conflict") {
      return NextResponse.json({ error: "Este envio já foi usado para outra mensagem." }, { status: 409 });
    }
    if (accepted.legacyReceipt) return NextResponse.json({ ok: true, chatId, messageId: messageRef.id });
    const { leadId, replay } = accepted;
    const admission = { tenantId, chatId, messageId: messageRef.id };
    const prior = replay ? await readIncomingMessageAdmission(admission) : null;

    if (!prior && leadId) {
      await runLeadAutomations({
        tenantId,
        trigger: "message_received",
        sourceMessageId: messageRef.id,
        leadId,
        chatId,
        channel: "site_chat",
        messageText: text,
        actorId: "site_chat_widget",
        actorName: "Site Chat Widget",
      });
    }

    // The worker binds its admission to this message revision. Use its separate job as the receipt.
    const queue = prior || await enqueueIncomingMessageJob({
      ...admission,
      source: "site_chat_widget",
      dedupeKey: `${tenantId}_${messageRef.id}`,
    });
    if (queue.status === "pending" || queue.status === "retrying") {
      triggerAiQueueWorker({ limit: 8, drain: true });
      after(async () => {
        await processAiJobAfterSettle(queue.jobId, { source: "site_chat_widget" });
      });
    }

    return NextResponse.json({ ok: true, chatId, messageId: messageRef.id });
  } catch (error) {
    if (error instanceof PublicRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
    }
    console.error("Erro ao criar mensagem publica:", error);
    return NextResponse.json({ error: "Falha ao enviar mensagem." }, { status: 500 });
  }
}

