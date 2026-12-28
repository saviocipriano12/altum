/** Optional storefront reception. It cannot pick a product or authorize an action. */
type ReceptionInput = {
  brand: string;
  agent: string;
  timeZone?: string;
  now: Date;
  inbound: string;
  previousReply?: string;
  recentReplies?: string[];
  lastReplyAt?: Date | null;
  preferredName?: string;
  displayName?: string;
};

function fold(s:string) {
  return s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[!.,?…]+/g," ").replace(/\s+/g," ").trim();
}

export function localGreeting(now: Date, timeZone = "America/Sao_Paulo") {
  try {
    const hour = Number(new Intl.DateTimeFormat("pt-BR", {hour:"2-digit",hourCycle:"h23",timeZone}).format(now));
    return hour < 5 || hour >= 18 ? "Boa noite" : hour < 12 ? "Bom dia" : "Boa tarde";
  } catch { return "Olá"; }
}

function firstName(value = "") {
  const name = value.trim();
  if (!/^\p{L}[\p{L}'’-]{1,29}(?: +\p{L}[\p{L}'’-]{0,29}){0,3}$/u.test(name) ||
      /\b(?:cliente|contato|visitante|lead|comprador|agente|equipe|comercial|empresa|usuario|whatsapp|suporte|loja|vendas|atendimento|admin|ltda|multimarcas|teste|anonimo|nao|prefiro|pode|quero|preciso|sim|oi|ola|bom|boa|tudo|camisa|tamanho|time|pix|galo|flamengo|cruzeiro|corinthians|palmeiras|vasco|atletico|gg|pp|xg|xl)\b/.test(fold(name))) return "";
  const word = name.split(/\s/)[0];
  return word[0].toLocaleUpperCase("pt-BR")+word.slice(1).toLocaleLowerCase("pt-BR");
}

export function salesReception(input: ReceptionInput) {
  const agent=firstName(input.agent);
  if (!agent || !/^[\p{L}\d][\p{L}\d .&'-]{1,49}$/u.test(input.brand)) return null;
  const text = input.inbound.trim();
  const value = fold(text.replace(/[👋😊🙂🙏🏻🏼🏽🏾🏿]/gu,""));
  const greetingOnly = /^(?:(?:oi+|ola+|opa|oie+|e ai) )?(?:oi+|ola+|opa|oie+|e ai|bom dia|boa tarde|boa noite|tudo bem|tudo bom|tudo certo)(?: tudo (?:bem|bom|certo))?$/;
  const identity = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite) )?(?:qual (?:e )?(?:o )?(?:seu|teu) nome|como (?:voce|vc) se chama|quem (?:e )?(?:voce|vc)|com quem (?:eu )?(?:falo|estou falando)|(?:voce|vc) (?:e )?(?:um |uma )?(?:robo|ia|humana?|humano|pessoa))$/;
  const recent = !!input.previousReply && (!input.lastReplyAt || input.now.getTime()-input.lastReplyAt.getTime()<24*3600000);
  const asked = recent && /\bcomo (?:eu )?posso te chamar\b/.test(fold(input.previousReply || ""));
  const intro = text.match(/^(?:(?:oi|olá|ola|bom dia|boa tarde|boa noite)[!,.\s]+)?(?:meu nome [ée]|me chamo|pode me chamar de|sou [oa]|eu sou(?: [oa])?) +([\p{L}'’-]+(?: +[\p{L}'’-]+){0,2}?)(?= +(?:e |quero |preciso |gostaria |busco )|[,!.\n]|$)/iu);
  const onlyIntro = intro && !text.slice(intro[0].length).replace(/[\s!.,]/g,"");
  // A free-form answer to a name prompt may also be a club, size or product.
  // Only persist an explicit self-introduction. A bare name is a courtesy for this turn.
  const stated = firstName(intro?.[1]);
  const courtesy = asked && !/^(?:santos|bahia|botafogo|fluminense|internacional|gremio|brasil|sport|fortaleza|preco|valor|qual|foto|fotos|uniforme|camiseta|masculina|feminina|infantil|titular|reserva|obrigad[oa]|depois|agora|claro|ola|blz|opa|outro|outra|azul|verde|preta|branca)$/.test(value) && /^\p{Lu}[\p{Ll}'’-]{1,25}[!.]?$/u.test(text) ? firstName(text.replace(/[!.]$/,"")) : "";
  const known = stated || firstName(input.preferredName) || firstName(input.displayName);
  const name = known || courtesy;
  const greeting = localGreeting(input.now,input.timeZone);
  const hello = greeting+(name ? ", "+name : "")+"!";
  const who = "Sou a "+agent+", assistente virtual da "+input.brand+".";
  const again = recent && [input.previousReply || "", ...input.recentReplies || []].some(reply => fold(reply).includes("sou a "+fold(agent)));
  const welcome = hello+(again ? "" : " "+who);
  const discover = "Está procurando alguma camisa em especial?";
  const productStart = !recent || (!again && /^(?:oi|ola|bom dia|boa tarde|boa noite) /.test(value) &&
    !!input.lastReplyAt && input.now.getTime()-input.lastReplyAt.getTime() >= 20*60_000);
  let reply = "";
  let askName = false;
  if (greetingOnly.test(value)) {
    askName = !known && !recent;
    const answer = /\btudo (?:bem|bom|certo)\b/.test(value) ? " Tudo bem por aqui!" : "";
    reply = welcome+answer+"\n\n"+(askName ? "Como posso te chamar?" : recent ? "Como posso te ajudar?" : discover);
  } else if (identity.test(value)) {
    const next = recent && /link (?:para|pra) comprar/i.test(input.previousReply || "")
      ? "Se quiser, te mando o link dessa camisa no tamanho que você escolheu."
      : recent ? "Como posso te ajudar?" : discover;
    reply = (recent ? "" : hello+" ")+who+"\n\n"+next;
  } else if ((stated && onlyIntro) || courtesy) {
    reply = "Prazer, "+name+"!"+(recent ? "" : " "+who)+"\n\n"+discover;
  } else if (asked && /^(?:nao|prefiro nao (?:dizer|falar|informar)|sem nome|nao quero (?:dizer|falar|informar))$/.test(value)) {
    reply = "Sem problema! "+discover;
  }
  return { reply, askName, stated, known, greeting, welcome, productStart, agent };
}
