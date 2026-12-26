import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyConversationTurn,
  closesAutomaticFollowUp,
  customerCallbackTiming,
  detectVerifiedCommercialFactRequest,
  enforceConversationTurnPolicy,
  hasCustomerCallbackRequest,
  keepConversationQuestionLimit,
  knowledgeScoreThreshold,
  repeatsConversationQuestion,
  isPureCustomerCommunicationConstraint,
} from "../lib/server/ai/conversation-policy.ts";

test("a gift message is not a payment method, including when the customer recalls the note", () => {
  for (const note of ["Tem cartão junto ou paga à parte?", "E o cartão, o que eu escrevi? Quem vai buscar?",
    "Posso colocar um cartão de aniversário?", "O cartão de mensagem vem junto?"])
    assert.equal(detectVerifiedCommercialFactRequest(note), null);
  for (const question of ["Passa cartão?", "Aceita cartão de crédito?", "Dá pra pagar no cartão?",
    "Tem cartão de mensagem? Posso pagar por Pix?", "Tem cartão de aniversário e aceita cartão?"])
    assert.equal(detectVerifiedCommercialFactRequest(question), "payment");
});

test("a standalone communication instruction does not replace a mixed question or product request", () => {
  for (const text of ["Não precisa falar de entrega", "Não precisa perguntar minha cidade nem o tamanho novamente."])
    assert.equal(isPureCustomerCommunicationConstraint(text), true, text);
  for (const text of ["Não precisa falar de entrega, quanto custa?", "Não precisa falar de entrega mas pode mandar o link", "Quanto custa e como lavo?", "Quero comprar a Aurora"])
    assert.equal(isPureCustomerCommunicationConstraint(text), false, text);
});

test("generic follow-up respects a closing or refusal and keeps genuine commercial requests eligible", () => {
  for (const text of ["Recebi, obrigada pelo atendimento!", "Não tenho mais interesse na proposta.", "Já fechei com outro fornecedor.",
    "Não precisa me chamar novamente.", "Eu mesma entro em contato se precisar.", "Por favor, não me procure mais.",
    "Não me mande mais mensagens.", "Obrigada, mas não tenho interesse.", "Obrigado mas não quero seguir com a proposta."]) {
    assert.equal(closesAutomaticFollowUp(text), true, text);
  }
  for (const text of ["Obrigada! Pode me enviar a proposta?", "Não tenho interesse no produto. Vocês têm um serviço alternativo?",
    "Não precisa me ligar amanhã. Pode mandar os valores por aqui?", "Recebi o e-mail com problema no anexo.", "Sim, quero marcar. Valeu!",
    "Não tenho interesse nesse, mas gostaria de ver outro plano.",
    "Pode explicar como o cliente usa a frase “não tenho interesse” no treinamento?", "Ok.", ""]) {
    assert.equal(closesAutomaticFollowUp(text), false, text);
  }
});

test("customer callbacks preserve the exact time and ignore unrelated text and untrusted media", () => {
  for (const request of ["Me chama amanhã às 15h30.", "Vou pensar. Pode me ligar amanhã às 15h30?", "Vou pensar, me chama amanhã às 15h30",
    "Estou em uma reunião. Pode me ligar amanhã às 15h30?", "Pode me ligar amanhã às 15h30? Hoje não consigo falar.",
    "Agora não posso atender, pode me ligar amanhã às 15h30?"]) {
    assert.equal(customerCallbackTiming(request), "amanha as 15h30", request);
    assert.equal(classifyConversationTurn(request).kind, "customer_callback");
    assert.equal(classifyConversationTurn(request).shouldRetrieveKnowledge, false);
  }
  assert.equal(customerCallbackTiming("Me chama de volta depois do almoço."), "depois do almoco");
  assert.equal(customerCallbackTiming("Pode me chamar de Ana?"), null);
  assert.equal(customerCallbackTiming("Não me chama amanhã."), null);
  assert.equal(customerCallbackTiming("Pode me ligar amanhã às 15h30? Quanto custa a implantação?"), null);
  assert.equal(customerCallbackTiming("Pode me ligar amanhã às 15h30? Não precisa mais me ligar."), null);
  assert.equal(customerCallbackTiming("Pode me ligar amanhã às 15h30? Me liga sexta às 16h."), null);
  assert.equal(hasCustomerCallbackRequest("Pode me ligar amanhã às 15h30? Quanto custa a implantação?"), true);
  assert.equal(hasCustomerCallbackRequest("O que significa “pode me ligar amanhã?” no exemplo?"), false);
  assert.notEqual(classifyConversationTurn("Me chama amanhã.", "image").kind, "customer_callback");
  assert.notEqual(classifyConversationTurn("Vou pensar.", "audio").kind, "decision_pause");
  assert.equal(classifyConversationTurn("Vou pensar.", "audio", true).kind, "decision_pause");
  assert.equal(classifyConversationTurn("Me chama amanhã.", "audio", true).kind, "customer_callback");
});

test("a buyer consulting their team owns the next step unless they ask for help or a callback", () => {
  for (const text of ["Vou falar com a minha sócia e te aviso.", "Preciso alinhar com o financeiro.",
    "A gente vai conversar com nossa equipe. Nós voltamos a falar.", "Pode me dar até sexta pra avaliar?",
    "Me dá dois dias para pensar?", "Vamos falar com nosso sócio e te damos um retorno.",
    "Preciso de um tempo para decidir", "Gostaria de mais tempo para avaliar", "Eu preciso de dois dias para pensar", "Quero mais tempo para avaliar"]) {
    const policy = classifyConversationTurn(text);
    assert.equal(policy.kind, "decision_pause", text);
    assert.equal(policy.maxQuestions, 0);
  }
  const requested = "Vou conversar com minha sócia. Pode me ligar sexta às 15h?";
  assert.equal(classifyConversationTurn(requested).kind, "customer_callback");
  assert.equal(customerCallbackTiming(requested), "sexta as 15h");
  for (const text of ["Vou falar com minha sócia. Pode me enviar o contrato?", "Preciso falar com sua equipe comercial.",
    "Me dá o valor para mostrar ao meu sócio?", "Vou falar com minha sócia. O desconto continua valendo?"]) {
    assert.notEqual(classifyConversationTurn(text).kind, "decision_pause", text);
  }
});

test("repeated questions compare the question itself, excluding recaps of the same topic", () => {
  const previous = "Entendi que sua loja precisa agilizar o atendimento no WhatsApp. Posso te explicar como o Plano Atendimento pode ajudar nisso?";
  const followUp = "Vamos reunir o atendimento no WhatsApp mantendo o número da loja. Quer que eu explique como funciona a implantação do Plano Atendimento?";
  assert.equal(repeatsConversationQuestion(followUp, previous), false);
  assert.equal(repeatsConversationQuestion("Valeu pelo detalhe. Posso te explicar como o Plano Atendimento pode ajudar nisso?", previous), true);
  assert.equal(repeatsConversationQuestion("Você sabe qual o prazo da importação de contatos?", "Qual é o prazo da importação de contatos?"), true);
});

test("transactional facts are identified before the model can improvise them", () => {
  assert.equal(detectVerifiedCommercialFactRequest("Qual o preco desse produto?"), "price");
  assert.equal(detectVerifiedCommercialFactRequest("Tem disponivel a pronta entrega?"), "inventory");
  assert.equal(detectVerifiedCommercialFactRequest("Parcela no cartao?"), "payment");
  assert.equal(detectVerifiedCommercialFactRequest("Qual e o prazo de entrega?"), "delivery");
  assert.equal(detectVerifiedCommercialFactRequest("Como funciona a devolucao?"), "commercial_policy");
  assert.equal(detectVerifiedCommercialFactRequest("Oi, quero entender melhor o servico"), null);
});

test("greetings do not retrieve or pitch the catalog", () => {
  const policy = classifyConversationTurn("Opa");
  assert.equal(policy.kind, "greeting");
  assert.equal(policy.shouldRetrieveKnowledge, false);
  assert.equal(policy.allowCatalog, false);
});

test("a correction resets the previous commercial topic", () => {
  const policy = classifyConversationTurn("Mas eu não pedi consultoria");
  assert.equal(policy.kind, "correction");
  assert.equal(policy.resetCommercialTopic, true);
  assert.equal(policy.shouldRetrieveKnowledge, false);
});

test("conversation requests stay conversational", () => {
  const policy = classifyConversationTurn("Você pode conversar primeiro?");
  assert.equal(policy.kind, "conversation_request");
  assert.equal(policy.shouldRetrieveKnowledge, false);
  assert.equal(policy.mustAcknowledgeFirst, true);
});

test("a direct request for help is not downgraded to an empty greeting", () => {
  const policy = classifyConversationTurn("Oi, preciso de ajuda mas nao sei com quem falar");
  assert.equal(policy.kind, "direct_question");
  assert.equal(policy.shouldRetrieveKnowledge, true);
  assert.equal(policy.maxQuestions, 1);
});

test("explicit product requests may use catalog evidence", () => {
  const policy = classifyConversationTurn("Tem foto e preço desse produto?");
  assert.equal(policy.kind, "product_request");
  assert.equal(policy.shouldRetrieveKnowledge, true);
  assert.equal(policy.allowCatalog, true);
});

test("knowledge retrieval uses a real relevance floor", () => {
  assert.ok(knowledgeScoreThreshold("keyword") > 0.35);
  assert.ok(knowledgeScoreThreshold("hybrid") > 0.35);
  assert.ok(knowledgeScoreThreshold("semantic") > 0.35);
});

test("a correction cannot keep pitching the rejected topic", () => {
  assert.equal(
    enforceConversationTurnPolicy({
      inboundText: "Mas eu não pedi consultoria",
      outboundText: "Nossa consultoria faz um diagnóstico e depois envia uma proposta.",
    }),
    "Você tem razão — eu entendi errado. Vamos deixar isso de lado. Sobre o que você gostaria de conversar?"
  );
});

test("a greeting cannot be turned into an immediate qualification script", () => {
  assert.equal(
    enforceConversationTurnPolicy({
      inboundText: "Opa",
      outboundText: "Para eu te direcionar, qual e o seu nicho e o seu orcamento?",
    }),
    "Oi! Tudo bem? Pode falar — como posso te ajudar?"
  );
});

test("a wellbeing exchange stays relational instead of forcing discovery", () => {
  assert.equal(
    enforceConversationTurnPolicy({
      inboundText: "Tudo bem?",
      outboundText: "Tudo certo. Qual resultado comercial voce quer destravar?",
    }),
    "Tudo certo por aqui 😊 E com você?"
  );
});

test("thanks are acknowledged without another sales question", () => {
  assert.equal(
    enforceConversationTurnPolicy({
      inboundText: "Obrigado",
      outboundText: "Perfeito. Qual o principal gargalo do seu atendimento?",
    }),
    "Imagina! Se precisar, estou por aqui."
  );
});

test("a resposta final mantém no máximo uma pergunta útil", () => {
  assert.equal(
    keepConversationQuestionLimit(
      "Entendi seu momento. Qual é a prioridade agora? Você anuncia onde? Qual é o orçamento?"
    ),
    "Entendi seu momento. Qual é a prioridade agora?"
  );

  const outbound = enforceConversationTurnPolicy({
    inboundText: "Quero organizar meu atendimento",
    outboundText: "Faz sentido. Quantas pessoas atendem hoje? Usa WhatsApp? Já tem CRM?",
  });
  assert.equal((outbound.match(/\?/g) || []).length, 1);
});
