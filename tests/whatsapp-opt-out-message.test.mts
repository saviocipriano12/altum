import assert from "node:assert/strict";
import test from "node:test";
import { isWhatsAppOptOutMessage } from "../lib/whatsapp-opt-out-message.ts";

test("WhatsApp accepts standalone commands and direct requests to stop sending messages", () => {
  for (const message of [
    "PARAR", "STOP", "Sair!", "Cancelar", "Remover", "Descadastrar", "Por favor, parar",
    "Não me mande mais mensagens.", "Obrigada, mas não me enviem mais mensagens por aqui.",
    "Eu não quero mais receber mensagens.", "Não quero que vocês me mandem mais mensagens.",
    "Preciso parar de receber promoções no WhatsApp.", "Pare de me mandar mensagens, por favor.",
    "Remova meu contato da lista.", "Pode tirar meu número da lista?", "Me tira dessa lista!",
    "Quero cancelar minha inscrição.", "Gostaria de me descadastrar da lista.",
  ]) assert.equal(isWhatsAppOptOutMessage(message), true, message);
});

test("WhatsApp keeps conversations open for quoted commands, another channel and scheduling requests", () => {
  for (const message of [
    "Meu cliente falou: “parar de receber mensagens”. Como posso configurar isso?",
    "O que significa parar de receber mensagens?", 'O botão diz "PARAR".',
    "A instrução é: não quero receber mensagens.",
    "Não quero receber a proposta por e-mail, pode mandar por aqui?",
    "Não me mande mensagens por e-mail.", "Não me mande mensagem agora, pode ser amanhã?",
    "Não quero parar de receber mensagens.", "Quero cancelar a reunião.",
    "Tem como parar de receber as cobranças deste pedido?", "Eu já recebi, obrigado.",
    "Será que preciso remover meu contato antigo antes de trocar o número?",
    "Não me procure amanhã. Me chame sexta às 15h.", "",
  ]) assert.equal(isWhatsAppOptOutMessage(message), false, message);
});
