import {createHash,randomUUID} from "node:crypto";
import {resolveCommercialAssigneeId} from "@/lib/commercial-record-access";
import {createChatOutboundFingerprint} from "@/lib/server/chat-outbound-idempotency";
import {legacyWhatsAppRequestId,claimLegacyWhatsAppOperation,beginLegacyWhatsAppAttempt,acceptLegacyWhatsAppResult,
 finalizeLegacyWhatsAppOperation,noteLegacyWhatsAppFailure,LegacyWhatsAppOperationError,type LegacyWhatsAppOperation} from "@/lib/server/legacy-whatsapp-operation";
import {prepareLegacyWhatsAppContext,readLegacyAcknowledgementContext,acknowledgeLegacyMessage,assertLegacyReceiptAccess} from "@/lib/server/legacy-whatsapp-context";
import {prepareLegacyRecipientReservation,prepareLegacyRecipientCompletion} from "@/lib/server/legacy-whatsapp-recipient";
import {assertAutomaticContactConsent} from "@/lib/server/contact-delivery-consent";
import {hasWhatsAppOptOut,readTimestampMs} from "@/lib/server/whatsapp-compliance";
import {hasCampaignPhoneOptOut,WHATSAPP_CAMPAIGN_PHONE_OPT_OUT} from "@/lib/server/whatsapp-campaign-opt-out";
import {whatsappDeliveryStateRef} from "@/lib/server/whatsapp-delivery-status";
import { NextResponse } from "next/server";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isAdmin, requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { normalizePhone } from "@/app/lib/server/phone";
import { getTenantForCurrentUser } from "@/lib/server/tenant";
import {
  AGENCY_TENANT_ID,
  getWhatsAppChannelForTenant,
  type WhatsAppTemplateHeaderMedia,
} from "@/app/lib/server/whatsapp-channel";
import { getWhatsAppMessagingProvider } from "@/lib/server/messaging/registry";
import {
  evaluateWhatsAppBulkCompliance,
  WHATSAPP_BULK_MIN_INTERVAL_HOURS,
} from "@/lib/server/whatsapp-compliance";

type Body = {
  leadIds?: string[];
  clientRequestId?: unknown;
  text?: string;
  tenantId?: string;
  campaignName?: string;
  dryRun?: boolean;
  mode?: "text" | "template";
  templateName?: string;
  languageCode?: string;
  bodyParams?: string[];
  headerMedia?: {
    type?: string;
    link?: string;
    id?: string;
    filename?: string;
  } | null;
};

type LeadDoc = Record<string, unknown> & {
  nome?: string;
  telefone?: string;
  email?: string;
  origem?: string;
  categoria?: string;
  endereco?: string;
  ownerId?: string;
  owner?: string;
  tenantId?: string;
};

type LeadResult = {
  leadId: string;
  status: "sent" | "skipped" | "failed";
  reason?: string;
  chatId?: string;
  phone?: string;
};

const MAX_LEADS_PER_BATCH = 50;

function renderTemplate(template: string, lead: LeadDoc) {
  const values: Record<string, string> = {
    nome: lead.nome || "",
    empresa: lead.nome || "",
    categoria: lead.categoria || "",
    origem: lead.origem || "",
    cidade: extractCity(lead.endereco || ""),
  };

  return template.replace(/\{(nome|empresa|categoria|origem|cidade)\}/gi, (_, key: string) => {
    return values[key.toLowerCase()] || "";
  }).trim();
}

function normalizeMode(value: unknown) {
  return value === "template" ? "template" : "text";
}

function normalizeTemplateName(value: unknown) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, "_")
    .toLowerCase()
    .slice(0, 512);
}

function normalizeLanguageCode(value: unknown) {
  return String(value || "pt_BR").trim().slice(0, 24) || "pt_BR";
}

function normalizeBodyParamTemplates(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 20);
}

function normalizeHeaderMedia(value: Body["headerMedia"]): WhatsAppTemplateHeaderMedia | null {
  if (!value || typeof value !== "object") return null;
  const type = String(value.type || "").trim().toLowerCase();
  if (type !== "image" && type !== "video" && type !== "document") return null;
  const link = String(value.link || "").trim();
  const id = String(value.id || "").trim();
  if (!link && !id) return null;
  return {
    type,
    ...(link ? { link } : {}),
    ...(id ? { id } : {}),
    ...(value.filename ? { filename: String(value.filename).trim().slice(0, 180) } : {}),
  };
}

function buildTemplateDisplayText(input: {
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  headerMedia: WhatsAppTemplateHeaderMedia | null;
}) {
  const parts = [
    `Template Meta: ${input.templateName}`,
    `Idioma: ${input.languageCode}`,
    input.bodyParams.length ? `Variaveis: ${input.bodyParams.join(" | ")}` : "",
    input.headerMedia ? `Midia: ${input.headerMedia.type}` : "",
  ].filter(Boolean);
  return parts.join("\n");
}

function extractCity(address: string) {
  const parts = address.split(",").map((part) => part.trim()).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

async function resolveChat(params: {
  phone: string;
  contactName: string;
  ownerId: string;
  tenantId: string | null;
  userName: string;
  leadId: string;
  campaignName: string;
}) {
  const { phone, contactName, ownerId, tenantId, userName, leadId, campaignName } = params;

  const chatQuery = tenantId
    ? await adminDb
        .collection("chats")
        .where("contactPhone", "==", phone)
        .where("tenantId", "==", tenantId)
        .limit(1)
        .get()
    : await adminDb.collection("chats").where("contactPhone", "==", phone).limit(1).get();

  if (!chatQuery.empty) {
    const found = chatQuery.docs[0];
    const data = found.data() as { ownerId?: string; assignedTo?: string; tenantId?: string };
    return {
      chatId: found.id,
      chatRef: found.ref,
      ownerId: data.ownerId || data.assignedTo || ownerId,
      tenantId: data.tenantId || tenantId,
    };
  }

  const created = await adminDb.collection("chats").add({
    contactName,
    contactPhone: phone,
    contactPhoneNormalized: phone,
    status: "open",
    ownerId,
    ownerName: userName,
    tenantId,
    leadId,
    sourceType: "admin_bulk_whatsapp",
    sourceLabel: "Prospeccao ativa",
    campaignName,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    lastMessageTime: FieldValue.serverTimestamp(),
    lastMessage: "",
  });

  return {
    chatId: created.id,
    chatRef: created as DocumentReference,
    ownerId,
    tenantId,
  };
}


export async function POST(req: Request) {
  let batchRef:FirebaseFirestore.DocumentReference|undefined,nonce:string|undefined;
  try {
    const user=await requireRequestUser(req,{roles:["agency_agent"]}),body=(await req.json())as Body;
    const requestId=legacyWhatsAppRequestId(req,body.clientRequestId),mode=normalizeMode(body.mode),text=(body.text||"").trim();
    const campaignName=(body.campaignName||"Prospeccao ativa").trim().slice(0,180);
    const leadIds=Array.from(new Set((body.leadIds||[]).filter((id):id is string=>typeof id==="string"&&!!id.trim()).map(id=>id.trim())));
    const templateName=normalizeTemplateName(body.templateName),languageCode=normalizeLanguageCode(body.languageCode);
    const bodyParamTemplates=normalizeBodyParamTemplates(body.bodyParams),headerMedia=normalizeHeaderMedia(body.headerMedia),dryRun=Boolean(body.dryRun);
    if(mode==="text"&&!text||mode==="template"&&!templateName||!leadIds.length||leadIds.length>MAX_LEADS_PER_BATCH)
      throw new RouteAuthError(400,"invalid_payload","Informe mensagem/template e ate 50 leads validos.");
    const fingerprint=createChatOutboundFingerprint(["legacy-bulk-v1",leadIds,text,campaignName,mode,templateName,languageCode,
      bodyParamTemplates,headerMedia,dryRun,body.tenantId?.trim()||null]);
    const batchId="legacy_bulk_"+createHash("sha256").update(JSON.stringify([user.uid,requestId])).digest("hex");
    batchRef=adminDb.collection("whatsappBulkBatches").doc(batchId);nonce=randomUUID();
    const reference=batchRef,lease=nonce;
    const claim=await adminDb.runTransaction(async tx=>{
      const snapshot=await tx.get(reference),row=snapshot.data();
      if(row&&(row.requestedBy!==user.uid||row.requestFingerprint!==fingerprint))throw new LegacyWhatsAppOperationError("LEGACY_OPERATION_CONFLICT",409,"Identificacao ja usada por outro lote.");
      if(row&&["finished","finished_with_errors"].includes(row.status))return {completed:true,row};
      if(row?.status==="processing"&&(readTimestampMs(row.leaseUntil)||0)>Date.now())throw new LegacyWhatsAppOperationError("LEGACY_OPERATION_IN_PROGRESS",409,"Este lote ainda esta em processamento.");
      tx.set(reference,{leadIds,text,campaignName,mode,templateName:templateName||null,languageCode,bodyParamTemplates,headerMedia,
        dryRun,clientRequestId:requestId,requestFingerprint:fingerprint,requestedBy:user.uid,requestedByName:user.name,
        status:"processing",nonce:lease,leaseUntil:new Date(Date.now()+60_000),
        compliance:{optOutRequired:true,frequencyCapHours:WHATSAPP_BULK_MIN_INTERVAL_HOURS},
        ...(snapshot.exists?{}:{createdAt:FieldValue.serverTimestamp()}),updatedAt:FieldValue.serverTimestamp()},{merge:true});
      return {completed:false,row:null};
    });
    const checkLeadAccess=async(leadId:string)=>{
      const currentActor=await requireRequestUser(req,{roles:["agency_agent"]});
      if(currentActor.uid!==user.uid)throw new RouteAuthError(403,"forbidden","Identidade do lote alterada.");
      const snapshot=await adminDb.collection("leads").doc(leadId).get(),lead=snapshot.data();
      if(!lead)throw new RouteAuthError(404,"lead_not_found","Lead nao encontrado.");
      const assigned=resolveCommercialAssigneeId(lead);
      if(!isAdmin(currentActor)&&((Object.hasOwn(lead,"assignedTo")&&!assigned)||assigned&&assigned!==user.uid))
        throw new RouteAuthError(403,"forbidden_lead","Lead pertence a outro responsavel.");
      return snapshot;
    };
    if(claim.completed&&claim.row){
      // Cached phones/results remain protected by current access to every lead.
      for(const id of leadIds)await checkLeadAccess(id);
      return NextResponse.json({success:true,pending:false,batchId,sent:claim.row.sent,skipped:claim.row.skipped,failed:claim.row.failed,results:claim.row.results});
    }
    const batchSnapshot=await reference.get(),admittedAt=batchSnapshot.createTime!;
    const renew=()=>adminDb.runTransaction(async tx=>{
      const current=await tx.get(reference);
      if(current.data()?.nonce!==lease||current.data()?.status!=="processing")throw new LegacyWhatsAppOperationError("LEGACY_BATCH_SUPERSEDED",409,"Outro processamento assumiu este lote.");
      tx.update(reference,{leaseUntil:new Date(Date.now()+60_000),updatedAt:FieldValue.serverTimestamp()});
    });
    const results:LeadResult[]=[];
    for(const leadId of leadIds){
      await renew();let operation:LegacyWhatsAppOperation|undefined;
      try{
        const childRequestId="bulk_"+createHash("sha256").update(JSON.stringify([batchId,leadId])).digest("hex");
        if(!dryRun)operation=await claimLegacyWhatsAppOperation({kind:"bulk_recipient",actorId:user.uid,requestId:childRequestId,
          fingerprint:createChatOutboundFingerprint([fingerprint,leadId])});
        const leadSnapshot=await checkLeadAccess(leadId),lead=leadSnapshot.data()as LeadDoc;
        if(operation?.mode==="completed"){
          await assertLegacyReceiptAccess(req,user.uid,operation.data.descriptor);results.push(operation.data.result as LeadResult);continue;
        }
        if(operation?.mode==="send"||dryRun){
          const phone=normalizePhone(lead.telefone);
          if(!phone)throw new RouteAuthError(400,"invalid_phone","Lead sem telefone valido.");
          const compliance=evaluateWhatsAppBulkCompliance(lead,{requireCampaignPermission:true});
          if(!compliance.allowed){
            if(operation)await noteLegacyWhatsAppFailure(operation);
            results.push({leadId,phone,status:"skipped",reason:compliance.reason});continue;
          }
          const tenantId=lead.tenantId||(body.tenantId||"").trim()||(await getTenantForCurrentUser(lead.ownerId||user.uid))||null;
          if(await hasCampaignPhoneOptOut(tenantId||AGENCY_TENANT_ID,phone)){
            if(operation)await noteLegacyWhatsAppFailure(operation);
            results.push({leadId,phone,status:"skipped",reason:WHATSAPP_CAMPAIGN_PHONE_OPT_OUT});continue;
          }
          const chat=await resolveChat({phone,contactName:lead.nome||phone,ownerId:resolveCommercialAssigneeId(lead)||user.uid,
            tenantId,userName:user.name,leadId,campaignName});
          const chatSnapshot=await chat.chatRef.get(),current=chatSnapshot.data()||{},channelTenantId=chat.tenantId||tenantId||AGENCY_TENANT_ID;
          const channel=await getWhatsAppChannelForTenant(channelTenantId,{allowAgencyFallback:channelTenantId===AGENCY_TENANT_ID||current.channelId==="agency_env_default",
            channelId:current.channelId||null,phoneNumberId:current.channelPhoneNumberId||null});
          if(!channel||!chatSnapshot.createTime)throw new RouteAuthError(400,"channel_unavailable","Canal WhatsApp indisponivel para esta conversa.");
          if(dryRun){results.push({leadId,phone,chatId:chat.chatId,status:"skipped",reason:"Simulacao concluida."});continue;}
          const selectedOperation=operation!;
          const descriptor=await beginLegacyWhatsAppAttempt(selectedOperation,async tx=>{
            const latest=await tx.get(adminDb.collection("leads").doc(leadId)),fresh=latest.data()as LeadDoc|undefined;
            if(!fresh||!latest.createTime?.isEqual(leadSnapshot.createTime!))throw new LegacyWhatsAppOperationError("LEGACY_SOURCE_CHANGED",409,"O lead mudou de identidade.");
            const check=evaluateWhatsAppBulkCompliance(fresh,{requireCampaignPermission:true});
            if(!check.allowed)throw new LegacyWhatsAppOperationError("LEGACY_COMPLIANCE_BLOCKED",409,check.reason);
            if(await hasCampaignPhoneOptOut(channelTenantId,phone,tx))
              throw new LegacyWhatsAppOperationError("LEGACY_COMPLIANCE_BLOCKED",409,WHATSAPP_CAMPAIGN_PHONE_OPT_OUT);
            const params=bodyParamTemplates.map(param=>renderTemplate(param,fresh)).filter(Boolean);
            const messageText=mode==="template"?buildTemplateDisplayText({templateName,languageCode,bodyParams:params,headerMedia}):renderTemplate(text,fresh);
            if(!messageText)throw new RouteAuthError(400,"empty_message","Mensagem vazia apos preencher variaveis.");
            const context=await prepareLegacyWhatsAppContext(tx,{request:req,actorId:user.uid,chatId:chat.chatId,
              chatGeneration:chatSnapshot.createTime!,channel,channelTenantId,phone,text:messageText,leadId,requireLeadPhone:true});
            if(context.tenantId)await assertAutomaticContactConsent({kind:"campaign_delivery",tenantId:context.tenantId,chatId:chat.chatId,createdAt:admittedAt},tx,admittedAt);
            else if(hasWhatsAppOptOut(current)||hasWhatsAppOptOut(fresh)||Math.max(readTimestampMs(current.optOutAt)||0,readTimestampMs(fresh.optOutAt)||0)>admittedAt.toMillis())
              throw new LegacyWhatsAppOperationError("LEGACY_COMPLIANCE_BLOCKED",409,"Contato bloqueado por consentimento.");
            const recipient=await prepareLegacyRecipientReservation(tx,{operationId:selectedOperation.id,tenantId:channelTenantId,phone,bulk:true});
            recipient.write();
            return {...context,mode,templateName,languageCode,templateParams:params,headerMedia,batchId,campaignName,intendedText:mode==="text"?messageText:text,
              leadName:fresh.nome||"Lead",leadSource:fresh.origem||"",pendingGuardId:recipient.pendingGuardId,frequencyGuardId:recipient.frequencyGuardId};
          });
          const provider=getWhatsAppMessagingProvider(channel);
          const accepted=mode==="template"?await provider.sendTemplate({to:phone,templateName,languageCode,bodyParams:descriptor.templateParams,headerMedia})
            :await provider.sendText({to:phone,text:descriptor.text});
          await acceptLegacyWhatsAppResult(selectedOperation,accepted);
        }
        const selectedOperation=operation!;
        const result=await finalizeLegacyWhatsAppOperation(selectedOperation,async(tx,receipt)=>{
          const d=receipt.descriptor,chat=await readLegacyAcknowledgementContext(tx,d);
          const recipient=await prepareLegacyRecipientCompletion(tx,{operationId:selectedOperation.id,descriptor:d,acceptedAt:receipt.providerAcceptedAt});
          const leadRef=adminDb.collection("leads").doc(leadId),deliveryRef=adminDb.collection("outbound_campaign_deliveries").doc("legacy_delivery_"+selectedOperation.id);
          const eventRef=leadRef.collection("events").doc("legacy_event_"+selectedOperation.id);
          const [existingDelivery,existingEvent]=await Promise.all([tx.get(deliveryRef),tx.get(eventRef)]);
          if(existingDelivery.exists||existingEvent.exists)throw new LegacyWhatsAppOperationError("LEGACY_LOCAL_STATE_CONFLICT",409,"Registros locais exigem reconciliacao.");
          const context={campaignId:d.batchId,campaignName:d.campaignName,runId:d.batchId,deliveryId:deliveryRef.id,
            sourceType:"admin_bulk_whatsapp",channel:"whatsapp",channelId:d.channelId,channelPhoneNumberId:d.channelPhoneNumberId,
            leadId,chatId:d.chatId,phone:d.phone,intendedText:d.intendedText,persistedText:d.text,outboundType:d.mode,
            templateName:d.mode==="template"?d.templateName:null,templateLanguage:d.mode==="template"?d.languageCode:null,
            templateParams:d.mode==="template"?d.templateParams:[],templateHeaderMedia:d.mode==="template"?d.headerMedia:null,
            metaMessageId:receipt.externalMessageId,status:"sent",compliance:{optOutChecked:true,frequencyCapHours:WHATSAPP_BULK_MIN_INTERVAL_HOURS},
            sentAt:receipt.providerAcceptedAt,sentBy:d.actorId,sentByName:d.actorName};
          const acknowledgement=await acknowledgeLegacyMessage(tx,{receipt,messageId:"legacy_msg_"+selectedOperation.id,
            clientRequestId:childRequestId,chat,message:{type:d.mode==="template"?"template":"text",bulkBatchId:d.batchId,leadId,
              ...(d.mode==="template"?{templateName:d.templateName,templateLanguage:d.languageCode,templateParams:d.templateParams,
                ...(d.headerMedia?{templateHeaderMedia:d.headerMedia}:{})}:{})},
            chatPatch:{leadId,sourceType:"admin_bulk_whatsapp",sourceLabel:"Prospeccao ativa",campaignName:d.campaignName,
              lastOutboundCampaignContext:context,lastOutboundCampaignId:d.batchId,lastOutboundCampaignName:d.campaignName,
              lastOutboundCampaignAt:receipt.providerAcceptedAt,aiCampaignFollowupMode:true}});
          tx.create(deliveryRef,{tenantId:d.tenantId,...context,status:String(acknowledgement.deliveryStatus||acknowledgement.status||"sent"),
            deliveryStatus:String(acknowledgement.deliveryStatus||acknowledgement.status||"sent"),
            ...(acknowledgement.deliveryAt?{deliveryAt:acknowledgement.deliveryAt}:{}),
            bulkBatchId:d.batchId,leadName:d.leadName,leadSource:d.leadSource,createdAt:receipt.providerAcceptedAt,updatedAt:FieldValue.serverTimestamp()});
          if(d.tenantId)tx.set(whatsappDeliveryStateRef(d.tenantId,d.channelPhoneNumberId,receipt.externalMessageId),{localCampaignDeliveryId:deliveryRef.id},{merge:true});
          tx.set(leadRef,{status:"contatado",sourceType:"admin_bulk_whatsapp",sourceLabel:"Prospeccao ativa",campaignName:d.campaignName,utmCampaign:d.campaignName,
            lastOutboundCampaign:{name:d.campaignName,sourceType:"admin_bulk_whatsapp",bulkBatchId:d.batchId,sentAt:receipt.providerAcceptedAt},
            lastOutboundCampaignContext:context,lastOutboundCampaignId:d.batchId,lastOutboundCampaignName:d.campaignName,lastOutboundCampaignAt:receipt.providerAcceptedAt,
            lastContactAt:receipt.providerAcceptedAt,lastBulkContactAt:receipt.providerAcceptedAt,updatedAt:FieldValue.serverTimestamp()},{merge:true});
          tx.create(eventRef,{type:"whatsapp_bulk_send",title:"Mensagem em massa enviada",message:String(d.text).slice(0,600),chatId:d.chatId,
            bulkBatchId:d.batchId,userId:d.actorId,userName:d.actorName,tenantId:d.tenantId,createdAt:receipt.providerAcceptedAt});
          recipient.write();return {leadId,phone:d.phone,chatId:d.chatId,status:"sent"};
        });
        results.push(result as LeadResult);
      }catch(error){
        if(operation)await noteLegacyWhatsAppFailure(operation).catch(()=>console.error("Recibo legado bulk pendente; nao repetir transporte."));
        const skipped=error instanceof RouteAuthError&&["lead_not_found","forbidden_lead","invalid_phone"].includes(error.code)||
          error instanceof LegacyWhatsAppOperationError&&["LEGACY_FREQUENCY_CAP","LEGACY_RECIPIENT_HELD","LEGACY_COMPLIANCE_BLOCKED"].includes(error.code);
        const reason=error instanceof RouteAuthError||error instanceof LegacyWhatsAppOperationError?error.message:"Envio sem conclusao confirmada; confira o recibo antes de repetir.";
        results.push({leadId,status:skipped?"skipped":"failed",reason});
      }
    }
    const sent=results.filter(row=>row.status==="sent").length,skipped=results.filter(row=>row.status==="skipped").length,failed=results.filter(row=>row.status==="failed").length;
    await adminDb.runTransaction(async tx=>{
      const current=await tx.get(reference);
      if(current.data()?.nonce!==lease||current.data()?.status!=="processing")throw new LegacyWhatsAppOperationError("LEGACY_BATCH_SUPERSEDED",409,"Outro processamento assumiu o lote.");
      tx.update(reference,{status:failed?"incomplete":"finished",sent,skipped,failed,results,leaseUntil:null,updatedAt:FieldValue.serverTimestamp()});
    });
    return NextResponse.json({success:!failed,pending:!!failed,batchId,sent,skipped,failed,results,
      ...(failed?{error:"Lote sem conclusao integral. Confira os recibos antes de repetir.",code:"LEGACY_BULK_INCOMPLETE"}:{})},{status:failed?503:200});
  }catch(error){
    if(batchRef&&nonce)await adminDb.runTransaction(async tx=>{
      const row=await tx.get(batchRef!);if(row.data()?.nonce===nonce&&row.data()?.status==="processing")
        tx.update(batchRef!,{status:"incomplete",leaseUntil:null,lastErrorCode:"LOCAL_BATCH_COMPLETION_PENDING",updatedAt:FieldValue.serverTimestamp()});
    }).catch(()=>console.error("Lote legado incompleto; conferir recibos antes de repetir."));
    if(error instanceof RouteAuthError||error instanceof LegacyWhatsAppOperationError)return NextResponse.json({error:error.message,code:error.code},{status:error.status});
    console.error("Lote legado sem conclusao confirmada; transporte nao e repetido automaticamente.");
    return NextResponse.json({error:"Lote sem conclusao confirmada. Confira os recibos antes de repetir.",code:"LEGACY_BULK_INCOMPLETE"},{status:500});
  }
}
