import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import { Timestamp } from 'firebase-admin/firestore';
import { adminAuth, adminDb } from '../app/lib/server/firebase-admin';
import { tokenHash, validateMcpAccessToken, refreshAccessToken, exchangeAuthorizationCode, createAuthorizationCode, listMcpConnections } from '../lib/server/mcp/oauth';
import { commandPorts } from '../lib/server/command-center/repository';
import { POST as applyDraft } from '../app/api/tenant/[tenantId]/mcp/drafts/[draftId]/apply/route';
import { POST as blockUser } from '../app/api/admin/users/block/route';
import { CommandError } from '../lib/server/command-center/security';
import { crmDraftFingerprint } from '../lib/server/crm/draft-mutation';

assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
const runId=process.env.L06_RUN_ID||Date.now().toString(36);
assert(/^[a-zA-Z0-9_-]{1,40}$/.test(runId));
const userId=(key:string)=>'l6_'+runId+'_'+key;
const tenantId='l6_'+runId+'_A',origin='http://127.0.0.1:48233',audience=origin+'/api/mcp/remote',actor=userId('owner'),clientId='l06-local-client';
const tokens:Record<string,string>={}, firebaseTokens:Record<string,string>={}, refreshTokens:Record<string,string>={};
let sequence=0;
const accessRequest=()=>new Request(audience);
async function issueFixture(key:string,scopes:string[],userId=actor){
  const raw='mcp_at_fictitious_l06_'+runId+'_'+key,refresh='mcp_rt_fictitious_l06_'+runId+'_'+key;
  tokens[key]=raw;refreshTokens[key]=refresh;
  await adminDb.collection('mcp_oauth_tokens').doc(tokenHash(raw)).set({userId,tenantId,clientId,scopes,audience,refreshHash:tokenHash(refresh),expiresAt:Timestamp.fromMillis(Date.now()+3600000),refreshExpiresAt:Timestamp.fromMillis(Date.now()+7200000),createdAt:Timestamp.now()});
}
async function state(){
  const out:Record<string,unknown>={};
  for(const c of ['users','tenant_users','tenant_settings','mcp_oauth_tokens','mcp_oauth_codes','mcp_action_drafts','leads','orcamentos','jobs','audit_logs']){
    const snap=await adminDb.collection(c).get();out[c]=snap.docs.sort((a,b)=>a.id.localeCompare(b.id)).map(d=>({id:d.id,data:d.data()}));
  }
  return JSON.parse(JSON.stringify(out));
}
async function record(id:string,run:(detail:Record<string,unknown>)=>Promise<void>,noWrite=true){
  const before=await state(),detail:Record<string,unknown>={};let error:string|null=null;
  try{await run(detail);if(noWrite)assert.deepEqual(await state(),before,'Denied/read operation must not mutate records');}
  catch(e){error=String(e);throw e;}
  finally{await fs.appendFile(process.env.L01_EVIDENCE!+'/lab/l06-mcp.jsonl',JSON.stringify({id,before,after:await state(),detail,error,pass:!error})+'\n');}
}
async function fixtureDraft(status:string,requiredScopes:unknown=['settings:write']){
  const id='l6_'+runId+'_draft_'+(++sequence);
  const draft:Record<string,unknown>={tenantId,userId:actor,type:'ai_behavior_update',source:'mcp',status,autonomousEligible:true,proposedChange:{objective:'Fictitious L06 objective'},createdAt:Timestamp.now()};
  if(requiredScopes!==null)draft.requiredScopes=requiredScopes;
  await adminDb.collection('mcp_action_drafts').doc(id).set(draft);return id;
}
async function apply(key:string,id:string){return applyDraft(new Request(origin+'/api/tenant/'+tenantId+'/mcp/drafts/'+id+'/apply',{method:'POST',headers:{authorization:'Bearer '+tokens[key],'content-type':'application/json'},body:'{}'}),{params:Promise.resolve({tenantId,draftId:id})});}
before(async()=>{
  const deadline=Date.now()+45000;let ready=false;
  while(Date.now()<deadline){try{ready=(await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-altum-qa-lab/config')).status===200;if(ready)break;}catch{}await new Promise(r=>setTimeout(r,200));}assert(ready);
  await adminDb.collection('tenants').doc(tenantId).set({name:'Fictitious L06',billingStatus:'active'});
  await adminDb.collection('tenant_settings').doc(tenantId).set({tenantId,mcp:{enabled:true,writeMode:'autonomous'},ai:{enabled:false,objective:'Fictitious baseline'}});
  for(const [uid,role] of [[actor,'client_owner'],[userId('admin'),'agency_owner'],[userId('other'),'client_owner']]){
    try{await adminAuth.createUser({uid,email:uid+'@l06.invalid',password:'Fictitious-L06-only'});}catch(e){assert.equal((e as {code?:string}).code,'auth/uid-already-exists');}
    await adminAuth.updateUser(uid,{disabled:false});
    await adminDb.collection('users').doc(uid).set({role,status:'active'});
    if(uid!==userId('admin'))await adminDb.collection('tenant_users').doc(tenantId+'_'+uid).set({tenantId,userId:uid,role,status:'active'});
    const r=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:uid+'@l06.invalid',password:'Fictitious-L06-only',returnSecureToken:true})});assert.equal(r.status,200);firebaseTokens[uid]=(await r.json()).idToken;
  }
  await issueFixture('read',['context:read']);await issueFixture('write',['context:read','settings:write','ai:draft']);await issueFixture('settings-only',['context:read','settings:write']);await issueFixture('other',['context:read'],userId('other'));
});
after(async()=>{await adminDb.terminate();});
test('MCP active identity and repository positive',()=>record('active-identity',async()=>{assert.equal((await validateMcpAccessToken(accessRequest(),tokens.read)).userId,actor);assert.equal((await commandPorts.access(actor,tenantId)).active,true);}));
for(const status of ['pending_review','approved_pending_apply','applying','applied'])test('read-only grant cannot apply '+status,async()=>{
  const id=await fixtureDraft(status);await record('read-denied-'+status,async detail=>{const r=await apply('read',id);detail.response={status:r.status,body:await r.json()};assert.equal(r.status,403);});
});
for(const required of [null,[],['context:read'],['settings:write',7]])test('canonical write permission cannot depend only on stored scopes '+JSON.stringify(required),async()=>{
  const id=await fixtureDraft('approved_pending_apply',required);await record('canonical-scopes-'+id,async()=>{assert.equal((await apply('read',id)).status,403);});
});
test('write grant can apply approved internal change once',async()=>{
  const id=await fixtureDraft('approved_pending_apply');await record('write-positive',async detail=>{const r=await apply('write',id);detail.response={status:r.status,body:await r.json()};assert.equal(r.status,200);assert.equal((await adminDb.collection('mcp_action_drafts').doc(id).get()).data()?.status,'applied');assert.equal((await adminDb.collection('tenant_settings').doc(tenantId).get()).data()?.ai?.objective,'Fictitious L06 objective');},false);
  await record('write-repeat',async()=>{assert.equal((await apply('write',id)).status,409);});
});
test('settings write does not replace canonical ai draft permission',async()=>{
  const id=await fixtureDraft('approved_pending_apply');await record('wrong-write-domain',async()=>{assert.equal((await apply('settings-only',id)).status,403);});
});
test('CRM approved application and replay enforce the current executor scopes',async()=>{
  await issueFixture('crm',['context:read','crm:read','crm:write']);
  const leadId='l6_'+runId+'_lead',id='l6_'+runId+'_crm_'+(++sequence);
  await adminDb.collection('leads').doc(leadId).set({tenantId,nome:'Fictitious lead',ownerId:actor,assignedTo:actor});
  const draft={tenantId,userId:actor,type:'update_lead',source:'mcp',status:'approved_pending_apply',reviewDecision:'autonomous_policy',requiredScopes:['crm:read','crm:write'],proposedChange:{leadId,patch:{notes:'Fictitious approved note'}}};
  await adminDb.collection('mcp_action_drafts').doc(id).set({...draft,reviewedChangeFingerprint:crmDraftFingerprint(draft)});
  await record('crm-before-apply-read-denied',async()=>{assert.equal((await apply('read',id)).status,403);});
  await record('crm-approved-positive',async detail=>{const r=await apply('crm',id);detail.response={status:r.status,body:await r.json()};assert.equal(r.status,200);assert.equal((await adminDb.collection('leads').doc(leadId).get()).data()?.notes,'Fictitious approved note');},false);
  await record('crm-replay-read-denied',async()=>{assert.equal((await apply('read',id)).status,403);});
  await record('crm-replay-positive',async()=>{const r=await apply('crm',id);assert.equal(r.status,200);assert.equal((await r.json()).replayed,true);});
});
test('authorized Firebase human session preserves approved application without OAuth scopes',async()=>{
  const id=await fixtureDraft('approved_pending_apply');
  await record('human-session-positive',async()=>{const r=await applyDraft(new Request(origin+'/api/tenant/'+tenantId+'/mcp/drafts/'+id+'/apply',{method:'POST',headers:{authorization:'Bearer '+firebaseTokens[actor]},body:'{}'}),{params:Promise.resolve({tenantId,draftId:id})});assert.equal(r.status,200);},false);
});
test('explicitly revoked capability denies write grant',async()=>{
  const ref=adminDb.collection('tenant_users').doc(tenantId+'_'+actor);await ref.update({capabilities:[]});const id=await fixtureDraft('approved_pending_apply');
  try{await record('capability-denied',async()=>{assert.equal((await apply('write',id)).status,403);});}finally{await ref.update({capabilities:['manage_ai','manage_settings','manage_commercial','edit_leads','view_team_records']});}
});
for(const mode of ['profile','auth'] as const)test('current global identity denial '+mode,async()=>{
  if(mode==='profile')await adminDb.collection('users').doc(actor).update({status:'blocked'});else await adminAuth.updateUser(actor,{disabled:true});
  try{
    await record('identity-read-denied-'+mode,async()=>{await assert.rejects(validateMcpAccessToken(accessRequest(),tokens.read),(e:unknown)=>e instanceof CommandError&&[401,403].includes(e.status));});
    await record('identity-repository-denied-'+mode,async()=>{await assert.rejects(commandPorts.access(actor,tenantId));});
    await record('identity-refresh-denied-'+mode,async()=>{await assert.rejects(refreshAccessToken({refreshToken:refreshTokens.read,clientId}),(e:unknown)=>e instanceof CommandError&&e.status===400);});
  }finally{if(mode==='profile')await adminDb.collection('users').doc(actor).update({status:'active'});else await adminAuth.updateUser(actor,{disabled:false});}
});
test('membership revocation denies token and refresh',async()=>{
  const ref=adminDb.collection('tenant_users').doc(tenantId+'_'+actor);await ref.update({status:'blocked'});
  try{await record('membership-token',async()=>{await assert.rejects(validateMcpAccessToken(accessRequest(),tokens.read));});await record('membership-refresh',async()=>{await assert.rejects(refreshAccessToken({refreshToken:refreshTokens.read,clientId}));});}finally{await ref.update({status:'active'});}
});
test('blocked user cannot exchange valid unused authorization code',async()=>{
  const code='fictitious_l06_code_'+runId,verifier='fictitious-verifier-'.repeat(4),redirectUri='http://127.0.0.1/callback';
  await adminDb.collection('mcp_oauth_codes').doc(tokenHash(code)).set({userId:actor,tenantId,clientId,redirectUri,codeChallenge:createHash('sha256').update(verifier).digest('base64url'),scopes:['context:read'],offline:true,audience,createdAt:Timestamp.now(),expiresAt:Timestamp.fromMillis(Date.now()+600000)});
  await adminDb.collection('users').doc(actor).update({status:'blocked'});
  try{await record('blocked-code-exchange',async()=>{await assert.rejects(exchangeAuthorizationCode({code,clientId,redirectUri,codeVerifier:verifier}),(e:unknown)=>e instanceof CommandError&&e.status===400);});}finally{await adminDb.collection('users').doc(actor).update({status:'active'});}
});
test('official global block invalidates old grants and refresh across reactivation',async()=>{
  const request=new Request(origin+'/api/admin/users/block',{method:'POST',headers:{authorization:'Bearer '+firebaseTokens[userId('admin')],'content-type':'application/json'},body:JSON.stringify({uid:actor,reason:'Fictitious defensive regression'})});
  const blocked=await blockUser(request);assert.equal(blocked.status,200);assert.equal((await adminDb.collection('users').doc(actor).get()).data()?.status,'blocked');
  assert.equal((await adminDb.collection('tenant_users').doc(tenantId+'_'+actor).get()).data()?.status,'active');
  try{
    await record('official-block-connection-projection',async()=>{const row=(await listMcpConnections(tenantId)).find(x=>x.id===tokenHash(tokens.read));assert.equal(row?.status,'revoked');assert(row.revokedAt);});
    await record('official-block-access',async()=>{await assert.rejects(validateMcpAccessToken(accessRequest(),tokens.read));});
    await record('official-block-refresh',async()=>{await assert.rejects(refreshAccessToken({refreshToken:refreshTokens.read,clientId}));});
    await adminDb.collection('users').doc(actor).update({status:'active'});await adminAuth.updateUser(actor,{disabled:false});
    await record('old-grant-remains-revoked',async()=>{await assert.rejects(validateMcpAccessToken(accessRequest(),tokens.read));await assert.rejects(refreshAccessToken({refreshToken:refreshTokens.read,clientId}));assert.equal((await validateMcpAccessToken(accessRequest(),tokens.other)).userId,userId('other'));});
  }finally{await adminDb.collection('users').doc(actor).update({status:'active'});await adminAuth.updateUser(actor,{disabled:false});}
});
test('fresh authorized code and refresh work after reactivation without restoring the old grant',async()=>{
  const verifier='fictitious-l06-pkce-'.repeat(4),redirectUri='http://127.0.0.1/callback';
  await record('fresh-oauth-lifecycle',async detail=>{
    const redirect=await createAuthorizationCode({req:new Request(origin+'/api/mcp/oauth/authorize'),userId:actor,userName:'Fictitious L06',tenantId,clientId,redirectUri,codeChallenge:createHash('sha256').update(verifier).digest('base64url'),scope:'context:read offline_access'});
    const code=new URL(redirect).searchParams.get('code');assert(code);
    const issued=await exchangeAuthorizationCode({code,clientId,redirectUri,codeVerifier:verifier});assert(issued.refresh_token);
    assert.equal((await validateMcpAccessToken(accessRequest(),issued.access_token)).userId,actor);
    const rotated=await refreshAccessToken({refreshToken:issued.refresh_token,clientId,resource:audience});
    assert.equal((await validateMcpAccessToken(accessRequest(),rotated.access_token)).userId,actor);
    await assert.rejects(validateMcpAccessToken(accessRequest(),issued.access_token));
    await assert.rejects(refreshAccessToken({refreshToken:issued.refresh_token,clientId}));
    await assert.rejects(validateMcpAccessToken(accessRequest(),tokens.read));
    const connections=await listMcpConnections(tenantId);
    assert.equal(connections.find(x=>x.id===tokenHash(tokens.read))?.status,'revoked');
    assert.equal(connections.find(x=>x.id===tokenHash(rotated.access_token))?.status,'active');
    detail.result={freshCodeIssued:true,oneRotation:true,oldAccessAndRefreshRejected:true,preBlockGrantStillRejected:true};
  },false);
});
test('concurrent refresh commits one replacement grant',async()=>{
  await issueFixture('concurrent',['context:read']);
  const before=(await adminDb.collection('mcp_oauth_tokens').get()).size;
  await record('concurrent-refresh',async detail=>{
    const results=await Promise.allSettled([refreshAccessToken({refreshToken:refreshTokens.concurrent,clientId}),refreshAccessToken({refreshToken:refreshTokens.concurrent,clientId})]);
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.filter(x=>x.status==='rejected').length,1);
    assert.equal((await adminDb.collection('mcp_oauth_tokens').get()).size,before+1);detail.results=results.map(x=>({status:x.status}));
  },false);
});
test('concurrent code exchange consumes once',async()=>{
  const verifier='fictitious-concurrent-pkce-'.repeat(3),redirectUri='http://127.0.0.1/callback';
  const redirect=await createAuthorizationCode({req:new Request(origin+'/api/mcp/oauth/authorize'),userId:actor,userName:'Fictitious L06',tenantId,clientId,redirectUri,codeChallenge:createHash('sha256').update(verifier).digest('base64url'),scope:'context:read offline_access'});
  const code=new URL(redirect).searchParams.get('code');assert(code);const before=(await adminDb.collection('mcp_oauth_tokens').get()).size;
  await record('concurrent-code',async detail=>{
    const input={code,clientId,redirectUri,codeVerifier:verifier},results=await Promise.allSettled([exchangeAuthorizationCode(input),exchangeAuthorizationCode(input)]);
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal((await adminDb.collection('mcp_oauth_tokens').get()).size,before+1);detail.results=results.map(x=>({status:x.status}));
  },false);
});
test('empty persisted grant never defaults to all scopes',async()=>{
  await issueFixture('empty',[]);await record('empty-scope-grant',async()=>{await assert.rejects(validateMcpAccessToken(accessRequest(),tokens.empty));});
});
