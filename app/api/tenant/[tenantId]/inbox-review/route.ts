import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { requireRequestUser } from "@/app/lib/server/route-auth";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertTenantAccess, assertTenantCapability } from "@/lib/server/tenant";
import { getTenantEntitlements } from "@/lib/server/tenant-entitlements";

type Context = { params: Promise<{ tenantId: string }> };
async function authorize(req:Request, ctx:Context) {
  const {tenantId}=await ctx.params;
  const {uid}=await requireRequestUser(req);
  const membership=await assertTenantAccess(uid,tenantId);
  assertTenantCapability(membership,"view_team_records");
  assertTenantCapability(membership,"respond_inbox");
  assertTenantCapability(membership,"edit_leads");
  if (!(await getTenantEntitlements(tenantId)).modules.inbox) throw Error("inbox_disabled");
  return {tenantId,uid};
}
const denied=()=>NextResponse.json({error:"Sem acesso a esta revisão."},{status:403});
const reviews=()=>adminDb.collection("inbox_identity_reviews");
const leaseMs = 15 * 60_000;
function assignment(uid:string, owner:unknown, until?:{toMillis():number}) {
  if (!owner || !until || until.toMillis() <= Date.now()) return "available";
  return uid === owner ? "mine" : "team";
}
export async function GET(req:Request, ctx:Context) {
  const auth=await authorize(req,ctx).catch(()=>null);
  if (!auth) return denied();
  // Apply ownership before pagination so private traffic cannot hide shared incidents.
  const batches = await Promise.all([null, auth.uid].map(owner => reviews()
    .where("tenantId", "==", auth.tenantId).where("status", "==", "pending")
    .where("privateOwner", "==", owner).limit(51).get()));
  const allowed = batches.flatMap(batch => batch.docs);
  const ids=[...new Set(allowed.map(d=>d.get("channelId") as string))];
  const channels=ids.length ? await adminDb.getAll(...ids.map(id=>adminDb.collection("tenant_channels").doc(id)),
    {fieldMask:["tenantId","channelScope","ownerUserId","displayName"]}):[];
  const items=allowed.flatMap(d=>{
    const c=channels.find(v=>v.id===d.get("channelId"));
    if (!c?.exists || c.get("tenantId")!==auth.tenantId || (c.get("channelScope")==="personal" && c.get("ownerUserId")!==auth.uid)) return [];
    return [{id:d.id,assignment:assignment(auth.uid,d.get("assignedTo"),d.get("assignedUntil")),channel:c.get("displayName")||"WhatsApp",contact:d.get("contact"),text:d.get("text"),
      reason:d.get("reason"),type:d.get("messageType"),time:d.get("receivedAt").toMillis()}];
  }).sort((a,b)=>a.time-b.time);
  return NextResponse.json({items},{headers:{"Cache-Control":"private, no-store"}});
}
export async function POST(req:Request,ctx:Context) {
  const auth=await authorize(req,ctx).catch(()=>null);
  if (!auth) return denied();
  const body=await req.json().catch(()=>null);
  if (!["claim","release","reviewed"].includes(body?.action) || typeof body.id!=="string" || !/^[a-zA-Z0-9_-]{1,240}$/.test(body.id))
    return NextResponse.json({error:"Revisão inválida."},{status:400});
  const ref=reviews().doc(body.id);
  const done=await adminDb.runTransaction(async tx=>{
    const d=await tx.get(ref);
    if(!d.exists || d.get("tenantId")!==auth.tenantId || d.get("status")!=="pending" ||
      (d.get("privateOwner")!==null && d.get("privateOwner")!==auth.uid))return false;
    const c=await tx.get(adminDb.collection("tenant_channels").doc(d.get("channelId")));
    if(!c.exists || c.get("tenantId")!==auth.tenantId || (c.get("channelScope")==="personal" && c.get("ownerUserId")!==auth.uid))return false;
    const current = assignment(auth.uid,d.get("assignedTo"),d.get("assignedUntil"));
    if (current === "team" || (current === "available" && body.action !== "claim")) return "conflict";
    if (body.action === "claim") {
      tx.update(ref,{assignedTo:auth.uid,assignedUntil:new Date(Date.now()+leaseMs),assignedAt:FieldValue.serverTimestamp()});
    } else if (body.action === "release") {
      tx.update(ref,{assignedTo:FieldValue.delete(),assignedUntil:FieldValue.delete(),assignedAt:FieldValue.delete()});
    } else {
      tx.update(ref,{status:"reviewed",reviewedBy:auth.uid,reviewedAt:FieldValue.serverTimestamp(),assignedUntil:FieldValue.delete()});
    }
    return true;
  });
  if (done === "conflict") return NextResponse.json({error:"A atribuição mudou. Atualize a fila."},{status:409});
  return done ? NextResponse.json({ok:true}):denied();
}
