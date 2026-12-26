import { trialLessonPolicy } from "./service-evidence";

const fold=(text:string)=>text.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/\s+/g," ").trim();
type SpeechTurn = {sender:string;text:string;type?:string};

// Scope quoted speech to the count requested by the last client instruction.
// A new text, another subject, or extra clips ends the exercise.
export function exerciseTask(history: readonly SpeechTurn[], type:string, trusted:boolean){
  if (type!=="audio" || !trusted) return false;
  let spoken=0;
  for (const t of history.slice(-6).reverse()){
    if(t.sender!=="client")continue;
    if(t.type==="audio"){spoken++;continue}
    const request=fold(t.text);
    if(!/\b(?:exemplos?|exercicios?|trein[oa]|testar)\b/.test(request) ||
       !/\b(?:assunto|tema|palavra|resuma|resumo)\b/.test(request) ||
       !/\b(?:audios?|gravacoes|gravacao|frases?)\b/.test(request))return false;
    if (spoken>=(/\b(?:duas|dois|2)\b/.test(request)?2:1)) return false;
    return /\bpalavra\b/.test(request) ? "word" : "topic";
  }
  return false;
}

export function quotedExercise(history: readonly SpeechTurn[], type:string, trusted:boolean){
  return Boolean(exerciseTask(history,type,trusted));
}

// Ignore a price mention only for a non-commercial summary of a quoted
// statement. Never exempt a question, a payment instruction, or a quotation.
export function quotedNarrative(quoted:boolean,inbound:string){
  const text=fold(inbound);
  return quoted && !/[?]|r\$|\b(?:qual|quanto|quais|quero|preciso|comprar|pagar|pagamento|boleto|pix|pedido|manda|confirma|cancelar|estorno|custa|desconto|orcamento|estoque|prazo)\b/.test(text)
    && /\b(?:incluid[oa]s?|aparece|consta|estava|foi|ficou|mudou)\b/.test(text)
    && /\b(?:no preco|do preco|os precos|o preco|ao preco)\b/.test(text);
}

// A future example contains no actual audio yet. Never say we heard it.
export function waitingForExample(text:string){
  const value=fold(text);
  if (!/^vou (?:te )?(?:mandar|enviar) (?:uma?|duas?|dois) (?:frases?|audios?|gravacoes|gravacao)(?: em portugues)?[.,!] /.test(value)
    || !/\b(?:palavra|tema|assunto)\b/.test(value)
    || !/\b(?:me diga|me diz|resuma|diga)\b/.test(value)
    || /[?":\d]|r\$|\b(?:quanto|pagamento|pedido|preco|compra|pix|atendente|cancelar|agendar|reembolso|valor|link|prazo|antes|mas|tambem)\b/.test(value))return null;
  return /\b(?:duas|dois)\b/.test(value) ? "Pode mandar os dois exemplos." : /\bfrase\b/.test(value) ? "Pode mandar a frase." : "Pode mandar o áudio.";
}

export function simplePixQuestion(text:string){
  return /^(?:(?:sabe se|voces|ai) )?(?:aceitam?|da (?:pra|para) pagar|(?:eu )?posso pagar|tem (?:a opcao de )?pagamento) (?:com |via |por |no )?pix[?.! ]*$/.test(fold(text));
}

export function verifiedTrialQuestion(text:string,sources:Parameters<typeof trialLessonPolicy>[1]){
  const question=fold(text);
  if (!/\baula (?:experimental|de teste|de demonstracao)\b/.test(question) ||
      !/\b(?:quanto custa|e gratuita|e gratis|tem custo|preciso pagar|sem pagar)\b/.test(question) ||
      /\b(?:curso|pacote|plano|mensalidade|marcar|quando|onde|horario|inscricao|paguei|compra|contrato|link|quero|ja|depois|desconto|se nao|cancelar|particular|grupo)\b/.test(question)) return null;
  return trialLessonPolicy(text,sources);
}
