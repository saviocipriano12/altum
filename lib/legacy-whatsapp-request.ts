/** Component-local identity of an unfinished user action. No credential or
 * request body is persisted to storage. Success permits a genuinely new action
 * with identical content; failure retains the original identity for recovery. */
export function createLegacyWhatsAppRequests(createId:()=>string=()=>crypto.randomUUID()){
 const pending=new Map<string,string>();
 const key=(payload:unknown)=>{
  const value=JSON.stringify(payload,(_name,item:unknown)=>item&&typeof item==="object"&&!Array.isArray(item)
   ?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
  if(typeof value!=="string")throw new Error("Operacao de envio invalida.");
  return value;
 };
 return {
  begin(payload:unknown,existingId?:string){
   const fingerprint=key(payload);let id=pending.get(fingerprint);
   if(id&&existingId&&id!==existingId)throw new Error("Confira a operacao anterior antes de repetir.");
   if(!id){id=existingId||createId();if(!/^[A-Za-z0-9._:-]{8,180}$/.test(id))throw new Error("Identificacao de envio indisponivel.");pending.set(fingerprint,id);}
   return {id,fingerprint};
  },
  complete(operation:{id:string;fingerprint:string}){
   if(pending.get(operation.fingerprint)===operation.id)pending.delete(operation.fingerprint);
  },
 };
}

export function legacyWhatsAppHeaders(operation:{id:string}){
 return {"Content-Type":"application/json","Idempotency-Key":operation.id};
}
