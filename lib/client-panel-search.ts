import { commercialHref, commercialRecordId } from "./client-commercial-navigation";
import { getPipelineStageLabel } from "./pipeline";

export type PanelSearchResponse = {
  tenantId?: string;
  leads?: Array<{ id: string; name: string; opportunityTitle?: string; email?: string; phone?: string; stage?: string }>;
  chats?: Array<{ id: string; contactName: string; contactPhone?: string; preview?: string }>;
  budgets?: Array<{ id: string; title: string; leadId?: string; leadName?: string; status?: string }>;
  finance?: Array<{ id: string; description: string; leadId?: string; leadName?: string; status?: string; type?: string }>;
  tasks?: Array<{ id: string; title: string; leadId?: string; leadName?: string; status?: string }>;
  orders?: Array<{ id: string; orderNumber: string; customerName: string; leadId?: string; status?: string }>;
};

type SearchItem = { id: string; label: string; hint?: string; href: string };
type SearchGroup = { label: string; items: SearchItem[] };

export function panelSearchHref(path: string, tenantId: string) {
  if (path !== "/cliente/painel" && !/^\/cliente\/painel(?:[/?#])/.test(path)) return null;
  const base = "https://cyprian.invalid";
  const url = new URL(path, base);
  if (url.origin !== base || !/^\/cliente\/painel(?:\/|$)/.test(url.pathname)) return null;
  url.searchParams.set("tenantId", tenantId);
  return `${url.pathname}${url.search}${url.hash}`;
}

function withRecord(path: string, key: string, id: string) {
  const recordId = commercialRecordId(id);
  if (!recordId) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ [key]: recordId })}`;
}

function listHint(...parts: Array<string | undefined>) {
  return parts.filter(Boolean).join(" · ");
}

export function panelSearchGroups(data: PanelSearchResponse | null, canViewOrders: boolean) {
  if (!data) return [];
  const groups: SearchGroup[] = [
    { label: "Clientes e oportunidades", items: (data.leads ?? []).map(item => ({
      id: item.id, label: listHint(item.name, item.opportunityTitle),
      hint: listHint(item.email || item.phone, getPipelineStageLabel(item.stage || "captado")),
      href: commercialHref("crm", { leadId: item.id }),
    })) },
    { label: "Conversas", items: (data.chats ?? []).map(item => ({
      id: item.id, label: item.contactName || "Conversa", hint: listHint(item.contactPhone, item.preview),
      href: commercialHref("inbox", { chatId: item.id }),
    })) },
    { label: "Propostas", items: (data.budgets ?? []).map(item => ({
      id: item.id, label: item.title, hint: listHint(item.leadName, item.status),
      href: withRecord(commercialHref("proposals", { leadId: item.leadId }), "recordId", item.id),
    })) },
    { label: "Cobranças", items: (data.finance ?? []).map(item => ({
      id: item.id, label: item.description, hint: listHint(item.leadName, item.type, item.status),
      href: withRecord(commercialHref("proposals", { leadId: item.leadId, salesTab: "finance" }), "recordId", item.id),
    })) },
    { label: "Retornos", items: (data.tasks ?? []).map(item => ({
      id: item.id, label: item.title, hint: listHint(item.leadName, item.status === "done" ? "Concluído" : "Pendente"),
      href: commercialHref("agenda", { leadId: item.leadId, taskId: item.id, view: "returns" }),
    })) },
    { label: "Pedidos", items: (data.orders ?? []).filter(item => item.leadId || canViewOrders).map(item => ({
      id: item.id, label: `Pedido ${item.orderNumber}`, hint: listHint(item.customerName, item.status),
      href: item.leadId ? commercialHref("crm", { leadId: item.leadId }) : "/cliente/painel/configuracoes/integracoes?aba=pedidos",
    })) },
  ];
  return groups.filter(group => group.items.length);
}
