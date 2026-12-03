"use client";

import type { ReactNode } from "react";
import {
  CrmHero,
  type CrmRouteLabel,
} from "@/app/cliente/painel/components/crm-workspace";

type OpportunitiesView = "list" | "kanban" | "agenda" | "proposals";

const viewMeta: Record<
  OpportunitiesView,
  { route: CrmRouteLabel; title: string; description: string }
> = {
  list: {
    route: "Lista",
    title: "Clientes & Negócios",
    description: "Base ativa de contatos, qualificação e próximas ações comerciais.",
  },
  kanban: {
    route: "Funil",
    title: "Funil de Vendas",
    description: "Negociações por etapa com valores e avanço rápido.",
  },
  agenda: {
    route: "Retornos",
    title: "Retornos Comerciais",
    description: "Acompanhamentos agendados e tarefas pendentes por cliente.",
  },
  proposals: {
    route: "Propostas",
    title: "Propostas & Cobranças",
    description: "Orçamentos enviados, aprovações e geração de cobrança.",
  },
};

export function ClientOpportunitiesHeader({
  activeView,
  action,
}: {
  activeView: OpportunitiesView;
  action?: ReactNode;
}) {
  const meta = viewMeta[activeView];
  return (
    <CrmHero
      active={meta.route}
      title={meta.title}
      description={meta.description}
      action={action}
    />
  );
}
