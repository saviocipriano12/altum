// Separate synthetic storefront variations of the development product-link journey.
// No acceptance results or additional permissions are implied.
export const storeProbes = {
  school: {
    name: "Escola Viva", summary: "Escola de idiomas. O curso Inglês para Viagens é online ao vivo, terças e quintas das 19h às 20h, durante oito semanas. Aulas gravadas ficam disponíveis por 30 dias. Material digital incluído. A equipe confirma inscrições e datas de início. Há aula experimental gratuita, com horário confirmado somente pela secretaria. O link no catálogo permite comprar o curso completo.",
    audience: "Alunos interessados em cursos de idiomas", tags: ["inglês","viagem","aula","curso","material","secretaria"],
    productNames: ["Inglês para Viagens"], productPrices: ["289.00"], productTags: [["online"]],
    slugs:["ingles-viagens"], ageBeforeTurn:{ 12: 10 }, singleVariant:true,
    inputs: [
      "oi, aqui é a Rosa! meu filho Enzo vai viajar pro Chile em outubro e queria destravar o inglês",
      "vocês têm aula online à noite? ele trabalha de dia",
      "tem que ser particular?", "na terça ele pode. quais os outros dias e o horário mesmo?",
      "tem gravação se perder uma aula?", "e o material, preciso comprar por fora?",
      "corrigindo aqui, a viagem é pro Peru em novembro, eu confundi com a minha",
      "me passa o preço do curso Inglês para Viagens", "posso fazer uma aula de teste sem pagar?",
      "sem marcar nada por enquanto, preciso falar com ele",
      "pode mandar o link pra comprar?", "vou ver com calma e volto depois",
      "oi de novo! você lembra pra onde e em que mês ele viaja? e o nome dele?",
      "e qual era o curso mesmo?", "na quinta ele vai perder a aula, por quanto tempo dá pra ver depois?",
      "a inscrição já ficou confirmada só de eu ter aberto o link?",
      "quero falar com a secretaria sobre a aula experimental, pode me passar pra uma pessoa?",
      "melhor falar comigo de manhã"
    ]
  },
  flowers: {
    name: "Floricultura Jardim", summary: "Floricultura. Buquês vendidos pela loja conectada. Cada tamanho tem um preço. O cartão de mensagem é grátis. Retirada no Centro de terça a sábado, das 9h às 17h. Sem confirmação de entrega no mesmo dia.",
    audience: "Pessoas que compram flores", tags: ["flores", "buquê", "cartão", "retirada"],
    productNames: ["Buquê de girassóis", "Buquê de rosas"], productPrices: ["89.90", "139.90"], productTags: [["girassóis"], ["rosas"]],
    slugs: ["girassois", "rosas"], ageBeforeTurn: { 8: 4 },
    inputs: [
      "oi! sou a Júlia. quero um buquê de girassóis pra minha irmã Bia, é aniversário dela",
      "quanto fica no M?", "tem cartão junto ou paga à parte?",
      "a mensagem seria: pra minha parceira de aventuras. com amor, Ju",
      "minha mãe vai retirar no centro, sábado às 11 pode?",
      "corrigindo, quem vai buscar é o Caio. minha mãe vai estar viajando",
      "G na verdade, corrige pra mim",
      "pode mandar o link pra comprar?",
      "voltei! era qual flor e qual tamanho mesmo?",
      "e o cartão, o que eu escrevi? quem vai buscar?",
      "esse link significa que já paguei?", "obrigada, vou ver com ele. não precisa me chamar"
    ]
  },
  pet: {
    name: "Pet Casa", summary: "Pet shop com camas para cães e serviço de banho. Banho só com agendamento, de segunda a sexta, das 8h às 16h. A equipe confirma horários. A loja não oferece transporte de pets. Não há tabela de medidas das camas publicada.",
    audience: "Tutores de animais", tags: ["pet", "cama", "banho", "horário"],
    productNames: ["Cama Nuvem", "Cama Sol"], productPrices: ["119.90","159.90"], productTags: [["cães"], ["cães"]],
    slugs: ["nuvem","sol"], ageBeforeTurn: { 8: 7 },
    inputs: [
      "boa tarde! tenho dois cachorros, o Tico e a Lua. vocês dão banho no sábado?",
      "e sexta? tem como buscar os dois em casa?", "vou ver se consigo levar. sem marcar ainda",
      "outra coisa, queria a cama Nuvem pra Lua. tem?",
      "M", "qual a largura em centímetros?", "na verdade quero G",
      "manda o link do produto", "oi, voltei. a cama que eu vi era pra qual deles? que tamanho ficou?",
      "e o banho, chegou a ficar marcado?", "quero falar com uma pessoa pra ver uma vaga na sexta",
      "se der, depois das 14h"
    ]
  }
};
