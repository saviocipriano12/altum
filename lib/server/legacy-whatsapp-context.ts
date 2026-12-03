import "server-only";
import {createHash} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {isAdmin,requireRequestUser,RouteAuthError} from "@/app/lib/server/route-auth";
import {normalizePhone} from "@/app/lib/server/phone";
import {AGENCY_WHATSAPP_ENV_CHANNEL_ID,getAgencyWhatsAppChannelFromEnv,normalizeChannelDoc,type WhatsAppChannelConfig} from "@/app/lib/server/whatsapp-channel";
import {resolveCommercialAssigneeId} from "@/lib/commercial-record-access";
import {persistChatMessageAcknowledgement} from "@/lib/server/chat-message-acknowledgement";
import {readTimestampMs} from "@/lib/server/whatsapp-compliance";
import {LegacyWhatsAppOperationError} from "./legacy-whatsapp-operation";

type Row=FirebaseFirestore.DocumentData;
export function legacyChannelFingerprint(channel:WhatsAppChannelConfig){
  // Credential material is compared only through this opaque digest and is
  // never copied into a receipt, log or public result.
  return createHash("sha256").update(JSON.stringify([channel.id,channel.tenantId,channel.provider,channel.phoneNumberId,
    channel.accessToken,channel.gatewayEndpoint||null,channel.sessionId||null,channel.channelScope||null,channel.ownerUserId||null])).digest("hex");
}
const sourceChanged=()=>new LegacyWhatsAppOperationError("LEGACY_SOURCE_CHANGED",409,"A origem do envio mudou. Confira a conversa antes de continuar.");

/** All reads happen before the caller records a provider-attempt fence. The
 * existing agency-only route contract is preserved; canonical assignment and
 * the selected connection cannot change underneath the accepted operation. */
export async function prepareLegacyWhatsAppContext(tx:FirebaseFirestore.Transaction,input:{
 request:Request;actorId:string;chatId:string;chatGeneration:FirebaseFirestore.Timestamp;channel:WhatsAppChannelConfig;
 channelTenantId:string;phone:string;text:string;leadId?:string|null;requireLeadPhone?:boolean;
}){
 await tx.get(adminDb.collection("users").doc(input.actorId));
 const actor=await requireRequestUser(input.request,{roles:["agency_agent"]});
 if(actor.uid!==input.actorId)throw new RouteAuthError(403,"forbidden","Autoridade do envio alterada.");
 const chat=await tx.get(adminDb.collection("chats").doc(input.chatId)),row=chat.data();
 if(!row||!chat.createTime?.isEqual(input.chatGeneration)||normalizePhone(row.contactPhone)!==input.phone)throw sourceChanged();
 const sourceTenantId=typeof row.tenantId==="string"&&row.tenantId.trim()?row.tenantId.trim():null;
 if(sourceTenantId&&sourceTenantId!==input.channelTenantId)throw sourceChanged();
 const assigned=resolveCommercialAssigneeId(row);
 if(!isAdmin(actor)&&assigned&&assigned!==actor.uid)throw new RouteAuthError(403,"forbidden_chat","Esta conversa pertence a outro responsavel.");
 let channel:WhatsAppChannelConfig|null=null,generation:FirebaseFirestore.Timestamp|null=null;
 if(input.channel.source==="agency_env"){
  if(input.channel.id!==AGENCY_WHATSAPP_ENV_CHANNEL_ID)throw sourceChanged();
  channel=getAgencyWhatsAppChannelFromEnv();
 }else{
  const snapshot=await tx.get(adminDb.collection("tenant_channels").doc(input.channel.id));
  if(snapshot.data()?.tenantId!==input.channelTenantId)throw sourceChanged();
  channel=snapshot.exists?normalizeChannelDoc(snapshot.id,snapshot.data()!):null;generation=snapshot.createTime||null;
 }
 if(!channel||legacyChannelFingerprint(channel)!==legacyChannelFingerprint(input.channel)||
   row.channelId&&row.channelId!==channel.id||row.channelPhoneNumberId&&row.channelPhoneNumberId!==channel.phoneNumberId)throw sourceChanged();
 if(!isAdmin(actor)&&channel.channelScope==="personal"&&channel.ownerUserId!==actor.uid)throw new RouteAuthError(403,"forbidden_channel","Canal pessoal de outro responsavel.");
 const leadId=input.leadId||null;
 let leadGeneration:FirebaseFirestore.Timestamp|null=null,sourceLeadTenantId:string|null=null;
 if(leadId){
  const lead=await tx.get(adminDb.collection("leads").doc(leadId)),data=lead.data();
  if(!data||sourceTenantId&&data.tenantId!==sourceTenantId)throw sourceChanged();
  if(input.requireLeadPhone&&normalizePhone(data.telefone)!==input.phone)throw sourceChanged();
  leadGeneration=lead.createTime||null;sourceLeadTenantId=typeof data.tenantId==="string"?data.tenantId.trim()||null:null;
  const owner=resolveCommercialAssigneeId(data);
  if(!isAdmin(actor)&&owner&&owner!==actor.uid)throw new RouteAuthError(403,"forbidden_lead","Oportunidade de outro responsavel.");
 }
 return {tenantId:sourceTenantId,channelTenantId:input.channelTenantId,chatId:input.chatId,chatGeneration:chat.createTime!,
  channelId:channel.id,channelPhoneNumberId:channel.phoneNumberId,channelSource:channel.source,channelGeneration:generation,
  channelProvider:channel.provider,channelFingerprint:legacyChannelFingerprint(channel),phone:input.phone,text:input.text,
  actorId:actor.uid,actorName:actor.name,assigneeId:assigned,originalOwnerId:row.ownerId||null,
  ownerId:row.ownerId||row.assignedTo||actor.uid,chatStatus:row.status||null,leadId,leadGeneration,sourceLeadTenantId,chatLeadId:row.leadId||null};
}

/** Provider acceptance is a historical fact. Local projection may recover
 * after a credential rotation, but never onto a rebound conversation/store. */
export async function readLegacyAcknowledgementContext(tx:FirebaseFirestore.Transaction,descriptor:Row){
 const chat=await tx.get(adminDb.collection("chats").doc(String(descriptor.chatId))),row=chat.data();
 if(!row||!chat.createTime?.isEqual(descriptor.chatGeneration)||(row.tenantId||null)!==descriptor.tenantId||
   normalizePhone(row.contactPhone)!==descriptor.phone||resolveCommercialAssigneeId(row)!==descriptor.assigneeId||
   (row.ownerId||null)!==descriptor.originalOwnerId||(row.leadId||null)!==descriptor.chatLeadId||row.channelId&&row.channelId!==descriptor.channelId||
   row.channelPhoneNumberId&&row.channelPhoneNumberId!==descriptor.channelPhoneNumberId)throw sourceChanged();
 if(descriptor.channelSource==="tenant_channel"){
  const channel=await tx.get(adminDb.collection("tenant_channels").doc(String(descriptor.channelId)));
  if(!channel.exists||!channel.createTime?.isEqual(descriptor.channelGeneration)||channel.data()?.tenantId!==descriptor.channelTenantId||
    channel.data()?.phoneNumberId!==descriptor.channelPhoneNumberId)throw sourceChanged();
 }
 if(descriptor.leadId){
  const lead=await tx.get(adminDb.collection("leads").doc(String(descriptor.leadId)));
  if(!lead.exists||!lead.createTime?.isEqual(descriptor.leadGeneration)||(lead.data()?.tenantId||null)!==descriptor.sourceLeadTenantId)throw sourceChanged();
 }
 return chat;
}

/** Compose the existing temporal receipt fold with a larger local commit.
 * Tenantless administrative chats retain their classification and access
 * contract; sending does not infer a tenant or migrate their history. */
export async function acknowledgeLegacyMessage(tx:FirebaseFirestore.Transaction,input:{
 receipt:Row;messageId:string;clientRequestId:string;chat:FirebaseFirestore.DocumentSnapshot;
 message?:Row;chatPatch?:Row;
}):Promise<FirebaseFirestore.DocumentData>{
 const d=input.receipt.descriptor as Row,ref=adminDb.collection("messages").doc(input.messageId);
 const data={chatId:d.chatId,tenantId:d.tenantId,text:d.text,sender:"agent",senderId:d.actorId,senderName:d.actorName,
  type:"text",status:"sent",deliveryStatus:"sent",metaMessageId:input.receipt.externalMessageId,
  channelId:d.channelId,channelPhoneNumberId:d.channelPhoneNumberId,clientRequestId:input.clientRequestId,
  createdAt:input.receipt.providerAcceptedAt,updatedAt:FieldValue.serverTimestamp(),...input.message};
 const existing=await tx.get(ref);if(existing.exists)throw sourceChanged();
 const row=input.chat.data()||{};
 const currentTime=readTimestampMs(row.lastMessageTime)||0,acceptedAt=readTimestampMs(input.receipt.providerAcceptedAt)||0;
 const patch={ownerId:d.ownerId,ownerName:d.actorName,channelId:d.channelId,channelPhoneNumberId:d.channelPhoneNumberId,
  ...(currentTime<=acceptedAt?{lastMessage:d.text,lastMessageTime:input.receipt.providerAcceptedAt}:{}),
  ...(row.status===d.chatStatus?{status:"open"}:{}),updatedAt:FieldValue.serverTimestamp(),...input.chatPatch};
 if(d.tenantId){
  let projection:Readonly<Record<string,unknown>>={};
  const placement=await persistChatMessageAcknowledgement(ref,data,{merge:false,chatPatch:patch,
    onProjection:value=>{projection=value;}},tx);
  return {...projection,placement};
 }
 // Legacy administrative history has no tenant-bound delivery ledger. Keep
 // that separate, rather than creating an empty or inferred tenant binding.
 tx.create(ref,data);tx.update(input.chat.ref,patch);
 return {...data,placement:"live" as const};
}

/** Cached completion is still a protected read. Current role/assignment must
 * authorize its conversation; the request key cannot preserve revoked access. */
export async function assertLegacyReceiptAccess(request:Request,actorId:string,descriptor:Row){
 return adminDb.runTransaction(async tx=>{
  await tx.get(adminDb.collection("users").doc(actorId));
  const actor=await requireRequestUser(request,{roles:["agency_agent"]});
  const chat=await tx.get(adminDb.collection("chats").doc(String(descriptor.chatId))),row=chat.data();
  if(actor.uid!==actorId||!row||!chat.createTime?.isEqual(descriptor.chatGeneration)||(row.tenantId||null)!==descriptor.tenantId)throw sourceChanged();
  const owner=resolveCommercialAssigneeId(row);
  if(!isAdmin(actor)&&owner&&owner!==actor.uid)throw new RouteAuthError(403,"forbidden_chat","Acesso atual a conversa indisponivel.");
  if(!isAdmin(actor)&&row.channelId&&row.channelId!==AGENCY_WHATSAPP_ENV_CHANNEL_ID){
   const channel=await tx.get(adminDb.collection("tenant_channels").doc(String(row.channelId)));
   if(channel.data()?.tenantId!==descriptor.channelTenantId||channel.data()?.channelScope==="personal"&&channel.data()?.ownerUserId!==actor.uid)
    throw new RouteAuthError(403,"forbidden_channel","Acesso atual ao canal indisponivel.");
  }
 });
}
