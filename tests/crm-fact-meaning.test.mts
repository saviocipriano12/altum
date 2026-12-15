import assert from "node:assert/strict";
import test from "node:test";
import { validateCommercialExtraction as validate, type SemanticMessage } from "../lib/server/crm/semantic-extraction.ts";
import { mergeExtractedFieldsForCrm, extractBusinessFields } from "../lib/server/ai/agent.ts";

const source: SemanticMessage = { id: "buyer", sender: "client", kind: "text", text: "Sou Marina da Casa Demonstração. Somos cinco vendedores e perdemos mensagens sem responsável. Estou só comparando e não preciso contratar agora." };
const fact = (field: string, value: string, excerpt = source.text, messageId = source.id) => ({ field, value, excerpt, messageId, confidence: 0.95 });

test("the real conversation cannot turn company or contact names and buying pace into different CRM facts", () => {
  const result = validate({ facts: [fact("businessType", "Casa Demonstração"), fact("decisionMaker", "Marina"), fact("need", "não preciso contratar agora"),
    fact("need", "Estou só comparando e não preciso contratar agora") ] }, [source]);
  assert.deepEqual(result.facts, []);
  assert.deepEqual(result.rejected, ["company_name_is_not_business_type", "decision_authority_not_declared", "timing_is_not_customer_need", "timing_is_not_customer_need"]);
});

test("the actual need survives a later model timing classification and legitimate low urgency remains separate", () => {
  const result = validate({ facts: [fact("need", "perdemos mensagens sem responsável"), fact("need", "não preciso contratar agora"),
    fact("urgency", "não preciso contratar agora") ] }, [source]);
  assert.equal(result.facts.find(row => row.field === "need")?.value, "perdemos mensagens sem responsável");
  assert.equal(result.facts.find(row => row.field === "urgency")?.value, "não preciso contratar agora");
  const after = { ...source, id: "later", text: "Estou só comparando e não preciso contratar agora." };
  assert.equal(validate({ facts: [fact("need", "perdemos mensagens sem responsável"), fact("need", after.text, after.text, after.id)] }, [source, after]).facts[0].messageId, source.id);
});

test("asking not to confirm a date does not give the CRM a deadline", () => {
  const source = { id: "date", sender: "client" as const, kind: "text" as const, text: "Como funciona o prazo de implantação? Não precisa confirmar nenhuma data ainda." };
  const result = validate({ facts: [fact("deadline", "Não precisa confirmar nenhuma data ainda", source.text, source.id)] }, [source]);
  assert.deepEqual(result.facts, []); assert.deepEqual(result.rejected, ["unspecified_deadline"]);
  const precise = { ...source, text: "Não tenho uma data de reunião. Preciso implantar até sexta-feira." };
  assert.equal(validate({ facts: [fact("deadline", "até sexta-feira", precise.text, source.id)] }, [precise]).facts[0].value, "até sexta-feira");
});

test("decision authority belongs to the declared approver, not another person in the same message", () => {
  for (const [text, value] of [["Sou eu que bato o martelo.", "sou eu que bato o martelo"], ["Eu decido a compra.", "Eu"],
    ["Sou a dona da empresa.", "Sou a dona da empresa"], ["Marina só pesquisa e João aprova a compra.", "João"],
    ["Quem decide é a diretoria.", "diretoria"], ["Meu sócio é quem aprova a compra.", "Meu sócio"], ["Quem aprova a compra é o João.", "João"],
    ["Não sou eu que decido, João aprova a compra.", "João"], ["João é o dono.", "João"]]) {
    const message = { ...source, text };
    assert.equal(validate({ facts: [fact("decisionMaker", value, text)] }, [message]).facts.length, 1, text);
  }
  for (const [text, value] of [["Marina só pesquisa e João aprova a compra.", "Marina"], ["Não sou eu que decido.", "eu"],
    ["Se eu fosse o dono, aprovaria hoje.", "dono"], ["Quem decide é Marina?", "Marina"], ["Não é João quem decide.", "João"]]) {
    assert.equal(validate({ facts: [fact("decisionMaker", value, text)] }, [{ ...source, text }]).facts.length, 0, text);
  }
});

test("a short approver answer requires one exact question confirmed sent to the buyer", () => {
  const question: SemanticMessage = { id: "question", sender: "agent", kind: "text", text: "Quem aprova a compra?", deliveryStatus: "read" };
  for (const value of ["eu", "João", "meu sócio", "marina"]) {
    assert.equal(validate({ facts: [fact("decisionMaker", value, value)] }, [question, { ...source, text: value }]).facts.length, 1, value);
  }
  for (const deliveryStatus of [undefined, "failed", "queued", "confirmation_pending"]) {
    assert.equal(validate({ facts: [fact("decisionMaker", "eu", "eu")] }, [{ ...question, deliveryStatus }, { ...source, text: "eu" }]).facts.length, 0);
  }
  for (const text of ["Qual é o seu nome?", "Quem aprova e qual seu orçamento?"]) {
    assert.equal(validate({ facts: [fact("decisionMaker", "Marina", "Marina")] }, [{ ...question, text }, { ...source, text: "Marina" }]).facts.length, 0);
  }
});

test("real declared business activities stay usable and a named company alone remains identity", () => {
  for (const [text, value] of [["Somos uma marcenaria.", "marcenaria"], ["Nossa empresa se chama Horizonte. Nosso segmento é energia solar.", "energia solar"],
    ["Sou Marina da agência Aurora.", "agência"], ["Tenho uma loja virtual chamada Casa Demonstração.", "loja virtual"], ["Nossa empresa é uma marcenaria.", "uma marcenaria"]]) {
    assert.equal(validate({ facts: [fact("businessType", value, text)] }, [{ ...source, text }]).facts.length, 1, text);
  }
  const text = "Nossa empresa se chama Casa Demonstração.";
  assert.equal(validate({ facts: [fact("businessType", "Casa Demonstração", text)] }, [{ ...source, text }]).facts.length, 0);
});

test("the agent merge cannot reintroduce rejected facts via aliases or an older unbound model memory", () => {
  const config = { playbookOffers: [], mandatoryQuestions: [] } as Parameters<typeof extractBusinessFields>[1];
  const heuristic = extractBusinessFields(source.text, config);
  const model = { niche: "Casa Demonstração", owner: "Marina", need: "não preciso contratar agora", deadline: "Não precisa confirmar nenhuma data ainda", preferredName: "Marina" };
  assert.deepEqual(mergeExtractedFieldsForCrm(heuristic, model, true, source.text), { company: "Casa Demonstração", preferredName: "Marina" });
  assert.equal(mergeExtractedFieldsForCrm(undefined, { businessType: "clínica" }, true, "Já entendi.")?.businessType, undefined);
  assert.equal(mergeExtractedFieldsForCrm(undefined, { businessType: "clínica" }, true, "Somos uma clínica.")?.businessType, "clínica");
  assert.equal(extractBusinessFields("Não sou o dono e não sou eu que decido.", config)?.decisionMaker, undefined);
  for (const text of ["Vocês atendem clínicas?", "Não somos uma clínica.", "Se eu tivesse uma loja, como seria?"]) {
    assert.equal(extractBusinessFields(text, config)?.businessType, undefined, text);
  }
});

test("the buyer company is retained in identity without borrowing a vendor or an admired brand", () => {
  const config = { playbookOffers: [], mandatoryQuestions: [] } as Parameters<typeof extractBusinessFields>[1];
  for (const text of [source.text, "Nossa empresa se chama Casa Demonstração.", "Trabalho na Casa Demonstração.", "Tenho uma loja chamada Casa Demonstração.",
    "O nome da nossa empresa é Casa Demonstração.", "Nossa empresa se chama Casa Demonstração e atuamos com móveis."]) {
    assert.equal(extractBusinessFields(text, config)?.company, "Casa Demonstração", text);
  }
  assert.equal(extractBusinessFields("Nossa empresa é uma marcenaria.", config)?.company, undefined);
  assert.equal(extractBusinessFields("Sou Marina da Casa Demonstração. Trabalho na Empresa Aurora.", config)?.company, undefined);
  for (const text of ["Vocês são da Casa Demonstração?", "Sou cliente da Casa Demonstração.", "Sou fã da Casa Demonstração.",
    "Não trabalho na Casa Demonstração.", "Se eu fosse da Casa Demonstração, poderia usar?", "Gostei da Casa Demonstração."]) {
    assert.equal(extractBusinessFields(text, config)?.company, undefined, text);
    assert.equal(mergeExtractedFieldsForCrm(undefined, { company: "Casa Demonstração" }, true, text)?.company, undefined);
  }
  assert.equal(mergeExtractedFieldsForCrm({ company: "Casa Demonstração" }, { company: "Horizonte Systems" }, true, source.text)?.company, "Casa Demonstração");
});
