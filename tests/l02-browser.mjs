import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium,expect as playwrightExpect} from '@playwright/test';
import {initializeApp} from 'firebase-admin/app';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {getAuth} from 'firebase-admin/auth';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,'demo-altum-qa-lab');
const E=process.env.L01_EVIDENCE,base='http://127.0.0.1:48233',tenant='l2h_A';
assert(E);const db=getFirestore(initializeApp({projectId:'demo-altum-qa-lab'}));
const expect=playwrightExpect.configure({timeout:30000}),rows=[],requests=[],errors=[];let browser;
async function run(){
 for(const role of ['current','old']){const user=await getAuth().updateUser('l2h_'+role,{emailVerified:true});assert.equal(user.email,role+'@l02.invalid');assert.equal(user.emailVerified,true);}
 for(const role of ['current','old']){const chatId='l2h_projection_'+role;await db.collection('chats').doc(chatId).update({lastMessage:'Mensagem ficticia L02',lastMessageTime:Timestamp.now(),createdAt:Timestamp.now(),updatedAt:Timestamp.now(),aiPaused:true,unreadCount:1});await db.collection('chat_state').doc(tenant+'_'+chatId).set({tenantId:tenant,chatId,aiEnabled:false,humanOwnerUserId:'l2h_'+role});await db.collection('messages').doc('l2h_ui_'+role).set({tenantId:tenant,chatId,leadId:'l2h_projection',sender:'client',type:'text',text:'L02 mensagem ficticia '+role,createdAt:Timestamp.now()});}
 await db.collection('tenant_settings').doc(tenant).set({tenantId:tenant,name:'Laboratorio ficticio L02',ai:{enabled:false}});
 // Compile the unchanged UI before allocating Chromium; no authenticated data
 // or browser success is inferred from these HTTP shell responses.
 for(const route of ['/cliente/login','/cliente/painel/inbox?tenantId='+tenant]){const r=await fetch(base+route,{signal:AbortSignal.timeout(120000)});assert.equal(r.status,200);await r.text();}
 browser=await chromium.launch({executablePath:process.env.L01_CHROMIUM_EXECUTABLE,headless:true,args:['--renderer-process-limit=1','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--disable-features=MediaRouter,OptimizationHints,Translate','--disable-quic','--dns-prefetch-disable','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});
 for(const role of ['current','old']){
  const context=await browser.newContext({viewport:{width:1440,height:900}}),detail={role,api:null},start=Date.now();let page,error=null;
  try{
   await context.route('**/*',route=>{const u=new URL(route.request().url());if(['127.0.0.1','localhost','::1','[::1]'].includes(u.hostname))return route.continue();requests.push({blockedHost:u.hostname,path:u.pathname});return route.abort();});
   page=await context.newPage();page.on('pageerror',e=>errors.push({role,error:String(e)}));page.on('response',async r=>{const u=new URL(r.url());if(u.origin===base&&u.pathname.startsWith('/api/'))requests.push({role,path:u.pathname,status:r.status()});if(u.pathname==='/api/tenant/'+tenant+'/chats/l2h_projection_'+role&&r.status()===200)detail.api=await r.json().catch(()=>null);});
   await page.addLocatorHandler(page.getByRole('button',{name:'Fechar conexão de canais',exact:true}),async locator=>locator.click());
   await page.goto(base+'/cliente/login?tenantId='+tenant+'&next='+encodeURIComponent('/cliente/painel/inbox?tenantId='+tenant),{waitUntil:'domcontentloaded',timeout:120000});
   await page.getByLabel('E-mail',{exact:true}).fill(role+'@l02.invalid');await page.getByLabel('Senha',{exact:true}).fill('Fictitious-L02-local-password');await page.getByRole('button',{name:'Entrar',exact:true}).click();
   await page.waitForURL(u=>u.pathname==='/cliente/painel/inbox',{timeout:120000});
   const contact=page.getByText('Fictitious '+role,{exact:true}).first();await expect(contact).toBeVisible();await contact.click();
   await expect(page.locator('[data-message-id="l2h_ui_'+role+'"]').first()).toContainText('L02 mensagem ficticia '+role);
   await page.getByRole('button',{name:'Abrir opcoes da conversa',exact:true}).click();await page.getByText('Mais detalhes e controles',{exact:true}).click();
   if(role==='current')await expect(page.getByText('L02scopeprobe',{exact:true})).toBeVisible();
   else {await expect(page.getByText('Nenhuma proposta vinculada a este contato ainda.',{exact:true})).toBeVisible();assert.equal(await page.getByText('L02scopeprobe',{exact:true}).count(),0);}
   assert(detail.api,'Original detail API response not observed');assert.equal(detail.api.leadBudgets.some(b=>b.id==='l2h_projection'),role==='current');
   detail.url=page.url();detail.dom=(await page.locator('body').innerText()).slice(-18000);detail.viewport=page.viewportSize();await page.screenshot({path:path.join(E,'browser-'+role+'.png')});
  }catch(e){error=String(e);if(page){detail.url=page.url();detail.dom=await page.locator('body').innerText().catch(()=>null);await page.screenshot({path:path.join(E,'browser-'+role+'-failure.png')}).catch(()=>{});}}
  finally{await context.close();rows.push({id:'UI-'+role,pass:!error,error,durationMs:Date.now()-start,detail});fs.writeFileSync(path.join(E,'BROWSER_L02.json'),JSON.stringify({rows,requests,errors,oneContextAtATime:true,realNext:true,realAuth:true},null,2));}
  if(error)throw Error(error);
 }
}
run().catch(error=>{fs.writeFileSync(path.join(E,'BROWSER_L02_BLOCK.json'),JSON.stringify({error:String(error),rows,requests,errors},null,2));console.error(error);process.exitCode=1;}).finally(async()=>{await browser?.close();await db.terminate();});
