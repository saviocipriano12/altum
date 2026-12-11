export const crmQualificationFields = [
  { key: "servico_interesse", fact: "serviceInterest", label: "Interesse" },
  { key: "necessidade", fact: "need", label: "Necessidade" },
  { key: "objetivo_principal", fact: "primaryGoal", label: "Objetivo" },
  { key: "orcamento", fact: "budgetBand", label: "Orçamento" },
  { key: "urgencia", fact: "urgency", label: "Urgência" },
  { key: "prazo", fact: "deadline", label: "Prazo" },
  { key: "decisor", fact: "decisionMaker", label: "Decisor" },
  { key: "objecao_principal", fact: "dominantObjection", label: "Objeção" },
  { key: "email_para_minuta", fact: "contractEmail", label: "E-mail para minuta" },
] as const;

export type CrmQualificationFieldKey = (typeof crmQualificationFields)[number]["key"];
