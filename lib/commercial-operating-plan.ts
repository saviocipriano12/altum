export const commercialSegments = [
  { id: "retail", label: "Loja física ou online" },
  { id: "real_estate", label: "Imobiliária" },
  { id: "services", label: "Serviços" },
  { id: "other", label: "Outra operação" },
] as const;

export const commercialOfferSteps = [
  { id: "checkout", label: "Link de compra" },
  { id: "appointment", label: "Agendamento ou visita" },
  { id: "proposal", label: "Proposta" },
  { id: "human_handoff", label: "Atendimento pela equipe" },
] as const;

export type CommercialSetup = {
  name: string;
  segment: typeof commercialSegments[number]["id"];
  entry: "agent" | "human";
  handoffUserId: string;
  responseMode: "review" | "automatic";
  shopify: boolean;
  knowledge: Array<{ documentId: string; type: "faq" | "policy" }>;
  offers: Array<{ documentId: string; allowedNextSteps: Array<typeof commercialOfferSteps[number]["id"]> }>;
  intake: Array<{ label: string; question: string }>;
  clarification: string;
};

export type CommercialPlanSummary = {
  versionId: string;
  name: string;
  businessType: string;
  entry: "agent" | "human" | null;
  responseMode: "review" | "automatic" | null;
  roles: string[];
};

export type CommercialHandoffDestination = { userId: string; channelId: string; phone: string };

export type CommercialCrmFieldGroup = {
  caseId: string;
  updatedAtMs: number;
  fields: Array<{ key: string; label: string; value: string; source: "customer" | "team"; revision: number }>;
};

export type CommercialCrmFieldRevision = { revision: number; value: string;
  source: "customer" | "team"; actorName: string | null; updatedAtMs: number };

export type CommercialSetupState = {
  tenantId: string;
  activeRevision: number;
  execution: "active" | "suspended" | null;
  activePlan: CommercialPlanSummary | null;
  draft: { revision: number; plan: CommercialPlanSummary; form: CommercialSetup } | null;
  people: Array<{ id: string; name: string }>;
  sources: Array<{ id: string; name: string; type: "faq" | "policy" | "catalog" }>;
  handoffNotification: { revision: number; destination: CommercialHandoffDestination | null;
    channels: Array<{ id: string; name: string }> };
  review: { ready: boolean; blockers: Array<{ code: string; detail: string }> } | null;
};
