import { splitConversationSentences } from "./conversation-policy";

const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const credential = /\b(?:senhas?|codigos? de (?:acesso|login|verificacao|autenticacao))\b/;

export function mentionsPaymentSecrets(text: string) {
  return /\b(?:cvv|codigo de seguranca|numero completo do cartao|cartao completo)\b/.test(normalize(text));
}

/** Access guidance can mention a password. Asking the person to disclose one cannot. */
export function solicitsAccessCredential(text: string) {
  return splitConversationSentences(normalize(text)).some(sentence => sentence.split(/[,;]|\b(?:mas|porem)\b/).some(clause => {
    if (!credential.test(clause)) return false;
    const requests = clause.matchAll(/\b(?:envie|enviar|mande|mandar|informe|informar|passe|passar|forneca|fornecer|compartilhe|compartilhar|digite|digitar|cole|colar|diga|dizer|confirme|confirmar|escreva|escrever|preciso|precisamos|qual)\b/g);
    for (const request of requests) {
      const after = clause.slice(request.index! + request[0].length);
      const before = clause.slice(0, request.index!);
      if (!credential.test(after)) continue;
      if (/\b(?:nao|nunca|jamais|nem)(?:\s+(?:precisa|precisam|deve|devem|posso|podemos|pode|podem|e necessario|e preciso|e para|e recomendado|necessita|necessitam))?(?:\s+(?:me|nos|aqui))?\s*$/.test(before)) continue;
      return true;
    }
    return false;
  }));
}

export function disclosesAccessCredential(text: string, educationalGuidance = false) {
  const value = normalize(text);
  for (const statement of value.matchAll(/\b(?:(?:minha|nossa|sua|a)\s+)?senha(?:\s+(?:temporaria|nova))?\s*(e\s+|:|=)\s*(\S+)/g)) {
    if (educationalGuidance && statement[1].trim() === "e" && /^(?:pessoal|individual|confidencial|intransferivel|secreta|privada|protegida)[.!?,;]?$/.test(statement[2])) continue;
    return true;
  }
  return /\b(?:(?:meu|o)\s+)?codigo de (?:acesso|login|verificacao|autenticacao)\s*(?:e\s+|:|=)\s*\S+/.test(value);
}

export function offersOrDisclosesAccessCredential(text: string) {
  return disclosesAccessCredential(text) || /\b(?:posso|vou|quer que eu)\s+(?:(?:te|lhe)\s+)?(?:enviar|mandar|passar|informar|compartilhar)\b.{0,55}\b(?:senha|codigo de (?:acesso|login|verificacao|autenticacao))\b/.test(normalize(text));
}
