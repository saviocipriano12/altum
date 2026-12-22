import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";

test("real handler retains a full-sentence team answer, options request and size through a purchase link", async () => {
  const report = await collectHandlerBaseline({ shopify: true, catalogScenario: { id: "natural-team-continuity",
    productNames: ["Camisa Atlético Mineiro Titular", "Camisa Atlético Mineiro Reserva"], ageBeforeTurn: { 5: 3 }, inputs: [
      "Estou buscando uma camisa de time, vocês tem ?", "Queria ver a do Atlético Mineiro",
      "Pode me mandar as que vocês disponível para eu ver as opções", "Tamanho G", "a primeira", "Boa tarde", "Pode mandar o link para comprar",
    ] } });
  assert.equal(report.sourceUnchanged, true); assert.equal(report.externalEffectsExecuted, false);
  assert.deepEqual(report.blockedNetwork, []); assert.equal(report.paidModelCalls, 0);
  const probe = report.catalogProbe!;
  assert.equal(probe.turns.length, 7);
  assert.equal(probe.turns[0].result.reason, "shopify_live_team_required");
  assert.ok(probe.turns.slice(1).every(turn => turn.result.reason !== "shopify_live_team_required"));
  assert.match(probe.turns[1].delivered.map(message => message.text).join("\n"), /Atlético Mineiro/);
  assert.match(probe.turns[3].context?.requestedText || "", /\bG\b/);
  assert.equal(probe.turns[4].context?.selection?.Tamanho, "G");
  assert.doesNotMatch(probe.turns[4].delivered.map(message => message.text).join("\n"), /qual tamanho|qual time/i);
  assert.equal(probe.turns[5].context?.selection?.Tamanho, "G");
  assert.equal(probe.turns[6].result.reason, "shopify_live_purchase_link");
  assert.ok(probe.turns[6].delivered.some(message => message.text.includes("?variant=9011")));
  assert.ok(probe.turns.every(turn => turn.stage === "captado"), "A purchase link is not a confirmed payment");
});
