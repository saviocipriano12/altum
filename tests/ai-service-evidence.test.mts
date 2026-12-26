import assert from "node:assert/strict";
import test from "node:test";
import { claimsBooking, timetableVerdict } from "../lib/server/ai/service-evidence.ts";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";
import { needsHistoricalEvidence, selectHistoricalEvidence } from "../lib/server/ai/historical-evidence.ts";
import { compileAiSpecialistExecutionContract } from "../lib/server/ai/specialist-execution.ts";
import { compileAiRoleOperatingContract } from "../lib/server/ai/role-operating-contract.ts";
import { superviseAiSpecialist } from "../lib/server/ai/specialist-supervisor.ts";

test("uma oferta cadastrada não autoriza checkout ou proposta sem evidência visível", () => {
  const supervisor = superviseAiSpecialist({tenantId:"empresa",chatId:"chat",messageId:"msg",configuredRole:"sales",
    inboundText:"Quais as opções?",runtimeState:null,leadMemory:null});
  const roleContract = compileAiRoleOperatingContract({tenantId:"empresa",role:"sales",businessSummary:"Escola de inglês",
    idealCustomer:"Alunos",objective:"Atender e vender",mandatoryQuestions:["Qual o nível?"],hasVerifiedOffers:true,
    proposalStyle:"Orçamento",escalationTopics:["Troca"]});
  const input = {supervisor,roleContract,tenantContextConfigured:true,hasOfferEvidence:false};
  const sales = compileAiSpecialistExecutionContract({...input,autonomyMode:"hybrid"});
  assert.equal(sales.taskKind,"sales");
  assert.ok(sales.allowedTools.includes("crm_write"));
  assert.ok(!sales.allowedTools.includes("proposal_prepare") && !sales.allowedTools.includes("checkout_prepare"));
  assert.ok(!compileAiSpecialistExecutionContract({...input,autonomyMode:"copilot"}).allowedTools.includes("crm_write"));
});

test("horários exigem uma fonte ativa e consistente", () => {
  const offer = {content:"O curso Inglês para Viagens é online ao vivo, terças e quintas das 19h às 20h."};
  const question = "Tem aula à noite?";
  const text = "Sim, às terças e quintas, das 19h às 20h.";
  assert.equal(timetableVerdict(text,question,[offer]),true);
  for (const rows of [[],[{...offer,useInAi:false}],[{...offer,availability:"paused"}],[offer,{content:"Aulas às 8h."}]]) {
    assert.equal(timetableVerdict(text,question,rows),false);
  }
  for (const bad of ["A aula é segunda das 19h às 20h.", "O curso é presencial às 19h.", "A aula começa às 17:30."])
    assert.equal(timetableVerdict(bad,question,[offer]),false);
});

test("reserva exige execução comprovada mesmo após reescrita", () => {
  for (const draft of ["A aula foi agendada para quinta.", "Já marquei sua consulta.", "Sua visita está confirmada."]) {
    const args = {inboundText:"Quero reservar",draftText:draft,decision:"respond" as const,channel:"whatsapp" as const};
    assert.equal(claimsBooking(draft),true);
    const reply = composeAiResponse(args);
    assert.ok(reply.receipt.blockedReasons.includes("unverified_booking"));
    assert.ok(!reply.text.includes(draft));
    assert.ok(!composeAiResponse({...args,verifiedExecution:true}).receipt.blockedReasons.includes("unverified_booking"));
  }
  for (const ok of ["A reunião não foi marcada.", "A consulta foi agendada?", "A secretaria confirma as reservas."])
    assert.equal(claimsBooking(ok),false);
});

test("recupera a correção do limite de gasto mesmo distante e exclui mensagem removida", () => {
  const question = "Você lembra do meu limite de investimento?";
  assert.equal(needsHistoricalEvidence(question),true);
  const rows = Array.from({length:16},(_,i)=>{
    const data={sender:"client",type:"text",text:i===0?"Meu orçamento era de 300 reais.":i===8?"Corrigindo, agora só posso gastar 180 reais.":i===12?"Meu limite é 999.":"Outra coisa.",deleted:i===12};
    return {id:String(i),data:()=>data,get:(k:keyof typeof data)=>data[k]};
  });
  const result = selectHistoricalEvidence(rows as unknown as Parameters<typeof selectHistoricalEvidence>[0],new Set(),question);
  assert.deepEqual(result.excerpts.filter(t=>/\d/.test(t.text)).map(t=>t.messageId),["0","8"]);
});

test("abrir o link não permite inferir matrícula por recibo", () => {
  const args = {inboundText:"A inscrição já ficou confirmada só de eu ter aberto o link?",
    draftText:"Só confirma depois de concluir a compra e aparecer o recibo.",decision:"respond"};
  const source = {type:"faq",content:"A equipe confirma inscrições e datas de início."};
  const reply = composeAiResponse({...args,knowledgeSources:[source]});
  assert.match(reply.text,/não confirma.*equipe/);
  assert.doesNotMatch(reply.text,/recibo/);
  assert.doesNotMatch(composeAiResponse({...args,knowledgeSources:[{...source,useInAi:false}]}).text,/equipe|recibo/);
  assert.equal(composeAiResponse({...args,inboundText:"Paguei a matrícula pelo link e preciso do comprovante.",draftText:"Vou orientar você."}).text,"Vou orientar você.");
});

test("uma ressalva não autoriza afirmar que a aula é em turma", () => {
  const response = composeAiResponse({inboundText:"Tem que ser particular?",decision:"respond",
    draftText:"Não. O que está confirmado é o curso online ao vivo em turma. Não tenho aqui a informação de que precise ser particular."});
  assert.ok(response.receipt.blockedReasons.includes("unverified_lesson_format"));
});
