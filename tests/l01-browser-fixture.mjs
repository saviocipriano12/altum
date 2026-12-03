console.log('FIXTURE_IMPORT_BEGIN',new Date().toISOString());
import fs from 'node:fs';
import p from 'node:path';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
const E=process.env.L01_BROWSER_EVIDENCE;if(!E)throw Error('L01_BROWSER_EVIDENCE required');fs.mkdirSync(E,{recursive:true});
if(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8080'||process.env.FIREBASE_AUTH_EMULATOR_HOST!=='127.0.0.1:9099'||process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID!=='demo-altum-qa-lab')throw Error('Non-demo fixture configuration');
const app=initializeApp({projectId:'demo-altum-qa-lab'}),db=getFirestore(app),auth=getAuth(app),tokens={},users={},password='H1-FICTITIOUS-local-only-20261029';
async function main(){
 console.log('FIXTURE_IMPORT_COMPLETE',new Date().toISOString());
 for(const[name,role,tenant]of[['ownerA','client_owner','A'],['ownerB','client_owner','B'],['agent','client_agent','A'],['clientAdmin','client_admin','A'],['admin','agency_admin',''],['agencyAgent','agency_agent','']]){
  const uid='h1_'+name,email=name.toLowerCase()+'@h1.invalid';console.log('CREATE_AUTH',name,new Date().toISOString());try{await auth.createUser({uid,email,password,emailVerified:true,displayName:'H1 '+name});}catch(error){if(error.code!=='auth/uid-already-exists')throw error;}
  console.log('WRITE_USER',name,new Date().toISOString());await db.collection('users').doc(uid).set({role,status:'active',email,name:'H1 '+name});
  console.log('USER_WRITTEN',name,new Date().toISOString());if(tenant)await db.collection('tenant_users').doc('h1_'+tenant+'_'+uid).set({tenantId:'h1_'+tenant,userId:uid,role,status:'active',isDefault:true,capabilities:['view_team_records','respond_inbox','edit_leads','manage_pipeline','manage_commercial','view_metrics'],capabilitiesConfigured:true});
  console.log('SIGN_IN',name,new Date().toISOString());const response=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local-only',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});const data=await response.json();if(response.status!==200)throw Error('Emulator sign-in failed');tokens[name]=data.idToken;users[name]={uid,email,role,tenantId:tenant?'h1_'+tenant:null};
 }
 for(const t of['A','B']){
  await db.collection('tenants').doc('h1_'+t).set({name:'H1 Empresa '+t,status:'active',billingStatus:'active',ownerId:'h1_owner'+t,createdAt:Timestamp.now()});
  await db.collection('tenant_settings').doc('h1_'+t).set({tenantId:'h1_'+t,name:'H1 Empresa '+t,ai:{enabled:false}});
  await db.collection('leads').doc('h1_lead'+t).set({tenantId:'h1_'+t,nome:'H1 Lead '+t,ownerId:'h1_owner'+t,assignedTo:'h1_agent',stage:'novo',pipelineStage:'novo',createdAt:Timestamp.now(),updatedAt:Timestamp.now()});
 }
 for(const[c,t,name]of[['chatA','A','H1 Cliente A'],['chatA2','A','H1 Cliente Alternativo'],['chatB','B','H1 Cliente B'],['paged','A','H1 Historico Paginado']]){
  const phone={chatA:'5511999900001',chatA2:'5511999900003',chatB:'5511999900002',paged:'5511999900004'}[c];await db.collection('chats').doc('h1_'+c).set({tenantId:'h1_'+t,ownerId:'h1_agencyAgent',assignedTo:'h1_agent',publicAccessToken:'h1-fictitious-public-token',channel:'site_chat',name,profileName:name,contactName:name,telefone:phone,contactPhone:phone,lastMessage:'H1 mensagem inicial '+t,lastMessageTime:Timestamp.now(),aiPaused:true,aiState:'HUMAN_CONTROL',unreadCount:0,leadId:'h1_lead'+t});
 }
 const batch=db.batch(),now=Date.now()-180000;
 for(const[c,t,text]of[['chatA','A','H1 mensagem inicial A'],['chatA2','A','H1 mensagem alternativa'],['chatB','B','H1 mensagem privada B']])batch.set(db.collection('messages').doc('h1_initial_'+c),{tenantId:'h1_'+t,chatId:'h1_'+c,sender:'client',type:'text',text,createdAt:Timestamp.fromMillis(now)});
 for(let i=0;i<160;i++)batch.set(db.collection('messages').doc('h1_page_'+String(i).padStart(3,'0')),{tenantId:'h1_A',chatId:'h1_paged',sender:'client',type:'text',text:'H1 pagina '+i,createdAt:Timestamp.fromMillis(now+i*1000)});
 console.log('FIXTURE_BATCH',new Date().toISOString());await batch.commit();
 const counts={};for(const c of['users','tenants','tenant_users','chats','messages','leads'])counts[c]=(await db.collection(c).get()).size;
 fs.writeFileSync(p.join(E,'fixtures-private.json'),JSON.stringify({project:'demo-altum-qa-lab',tokens,users,password,counts},null,2));
 fs.writeFileSync(p.join(E,'fixtures-public.json'),JSON.stringify({project:'demo-altum-qa-lab',users,counts,allDataFictitious:true,noExternalWorkersStarted:true},null,2));console.log(JSON.stringify({seeded:true,counts,project:'demo-altum-qa-lab'}));await db.terminate();
}main().catch(e=>{console.error(e);process.exit(1)});
