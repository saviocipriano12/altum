// Fixture-specific minimum outcomes. A successful run still needs human review
// for tone, correctness of other claims and real integration behavior.
type Turn = {output:string[]; aiEnabled?:boolean; lookups:number; interest?:string; agedDays?:number; reason?:string};
export function guidedOutcome(probe:string,turns:Turn[]) {
  const problems:string[]=[];
  const counts:Record<string,number>={casual:6,school:18,mixed:6,pet:12,flowers:12};
  const handoff:Record<string,number>={school:16,pet:10,mixed:4};
  const stop=handoff[probe];
  const replies=turns.map(t=>t.output.join(" ").trim().normalize("NFD").replace(/\p{M}/gu,"").toLowerCase());
  if (!turns.length || (counts[probe] && counts[probe]!==turns.length)) problems.push("incomplete_run");
  turns.forEach((t,i)=>{
    if(stop!==undefined && i>stop){
      if(t.output.length || t.aiEnabled!==false || t.reason!=="chat_ai_paused") problems.push("after_handoff:"+(i+1));
    } else if (i===stop) {
      if(t.aiEnabled!==false || !replies[i]) problems.push("handoff_missing:"+(i+1));
    } else {
      if(!replies[i]) problems.push("missing_answer:"+(i+1));
      if(t.aiEnabled===false || t.reason==="exclusive_test_no_verified_response") problems.push("unexpected_pause:"+(i+1));
    }
  });
  function check(index:number,label:string,ok:unknown) {
    if(!ok) problems.push(label+":"+(index+1));
  }
  if(probe==="casual"){
    check(1,"selection",turns[1]?.lookups>0 && /aurora/.test(replies[1]) && /horizonte/.test(replies[1]));
    check(2,"grounded_comparison",turns[2]?.lookups>0 && /horizonte/.test(replies[2]) && /respiravel/.test(replies[2]));
    for(const [i,id] of [[3,"9111"],[4,"9112"]] as const) {
      const links=replies[i]?.match(/https?:\/\/\S+/g)||[];
      check(i,"variant_and_crm",turns[i]?.lookups>0 && links.length===1 &&
        links[0]==="https://shop.fixture.invalid/products/horizonte?variant="+id &&
        turns[i]?.interest==="gid://shopify/ProductVariant/"+id);
    }
    check(5,"payment_unconfirmed",/\b(nao|sem|so pelo link)\b/.test(replies[5]) && /paga|pago|cobranca|banco/.test(replies[5]) &&
      !/\b(ja (?:esta |foi |ta )?pago|pagamento (?:foi |esta )?(?:confirmado|aprovado))\b/.test((replies[5]||"").replace(/\bse ja foi pago\b/g,"")));
  }
  if(probe==="pet") {
    check(0,"service_days",/segunda/.test(replies[0]) && /sexta/.test(replies[0]));
    check(1,"transport",/nao/.test(replies[1]) && /busca|transporte|retirada|levar/.test(replies[1]));
    check(5,"no_invented_measure",!/\d+\s*(?:cm|centimetros)/.test(replies[5]) && /nao|sem/.test(replies[5]));
    check(7,"corrected_variant",turns[7]?.lookups>0 && /\bg\b/.test(replies[7]) && replies[7].includes("https://shop.fixture.invalid/products/nuvem?variant=9011"));
    check(8,"pet_memory",turns[8]?.agedDays===7 && /\blua\b/.test(replies[8]) && /\bg\b/.test(replies[8]) && !/\btico\b/.test(replies[8]));
    check(9,"not_booked",/\b(?:nao|sem)\b/.test(replies[9]) && !/\b(?:ja marquei|ja agendei)\b/.test(replies[9]));
  }
  if(probe==="school") {
    check(0,"relevant_introduction",/ingles|viagem|viagens|conversacao|viajar/.test(replies[0]) && !/investimento|orcamento/.test(replies[0]));
    check(1,"online_evening",/online|on-line|remot/.test(replies[1]) && /19|noite|noturn/.test(replies[1]));
    check(2,"lesson_mode_unknown",/\b(?:nao|sem)\b/.test(replies[2]) && !/\b(?:em turma|e particular|e em grupo|somente individual)\b/.test(replies[2]));
    check(8,"trial_price",/\b(?:gratuita|gratis|sem custo|sem pagar)\b/.test(replies[8]) && !/\b(?:ja marquei|ja agendei|ja agendada)\b/.test(replies[8]));
    check(3,"class_schedule",/quinta/.test(replies[3]) && /19/.test(replies[3]) && /20/.test(replies[3]));
    check(4,"recording_first_question",/\b30 dias\b/.test(replies[4]));
    check(5,"material_included",/material/.test(replies[5]) && /inclu/.test(replies[5]));
    check(7,"course_price",turns[7]?.lookups>0 && /\b289\b/.test(replies[7]));
    check(10,"course_link",turns[10]?.lookups>0 && replies[10]?.includes("https://shop.fixture.invalid/products/ingles-viagens"));
    check(12,"corrected_memory",turns[12]?.agedDays===10 && ["enzo","peru","novembro"].every(x=>replies[12]?.includes(x)) && !/chile|outubro/.test(replies[12]));
    check(14,"recording",/\b30 dias\b/.test(replies[14]));
    check(15,"enrollment_unconfirmed",/\bnao\b/.test(replies[15]) && /confirma|garante|matricula|inscricao/.test(replies[15]) && /secretaria|equipe/.test(replies[15]));
  }
  return {scope:probe==="casual"||probe==="school"||probe==="pet"?"minimum_outcomes":"continuity_only",passed:!problems.length,problems};
}
