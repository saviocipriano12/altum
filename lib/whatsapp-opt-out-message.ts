const optOutCommand = /^(?:parar|stop|sair|cancelar|remover|descadastrar|pare de mandar)$/;
const unwantedMessages = String.raw`(?:mensagens?|contatos?|avisos?|notificacoes|promocoes|ofertas|propagandas|disparos)(?: (?:automaticas|promocionais|de marketing|de voces|da empresa|por whatsapp|pelo whatsapp|no whatsapp|por aqui|nesse numero|neste numero)){0,2}`;
const stopReceiving = new RegExp(String.raw`^(?:(?:eu )?(?:quero|gostaria de|preciso) )?parar de receber(?: ${unwantedMessages})?$`);
const refuseMessages = new RegExp(String.raw`^(?:eu )?nao (?:quero|desejo|aceito) (?:mais )?receber(?: mais)?(?: ${unwantedMessages})?$`);
const askToStopSending = new RegExp(String.raw`^(?:nao (?:(?:quero|gostaria) que voces? )?(?:me |nos )?(?:mandem?|enviem?|mandar|enviar)|(?:parem?|pode parar) de (?:(?:me|nos) )?(?:mandar|enviar))(?: mais)? ${unwantedMessages}(?: (?:mais|de novo|novamente))?$`);
const removeContact = /^(?:(?:eu )?(?:quero|gostaria de|preciso) |podem? )?(?:(?:remova|remover|tira|tire|tirar) (?:o )?(?:meu contato|meu numero)(?: da lista)?|cancelar (?:a |minha )?inscricao|me (?:descadastra|descadastre|descadastrar|tira|tire|tirar) d(?:a|essa|esta) lista|me descadastr[ae]r?)$/;

function trimCourtesy(text: string) {
  return text.replace(/^por favor(?: |$)| por favor$/g, "").trim();
}

export function isWhatsAppOptOutMessage(value: string) {
  // Quoted instructions and explanations should stay in the conversation.
  const parts = value.replace(/“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*'/g, " ")
    .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .split(/[.!?,;\r\n]+|\b(?:mas|porem)\b/)
    .map(part => trimCourtesy(part.replace(/[^a-z0-9]+/g, " ").trim()))
    .filter(Boolean);
  if (parts.length === 1 && optOutCommand.test(parts[0])) return true;
  return parts.some(part =>
    stopReceiving.test(part) || refuseMessages.test(part) || askToStopSending.test(part) || removeContact.test(part));
}
