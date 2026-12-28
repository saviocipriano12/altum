import assert from "node:assert/strict";
import test from "node:test";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("an accepted lookup beats a spurious model handoff and refreshes the correct shop menu", async () => {
  const report = await collectHandlerBaseline({ shopify:true, serviceProfile:"mini", modelLedConversation:true,
    corpusCaseId:"shop-product-direct-link",
    catalogScenario:{ id:"accepted-catalog", configuredSales:true,
      pilotHandoffPaused:true,
      priorExchange:{request:"Boa noite vocês tem camisa do Galo?",reply:"Boa noite! Posso te ajudar com a camisa do Galo. Se quiser, eu confiro os modelos disponíveis."},
      inputs:["Pode conferir por favor", "A segunda", "G", "Pode mandar o link para comprar","Quero falar com um vendedor",
        "Boa tarde, estou procurando uma camisa do Flamengo masculina você tem ?", "A segunda", "uso G", "agora quero a primeira", "quanto fica?", "manda o link",
        "Tem camisa do Palmeiras masculina?", "Quero falar com um vendedor"],
      ageBeforeTurn:{6:2},
      productTags:[[],[],[],["masculina"],["masculina"],["masculina","feminina"]],
      productNames:["Camisa Atlético Mineiro Titular","Camisa Atlético Mineiro Reserva","Camisa Vasco Reserva","Camisa Flamengo Titular","Camisa Flamengo Reserva","Camisa Flamengo Especial"],
      mockPlans:{
        "Pode conferir por favor":{ decision:"handoff", reason:"consulta", messageIntent:"human_handoff" },
      },
    } });
  assert.equal(report.externalEffectsExecuted,false);
  assert.equal(report.paidModelCalls,0);
  assert.deepEqual(report.blockedNetwork,[]);
  const turns=report.catalogProbe!.turns;
  assert.ok(turns[0].requests.length);
  const text = turns[0].delivered.map(m=>m.text).join(" ");
  assert.match(text,/Atlético Mineiro/);
  assert.match(text,/Reserva/);
  assert.doesNotMatch(text,/Vasco|equipe|encaminh/i);
  assert.match(turns[1].context?.productName || "",/Reserva/);
  assert.equal(turns[2].context?.selection?.Tamanho,"G");
  assert.equal(turns[3].result.reason,"shopify_live_purchase_link");
  assert.equal(turns[4].result.reason,"pilot_handoff_paused");
  for (const i of [4,12]) {
    assert.equal(turns[i].delivered.length,1);
    assert.match(turns[i].delivered[0].text,/atendimento humano está pausado/);
  }
  const menu=turns[5].delivered.map(m=>m.text).join(" ");
  assert.match(menu,/Flamengo Titular/);
  assert.match(menu,/Flamengo Reserva/);
  assert.match(menu,/R\$/);
  assert.doesNotMatch(menu,/Especial|Vasco|equipe|vendedor/);
  assert.equal(turns[6].agedDays,2);
  assert.match(turns[6].context?.productName || "",/Flamengo Reserva/);
  assert.equal(turns[7].context?.selection?.Tamanho,"G");
  assert.match(turns[5].topic || "",/flamengo/i);
  assert.match(turns[5].summary || "",/masculina/i);
  assert.equal(turns[5].intent,"product_inquiry");
  assert.match(turns[5].inquiry?.topic || "", /flamengo.*masculina/i);
  assert.equal(turns[5].inquiry?.nextAction,"aguardar_escolha_modelo");
  assert.equal(turns[7].interest?.selection?.Tamanho,"G");
  assert.match(turns[8].context?.productName || "",/Flamengo Titular/);
  assert.equal(turns[8].context?.selection?.Tamanho,"G");
  assert.match(turns[9].delivered.map(m=>m.text).join(" "),/149,90/);
  assert.equal(turns[10].result.reason,"shopify_live_purchase_link");
  assert.match(turns[10].delivered.map(m=>m.text).join(" "),/variant=9311/);
  assert.ok(turns[11].delivered.length);
  assert.match(turns[11].summary || "",/Palmeiras/i);
  assert.doesNotMatch(turns[11].delivered.map(m=>m.text).join(" "),/Flamengo|equipe|vendedor|encaminh/i);
});