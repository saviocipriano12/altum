import assert from "node:assert/strict";
import test from "node:test";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("an accepted lookup beats a spurious model handoff and refreshes the correct shop menu", async () => {
  const report = await collectHandlerBaseline({ shopify:true, serviceProfile:"mini", modelLedConversation:true,
    corpusCaseId:"shop-product-direct-link",
    catalogScenario:{ id:"accepted-catalog", configuredSales:true,
      pilotHandoffPaused:true,
      priorExchange:{request:"Boa noite vocês tem camisa do Galo?",reply:"Boa noite! Posso te ajudar com a camisa do Galo. Se quiser, eu confiro os modelos disponíveis."},
      inputs:["Pode conferir por favor", "A segunda", "G", "Pode mandar o link para comprar","Quero falar com um vendedor"],
      productNames:["Camisa Atlético Mineiro Titular","Camisa Atlético Mineiro Reserva","Camisa Vasco Reserva"],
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
  assert.equal(turns[4].delivered.length,0);
});