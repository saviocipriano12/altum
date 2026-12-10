import "server-only";

import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { SupportReply } from "@/lib/client-support";
import { isInboxChannelConnected, inboxChannelNeedsAttention } from "@/lib/inbox-channel-setup";
import { assertChatCommercialAccess } from "@/lib/server/commercial-access";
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
      const chat = await assertChatCommercialAccess({ membership, userId: user.uid, tenantId: user.tenantId,
        chatId: conversationId, transaction });
      const reply = { ...guide, conversationId, ...(unresolved ? { offerHandoff: true } : {}) };
      if (!hasTenantCapability(membership, "respond_inbox")) return {
        ...reply, text: "Seu perfil pode consultar esta conversa, mas precisa de permissão para responder. Peça a quem administra a empresa para liberar o atendimento.",
      };

      const channelId = typeof chat.channelId === "string" ? chat.channelId : "";
      const channel = (await loadCurrentChatChannels(user.tenantId, [chat], transaction)).get(channelId);
      if (!channel) return {
        ...reply, offerHandoff: true,
        text: "Não consegui identificar o canal registrado desta conversa. Abra a conversa para ver o aviso ou encaminhe o problema à equipe de suporte.",
      };
      const connection = {
        id: channelId,
        type: typeof channel.type === "string" ? channel.type : typeof chat.channel === "string" ? chat.channel : undefined,
        provider: typeof channel.provider === "string" ? channel.provider : undefined,
        status: typeof channel.status === "string" ? channel.status : undefined,
        connectionStatus: typeof channel.connectionStatus === "string" ? channel.connectionStatus : undefined,
      };
      if (inboxChannelNeedsAttention(connection)) return {
        ...reply,
        text: connection.status === "inactive" ? "O canal vinculado a esta conversa está pausado. Abra a conversa para conferir o aviso e revisar a conexão."
          : "A Cyprian registra um problema na conexão do canal desta conversa. Abra a conversa e siga o aviso para verificar a conexão ou peça ajuda a quem administra o canal.",
      };
      if (!isInboxChannelConnected(connection)) return {
        ...reply, offerHandoff: true,
        text: "A Cyprian ainda não registra este canal como pronto para atendimento. Abra a conversa para conferir o estado mais recente da conexão.",
      };
      if (requiresWhatsAppTemplate({
        channel: connection.type, provider: connection.provider, requiresTemplate: chat.requiresTemplate === true,
        lastInboundAt: timestampToMillis(chat.lastClientMessageAt),
      })) return {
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
