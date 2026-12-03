import {prepareLegacyRecipientReservation,prepareLegacyRecipientCompletion} from "@/lib/server/legacy-whatsapp-recipient";
import {createChatOutboundFingerprint} from "@/lib/server/chat-outbound-idempotency";
import {legacyWhatsAppRequestId,claimLegacyWhatsAppOperation,beginLegacyWhatsAppAttempt,acceptLegacyWhatsAppResult,
  finalizeLegacyWhatsAppOperation,noteLegacyWhatsAppFailure,LegacyWhatsAppOperationError,type LegacyWhatsAppOperation} from "@/lib/server/legacy-whatsapp-operation";
import {prepareLegacyWhatsAppContext,readLegacyAcknowledgementContext,acknowledgeLegacyMessage,assertLegacyReceiptAccess} from "@/lib/server/legacy-whatsapp-context";
import { NextResponse } from "next/server";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isAdmin, requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { normalizePhone } from "@/app/lib/server/phone";
import { getTenantForCurrentUser } from "@/lib/server/tenant";
import { AGENCY_TENANT_ID, getWhatsAppChannelForTenant } from "@/app/lib/server/whatsapp-channel";
import { getWhatsAppMessagingProvider } from "@/lib/server/messaging/registry";
import { observeConversationCommercialState } from "@/lib/server/crm/conversation-intelligence";
import { observePersistedOutboundMessage } from "@/lib/server/commercial-os/shadow-ingest";

type Body = {
  chatId?: string;
  text?: string;
  to?: string;
  leadId?: string;
  tenantId?: string;
  clientRequestId?: unknown;
  recordLeadContact?: boolean;
};

async function resolveDestination(
  user: Awaited<ReturnType<typeof requireRequestUser>>,
  body: Body
) {
  const text = (body.text || "").trim();
  if (!text) {
    throw new RouteAuthError(400, "invalid_payload", "Campo obrigatorio: text.");
  }

  if (body.chatId) {
    const chatRef = adminDb.collection("chats").doc(body.chatId);
    const chatSnap = await chatRef.get();
    if (!chatSnap.exists) {
      throw new RouteAuthError(404, "chat_not_found", "Chat nao encontrado.");
    }

    const chat = chatSnap.data() as {
      contactPhone?: string;
      ownerId?: string;
      assignedTo?: string;
      contactName?: string;
      tenantId?: string;
    };

    const ownerId = chat.ownerId || chat.assignedTo || null;
    if (!isAdmin(user) && ownerId && ownerId !== user.uid) {
      throw new RouteAuthError(403, "forbidden_chat", "Voce nao tem permissao para enviar neste chat.");
    }

    const phone = normalizePhone(chat.contactPhone);
    if (!phone) {
      throw new RouteAuthError(400, "chat_without_phone", "Chat sem telefone valido.");
    }

    let tenantId = chat.tenantId || (body.tenantId || "").trim() || null;
    if (!tenantId) {
      tenantId = (await getTenantForCurrentUser(ownerId || user.uid)) || null;
    }

    return {
      phone,
      text,
      chatId: body.chatId,
      chatRef,
      ownerId: ownerId || user.uid,
      contactName: chat.contactName || phone,
      tenantId,
    };
  }

  let phone = normalizePhone(body.to);
  let chatId: string | null = null;
  let chatRef: DocumentReference | null = null;
  let ownerId = user.uid;
  let contactName = phone || "Contato";
  let tenantId = (body.tenantId || "").trim() || null;

  if (body.leadId) {
    const leadRef = adminDb.collection("leads").doc(body.leadId);
    const leadSnap = await leadRef.get();
    if (!leadSnap.exists) {
      throw new RouteAuthError(404, "lead_not_found", "Lead nao encontrado.");
    }

    const lead = leadSnap.data() as {
      telefone?: string;
      nome?: string;
      ownerId?: string;
      tenantId?: string;
    };

    ownerId = lead.ownerId || user.uid;
    if (!isAdmin(user) && ownerId !== user.uid) {
      throw new RouteAuthError(403, "forbidden_lead", "Voce nao tem permissao neste lead.");
    }

    phone = phone || normalizePhone(lead.telefone);
    contactName = lead.nome || contactName;
    tenantId = lead.tenantId || tenantId;
  }

  if (!tenantId) {
    tenantId = (await getTenantForCurrentUser(ownerId || user.uid)) || null;
  }

  if (!phone) {
    throw new RouteAuthError(400, "invalid_phone", "Telefone nao informado.");
  }

  const chatQuery = tenantId
    ? await adminDb
        .collection("chats")
        .where("contactPhone", "==", phone)
        .where("tenantId", "==", tenantId)
        .limit(1)
        .get()
    : await adminDb
        .collection("chats")
        .where("contactPhone", "==", phone)
        .limit(1)
        .get();

  if (!chatQuery.empty) {
    const found = chatQuery.docs[0];
    const foundData = found.data() as { ownerId?: string; assignedTo?: string; tenantId?: string };
    const foundOwner = foundData.ownerId || foundData.assignedTo || null;

    if (!isAdmin(user) && foundOwner && foundOwner !== user.uid) {
      throw new RouteAuthError(403, "forbidden_chat", "Chat pertence a outro usuario.");
    }

    chatId = found.id;
    chatRef = found.ref;
    ownerId = foundOwner || ownerId;
    tenantId = foundData.tenantId || tenantId;
  } else {
    const created = await adminDb.collection("chats").add({
      contactName,
      contactPhone: phone,
      contactPhoneNormalized: phone,
      status: "open",
      ownerId,
      ownerName: user.name,
      tenantId,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      lastMessageTime: FieldValue.serverTimestamp(),
      lastMessage: "",
    });
    chatId = created.id;
    chatRef = created;
  }

  return { phone, text, chatId, chatRef, ownerId, contactName, tenantId };
}

export async function POST(req: Request) {
  let operation: LegacyWhatsAppOperation | undefined;
  try {
    const user = await requireRequestUser(req, { roles: ["agency_agent"] });
    const body = (await req.json()) as Body;
    if (body.recordLeadContact && !body.leadId) throw new RouteAuthError(400,"lead_required","Oportunidade obrigatoria para registrar contato.");
    const requestId = legacyWhatsAppRequestId(req, body.clientRequestId);
    const fingerprint = createChatOutboundFingerprint(["legacy-direct-v1",body.chatId || null,body.leadId || null,
      normalizePhone(body.to),body.tenantId?.trim() || null,body.text?.trim() || "",body.recordLeadContact === true]);
    operation = await claimLegacyWhatsAppOperation({kind:"direct",actorId:user.uid,requestId,fingerprint});
    if (operation.mode === "completed") {
      await assertLegacyReceiptAccess(req,user.uid,operation.data.descriptor);
      return NextResponse.json(operation.data.result);
    }

    if (operation.mode === "send") {
      const destination = await resolveDestination(user, body);
      if (!destination.chatId || !destination.chatRef) throw new RouteAuthError(400,"chat_required","Conversa obrigatoria.");
      const chat = await destination.chatRef.get(), current = chat.data() || {};
      if (body.recordLeadContact && current.leadId && current.leadId !== body.leadId)
        throw new LegacyWhatsAppOperationError("LEGACY_SOURCE_CHANGED",409,"Conversa vinculada a outra oportunidade; confira o contato.");
      const channelTenantId = destination.tenantId || AGENCY_TENANT_ID;
      const channel = await getWhatsAppChannelForTenant(channelTenantId, {
        allowAgencyFallback:channelTenantId === AGENCY_TENANT_ID || current.channelId === "agency_env_default",
        channelId:current.channelId || null,phoneNumberId:current.channelPhoneNumberId || null,
      });
      if (!channel || !chat.createTime) throw new RouteAuthError(400,"channel_unavailable","Canal WhatsApp indisponivel para esta conversa.");
      await beginLegacyWhatsAppAttempt(operation,async tx => {
        const descriptor = await prepareLegacyWhatsAppContext(tx,{
          request:req,actorId:user.uid,chatId:destination.chatId!,chatGeneration:chat.createTime!,channel,channelTenantId,
          phone:destination.phone,text:destination.text,leadId:body.leadId || current.leadId || null,
        });
        const recipient = await prepareLegacyRecipientReservation(tx,{operationId:operation!.id,
          tenantId:channelTenantId,phone:destination.phone,bulk:false});
        recipient.write();
        return {...descriptor,recordLeadContact:body.recordLeadContact === true,
          pendingGuardId:recipient.pendingGuardId,frequencyGuardId:recipient.frequencyGuardId};
      });
      const data = await getWhatsAppMessagingProvider(channel).sendText({to:destination.phone,text:destination.text});
      await acceptLegacyWhatsAppResult(operation,data);
    }
    const messageId = "legacy_msg_" + operation.id;
    const result = await finalizeLegacyWhatsAppOperation(operation,async (tx,receipt) => {
      const descriptor = receipt.descriptor, chat = await readLegacyAcknowledgementContext(tx,descriptor);
      const leadRef = descriptor.recordLeadContact ? adminDb.collection("leads").doc(String(descriptor.leadId)) : null;
      const lead = leadRef ? await tx.get(leadRef) : null;
      const eventRef = leadRef?.collection("events").doc("legacy_contact_" + operation!.id);
      if (eventRef && (await tx.get(eventRef)).exists)
        throw new LegacyWhatsAppOperationError("LEGACY_LOCAL_STATE_CONFLICT",409,"Registro comercial exige conferência.");
      const recipient = await prepareLegacyRecipientCompletion(tx,{operationId:operation!.id,descriptor,acceptedAt:receipt.providerAcceptedAt});
      await acknowledgeLegacyMessage(tx,{receipt,messageId,clientRequestId:requestId,chat});
      if (leadRef && lead?.exists && eventRef) {
        tx.create(eventRef,{type:"whatsapp",title:"Ataque enviado",detail:String(descriptor.text).slice(0,4000),meta:null,
          tenantId:descriptor.tenantId,createdAt:receipt.providerAcceptedAt,actorId:descriptor.actorId,actorName:descriptor.actorName});
        if (lead.data()?.status === "novo") tx.update(leadRef,{status:"contatado",lastContactAt:receipt.providerAcceptedAt,updatedAt:FieldValue.serverTimestamp()});
      }
      recipient.write();
      return {success:true,data:{provider:receipt.provider,externalMessageId:receipt.externalMessageId,payload:{}},
        chatId:descriptor.chatId,tenantId:descriptor.tenantId,phoneNumberId:descriptor.channelPhoneNumberId,
        operationId:operation!.id,messageId};
    });
    if (result.tenantId) {
      await observePersistedOutboundMessage({ tenantId: result.tenantId, chatId: result.chatId,
        messageId, kind: "human_message" }).catch(() => {
        console.error("Observação do caso pendente após envio legado confirmado.");
      });
    }
    if (result.tenantId) await observeConversationCommercialState({tenantId:result.tenantId,chatId:result.chatId,messageId,
      actorId:user.uid,actorName:user.name}).catch(() => console.error("Observacao comercial pendente apos envio legado confirmado."));
    return NextResponse.json(result);
  } catch (error) {
    if (operation) await noteLegacyWhatsAppFailure(operation).catch(() => console.error("Recibo legado pendente; nenhuma nova tentativa autorizada."));
    if (error instanceof RouteAuthError || error instanceof LegacyWhatsAppOperationError) return NextResponse.json(
      {error:error.message,code:error.code,...(operation ? {operationId:operation.id} : {})},{status:error.status});
    console.error("Envio legado sem conclusao confirmada; conferir recibo antes de repetir.");
    return NextResponse.json({error:"Envio sem conclusao confirmada. Confira a operacao antes de repetir.",
      code:"LEGACY_DELIVERY_INCOMPLETE",...(operation ? {operationId:operation.id} : {})},{status:500});
  }
}
