// A recurring timetable is evidence about a service. It never proves a booking.
type Source = { content: string; useInAi?: boolean; availability?: string | null };
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const subject = /\b(?:aulas?|cursos?|turmas?|treinos?|oficinas?|sessoes|sessao|funcionamento|expediente)\b/;
const weekdays = /\b(segundas?|tercas?|quartas?|quintas?|sextas?|sabados?|domingos?)\b/g;
const hours = /\b([01]?\d|2[0-3])(?:h(?:oras?)?|:([0-5]\d))([0-5]\d)?\b/g;

export function claimsBooking(text: string) {
  return fold(text).split(/[.!;\n]|\b(?:mas|porem)\b/).some(part => {
    if (part.trim().endsWith("?") || /\b(?:precisa|deve|pode|vai|devera) ser (?:confirmad|agendad|marcad|reservad)[oa]\b/.test(part)) return false;
    const clause = part;
    if (/\b(?:nao|nunca|ainda falta|sem confirmacao|se for|quando for)\b/.test(clause)) return false;
    return /\b(?:agendei|marquei|reservei|agendamos|reservamos)\b/.test(clause) ||
      /\b(?:aula|consulta|visita|sessao|reuniao|horario|reserva|agendamento|avaliacao|vaga|entrevista|atendimento)\b.{0,55}\b(?:agendad|marcad|reservad|confirmad)[oa]\b/.test(clause) ||
      /\b(?:ficou|esta|ta|deixei|foi|tudo)\s+(?:agendad|marcad|reservad)[oa]\b/.test(clause);
  });
}

function schedule(value: string) {
  const s = fold(value);
  return {
    days: [...s.matchAll(weekdays)].map(m => m[1].replace(/s$/, "")),
    times: [...s.matchAll(hours)].map(m => Number(m[1]) * 60 + Number(m[2] || m[3] || 0)),
  };
}

export function timetableVerdict(text: string, inbound: string, sources: readonly Source[] = []) {
  const claim = schedule(text);
  const scope = fold(text + " " + inbound);
  if (!subject.test(scope) && !/\b(?:online ao vivo|aos domingos|horario das aulas|outros dias|dias e horarios?)\b/.test(scope)) return null;
  if (!claim.times.length && !claim.days.length) return null;
  if (text.trim().endsWith("?") && !/[.!]\s/.test(text.trim())) return null;
  if (claimsBooking(text)) return false;
  const candidates = sources.filter(s => s.useInAi !== false && s.availability !== "paused")
    .flatMap(s => fold(s.content).split(/(?<=[.!?])|\n/))
    .filter(line => !line.trim().endsWith("?"))
    .filter(line => subject.test(line) && !/\b(?:nao|exceto|indisponivel|cancelada|suspensa)\b/.test(line))
    .filter(line => schedule(line).times.length || schedule(line).days.length);
  // Never assemble a weekday from one course and a time from another.
  if (new Set(candidates.map(line => line.trim())).size !== 1) return false;
  const source = schedule(candidates[0]);
  if (claim.days.some(day => !source.days.includes(day))) return false;
  if (claim.times.length && claim.times.join() !== source.times.join()) return false;
  if (/\bonline\b/.test(fold(text)) && !/\bonline\b/.test(candidates[0])) return false;
  if (/\bpresencial\b/.test(fold(text)) && !/\bpresencial\b/.test(candidates[0])) return false;
  return true;
}

// Opening a link is not evidence of an order, enrollment or charge.
// Use the named authority only when the business explicitly publishes it.
export function enrollmentAfterLink(inbound: string, previous: string, sources: readonly Source[] = []) {
  const question = fold(inbound);
  const linkAlone=/^(?:o )?link (?:ja )?(?:vale como|confirma|garante) (?:a )?(?:matricula|inscricao)[?! .]*$/.test(question);
  if (!linkAlone && (!/\b(?:inscricao|matricula|matriculad[oa]|inscrit[oa])\b/.test(question) ||
      !/\b(?:confirm\w*|garant\w*|efetiv\w*|inscrit[oa]|matriculad[oa])\b/.test(question) ||
      !/\b(?:abri|abrir|aberto|abriu|cliquei|clicar|acessar|acessei|entrar|entrei)\b/.test(question) ||
      !/\blink\b/.test(question + " " + fold(previous)) ||
      /\b(?:paguei|comprei|finalizei|conclui|debito|cobrad[oa])\b/.test(question))) return null;
  const authorities = new Set<string>();
  for (const source of sources) {
    if (source.useInAi === false || source.availability === "paused") continue;
    for (const sentence of fold(source.content).split(/(?<=[.!?])|\n/)) {
      if (sentence.includes("?") || /\b(?:nao|exceto|se|apenas quando)\b/.test(sentence)) continue;
      const match = sentence.match(/^\s*(?:a |nossa )?(equipe|secretaria|coordenacao)\s+confirma\s+(?:as? )?(?:inscricoes|inscricao|matriculas?)\b/);
      if (match) authorities.add(match[1]);
    }
  }
  const authority = authorities.size === 1 ? [...authorities][0] : null;
  return "Só abrir o link não confirma a inscrição. " + (authority
    ? "A confirmação é feita pela " + (authority === "coordenacao" ? "coordenação" : authority) + "."
    : "Ainda não tenho confirmação da sua matrícula.");
}

// Price of a trial and authority to arrange it are separate facts. Neither
// proves that this customer has a slot. Reject conflicting or qualified terms.
export function trialLessonPolicy(inbound: string, sources: readonly Source[] = []) {
  const question = fold(inbound);
  const trial = /\baula (?:experimental|de teste|de demonstracao)\b/;
  if (!trial.test(question) || !/\b(?:sem pagar|preciso pagar|tem custo|paga|gratis|gratuita|valor|custa|preco)\b/.test(question)) return null;
  const lines = sources.filter(s=>s.useInAi !== false && s.availability !== "paused")
    .flatMap(s=>fold(s.content).split(/(?<=[.!?])|\n/))
    .filter(sentence=>trial.test(sentence));
  if (!lines.length || !lines.every(line => /\b(?:gratis|gratuita|sem custo)\b/.test(line)
    && !/\?|r\$|\d|\b(?:nao|se|para|exceto|mediante|condicionada|depende|ate|desde|quando|quem|alunos|clientes|apenas|mas)\b/.test(line))) return null;
  const owners = new Set(lines.map(line=>line.match(/\bhorario (?:e )?confirmado (?:somente |so )?pela (secretaria|equipe|recepcao)\b/)?.[1]));
  const owner = owners.size === 1 && [...owners][0];
  return "A aula experimental é gratuita." + (owner ? " A " + (owner === "recepcao" ? "recepção" : owner) + " confirma o horário." : "");
}

// A request to verify a service policy doesn't imply a product lookup.
// Only emit bounded facts from unambiguous, active statements.
export function publishedLessonTerms(inbound: string, sources: readonly Source[] = []) {
  const question = fold(inbound);
  if (/\b(?:substitui\w*|equivale|dispensa|vale como|conta como|em vez de|obrigatori[ao])\b/.test(question)) return null;
  const wantsRecording = /\b(?:gravacao|gravadas?|rever|assistir depois|ver depois)\b/.test(question);
  const wantsMaterial = /\bmaterial\b/.test(question);
  if (wantsRecording === wantsMaterial || /\b(?:link|reembolso|boleto|cartao|pagamento|desconto)\b/.test(question)) return null;
  const relevant = wantsRecording ? /\b(?:gravacoes|gravacao|gravadas?)\b/ : /\bmaterial\b/;
  const lines = new Set(sources.filter(s=>s.useInAi !== false && s.availability !== "paused")
    .flatMap(s=>fold(s.content).split(/(?<=[.!?])|\n/)).map(line=>line.trim()).filter(line=>relevant.test(line)));
  if (lines.size !== 1) return null;
  const [line] = lines;
  if (wantsMaterial && /^(?:o )?material digital (?:esta |ja esta |e )?incluido(?: no curso)?[.!]?$/.test(line))
    return "O material digital já está incluído.";
  const duration = line.match(/^(?:as )?(?:aulas gravadas|gravacoes) (?:ficam |estao )?disponiveis por ([1-9]\d{0,2}) dias[.!]?$/);
  return duration ? "As aulas gravadas ficam disponíveis por " + duration[1] + " dias." : null;
}

/** A published recurring schedule can answer an introduction without inviting
 * a checkout. Return the one matching source sentence, never a guessed offer. */
export function publishedScheduleIntro(draft:string, inbound:string, sources:readonly Source[] = []) {
  if (/[?]/.test(inbound) || /\b(?:preco|valor|custa|pagar|link|marcar|cancelar|inscricao|comprar|agendar|matricula|vaga|estoque|reserva)\b/.test(fold(inbound))) return null;
  const matches=new Set<string>();
  for(const source of sources) {
    if(source.useInAi===false || source.availability==="paused") continue;
    for(const sentence of source.content.split(/(?<=[.!?])|\n/)) {
      const line=sentence.trim();
      const name=fold(line).match(/^(?:o |a )?(?:curso|aula|oficina|treino|turma) (.{3,65}?) (?:e|acontece|ocorre) /)?.[1];
      if(!name || !fold(draft).includes(name) || !name.split(/\s+/).some(w=>w.length>=5 && fold(inbound).includes(w))) continue;
      if(line.length>220 || /https?:|R\$|\b(?:reais|gratis|reserva|matricula|inscricao|vaga|desconto|garantia)\b/i.test(fold(line))) continue;
      if(timetableVerdict(line,inbound,sources)===true) matches.add(line);
    }
  }
  return matches.size===1 ? [...matches][0] : null;
}
