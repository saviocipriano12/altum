import "server-only";

import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { SupportReply } from "@/lib/client-support";
import { isInboxChannelConnected, inboxChannelNeedsAttention } from "@/lib/inbox-channel-setup";
import { readChatCommercialAccess } from "@/lib/server/commercial-access";
import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { buildManualQueuePatch } from "@/lib/server/chat-operations";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { loadCurrentChatChannels } from "@/lib/server/current-chat-authority";
import { timestampToMillis } from "@/lib/server/self-service-auth";
import { assertTenantAccess, hasTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { requiresWhatsAppTemplate } from "@/lib/whatsapp-service-window";

export function conversationSupportGuide(user: PortalRequestUser): SupportReply {
  if (!user.entitlements.modules.inbox) return {
    topic: "conversations",
    text: "Conversas não está disponível para esta empresa. Peça a quem administra a Cyprian para verificar o plano e os acessos.",
    offerHandoff: true,
  };
  return {
    topic: "conversations",
    destination: "conversations",
    text: "Abra a conversa em que isso aconteceu e use Ajuda nessa tela. Posso conferir o que está impedindo a resposta.",
  };
}

export async function diagnoseSupportConversation(user: PortalRequestUser, conversationId: string | null, unresolved: boolean): Promise<SupportReply> {
  const guide = conversationSupportGuide(user);
  if (!conversationId || !guide.destination) return guide;
  try {
    const membership = await assertTenantAccess(user.uid, user.tenantId);
    return await adminDb.runTransaction(async transaction => {
      const { chat, snapshot } = await readChatCommercialAccess({ membership, userId: user.uid, tenantId: user.tenantId,
        chatId: conversationId, transaction });
      const reply = { ...guide, conversationId, ...(unresolved ? { offerHandoff: true } : {}) };
      if (!hasTenantCapability(membership, "respond_inbox")) return {
        ...reply, text: "Seu perfil pode consultar esta conversa, mas precisa de permissão para responder. Peça a quem administra a empresa para liberar o atendimento.",
      };

      const channelId = typeof chat.channelId === "string" ? chat.channelId : "";
      const channel = (await loadCurrentChatChannels(user.tenantId, [chat], transaction)).get(channelId);
      const closedStatus = closedConversationStatus(chat.status);
      if (!channel && !closedStatus) return {
        ...reply, offerHandoff: true,
        text: "Não consegui identificar o canal registrado desta conversa. Abra a conversa para ver o aviso ou encaminhe o problema à equipe de suporte.",
      };
      const connection = {
        id: channelId,
        type: typeof channel?.type === "string" ? channel.type : typeof chat.channel === "string" ? chat.channel : undefined,
        provider: typeof channel?.provider === "string" ? channel.provider : undefined,
        status: typeof channel?.status === "string" ? channel.status : undefined,
        connectionStatus: typeof channel?.connectionStatus === "string" ? channel.connectionStatus : undefined,
      };
      const needsTemplate = requiresWhatsAppTemplate({
        channel: connection.type, provider: connection.provider, requiresTemplate: chat.requiresTemplate === true,
        lastInboundAt: timestampToMillis(chat.lastClientMessageAt),
      });
      if (closedStatus) {
        const description = closedStatus === "archived" ? "arquivado" : "resolvido";
        const nextStep = !channel || !isInboxChannelConnected(connection)
          ? " Se quiser responder depois, confira também a conexão do canal."
          : needsTemplate ? " Para responder por este WhatsApp, será preciso escolher um modelo aprovado." : "";
        return {
          ...reply,
          text: `Este atendimento está ${description}. Posso colocá-lo de volta na fila como pendente.${nextStep}`,
          action: { kind: "reopen_conversation", revision: conversationRevision(snapshot) },
        };
      }
      if (inboxChannelNeedsAttention(connection)) return {
        ...reply,
        text: connection.status === "inactive" ? "O canal vinculado a esta conversa está pausado. Abra a conversa para conferir o aviso e revisar a conexão."
          : "A Cyprian registra um problema na conexão do canal desta conversa. Abra a conversa e siga o aviso para verificar a conexão ou peça ajuda a quem administra o canal.",
      };
      if (!isInboxChannelConnected(connection)) return {
        ...reply, offerHandoff: true,
        text: "A Cyprian ainda não registra este canal como pronto para atendimento. Abra a conversa para conferir o estado mais recente da conexão.",
      };
      if (needsTemplate) return {
        ...reply,
        text: "Para retomar o contato por este WhatsApp, envie um modelo aprovado pela Meta. Abra a conversa e escolha Enviar modelo.",
      };
      return { ...reply, offerHandoff: true,
        text: "Seu perfil tem permissão para responder e o canal consta como conectado. Abra a conversa para conferir a mensagem que falhou ou revise um pedido de suporte com o aviso que apareceu." };
    }, { readOnly: true });
  } catch (error) {
    if (error instanceof TenantAccessError) return {
      ...guide, offerHandoff: true,
      text: "Não consegui acessar essa conversa com sua conta. Abra Conversas para escolher um atendimento disponível para você.",
    };
    console.warn("Falha ao consultar a conversa no suporte da Cyprian:", error instanceof Error ? error.name : "erro inesperado");
    return { ...guide, offerHandoff: true,
      text: "Não consegui conferir o estado da conversa agora. Você pode abrir Conversas ou encaminhar o problema ao suporte." };
  }
}

function closedConversationStatus(status: unknown) {
  const value = typeof status === "string" ? status.trim().toLowerCase() : "";
  return value === "resolved" || value === "archived" ? value : null;
}

function conversationRevision(snapshot: DocumentSnapshot) {
  return `${snapshot.updateTime!.seconds}:${snapshot.updateTime!.nanoseconds}`;
}

export async function reopenSupportConversation(user: PortalRequestUser, chatId: string, expectedRevision: string) {
  const message = adminDb.collection("messages").doc();
  return adminDb.runTransaction(async transaction => {
    const membership = await assertTransactionalTenantAuthority(transaction, {
      tenantId: user.tenantId, userId: user.uid, module: "inbox", capability: "respond_inbox",
    });
    const { chat, snapshot } = await readChatCommercialAccess({
      membership, userId: user.uid, tenantId: user.tenantId, chatId, transaction,
    });
    if (!closedConversationStatus(chat.status)) {
      return chat.status === "open" || chat.status === "pending" ? "already_active" : "changed";
    }
    if (conversationRevision(snapshot) !== expectedRevision) return "changed";

    const leadId = commercialRecordId(chat.leadId);
    const lead = leadId ? await transaction.get(adminDb.collection("leads").doc(leadId)) : null;
    const audit = { tenantId: user.tenantId, chatId, actorId: user.uid, actorName: user.name,
      createdAt: FieldValue.serverTimestamp() };
    const queue = buildManualQueuePatch({
      status: "pending", assignedTo: resolveCommercialAssigneeId(chat) || null,
      lastClientMessageAt: chat.lastClientMessageAt, lastAgentMessageAt: chat.lastAgentMessageAt, slaDueAt: chat.slaDueAt,
    });

    transaction.update(snapshot.ref, { status: "pending", ...queue, updatedAt: FieldValue.serverTimestamp() });
    transaction.create(message, { ...audit, sender: "system", type: "text",
      text: `Atendimento reaberto por ${user.name} pelo Assistente de suporte.` });
    if (lead && lead.get("tenantId") === user.tenantId) {
      transaction.create(lead.ref.collection("events").doc(message.id), { ...audit, type: "chat_operational_update",
        title: "Atendimento reaberto", detail: "Reaberto pelo Assistente de suporte." });
    }
    return "reopened";
  });
}
