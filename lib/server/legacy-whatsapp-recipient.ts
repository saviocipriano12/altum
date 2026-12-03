import "server-only";
import {createHash} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {WHATSAPP_BULK_MIN_INTERVAL_MS,readTimestampMs} from "@/lib/server/whatsapp-compliance";
import {LegacyWhatsAppOperationError} from "./legacy-whatsapp-operation";

type Row=FirebaseFirestore.DocumentData;
function refs(tenantId:string,phone:string){
 const hash=createHash("sha256").update(JSON.stringify([tenantId,phone])).digest("hex");
 const collection=adminDb.collection("legacy_whatsapp_recipients");
 return {pending:collection.doc("pending_"+hash),frequency:collection.doc("bulk_"+hash)};
}
const held=()=>new LegacyWhatsAppOperationError("LEGACY_RECIPIENT_HELD",409,
 "Existe um envio pendente de confirmacao para este destinatario. Confira-o antes de enviar novamente.");

/** A new request key (including after reload) is not proof that an earlier
 * uncertain delivery failed. All legacy producers share this recipient fence.
 * Bulk's separate completed frequency record also enforces its existing72h.
 * This prepares reads first; the caller writes after its other validation. */
export async function prepareLegacyRecipientReservation(tx:FirebaseFirestore.Transaction,input:{
 operationId:string;tenantId:string;phone:string;bulk:boolean;
}){
 const ref=refs(input.tenantId,input.phone);
 const pending=await tx.get(ref.pending),frequency=input.bulk?await tx.get(ref.frequency):null;
 if(pending.exists){
  const row=pending.data()!;
  if(row.tenantId!==input.tenantId||row.phone!==input.phone||typeof row.operationId!=="string")throw held();
  if(row.operationId!==input.operationId){
   const previous=await tx.get(adminDb.collection("legacy_whatsapp_operations").doc(row.operationId));
   // Never infer failed delivery from a timeout, an expired lease or a missing
   // receipt. Only a completed known attempt may relinquish a stale fence.
   if(previous.data()?.status!=="completed"||!previous.data()?.externalMessageId)throw held();
  }
 }
 if(frequency?.exists){
  const row=frequency.data()!;
  if(row.tenantId!==input.tenantId||row.phone!==input.phone)throw held();
  if(row.operationId!==input.operationId){
   if(row.status!=="completed")throw held();
   const availableAt=readTimestampMs(row.availableAt);
   if(availableAt===null)throw held();
   if(availableAt>Date.now())throw new LegacyWhatsAppOperationError("LEGACY_FREQUENCY_CAP",409,
     "Este destinatario recebeu campanha recente. Aguarde o intervalo de contato.");
  }
 }
 return {pendingGuardId:ref.pending.id,frequencyGuardId:input.bulk?ref.frequency.id:null,
  write:()=>{
   const data={tenantId:input.tenantId,phone:input.phone,operationId:input.operationId,status:"held",updatedAt:FieldValue.serverTimestamp()};
   tx.set(ref.pending,data);
   if(input.bulk)tx.set(ref.frequency,{...data,status:"reserved"});
  }};
}

/** Read before local acknowledgement writes. Its returned writer releases
 * only this operation's exact fence in the same completion transaction. */
export async function prepareLegacyRecipientCompletion(tx:FirebaseFirestore.Transaction,input:{
 operationId:string;descriptor:Row;acceptedAt:unknown;
}){
 const d=input.descriptor,ref=refs(String(d.channelTenantId),String(d.phone));
 if(d.pendingGuardId!==ref.pending.id||d.frequencyGuardId!=null&&d.frequencyGuardId!==ref.frequency.id)throw held();
 const pending=await tx.get(ref.pending),frequency=d.frequencyGuardId?await tx.get(ref.frequency):null;
 if(!pending.exists||pending.data()?.operationId!==input.operationId||pending.data()?.tenantId!==d.channelTenantId||
   pending.data()?.phone!==d.phone)throw held();
 if(frequency&&(!frequency.exists||frequency.data()?.operationId!==input.operationId||frequency.data()?.tenantId!==d.channelTenantId||
   frequency.data()?.phone!==d.phone))throw held();
 const acceptedAt=readTimestampMs(input.acceptedAt);if(acceptedAt===null)throw held();
 return {write:()=>{
  tx.delete(ref.pending);
  if(frequency)tx.set(ref.frequency,{tenantId:d.channelTenantId,phone:d.phone,operationId:input.operationId,status:"completed",
    acceptedAt:input.acceptedAt,availableAt:new Date(acceptedAt+WHATSAPP_BULK_MIN_INTERVAL_MS),updatedAt:FieldValue.serverTimestamp()});
 }};
}
