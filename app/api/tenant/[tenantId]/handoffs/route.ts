import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { ChatStateContextError, ChatStateIdentityError } from "@/lib/chat-state-scope";
import { resolveCommercialAssigneeId, canAccessAssignedCommercialRecord } from "@/lib/commercial-record-access";
import { handoffReasonLabel, type HandoffQueueRow } from "@/lib/handoff-queue";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";
import { commitHumanChatControl, HandoffClaimConflict } from "@/lib/server/chat-state-store";
import { getConversationCaseRoute } from "@/lib/server/commercial-os/case-routing";
import { getCurrentCommercialHandoffPacket } from "@/lib/server/commercial-os/case-store";
import { recordLeadConversionStep } from "@/lib/server/conversion-trail";
import { currentChatAuthority, loadCurrentChatChannels } from "@/lib/server/current-chat-authority";
import { activeHandoff, canClaimUnassignedHandoff, HANDOFF_PAUSE_REASONS } from "@/lib/server/handoff-queue-state";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

const noStore = { "Cache-Control": "no-store" };
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const priorityOrder = { high: 0, medium: 1, low: 2 };
type Context = { params: Promise<{ tenantId: string }> };

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 180 && value.trim() === value && !value.includes("/");
}

async function authorize(req: Request, context: Context) {
  const [user, { tenantId }] = await Promise.all([requireRequestUser(req), context.params]);
  const [membership] = await Promise.all([
    assertTenantAccess(user.uid, tenantId), assertTenantModule(tenantId, "inbox"), assertTenantModule(tenantId, "ai"),
  ]);
  assertTenantCapability(membership, "respond_inbox");
  return { user, tenantId, membership };
}

function errorResponse(error: unknown) {
  if (error instanceof HandoffClaimConflict) {
    return NextResponse.json({ code: "handoff_claim_changed", error: error.message }, { status: 409, headers: noStore });
  }
  if (error instanceof RouteAuthError || error instanceof ChatStateContextError || error instanceof ChatStateIdentityError) {
    return NextResponse.json({ code: error.code, error: error.message }, { status: error.status, headers: noStore });
  }
  if (error instanceof TenantAccessError) {
    return NextResponse.json({ code: error.code, error: error.message }, { status: 403, headers: noStore });
  }
  console.error("Erro na fila de atendimento humano:", error);
  return NextResponse.json({ error: "Não foi possível confirmar a operação. Atualize a fila e tente novamente." },
    { status: 500, headers: noStore });
}

export async function GET(req: Request, context: Context) {
  try {
    const { user, tenantId, membership } = await authorize(req, context);
    const states = adminDb.collection("chat_state").where("tenantId", "==", tenantId);
    const snapshots = await Promise.all([states.where("handoffQueueActive", "==", true).get(),
      ...HANDOFF_PAUSE_REASONS.map(reason => states.where("pauseReason", "==", reason).get())]);
    const byChat = new Map<string, FirebaseFirestore.DocumentData>();
    for (const { docs } of snapshots) {
      for (const doc of docs) {
        const data = doc.data();
        if (validId(data.chatId) && doc.id === getChatStateDocId(tenantId, data.chatId) && !byChat.has(data.chatId)) {
          byChat.set(data.chatId, data);
        }
      }
    }

    const lookup = [...byChat.keys()];
    const items: HandoffQueueRow[] = [];
    for (let offset = 0; offset < lookup.length; offset += 100) {
      const batch = await adminDb.getAll(...lookup.slice(offset, offset + 100).map(id => adminDb.collection("chats").doc(id)));
      const channels = await loadCurrentChatChannels(tenantId, batch.flatMap(doc => doc.exists ? [doc.data()!] : []));
      await Promise.all(batch.map(async (doc) => {
        const chat = doc.exists && currentChatAuthority(tenantId, doc.data()!, channels);
        if (!chat) return;
        const state = byChat.get(doc.id)!;
        const handoff = activeHandoff(chat, state, doc.createTime);
        if (!handoff) return;
        const canOpen = canAccessAssignedCommercialRecord(membership, user.uid, chat);
        const canClaim = !handoff.ownerId && canClaimUnassignedHandoff(chat, user.uid);
        if (!canOpen && !canClaim) return;
        let reason = clean(state.handoffQueueReason, 180);
        if (state.pauseReason === "commercial_os_handoff" && !state.handoffRequestedAt) {
          const route = await getConversationCaseRoute({ tenantId, chatId: doc.id });
          const packet = route && await getCurrentCommercialHandoffPacket({ tenantId, caseId: route.activeCaseId });
          if (!packet || packet.to.id !== resolveCommercialAssigneeId(chat)) return;
          reason = clean(packet.reason, 180);
        } else if (!reason && state.lastDecision === "handoff" && state.lastMessageId &&
            state.lastMessageId === state.handoffSourceMessageId) {
          reason = clean(state.lastDecisionReason, 180);
        }
        reason = handoffReasonLabel(reason);
        const priority = chat.priority === "high" || chat.priority === "medium" ? chat.priority : "low";
        items.push({ chatId: doc.id, version: handoff.version, ownerName: handoff.ownerId ? handoff.ownerName || "Atendente" : "",
          ownedByViewer: canOpen && handoff.ownerId === user.uid,
          requestedAt: handoff.requestedAt, aiPaused: handoff.aiPaused, canOpen, canClaim, priority,
          channel: clean(chat.channel, 40),
          contactName: canOpen ? clean(chat.contactName, 140) || clean(chat.contactPhone, 60) || "Cliente" : "Novo pedido",
          reason: canOpen && reason ? reason : "Encaminhado pelo assistente",
        });
      }));
    }
    items.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || a.requestedAt - b.requestedAt ||
      a.chatId.localeCompare(b.chatId));
    return NextResponse.json({ items }, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request, context: Context) {
  try {
    const { user, tenantId } = await authorize(req, context);
    const body = await req.json().catch(() => null);
    if (!validId(body?.chatId) || typeof body?.version !== "string" || !/^[a-f0-9]{64}$/.test(body.version)) {
      return NextResponse.json({ error: "Atualize a fila antes de assumir o atendimento." }, { status: 400, headers: noStore });
    }
    const chat = await adminDb.collection("chats").doc(body.chatId).get();
    if (chat.data()?.tenantId !== tenantId || !chat.createTime) throw new HandoffClaimConflict();
    const { changed, chat: previous } = await commitHumanChatControl({
      tenantId, chatId: chat.id, expectedChatGeneration: chat.createTime, action: "takeover",
      actor: { id: user.uid, name: user.name }, owner: { id: user.uid, name: user.name },
      pausedUntil: null, claimVersion: body.version,
    });
    const leadId = clean(previous.leadId, 180);
    if (changed && leadId) {
      await recordLeadConversionStep({
        tenantId, leadId, step: "handoff", source: "chat_takeover", actorId: user.uid, actorName: user.name,
        detail: `Atendimento assumido por ${user.name}.`,
        metadata: { chatId: chat.id, humanOwnerUserId: user.uid },
      }).catch(error => console.error("Falha ao registrar atendimento na trilha de conversão:", error));
    }
    return NextResponse.json({ chatId: chat.id, changed }, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}
