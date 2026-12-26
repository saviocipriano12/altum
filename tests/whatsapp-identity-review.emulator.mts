import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_SHADOW_ENABLED: "1",
  SECRET_ENCRYPTION_KEY: randomBytes(32).toString("hex") });

const {AsyncLocalStorage} = await import("node:async_hooks");Object.assign(globalThis,{AsyncLocalStorage});const {workUnitAsyncStorage}=await import("next/dist/server/app-render/work-unit-async-storage.external.js");const {workAsyncStorage}=await import("next/dist/server/app-render/work-async-storage.external.js");
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { getWhatsAppChannelById } = await import("../app/lib/server/whatsapp-channel.ts");
const { POST } = await import("../app/api/webhooks/whatsapp/route.ts");
const { completeEvolutionWebhookBinding, prepareEvolutionWebhookBinding } =
  await import("../lib/server/messaging/evolution-webhook-binding.ts");
const tenantId = `qa_readmission_${Date.now()}`;
const channelId = `${tenantId}_qr`, gateway = "https://first-contact.invalid";
const phone = "5511000020101", legacy = "5511000020103";
const original = globalThis.fetch;
const tokens: Record<string,string> = {};
const review = await import("../app/api/tenant/[tenantId]/inbox-review/route.ts");
const channelData = { tenantId, type: "whatsapp", provider: "evolution", status: "active", accessToken: "fictitious",
  metadata: { gatewayEndpoint: gateway, sessionId: channelId } };

test.before(async () => {
  await adminDb.collection("tenants").doc(tenantId).set({ status: "active", billingStatus: "active" });
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { shadowEnabled: true }, ai: { enabled: false } });
  await adminDb.collection("tenant_channels").doc(channelId).set(channelData);
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({tenantId,mode:"custom",modules:{crm:true,inbox:true}});
  for (const role of ["client_owner", "client_agent"]) {
    const uid = `${tenantId}_${role}`, email = `${uid}@first-contact.invalid`, password = "local-fictitious-only";
    await adminAuth.createUser({ uid, email, password });
    await adminDb.collection("users").doc(uid).set({ role, status: "active", email });
    await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid, role, status: "active",
      capabilities: role === "client_agent" ? ["view_inbox", "respond_inbox"] : ["view_inbox","edit_leads","respond_inbox","view_team_records"], capabilitiesConfigured: true });
    const auth = await original("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fictitious", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(auth.status, 200);
    tokens[role] = (await auth.json()).idToken;
  }
});

test.after(async () => { await new Promise(r=>setTimeout(r,18000));globalThis.fetch = original;await adminDb.terminate(); });

function row(id: string, from: string, secondsAgo = 10, key: Record<string, unknown> = {}) {
  return { key: { id, fromMe: false, remoteJid: `${from}@s.whatsapp.net`, ...key },
    pushName: "Contato fictício", messageTimestamp: Math.floor(Date.now() / 1_000) - secondsAgo, message: { conversation: id } };
}

test("Entrada pelo QR antes e depois de excluir um lead fictício", async()=>{
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
  globalThis.fetch=async()=>{throw new Error("External fetch disabled")};
  const { deleteTenantLead } = await import("../lib/server/tenant-data-deletion.ts");
  const channel=await getWhatsAppChannelById(channelId);assert.ok(channel);
  const callbackUrl="http://127.0.0.1:3199/api/webhooks/whatsapp";
  const binding=await prepareEvolutionWebhookBinding(channel,callbackUrl);
  await completeEvolutionWebhookBinding(binding);
  const query=(c:string)=>adminDb.collection(c).where("tenantId","==",tenantId);
  const attempt=async (id:string,from:string,expected=id==="A2"?0:1)=>{
    const response=await workAsyncStorage.run({afterContext:{after(){}}} as any,()=>workUnitAsyncStorage.run({type:"request",phase:"action"} as any,()=>POST(new Request(callbackUrl,{method:"POST",headers:{"x-altum-whatsapp-channel-id":channelId,Authorization:"Bearer "+binding.token,"Content-Type":"application/json"},body:JSON.stringify({event:"messages.upsert",instance:channelId,data:row(id,from,0)})}))));
    const counts=await Promise.all(["leads","lead_identities","messages","chats","whatsapp_webhook_events"].map(async c=>(await query(c).get()).size));
    const failed=(await query('whatsapp_webhook_events').where('status','==','failed').get()).docs.map(d=>d.get('attempts'));
    console.log("QA",id,response.status,JSON.stringify(counts),JSON.stringify(failed));assert.equal(counts[2],expected);assert.equal(response.status,200);
  };
  await attempt("A1",phone);
  const ls=await query("leads").get();assert.equal(ls.size,1);
  const leadId=ls.docs[0].id;
  const deletedResult=await deleteTenantLead({tenantId,leadId});assert.ok(deletedResult.deleted);
  assert.equal((await query("lead_identities").where("leadId","==",leadId).get()).size,1);console.log("QA deleted", (await query("lead_identities").where("leadId","==",leadId).get()).size);
  for (let n=0;n<10;n++) await attempt("A2",phone);
  const held=await query("inbox_identity_reviews").get();
  assert.equal(held.size,1);assert.equal(held.docs[0].get("status"),"pending");
  assert.equal(held.docs[0].get("reason"),"missing");
  assert.equal(held.docs[0].get("text"),"A2");
  assert.equal((await query("whatsapp_webhook_events").where("status","==","identity_review").get()).size,1);
  assert.equal((await query("leads").get()).size,0);
  await attempt("B1",legacy);
  const ctx={params:Promise.resolve({tenantId})};
  const request=(role:string,id?:string,action="reviewed")=>new Request("http://localhost/inbox-review",{
    headers:{Authorization:"Bearer "+tokens[role]},...(id?{method:"POST",body:JSON.stringify({id,action})}:{})});
  const reviewId=held.docs[0].id;
  assert.equal((await review.GET(request("client_agent"),ctx)).status,403);
  assert.equal((await review.POST(request("client_agent",reviewId),ctx)).status,403);
  const privateRef=adminDb.collection("inbox_identity_reviews").doc(tenantId+"_private");
  await privateRef.set({...held.docs[0].data(),privateOwner:"other"});
  const visible=await review.GET(request("client_owner"),ctx);
  assert.equal(visible.status,200);
  assert.deepEqual((await visible.json()).items.map((item:{id:string})=>item.id),[reviewId]);
  assert.equal((await review.POST(request("client_owner",privateRef.id),ctx)).status,403);
  const reserve=async(action:string)=>(await review.POST(request("client_owner",reviewId,action),ctx)).status;
  assert.equal(await reserve("reviewed"),409);
  await held.docs[0].ref.update({assignedTo:"other",assignedUntil:new Date(Date.now()+60000)});
  for (const action of ["reviewed","claim","release"]) assert.equal(await reserve(action),409);
  await held.docs[0].ref.update({assignedUntil:new Date(Date.now()-1000)});
  assert.equal(await reserve("claim"),200);
  assert.equal(await reserve("release"),200);
  assert.equal(await reserve("claim"),200);
  assert.equal(await reserve("reviewed"),200);
  assert.equal((await held.docs[0].ref.get()).get("status"),"reviewed");
  assert.equal((await query("leads").get()).size,1);
  const {restoreTenantTrash}=await import("../lib/server/tenant-data-deletion.ts");
  assert.ok(deletedResult.trashId);
  await restoreTenantTrash({tenantId,trashId:deletedResult.trashId});
  await attempt("A3",phone,3);
  assert.equal((await query("leads").get()).size,2);
  await adminDb.collection("leads").doc(leadId).update({telefone:"5511000020199"});
  await attempt("A4",phone,3);
  assert.equal((await query("inbox_identity_reviews").where("reason","==","conflict").get()).size,1);
  // An old primary opportunity can be missing even though the exact phone,
  // live WhatsApp chat, contact and intake identity all agree on the new one.
  const live=(await query("leads").get()).docs.find(d=>d.get("telefone")===legacy)!;
  const profile=adminDb.collection("contacts").doc(live.get("contactId"));
  const primary=tenantId+"_removed";
  await profile.update({leadId:primary,primaryLeadId:primary,leadIds:[primary,live.id]});
  await attempt("C1",legacy,3);
  await attempt("C2",legacy,3);
  assert.equal((await query("inbox_identity_reviews").where("reason","==","conflict").get()).size,3);
  const linked=(await query("chats").get()).docs.find(d=>d.get("leadId")===live.id)!;
  assert.equal(linked.get("contactId"),profile.id);
  assert.equal((await adminDb.collection("leads").doc(primary).get()).exists,false);
  await profile.update({leadId:live.id,primaryLeadId:live.id});
  await attempt("C3",legacy,4);
  await attempt("C3",legacy,4);
  const received=(await query("messages").get()).docs.filter(d=>d.get("text")==="C3");
  assert.equal(received.length,1);assert.equal(received[0].get("chatId"),linked.id);
  assert.equal((await query("leads").get()).size,2);
  assert.equal((await query("chats").get()).size,2);
  const client=(await query("leads").get()).docs.find(doc=>doc.id!==leadId)!;
  await adminDb.collection("leads").doc(tenantId+"_duplicate").set(client.data());
  await attempt("B2",legacy,4);
  assert.equal((await query("inbox_identity_reviews").where("reason","==","ambiguous").get()).size,1);
  assert.equal((await query("chat_outbound_jobs").get()).size,0);
});