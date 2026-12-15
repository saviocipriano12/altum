"use client";

import Link from "next/link";
import { Dispatch, SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RefreshCw,
  Loader2,
  MoveDown,
  MoveUp,
  Plus,
  Save,
  Search,
  Trash2,
  Workflow,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  CardTitle,
  ClientActionButton,
  MetricCard,
  PanelCard,
  StateBadge,
} from "@/app/cliente/painel/components/ui";
import { getPipelineStageLabel, type PipelineStageDefinition } from "@/lib/pipeline";
import { useTenantPipeline } from "../hooks/use-tenant-pipeline";
import { TenantPipelineNotice } from "../components/tenant-pipeline-notice";
import { AutomationStageFilters } from "./automation-stage-filters";
import { getBusinessProfile, type BusinessProfileId } from "@/lib/business-profiles";
import type { TenantAutomationActionType } from "@/lib/server/automations";
import { AUTOMATION_ACTION_LIMIT, automationActivation, automationFieldNumber, automationSearchText, isActiveAutomation, automationPipelineIssues, automationTemplateStageFilter } from "@/lib/client-automation-rules";
import { fetchInboxJson } from "@/lib/inbox-request";
import { automationAttemptRequest, finishAutomationAttempt, readAutomationAttempt, rememberAutomationAttempt, type AutomationSaveAttempt } from "@/lib/client-automation-attempt";
import styles from "./automation-workspace.module.css";
import { AutomationShortcuts } from "./automation-shortcuts";
import AutomaticFollowUpSettings from "../ia/automatic-follow-up-settings";
import { canConfigureAutomaticReturn } from "@/lib/client-automatic-follow-up";

type AutomationActionType = TenantAutomationActionType;
type AutomationTrigger =
  | "lead_created"
  | "lead_stage_changed"
  | "message_received"
  | "waiting_for_reply"
  | "ai_next_action"
  | "budget_approved"
  | "finance_paid";

type AutomationItem = {
  id: string;
  revision?: string;
  name: string;
  description?: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  status: "active" | "paused";
  conditions?: {
    stageIn?: string[];
    sourceIn?: string[];
    channelIn?: string[];
    aiNextActionIn?: string[];
    scoreGte?: number | null;
    waitAtLeastHours?: number | null;
  };
  actions: Array<{
    type: AutomationActionType;
    title?: string;
    text?: string;
    tag?: string;
    priority?: string;
    taskType?: string;
    stageId?: string;
    ownerUserId?: string;
    ownerName?: string;
    reasonCode?: string;
    dueInHours?: number | null;
    waitInHours?: number | null;
    sequenceOrder?: number | null;
  }>;
};

type ExecutionItem = {
  id: string;
  automationId?: string;
  automationName?: string;
  trigger?: string;
  leadId?: string;
  chatId?: string;
  channel?: string | null;
  matched?: boolean;
  status?: string;
  actionsExecuted?: number;
  detail?: string;
  lastError?: string;
  updatedAt?: unknown;
};

type QueueItem = {
  id: string;
  chatId: string;
  status: "pending" | "processing" | "retrying" | "done" | "dead_letter";
  attempts: number;
  lastError?: string;
  updatedAt?: unknown;
};

type AutomationSummaryResponse = {
  tenantId?: string;
  summary?: {
    activeAutomations?: number;
    monitoredConversations?: number;
    pausedConversations?: number;
    kbDocs?: number;
    guardrails?: number;
    queue?: {
      pending?: number;
      processing?: number;
      retrying?: number;
      done?: number;
      deadLetter?: number;
    };
    scheduled?: {
      pending?: number;
      processing?: number;
      retrying?: number;
      done?: number;
      deadLetter?: number;
    };
    processedTotal?: number;
    aiEnabled?: boolean;
    waitingReplyBacklog?: number;
    slaBreached?: number;
  };
  automations?: AutomationItem[];
  recentExecutions?: ExecutionItem[];
  recentQueue?: QueueItem[];
  error?: string;
};

type ActionDraft = {
  type: AutomationActionType;
  title: string;
  text: string;
  tag: string;
  priority: string;
  taskType: string;
  stageId?: string;
  ownerUserId?: string;
  ownerName?: string;
  reasonCode?: string;
  dueInHours: string;
  waitInHours: string;
  sequenceOrder: string;
};

type AutomationDraft = {
  id?: string;
  revision?: string;
  name: string;
  description: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  status: "active" | "paused";
  stageIn: string[];
  sourceInInput: string;
  channelInInput: string;
  aiNextActionInInput: string;
  scoreGte: string;
  waitAtLeastHours: string;
  actions: ActionDraft[];
};

type AutomationStatusFilter = "all" | "active" | "paused";
type ExecutionStatusFilter = "all" | "done" | "skipped" | "error";
type QueueStatusFilter = "all" | QueueItem["status"];
type AutomationTemplateKey = "lead_hot" | "reply_recovery" | "ai_copilot" | "budget_followup" | "payment_care";

type TenantSettingsPayload = {
  settings?: {
    businessProfileId?: BusinessProfileId | string;
  };
};

const TRIGGER_LABELS: Record<AutomationTrigger, string> = {
  lead_created: "Lead criado",
  lead_stage_changed: "Mudança de etapa",
  message_received: "Mensagem recebida",
  waiting_for_reply: "Sem resposta do time",
  ai_next_action: "Sinal operacional da IA",
  budget_approved: "Proposta aprovada",
  finance_paid: "Receita paga",
};

const ACTION_LABELS: Record<AutomationActionType, string> = {
  create_task: "Criar tarefa",
  follow_up: "Agendar retorno",
  move_stage: "Mover no funil",
  alert_human: "Avisar a equipe",
  add_note: "Adicionar nota",
  add_tag: "Adicionar tag",
  set_priority: "Definir prioridade",
  send_message: "Enviar mensagem",
};

const AUTOMATION_TEMPLATE_LABELS: Record<AutomationTemplateKey, { title: string; description: string }> = {
  lead_hot: {
    title: "Entrada comercial forte",
    description: "Marca lead quente, sobe prioridade e cria follow-up imediato quando um lead entra.",
  },
  reply_recovery: {
    title: "Recuperacao de conversa",
    description: "Detecta conversa parada, envia mensagem de retomada e cria tarefa para o responsavel.",
  },
  budget_followup: {
    title: "Pos proposta aprovada",
    description: "Registra nota comercial, sobe prioridade e cria tarefa de fechamento apos aprovacao.",
  },
  ai_copilot: {
    title: "Assistente comercial",
    description: "Quando a IA indicar agenda, proposta ou escalada, a operacao ja recebe tarefa e contexto.",
  },
  payment_care: {
    title: "Receita confirmada",
    description: "Ativa nota de pos-venda e tarefa de onboarding quando o pagamento entra.",
  },
};

function toDate(value: unknown) {
  if (!value) return null;
  if (typeof value === "number") return new Date(value);
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000);
  }
  return null;
}

function formatDateTime(value: unknown) {
  const date = toDate(value);
  if (!date) return "Sem data";
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function createEmptyAction(type: AutomationActionType = "create_task"): ActionDraft {
  return {
    type,
    title: "",
    text: "",
    tag: "",
    priority: "medium",
    taskType: "follow_up",
    dueInHours: "24",
    waitInHours: "",
    sequenceOrder: "",
  };
}

function asNumber(value: string) {
  return automationFieldNumber(value) ?? 0;
}

function sortActionDrafts(actions: ActionDraft[]) {
  return [...actions].sort((a, b) => {
    const orderDiff = asNumber(a.sequenceOrder) - asNumber(b.sequenceOrder);
    if (orderDiff !== 0) return orderDiff;
    return asNumber(a.waitInHours) - asNumber(b.waitInHours);
  });
}

function resolveActionSummary(action: {
  type: AutomationActionType;
  title?: string;
  text?: string;
  tag?: string;
  priority?: string;
  dueInHours?: number | null;
  waitInHours?: number | null;
  taskType?: string;
  stageId?: string;
  reasonCode?: string;
}, stages: PipelineStageDefinition[]) {
  if (action.type === "create_task" || action.type === "follow_up") {
    const title = action.title || ACTION_LABELS[action.type];
    return typeof action.dueInHours === "number" ? `${title} · vence em ${action.dueInHours} h` : title;
  }
  if (action.type === "move_stage") return action.stageId ? getPipelineStageLabel(action.stageId, stages) : "Escolha a etapa de destino";
  if (action.type === "alert_human") return action.title || action.text || "Notificação para a equipe";
  if (action.type === "add_note") {
    return action.text || "Nota automatica";
  }
  if (action.type === "add_tag") {
    return `Tag ${action.tag || "sem_tag"}`;
  }
  if (action.type === "set_priority") {
    return `Prioridade ${action.priority || "medium"}`;
  }
  return action.text || "Mensagem automatica";
}

function getCadenceLabel(waitInHours?: number | null) {
  const hours = Number(waitInHours || 0);
  if (hours <= 0) return "Agora";
  return hours % 24 === 0 ? `Após ${hours / 24} ${hours === 24 ? "dia" : "dias"}` : `Após ${hours.toLocaleString("pt-BR")} h`;
}

function createEmptyDraft(): AutomationDraft {
  return {
    name: "",
    description: "",
    trigger: "lead_created",
    ...automationActivation(false),
    stageIn: [],
    sourceInInput: "",
    channelInInput: "",
    aiNextActionInInput: "",
    scoreGte: "",
    waitAtLeastHours: "",
    actions: [createEmptyAction()],
  };
}

function draftFromAutomation(item: AutomationItem): AutomationDraft {
  return {
    id: item.id,
    revision: item.revision,
    name: item.name || "",
    description: item.description || "",
    trigger: item.trigger || "lead_created",
    ...automationActivation(isActiveAutomation(item)),
    stageIn: item.conditions?.stageIn || [],
    sourceInInput: (item.conditions?.sourceIn || []).join(", "),
    channelInInput: (item.conditions?.channelIn || []).join(", "),
    aiNextActionInInput: (item.conditions?.aiNextActionIn || []).join(", "),
    scoreGte: typeof item.conditions?.scoreGte === "number" ? String(item.conditions.scoreGte) : "",
    waitAtLeastHours:
      typeof item.conditions?.waitAtLeastHours === "number" ? String(item.conditions.waitAtLeastHours) : "",
    actions: (item.actions || []).map((action) => ({
      type: action.type,
      title: action.title || "",
      text: action.text || "",
      tag: action.tag || "",
      priority: action.priority || "medium",
      taskType: action.taskType || "follow_up",
      stageId: action.stageId,
      ownerUserId: action.ownerUserId,
      ownerName: action.ownerName,
      reasonCode: action.reasonCode,
      dueInHours: typeof action.dueInHours === "number" ? String(action.dueInHours) : "",
      waitInHours: typeof action.waitInHours === "number" ? String(action.waitInHours) : "",
      sequenceOrder: typeof action.sequenceOrder === "number" ? String(action.sequenceOrder) : "",
    })),
  };
}

function normalizeDraft(draft: AutomationDraft) {
  const sortedActions = sortActionDrafts(draft.actions).map((action, index) => ({
    ...action,
    sequenceOrder: action.sequenceOrder || String(index + 1),
  }));

  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    trigger: draft.trigger,
    enabled: draft.enabled,
    status: draft.status,
    conditions: {
      stageIn: draft.stageIn,
      sourceIn: draft.sourceInInput
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
      channelIn: draft.channelInInput
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
      aiNextActionIn: draft.aiNextActionInInput
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
      scoreGte: automationFieldNumber(draft.scoreGte),
      waitAtLeastHours: automationFieldNumber(draft.waitAtLeastHours),
    },
    actions: sortedActions
      .map((action) => ({
        type: action.type,
        title: action.title.trim(),
        text: action.text.trim(),
        tag: action.tag.trim().toLowerCase(),
        priority: action.priority.trim().toLowerCase(),
        taskType: action.taskType.trim().toLowerCase(),
        stageId: action.stageId,
        ownerUserId: action.ownerUserId,
        ownerName: action.ownerName,
        reasonCode: action.reasonCode,
        dueInHours: automationFieldNumber(action.dueInHours),
        waitInHours: automationFieldNumber(action.waitInHours),
        sequenceOrder: automationFieldNumber(action.sequenceOrder),
      })),
  };
}

function createTemplateDraft(key: AutomationTemplateKey, stages: PipelineStageDefinition[]): AutomationDraft {

  if (key === "reply_recovery") {
    return {
      name: "Recuperar conversa sem resposta",
      description: "Retoma atendimento quando o cliente fica aguardando resposta do time acima da janela definida.",
      trigger: "waiting_for_reply",
      enabled: true,
      status: "active",
      stageIn: [],
      sourceInInput: "",
      channelInInput: "whatsapp, instagram, messenger, site_chat",
      aiNextActionInInput: "",
      scoreGte: "",
      waitAtLeastHours: "2",
      actions: [
        {
          ...createEmptyAction("send_message"),
          text: "Oi! Passei aqui para retomar seu atendimento. Se quiser, posso te ajudar a seguir com a proxima etapa.",
          sequenceOrder: "1",
        },
        {
          ...createEmptyAction("create_task"),
          title: "Retomar conversa sem resposta",
          priority: "high",
          dueInHours: "2",
          waitInHours: "0",
          sequenceOrder: "2",
        },
      ],
    };
  }

  if (key === "budget_followup") {
    return {
      name: "Follow-up de proposta aprovada",
      description: "Aciona o time comercial assim que a proposta for marcada como aprovada.",
      trigger: "budget_approved",
      enabled: true,
      status: "active",
      stageIn: automationTemplateStageFilter(key, stages),
      sourceInInput: "",
      channelInInput: "",
      aiNextActionInInput: "",
      scoreGte: "",
      waitAtLeastHours: "",
      actions: [
        {
          ...createEmptyAction("add_note"),
          text: "Proposta aprovada. Lead pronto para fechamento.",
          sequenceOrder: "1",
        },
        {
          ...createEmptyAction("set_priority"),
          priority: "high",
          sequenceOrder: "2",
        },
        {
          ...createEmptyAction("create_task"),
          title: "Confirmar fechamento apos proposta aprovada",
          taskType: "proposta",
          priority: "high",
          dueInHours: "4",
          sequenceOrder: "3",
        },
      ],
    };
  }

  if (key === "payment_care") {
    return {
      name: "Onboarding apos pagamento",
      description: "Cria nota de contexto e tarefa de onboarding quando a receita e confirmada.",
      trigger: "finance_paid",
      enabled: true,
      status: "active",
      stageIn: automationTemplateStageFilter(key, stages),
      sourceInInput: "",
      channelInInput: "",
      aiNextActionInInput: "",
      scoreGte: "",
      waitAtLeastHours: "",
      actions: [
        {
          ...createEmptyAction("add_note"),
          text: "Pagamento confirmado. Iniciar onboarding e alinhar proxima entrega.",
          sequenceOrder: "1",
        },
        {
          ...createEmptyAction("create_task"),
          title: "Iniciar onboarding do cliente",
          taskType: "pendencia",
          priority: "medium",
          dueInHours: "24",
          sequenceOrder: "2",
        },
      ],
    };
  }

  if (key === "ai_copilot") {
    return {
      name: "Assistente comercial em acao",
      description: "Converte sinais da IA em tarefa, nota e prioridade para o time comercial agir mais rapido.",
      trigger: "ai_next_action",
      enabled: true,
      status: "active",
      stageIn: [],
      sourceInInput: "",
      channelInInput: "",
      aiNextActionInInput: "preparar_proposta_comercial, agendar_proximo_passo, assumir_handoff_humano",
      scoreGte: "",
      waitAtLeastHours: "",
      actions: [
        {
          ...createEmptyAction("set_priority"),
          priority: "high",
          sequenceOrder: "1",
        },
        {
          ...createEmptyAction("add_note"),
          text: "A IA sinalizou proximo passo comercial. Revisar contexto do cliente e agir no atendimento.",
          sequenceOrder: "2",
        },
        {
          ...createEmptyAction("create_task"),
          title: "Executar proximo passo sugerido pela IA",
          taskType: "follow_up",
          priority: "high",
          dueInHours: "2",
          sequenceOrder: "3",
        },
      ],
    };
  }

  return {
    name: "Entrada comercial forte",
    description: "Prioriza leads de entrada e dispara a primeira acao operacional do time.",
    trigger: "lead_created",
    enabled: true,
    status: "active",
    stageIn: automationTemplateStageFilter(key, stages),
    sourceInInput: "",
    channelInInput: "whatsapp, meta_ads, google_ads, site_form",
    aiNextActionInInput: "",
    scoreGte: "70",
    waitAtLeastHours: "",
    actions: [
      {
        ...createEmptyAction("set_priority"),
        priority: "high",
        sequenceOrder: "1",
      },
      {
        ...createEmptyAction("add_tag"),
        tag: "entrada_quente",
        sequenceOrder: "2",
      },
      {
        ...createEmptyAction("create_task"),
        title: "Entrar em contato com lead quente",
        taskType: "follow_up",
        priority: "high",
        dueInHours: "1",
        sequenceOrder: "3",
      },
    ],
  };
}

function formatExecutionStatusLabel(status?: string) {
  if (status === "error") return "Erro";
  if (status === "skipped") return "Ignorada";
  if (status === "done") return "Concluida";
  return "Em execucao";
}

function getExecutionStatusTone(status?: string) {
  if (status === "error") return "danger" as const;
  if (status === "skipped") return "warning" as const;
  return "success" as const;
}

function formatQueueJobLabel(status: QueueItem["status"]) {
  if (status === "dead_letter") return "Precisa revisao";
  if (status === "retrying") return "Tentando de novo";
  if (status === "processing") return "Processando";
  if (status === "done") return "Concluido";
  return "Pendente";
}

function getQueueJobTone(status: QueueItem["status"]) {
  if (status === "dead_letter") return "danger" as const;
  if (status === "retrying") return "warning" as const;
  if (status === "done") return "success" as const;
  return "info" as const;
}

function formatChannelLabel(channel?: string | null) {
  if (channel === "site_chat") return "Site chat";
  if (channel === "site_form") return "Site form";
  if (channel === "meta_ads") return "Meta Ads";
  if (channel === "google_ads") return "Google Ads";
  if (!channel) return "Canal";
  return channel.replaceAll("_", " ");
}

function summarizeAutomationCadence(actions: AutomationItem["actions"]) {
  const ordered = [...actions].sort((a, b) => {
    const orderDiff = Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0);
    if (orderDiff !== 0) return orderDiff;
    return Number(a.waitInHours || 0) - Number(b.waitInHours || 0);
  });
  if (ordered.length === 0) return "Sem etapas configuradas.";
  return ordered
    .slice(0, 4)
    .map(action => action.waitInHours ? `${ACTION_LABELS[action.type]} (${getCadenceLabel(action.waitInHours).toLowerCase()})` : ACTION_LABELS[action.type])
    .join(" → ");
}

function getDraftConditionChips(draft: AutomationDraft, stages: PipelineStageDefinition[]) {
  const chips: string[] = [];

  draft.stageIn.forEach((stage) => chips.push(`Etapa ${getPipelineStageLabel(stage, stages)}`));

  draft.sourceInInput
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((source) => chips.push(`Origem ${source}`));

  draft.channelInInput
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((channel) => chips.push(`Canal ${channel}`));

  draft.aiNextActionInInput
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((action) => chips.push(`IA ${action}`));

  if (draft.scoreGte) chips.push(`Score >= ${draft.scoreGte}`);
  if (draft.waitAtLeastHours) chips.push(`Espera >= ${draft.waitAtLeastHours}h`);

  return chips;
}

function getDraftActionIssue(action: ActionDraft) {
  if (action.type === "create_task" && !action.title.trim()) return "Informe o título da tarefa.";
  if (action.type === "follow_up" && !action.title.trim() && !action.dueInHours.trim()) return "Informe o título ou o prazo do retorno.";
  if (action.type === "move_stage" && !action.stageId?.trim()) return "Escolha uma etapa de destino.";
  if (action.type === "alert_human" && !action.title.trim() && !action.text.trim() && !action.reasonCode?.trim()) return "Informe o título ou o texto do aviso.";
  if ((action.type === "add_note" || action.type === "send_message") && !action.text.trim()) {
    return "Informe o conteúdo da mensagem ou nota.";
  }
  if (action.type === "add_tag" && !action.tag.trim()) return "Informe a etiqueta a aplicar.";
  if (action.type === "set_priority" && !action.priority.trim()) return "Escolha a prioridade.";
  if ([action.waitInHours, action.dueInHours].some(value => value.trim() && (automationFieldNumber(value) ?? -1) < 0)) return "Use uma quantidade de horas igual ou maior que zero.";
  if (action.sequenceOrder.trim() && (automationFieldNumber(action.sequenceOrder) ?? -1) < 0) return "Informe uma posição válida para a etapa.";
  return null;
}

function getDraftIssues(draft: AutomationDraft, stages: PipelineStageDefinition[], pipelineReady: boolean) {
  const issues: string[] = [];
  if (!draft.name.trim()) issues.push("Dê um nome para o fluxo.");
  if (draft.trigger === "waiting_for_reply" && !draft.waitAtLeastHours.trim()) issues.push("Defina a janela mínima de espera.");
  if (draft.waitAtLeastHours.trim() && (automationFieldNumber(draft.waitAtLeastHours) ?? -1) < 0) issues.push("Informe uma janela de espera válida.");
  if (draft.scoreGte.trim() && automationFieldNumber(draft.scoreGte) === null) issues.push("Informe uma pontuação mínima válida.");
  if (draft.trigger === "ai_next_action" && draft.actions.some(action => action.type === "send_message")) issues.push("Para um sinal da IA, escolha uma tarefa ou um aviso à equipe no lugar do envio automático.");
  if (!draft.actions.length) issues.push("Adicione pelo menos uma etapa ao fluxo.");
  if (draft.actions.length > AUTOMATION_ACTION_LIMIT) issues.push(`O fluxo pode ter até ${AUTOMATION_ACTION_LIMIT} etapas.`);
  sortActionDrafts(draft.actions).forEach((action, index) => {
    const issue = getDraftActionIssue(action);
    if (issue) issues.push(`Etapa ${index + 1}. ${issue}`);
  });
  return [...issues, ...automationPipelineIssues(draft, stages, pipelineReady)];
}

export default function ClienteAutomacoesPage() {
  const { tenant } = useClienteTenant();
  return <AutomationWorkspace key={JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole])} />;
}

function AutomationWorkspace() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AutomationSummaryResponse>({});
  const [businessProfileId, setBusinessProfileId] = useState<BusinessProfileId>("generic");
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<AutomationDraft>(createEmptyDraft);
  const [pendingSave, setPendingSave] = useState<AutomationSaveAttempt | null>(null);
  const pendingSaveRef = useRef<AutomationSaveAttempt | null>(null);
  const [attemptsReady, setAttemptsReady] = useState(false);
  const [conflictId, setConflictId] = useState<string | null>(null);
  const saveRequest = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [processingScheduled, setProcessingScheduled] = useState(false);
  const [automationSearch, setAutomationSearch] = useState("");
  const [triggerFilter, setTriggerFilter] = useState<"all" | AutomationTrigger>("all");
  const [automationStatusFilter, setAutomationStatusFilter] = useState<AutomationStatusFilter>("all");
  const [executionSearch, setExecutionSearch] = useState("");
  const [executionStatusFilter, setExecutionStatusFilter] = useState<ExecutionStatusFilter>("all");
  const [queueStatusFilter, setQueueStatusFilter] = useState<QueueStatusFilter>("all");
  const loadRequest = useRef<AbortController | null>(null);
  const mutation = useRef(false);
  const workspaceActive = useRef(true);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const workspaceHeading = useRef<HTMLHeadingElement>(null);
  const saveOpener = useRef<HTMLElement | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) feedbackRef.current?.focus(); }, [error]);
  const activity = useRef<HTMLDetailsElement>(null);
  const templates = useRef<HTMLDetailsElement>(null);
  const editorOpener = useRef<HTMLElement | null>(null);

  const canManage = hasCapability("manage_automations");
  useEffect(() => {
    if (!tenant?.tenantId || !tenant.userId) return;
    try {
      const previous = readAutomationAttempt(sessionStorage, { tenantId: tenant.tenantId, userId: tenant.userId });
      pendingSaveRef.current = previous; setPendingSave(previous); setAttemptsReady(true);
    } catch {
      setError("Não foi possível conferir o último salvamento neste navegador. Verifique se o armazenamento do site está disponível antes de editar.");
    }
    return () => saveRequest.current?.abort();
  }, [tenant?.tenantId, tenant?.userId]);
  const businessProfile = useMemo(() => getBusinessProfile(businessProfileId), [businessProfileId]);
  const pipeline = useTenantPipeline(tenant?.tenantId, tenant?.userId, hasModule("crm"));
  const getActionSummary = (action: Parameters<typeof resolveActionSummary>[0]) => resolveActionSummary(action, pipeline.stages);

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId) return;
    loadRequest.current?.abort();
    const controller = new AbortController();
    loadRequest.current = controller;
    const endpoint = `/api/tenant/${encodeURIComponent(tenant.tenantId)}`;
    const get = <T,>(path: string) => fetchInboxJson<T>(signal => authedFetch(endpoint + path, {
      signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
    }), 18_000);
    void get<TenantSettingsPayload>("/settings").then(({ response, payload }) => {
      if (!controller.signal.aborted && response.ok && payload?.settings?.businessProfileId) {
        setBusinessProfileId(payload.settings.businessProfileId as BusinessProfileId);
      }
    }).catch(() => undefined);
    try {
      setLoading(true);
      setLoadError(null);
      const { response, payload } = await get<AutomationSummaryResponse>("/automation-summary");
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload?.automations) || (payload.tenantId && payload.tenantId !== tenant.tenantId)) {
        if (response.status === 401 || response.status === 403) setData({});
        setLoadError(payload?.error || "Não foi possível consultar as automações.");
      } else {
        setData(payload);
      }
    } catch {
      if (!controller.signal.aborted) setLoadError("Não foi possível consultar as automações.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    workspaceActive.current = true;
    void loadData();
    return () => {
      workspaceActive.current = false;
      loadRequest.current?.abort();
    };
  }, [loadData]);

  useEffect(() => {
    if (editorOpen) editorHeading.current?.focus();
  }, [editorOpen]);

  const summary = useMemo(() => data.summary || {}, [data.summary]);
  const queue = useMemo(() => summary.queue || {}, [summary.queue]);
  const scheduled = useMemo(() => summary.scheduled || {}, [summary.scheduled]);
  const automations = useMemo(() => data.automations || [], [data.automations]);
  const executions = useMemo(() => data.recentExecutions || [], [data.recentExecutions]);

  const executionStats = useMemo(
    () => ({
      success: executions.filter((item) => item.status === "done").length,
      errors: executions.filter((item) => item.status === "error").length,
      skipped: executions.filter((item) => item.status === "skipped").length,
    }),
    [executions]
  );

  const filteredAutomations = useMemo(() => {
    const search = automationSearchText(automationSearch);
    return automations.filter((automation) => {
      if (triggerFilter !== "all" && automation.trigger !== triggerFilter) return false;
      if (automationStatusFilter !== "all" && isActiveAutomation(automation) !== (automationStatusFilter === "active")) return false;
      if (!search) return true;

      const haystack = [
        automation.name,
        automation.description,
        TRIGGER_LABELS[automation.trigger],
        ...(automation.conditions?.sourceIn || []),
        ...(automation.conditions?.channelIn || []),
        ...(automation.conditions?.aiNextActionIn || []),
      ]
        .join(" ");

      return automationSearchText(haystack).includes(search);
    });
  }, [automationSearch, automations, automationStatusFilter, triggerFilter]);

  const filteredExecutions = useMemo(() => {
    const search = automationSearchText(executionSearch);
    return executions.filter((execution) => {
      if (executionStatusFilter !== "all" && execution.status !== executionStatusFilter) return false;
      if (!search) return true;

      const haystack = [
        execution.automationName,
        execution.leadId,
        execution.chatId,
        execution.detail,
        execution.lastError,
        execution.trigger,
        execution.channel,
      ]
        .join(" ");

      return automationSearchText(haystack).includes(search);
    });
  }, [executionSearch, executionStatusFilter, executions]);

  const filteredQueue = useMemo(() => {
    if (queueStatusFilter === "all") return data.recentQueue || [];
    return (data.recentQueue || []).filter((job) => job.status === queueStatusFilter);
  }, [data.recentQueue, queueStatusFilter]);

  const focusSignals = useMemo(() => {
    const items: Array<{
      id: string;
      href: string;
      title: string;
      detail: string;
      badge: string;
      tone: "neutral" | "success" | "warning" | "danger" | "info";
    }> = [];

    if (Number(summary.waitingReplyBacklog || 0) > 0) {
      items.push({
        id: "reply_backlog",
        href: "/cliente/painel/inbox?queue=assigned_waiting",
        title: "Conversas paradas",
        detail: `${summary.waitingReplyBacklog || 0} conversa(s) podem acionar retomada comercial.`,
        badge: "follow-up",
        tone: "warning",
      });
    }

    if (Number(summary.slaBreached || 0) > 0) {
      items.push({
        id: "sla",
        href: "/cliente/painel/inbox?queue=sla_breached",
        title: "Atendimento fora do prazo",
        detail: `${summary.slaBreached || 0} conversa(s) exigem fluxo automatico ou resposta humana imediata.`,
        badge: "urgente",
        tone: "danger",
      });
    }

    if (Number(queue.deadLetter || 0) > 0) {
      items.push({
        id: "dead_letter",
        href: "#atividade-dos-fluxos",
        title: "Conversas com falha de processamento",
        detail: `${queue.deadLetter || 0} conversa(s) precisam de revisao antes de voltar ao fluxo normal.`,
        badge: "erro",
        tone: "danger",
      });
    }

    if (summary.aiEnabled === false) {
      items.push({
        id: "ai_off",
        href: "/cliente/painel/ia",
        title: "IA desativada impactando a operacao",
        detail: "Algumas automacoes dependem do motor ativo para completar o ciclo do atendimento.",
        badge: "ia",
        tone: "info",
      });
    }

    return items.slice(0, 5);
  }, [queue.deadLetter, summary.aiEnabled, summary.slaBreached, summary.waitingReplyBacklog]);

  function openEditor(next: AutomationDraft) {
    if (editorOpen || mutation.current || pendingSaveRef.current || !attemptsReady) return;
    editorOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setError(null);
    setNotice(null);
    setConflictId(null);
    setDraft(next);
    setEditorOpen(true);
  }

  function closeEditor() {
    setEditorOpen(false);
    setDraft(createEmptyDraft());
    setError(null);
    window.requestAnimationFrame(() => editorOpener.current?.focus());
  }

  function applyTemplate(key: AutomationTemplateKey) {
    if (!pipeline.ready) { setError("Atualize o funil da empresa antes de usar um modelo."); return; }
    openEditor({ ...createTemplateDraft(key, pipeline.stages), ...automationActivation(false) });
  }

  async function saveAutomation() {
    if (!tenant?.tenantId || !canManage || mutation.current || pendingSaveRef.current || !attemptsReady) return;

    const issues = getDraftIssues(draft, pipeline.stages, pipeline.ready);
    if (issues.length) {
      setError(issues[0]);
      return;
    }
    if (draft.id && !draft.revision) { setError("Atualize a lista e abra novamente este fluxo antes de salvar."); return; }
    await startAttempt({ requestId: crypto.randomUUID(), ...(draft.id ? { automationId: draft.id, expectedRevision: draft.revision } : {}), payload: normalizeDraft(draft) });
  }

  async function patchAutomation(id: string, patch: ReturnType<typeof automationActivation>) {
    if (!tenant?.tenantId || !canManage || mutation.current || pendingSaveRef.current || !attemptsReady) return;
    const current = data.automations?.find(item => item.id === id);
    if (!current?.revision) { setError("Atualize a lista antes de alterar este fluxo."); return; }
    if (patch.enabled) {
      const rule = data.automations?.find(item => item.id === id);
      if (!rule) return;
      const issue = automationPipelineIssues({ stageIn: rule.conditions?.stageIn, actions: rule.actions }, pipeline.stages, pipeline.ready)[0];
      if (issue) { setError(issue); return; }
    }
    await startAttempt({ requestId: crypto.randomUUID(), automationId: id, expectedRevision: current.revision, payload: patch });
  }

  async function startAttempt(input: AutomationSaveAttempt) {
    if (!tenant?.tenantId || !tenant.userId || !canManage || mutation.current || pendingSaveRef.current) return;
    try {
      saveOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const attempt = rememberAutomationAttempt(sessionStorage, { tenantId: tenant.tenantId, userId: tenant.userId }, input);
      pendingSaveRef.current = attempt; setPendingSave(attempt);
      await runAttempt(attempt);
    } catch {
      setError("Não foi possível preservar esta tentativa no navegador. Nenhum novo pedido foi enviado; mantenha sua edição aberta.");
    }
  }

  async function runAttempt(attempt: AutomationSaveAttempt) {
    if (!tenant?.tenantId || !tenant.userId || !canManage || mutation.current) return;
    const scope = { tenantId: tenant.tenantId, userId: tenant.userId }, controller = new AbortController();
    saveRequest.current = controller; mutation.current = true;
    setSaving(true); setBusyId(attempt.automationId || null); setError(null); setNotice(null);
    try {
      const request = automationAttemptRequest(scope, attempt);
      const { response, payload } = await fetchInboxJson<{ error?: string; code?: string; automationId?: string; isCurrent?: boolean }>(signal => authedFetch(request.url, {
        method: request.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body), signal: AbortSignal.any([signal, controller.signal]),
      }), 20_000);
      if (!workspaceActive.current || controller.signal.aborted) return;
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && ![401, 403, 408, 429].includes(response.status) && payload.code !== "automation_attempt_mismatch") {
          finishAutomationAttempt(sessionStorage, scope, attempt); pendingSaveRef.current = null; setPendingSave(null);
          if (payload.code === "automation_changed") { setConflictId(attempt.automationId || null); await loadData(); }
        }
        setError(response.status >= 500 ? "A resposta não foi confirmada. Use Retomar salvamento para conferir a mesma alteração."
          : payload.error || "Não foi possível salvar o fluxo. Confira a edição antes de continuar.");
        return;
      }
      finishAutomationAttempt(sessionStorage, scope, attempt); pendingSaveRef.current = null; setPendingSave(null);
      closeEditor(); setConflictId(null);
      setNotice(payload.isCurrent === false ? "A alteração já havia sido confirmada e o fluxo mudou depois disso. Confira a lista atual."
        : attempt.payload.name ? "Fluxo salvo." : attempt.payload.enabled ? "Fluxo ativado." : "Fluxo pausado.");
      await loadData();
      window.requestAnimationFrame(() => {
        const target = saveOpener.current?.isConnected ? saveOpener.current : editorOpener.current?.isConnected ? editorOpener.current : workspaceHeading.current;
        target?.focus({ preventScroll: true });
      });
    } catch {
      if (workspaceActive.current && !controller.signal.aborted) setError("Não foi possível confirmar a resposta. Sua tentativa foi preservada; use Retomar salvamento.");
    } finally {
      mutation.current = false;
      if (workspaceActive.current && !controller.signal.aborted) { setSaving(false); setBusyId(null); }
    }
  }

  async function deleteAutomation(rule: AutomationItem) {
    if (!tenant?.tenantId || !canManage || mutation.current || pendingSaveRef.current || !attemptsReady || !window.confirm(`Remover o fluxo “${rule.name}”?`)) return;
    const { id } = rule;
    mutation.current = true;

    try {
      setBusyId(id);
      setError(null);
      setNotice(null);

      const res = await authedFetch(`/api/tenant/${encodeURIComponent(tenant.tenantId)}/automations/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });

      const response = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(response.error || "Falha ao remover automacao.");
      }

      if (!workspaceActive.current) return;
      setData(current => ({ ...current, automations: current.automations?.filter(rule => rule.id !== id) }));
      setNotice("Fluxo removido.");
      await loadData();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Falha ao remover automacao.");
    } finally {
      mutation.current = false;
      setBusyId(null);
    }
  }

  async function processScheduledQueue() {
    if (!tenant?.tenantId || !canManage) return;

    try {
      setProcessingScheduled(true);
      setError(null);

      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/automations/process`, {
        method: "POST",
      });
      const response = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(response.error || "Falha ao processar fila operacional.");
      }

      await loadData();
    } catch (processError) {
      setError(processError instanceof Error ? processError.message : "Falha ao processar fila operacional.");
    } finally {
      setProcessingScheduled(false);
    }
  }

  const activeCount = automations.filter(isActiveAutomation).length;
  const listLoaded = Boolean(data.automations);

  return (
    <div className="automacoes-refined client-daily-page space-y-4">
      {error && !pendingSave ? (
        <div ref={feedbackRef} tabIndex={-1} role="alert" className={styles.alert}>
          {error}
          {conflictId ? <>
            <p className="mt-1">{editorOpen ? "Confira ou copie suas alterações antes de abrir a versão atual." : "Revise a configuração atual antes de alterar sua situação."}</p>
            <button type="button" className="min-h-11 font-semibold underline" onClick={() => {
              const current = data.automations?.find(rule => rule.id === conflictId);
              if (current?.revision && current.revision !== draft.revision) {
                setDraft(draftFromAutomation(current)); setEditorOpen(true); setConflictId(null); setError(null);
                window.requestAnimationFrame(() => editorHeading.current?.focus());
              }
              else setError("Atualize a lista para conferir a versão atual. Sua edição continua preservada no formulário.");
            }}>{editorOpen ? "Abrir versão atual e substituir minha edição" : "Revisar versão atual"}</button>
          </> : null}
        </div>
      ) : null}

      {pendingSave ? <div ref={feedbackRef} tabIndex={-1} role={error ? "alert" : "region"} className="rounded-xl border border-[var(--cliente-border)] p-4" aria-label="Salvamento pendente">
        <p className="font-semibold">{saving ? "Conferindo salvamento…" : "Há uma alteração sem resposta confirmada"}</p>
        <p className="mt-1 text-sm">{typeof pendingSave.payload.name === "string" ? pendingSave.payload.name : "Alteração de situação do fluxo"}. {error || "A tentativa anterior foi preservada para evitar duplicações."}</p>
        <button type="button" disabled={saving || !canManage} className="mt-2 min-h-11 rounded-lg bg-[var(--cliente-card-text)] px-4 text-sm text-[var(--cliente-card)] disabled:opacity-50"
          onClick={() => void runAttempt(pendingSave)}>Retomar salvamento</button>
      </div> : null}
      <fieldset disabled={Boolean(pendingSave) || !attemptsReady} className="contents" aria-label="Configuração das automações">
      <header className={styles.header}>
        <h1 ref={workspaceHeading} tabIndex={-1}>Automações</h1>
        <div className={styles.actions}>
          <ClientActionButton type="button" disabled={loading || saving || Boolean(busyId)} onClick={() => void loadData()}>
            <RefreshCw size={15} aria-hidden="true" /> Atualizar lista
          </ClientActionButton>
            {canManage ? (
              <>
                <button
                  type="button"
                  onClick={() => void processScheduledQueue()}
                  disabled={processingScheduled}
                  className="hidden items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-sm font-medium text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-60"
                >
                  {processingScheduled ? <Loader2 className="h-4 w-4 animate-spin" /> : <Workflow className="h-4 w-4" />}
                  Processar pendencias
                </button>
                <ClientActionButton type="button" tone="primary" disabled={editorOpen || !listLoaded || Boolean(busyId)} onClick={() => openEditor(createEmptyDraft())}>
                  <Plus size={16} aria-hidden="true" /> Novo fluxo
                </ClientActionButton>
              </>
            ) : null}
        </div>
      </header>
      {notice ? <p role="status" className="text-sm">{notice}</p> : null}
      {loadError ? <p role="alert" className={styles.alert}>{loadError}{listLoaded ? " A lista abaixo é da última consulta." : ""}</p> : null}
      <TenantPipelineNotice loading={pipeline.loading} error={pipeline.error} onReload={pipeline.refresh} />
      {loading ? <p role="status" className="flex items-center gap-2 text-sm"><Loader2 size={16} aria-hidden="true" className="animate-spin" /> Consultando fluxos…</p> : null}

      {tenant?.tenantId && canManage ? <AutomationShortcuts tenantId={tenant.tenantId}
        whatsapp={hasModule("marketing") && hasModule("whatsapp")}
        instagram={hasModule("social_automation")} rulesReady={listLoaded}
        onChooseTemplate={() => {
          if (templates.current) {
            templates.current.open = true;
            templates.current.scrollIntoView({ block: "start" });
            templates.current.querySelector("summary")?.focus();
          }
        }} /> : null}

      {tenant?.tenantId && canConfigureAutomaticReturn({ hasCapability, hasModule })
        ? <AutomaticFollowUpSettings tenantId={tenant.tenantId} /> : null}

      {listLoaded ? <>
      <section aria-label="Resumo das automações" className={styles.metrics}>
        <MetricCard label="Fluxos ativos" value={String(activeCount)} />
        <MetricCard label="Fluxos pausados" value={String(automations.length - activeCount)} />
        <a href="#atividade-dos-fluxos" onClick={() => { if (activity.current) activity.current.open = true; }}>
          <MetricCard label="Falhas recentes" value={String(executionStats.errors)} />
        </a>
      </section>

      {editorOpen && canManage ? (
        <section id="editor-do-fluxo" className={styles.editor}>
          <h2 tabIndex={-1} ref={editorHeading}>{draft.id ? "Editar fluxo" : "Criar fluxo"}</h2>
          <AutomationEditor
            draft={draft}
            setDraft={setDraft}
            stages={pipeline.stages}
            pipelineReady={pipeline.ready}
            saving={saving}
            onCancel={closeEditor}
            onSave={() => void saveAutomation()}
          />
        </section>
      ) : null}

      <section className="grid gap-4">
        <PanelCard className="p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Fluxos cadastrados</h2>
            <StateBadge
              label={filteredAutomations.length === 1 ? "1 fluxo" : `${filteredAutomations.length} fluxos`}
              tone="neutral"
            />
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-[1.2fr_0.7fr_0.7fr]">
            <label className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--cliente-card-text-soft)]" />
              <input
                aria-label="Buscar fluxo"
                value={automationSearch}
                onChange={(event) => setAutomationSearch(event.target.value)}
                placeholder="Buscar fluxo"
                className="client-input w-full py-2 pl-9 pr-3 text-sm"
              />
            </label>
            <select
              aria-label="Gatilho do fluxo"
              value={triggerFilter}
              onChange={(event) => setTriggerFilter(event.target.value as "all" | AutomationTrigger)}
              className="client-input px-3 py-2 text-sm"
            >
              <option value="all">Todos os gatilhos</option>
              {Object.entries(TRIGGER_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="Situação do fluxo"
              value={automationStatusFilter}
              onChange={(event) => setAutomationStatusFilter(event.target.value as AutomationStatusFilter)}
              className="client-input px-3 py-2 text-sm"
            >
              <option value="all">Todas as situações</option>
              <option value="active">Ativos</option>
              <option value="paused">Pausados</option>
            </select>
          </div>

          {automations.length === 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-3 text-sm"><p>Nenhum fluxo cadastrado.</p>
              {canManage ? <a href="#modelos-dos-fluxos" className="font-semibold underline" onClick={() => { if (templates.current) templates.current.open = true; }}>Escolher um modelo</a> : null}
            </div>
          ) : filteredAutomations.length === 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-3 text-sm"><p>Nenhum fluxo corresponde aos filtros atuais.</p>
              <ClientActionButton type="button" onClick={() => { setAutomationSearch(""); setTriggerFilter("all"); setAutomationStatusFilter("all"); }}>Limpar filtros</ClientActionButton>
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {filteredAutomations.map((automation) => (
                <div
                  key={automation.id}
                  className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                  <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{automation.name}</p>
                      {automation.description ? <p className="mt-1 break-words text-sm text-[var(--cliente-card-text-muted)]">{automation.description}</p> : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <StateBadge label={TRIGGER_LABELS[automation.trigger] || automation.trigger} tone="info" />
                      <StateBadge label={isActiveAutomation(automation) ? "Ativo" : "Pausado"} tone={isActiveAutomation(automation) ? "success" : "neutral"} />
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    {(automation.conditions?.stageIn || []).map((stage) => (
                      <StateBadge key={`${automation.id}_${stage}`} label={getPipelineStageLabel(stage, pipeline.stages)} tone="neutral" />
                    ))}
                    {(automation.conditions?.sourceIn || []).slice(0, 3).map((source) => (
                      <StateBadge key={`${automation.id}_${source}`} label={source} tone="neutral" />
                    ))}
                    {(automation.conditions?.channelIn || []).slice(0, 3).map((channel) => (
                      <StateBadge key={`${automation.id}_channel_${channel}`} label={`canal ${channel}`} tone="neutral" />
                    ))}
                    {(automation.conditions?.aiNextActionIn || []).slice(0, 3).map((action) => (
                      <StateBadge key={`${automation.id}_ai_${action}`} label={`IA ${action}`} tone="info" />
                    ))}
                    {typeof automation.conditions?.scoreGte === "number" ? (
                      <StateBadge label={`score >= ${automation.conditions.scoreGte}`} tone="neutral" />
                    ) : null}
                    {typeof automation.conditions?.waitAtLeastHours === "number" ? (
                      <StateBadge label={`espera >= ${automation.conditions.waitAtLeastHours}h`} tone="warning" />
                    ) : null}
                  </div>

                  <div className="mt-3 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-accent-soft)] px-3 py-3">
                    <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-accent)]">Cadencia</p>
                    <p className="mt-2 text-sm text-[var(--cliente-card-text)]">{summarizeAutomationCadence(automation.actions)}</p>
                  </div>

                  <details className={styles.ruleDetails}>
                    <summary>{automation.actions.length === 1 ? "Ver 1 etapa" : `Ver ${automation.actions.length} etapas`}</summary>
                    <div className="mt-2 space-y-2">
                    {[...automation.actions]
                      .sort((a, b) => {
                        const orderDiff = Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0);
                        if (orderDiff !== 0) return orderDiff;
                        return Number(a.waitInHours || 0) - Number(b.waitInHours || 0);
                      })
                      .map((action, index) => (
                      <div
                        key={`${automation.id}_${index}`}
                        className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-sm text-[var(--cliente-card-text-muted)]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-medium text-[var(--cliente-card-text)]">{ACTION_LABELS[action.type]}</p>
                          <div className="flex flex-wrap gap-2">
                            <StateBadge label={getCadenceLabel(action.waitInHours)} tone={Number(action.waitInHours || 0) > 0 ? "warning" : "success"} />
                            {typeof action.sequenceOrder === "number" ? (
                              <StateBadge label={`etapa ${action.sequenceOrder}`} tone="neutral" />
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{getActionSummary(action)}</p>
                      </div>
                    ))}
                    </div>
                  </details>

                  {canManage ? (
                    <>
                    {pipeline.ready && automationPipelineIssues({ stageIn: automation.conditions?.stageIn, actions: automation.actions }, pipeline.stages, true).map(issue => (
                      <p key={issue} id={`rule-${automation.id}-stages`} className="mt-3 text-sm text-[var(--cliente-danger)]">{issue}</p>
                    ))}
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        aria-label={`Editar ${automation.name}`}
                        disabled={editorOpen || Boolean(busyId)}
                        onClick={() => openEditor(draftFromAutomation(automation))}
                        className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-sm text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyId) || editorOpen || (!isActiveAutomation(automation) && automationPipelineIssues({ stageIn: automation.conditions?.stageIn, actions: automation.actions }, pipeline.stages, pipeline.ready).length > 0)}
                        aria-describedby={pipeline.ready && automationPipelineIssues({ stageIn: automation.conditions?.stageIn, actions: automation.actions }, pipeline.stages, true).length ? `rule-${automation.id}-stages` : undefined}
                        onClick={() =>
                          void patchAutomation(automation.id, automationActivation(!isActiveAutomation(automation)))
                        }
                        className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-sm text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)] disabled:opacity-60"
                      >
                        {isActiveAutomation(automation) ? "Pausar" : "Ativar"}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyId) || editorOpen}
                        onClick={() => void deleteAutomation(automation)}
                        className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-sm text-[var(--cliente-danger)] hover:bg-[var(--cliente-danger-soft)] disabled:opacity-60"
                      >
                        <Trash2 className="h-4 w-4" />
                        Remover
                      </button>
                    </div>
                    </>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </PanelCard>

        <details className={styles.fold} id="atividade-dos-fluxos" ref={activity}>
          <summary>Atividade dos fluxos</summary>
          <div className="mt-3 grid gap-4">
          <PanelCard className="p-5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Execuções recentes</h3>
              <StateBadge label={executionStats.errors ? "com alertas" : "estavel"} tone={executionStats.errors ? "warning" : "success"} />
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-[1.1fr_0.7fr]">
              <label className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--cliente-card-text-soft)]" />
                <input
                  aria-label="Buscar execução"
                  value={executionSearch}
                  onChange={(event) => setExecutionSearch(event.target.value)}
                  placeholder="Buscar por automacao, lead, chat, erro ou detalhe"
                  className="client-input w-full py-2 pl-9 pr-3 text-sm"
                />
              </label>
              <select
                aria-label="Situação da execução"
                value={executionStatusFilter}
                onChange={(event) => setExecutionStatusFilter(event.target.value as ExecutionStatusFilter)}
                className="client-input px-3 py-2 text-sm"
              >
                <option value="all">Todos os status</option>
                <option value="done">Concluidas</option>
                <option value="skipped">Ignoradas</option>
                <option value="error">Com erro</option>
              </select>
            </div>

            {executions.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Nenhuma execucao recente encontrada para esta operacao.</p>
            ) : filteredExecutions.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Nenhuma execucao corresponde aos filtros atuais.</p>
            ) : (
              <div className="mt-4 space-y-2">
                {filteredExecutions.map((execution) => (
                  <div
                    key={execution.id}
                    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium text-[var(--cliente-card-text)]">{execution.automationName || "Automacao"}</p>
                        <p className="text-xs text-[var(--cliente-card-text-soft)]">
                          {TRIGGER_LABELS[execution.trigger as AutomationTrigger] || "Fluxo comercial"}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {execution.channel ? <StateBadge label={formatChannelLabel(execution.channel)} tone="neutral" /> : null}
                        {typeof execution.actionsExecuted === "number" ? (
                          <StateBadge label={`${execution.actionsExecuted} acoes`} tone="info" />
                        ) : null}
                        <StateBadge label={formatExecutionStatusLabel(execution.status)} tone={getExecutionStatusTone(execution.status)} />
                      </div>
                    </div>
                    <p className="mt-2 text-xs text-[var(--cliente-card-text-muted)]">{execution.detail || "Sem detalhe"}</p>
                    <p className="mt-1 text-[11px] text-[var(--cliente-card-text-soft)]">{formatDateTime(execution.updatedAt)}</p>
                    {execution.lastError ? <details className={styles.ruleDetails}>
                      <summary>Detalhe da falha</summary>
                      <p className="mt-1 break-words text-sm">{execution.lastError}</p>
                    </details> : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {execution.leadId ? (
                        <Link
                          href={`/cliente/painel/crm?leadId=${encodeURIComponent(execution.leadId)}&tenantId=${encodeURIComponent(tenant?.tenantId || "")}`}
                          className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                        >
                          Abrir cliente
                        </Link>
                      ) : null}
                      {execution.chatId ? (
                        <Link
                          href={`/cliente/painel/inbox?chatId=${encodeURIComponent(execution.chatId)}&tenantId=${encodeURIComponent(tenant?.tenantId || "")}`}
                          className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                        >
                          Abrir conversa
                        </Link>
                      ) : execution.leadId ? (
                        <Link
                          href={`/cliente/painel/inbox?leadId=${encodeURIComponent(execution.leadId)}&tenantId=${encodeURIComponent(tenant?.tenantId || "")}`}
                          className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                        >
                          Ver contexto da conversa
                        </Link>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </PanelCard>

          <PanelCard className="p-5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Histórico recente do Assistente</h3>
              <StateBadge label={queue.deadLetter ? "requer revisao" : "estavel"} tone={queue.deadLetter ? "warning" : "success"} />
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto]">
              <p className="text-sm text-[var(--cliente-card-text-muted)]">
                Eventos recentes do assistente. Use os links para cair direto na conversa que precisa de atencao.
              </p>
              <select
                aria-label="Situação do evento"
                value={queueStatusFilter}
                onChange={(event) => setQueueStatusFilter(event.target.value as QueueStatusFilter)}
                className="client-input px-3 py-2 text-sm"
              >
                <option value="all">Todos os eventos</option>
                <option value="pending">Pendentes</option>
                <option value="processing">Processando</option>
                <option value="retrying">Tentando de novo</option>
                <option value="done">Concluidos</option>
                <option value="dead_letter">Precisa revisao</option>
              </select>
            </div>

            {(data.recentQueue || []).length === 0 ? (
              <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Nenhum evento recente encontrado para esta operacao.</p>
            ) : filteredQueue.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Nenhum evento corresponde aos filtros atuais.</p>
            ) : (
              <div className="mt-4 space-y-2">
                {filteredQueue.map((job) => (
                  <div
                    key={job.id}
                    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium text-[var(--cliente-card-text)]">Conversa {job.chatId || "-"}</p>
                        <p className="text-xs text-[var(--cliente-card-text-soft)]">Tentativas {job.attempts}</p>
                      </div>
                      <StateBadge label={formatQueueJobLabel(job.status)} tone={getQueueJobTone(job.status)} />
                    </div>
                    <p className="mt-2 text-[11px] text-[var(--cliente-card-text-soft)]">{formatDateTime(job.updatedAt)}</p>
                    {job.lastError ? <details className={styles.ruleDetails}>
                      <summary>Detalhe da falha</summary>
                      <p className="mt-1 break-words text-sm">{job.lastError}</p>
                    </details> : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {job.chatId ? <Link
                        href={`/cliente/painel/inbox?chatId=${encodeURIComponent(job.chatId)}&tenantId=${encodeURIComponent(tenant?.tenantId || "")}`}
                        className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                      >
                        Abrir conversa
                      </Link> : null}
                      {job.status === "dead_letter" ? (
                        <Link
                          href="/cliente/painel/ia"
                          className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                        >
                          Revisar IA
                        </Link>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </PanelCard>
          </div>
        </details>
      </section>
      {focusSignals.length ? <details className={styles.fold}>
        <summary>Pontos de atenção</summary>
        <div className={styles.signalGrid}>{focusSignals.map((item) => (
            <Link onClick={() => { if (item.href.startsWith("#") && activity.current) activity.current.open = true; }}
              key={item.id}
              href={item.href}
              className="block rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4 transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)]"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{item.title}</p>
                  <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{item.detail}</p>
                </div>
                <StateBadge label={item.badge} tone={item.tone} />
              </div>
            </Link>
          ))}</div>
      </details> : null}

      <section className="hidden gap-4 xl:grid-cols-[1.1fr_0.9fr]">
        <PanelCard className="p-5">
          <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Saude operacional</h3>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <HealthRow label="Conversas monitoradas" value={String(summary.monitoredConversations || 0)} />
            <HealthRow label="Atendimento humano" value={String(summary.pausedConversations || 0)} />
            <HealthRow label="Eventos processados" value={String(summary.processedTotal || 0)} />
            <HealthRow label="Falhas permanentes" value={String(queue.deadLetter || 0)} danger={Boolean(queue.deadLetter)} />
            <HealthRow label="Agendadas pendentes" value={String((scheduled.pending || 0) + (scheduled.retrying || 0))} />
            <HealthRow label="Agendadas falhas" value={String(scheduled.deadLetter || 0)} danger={Boolean(scheduled.deadLetter)} />
            <HealthRow label="Backlog sem resposta" value={String(summary.waitingReplyBacklog || 0)} />
            <HealthRow label="Fora do prazo" value={String(summary.slaBreached || 0)} danger={Boolean(summary.slaBreached)} />
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-5">
            <QueuePill label="Pendentes" value={queue.pending || 0} />
            <QueuePill label="Em andamento" value={queue.processing || 0} />
            <QueuePill label="Tentando de novo" value={queue.retrying || 0} />
            <QueuePill label="Agendadas" value={scheduled.pending || 0} />
            <QueuePill label="Retentativas" value={scheduled.retrying || 0} />
          </div>

          <div className="mt-4 grid gap-2 md:grid-cols-3">
            <Link
              href="/cliente/painel/inbox?queue=assigned_waiting"
              className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3 text-sm text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)]"
            >
              Abrir backlog sem resposta
            </Link>
            <Link
              href="/cliente/painel/inbox?queue=sla_breached"
              className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3 text-sm text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)]"
            >
              Ver conversas fora do prazo
            </Link>
            <Link
              href="/cliente/painel/ia"
              className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3 text-sm text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)]"
            >
              Revisar IA e base de conhecimento
            </Link>
          </div>
        </PanelCard>

        <PanelCard className="p-5">
          <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Leitura operacional</h3>
          <div className="mt-4 space-y-3">
            <Insight
              title="Regras ativas"
              description={
                automations.length
                  ? `${automations.length} automacoes cadastradas. ${summary.activeAutomations || 0} estao ativas neste momento.`
                  : "Nenhum fluxo configurado ainda. A equipe ainda depende de operacao manual para retomadas e prioridades."
              }
            />
            <Insight
              title="Base operacional"
              description={
                summary.kbDocs
                  ? `${summary.kbDocs} documentos ajudam a IA e as automacoes a trabalhar com contexto comercial.`
                  : "A base de conhecimento ainda esta vazia e limita IA e automacoes comerciais."
              }
            />
            <Insight
              title="Execucao"
              description={
                executionStats.errors
                  ? `${executionStats.errors} acoes recentes falharam e precisam de ajuste na regra ou no dado do lead.`
                  : "As acoes recentes nao mostraram falhas de automacao."
              }
            />
          </div>
        </PanelCard>
      </section>

      <details className={styles.fold}>
        <summary>Perfil da operação</summary>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle
            title={businessProfile.label}
            subtitle="O perfil orienta as sugestões. As regras usam o funil configurado no CRM."
          />
        </div>
        <div className="mt-4 grid gap-3 xl:grid-cols-[1fr_1fr]">
          <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
            <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Etapas do funil da empresa</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {pipeline.stages.map((stage) => (
                <StateBadge key={stage.id} label={stage.label} tone="neutral" />
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
            <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Movimento comercial esperado</p>
            <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">{businessProfile.commercialMotion}</p>
          </div>
        </div>
      </details>

      {canManage ? (
        <details className={styles.fold} id="modelos-dos-fluxos" ref={templates}>
          <summary>Modelos de fluxo</summary>

          <div className="mt-4 grid gap-3 xl:grid-cols-4 md:grid-cols-2">
            {(Object.entries(AUTOMATION_TEMPLATE_LABELS) as Array<
              [AutomationTemplateKey, { title: string; description: string }]
            >).map(([key, template]) => (
              <div
                key={key}
                className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4"
              >
                <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{template.title}</p>
                <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{template.description}</p>
                <button
                  type="button"
                  disabled={editorOpen}
                  onClick={() => applyTemplate(key)}
                  className="mt-4 inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-sm text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                >
                  <Plus className="h-4 w-4" />
                  Usar modelo
                </button>
              </div>
            ))}
          </div>
        </details>
      ) : null}
      </> : null}
      </fieldset>
    </div>
  );
}

function AutomationEditor({
  draft,
  setDraft,
  stages,
  pipelineReady,
  saving,
  onCancel,
  onSave,
}: {
  draft: AutomationDraft;
  setDraft: Dispatch<SetStateAction<AutomationDraft>>;
  stages: PipelineStageDefinition[];
  pipelineReady: boolean;
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  const [selectedActionIndex, setSelectedActionIndex] = useState(0);
  const orderedDraftActions = useMemo(
    () =>
      sortActionDrafts(draft.actions).map((action, index) => ({
        ...action,
        sourceIndex: draft.actions.indexOf(action),
        sequenceOrder: action.sequenceOrder || String(index + 1),
      })),
    [draft.actions]
  );
  const getActionSummary = (action: Parameters<typeof resolveActionSummary>[0]) => resolveActionSummary(action, stages);
  const conditionChips = useMemo(() => getDraftConditionChips(draft, stages), [draft, stages]);
  const validationIssues = useMemo(() => getDraftIssues(draft, stages, pipelineReady), [draft, stages, pipelineReady]);
  const totalWaitInHours = useMemo(
    () => orderedDraftActions.reduce((sum, action) => sum + asNumber(action.waitInHours), 0),
    [orderedDraftActions]
  );
  const selectedAction = draft.actions[selectedActionIndex] || draft.actions[0] || null;

  useEffect(() => {
    if (selectedActionIndex <= draft.actions.length - 1) return;
    setSelectedActionIndex(Math.max(draft.actions.length - 1, 0));
  }, [draft.actions.length, selectedActionIndex]);

  function updateAction(index: number, patch: Partial<ActionDraft>) {
    setDraft((current) => ({
      ...current,
      actions: current.actions.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
    }));
  }

  function moveAction(index: number, direction: -1 | 1) {
    setDraft((current) => {
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= current.actions.length) return current;
      const actions = [...current.actions];
      const [moved] = actions.splice(index, 1);
      actions.splice(nextIndex, 0, moved);
      return {
        ...current,
        actions: actions.map((item, actionIndex) => ({
          ...item,
          sequenceOrder: String(actionIndex + 1),
        })),
      };
    });
  }

  return (
    <PanelCard className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <label className="grid gap-1 text-sm">Situação ao salvar
          <select value={isActiveAutomation(draft) ? "active" : "paused"} onChange={event => setDraft(current => ({ ...current, ...automationActivation(event.target.value === "active") }))}
            className="client-input min-h-11 rounded-lg px-3 text-sm">
            <option value="paused">Pausado</option>
            <option value="active">Ativo</option>
          </select>
        </label>
        <ClientActionButton type="button" disabled={saving} onClick={onCancel}>Cancelar edição</ClientActionButton>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.3fr_0.7fr]">
        <details className={styles.editorPreview}>
          <summary>Prévia do fluxo</summary>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="mt-2 text-sm font-semibold">Ordem de execução</h3>
            </div>
            <div className="flex flex-wrap gap-2">
              <StateBadge label={TRIGGER_LABELS[draft.trigger]} tone="info" />
              <StateBadge label={`${orderedDraftActions.length} etapas`} tone={orderedDraftActions.length ? "success" : "warning"} />
              <StateBadge label={totalWaitInHours ? `${totalWaitInHours}h acumuladas` : "sem espera"} tone={totalWaitInHours ? "warning" : "success"} />
            </div>
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_280px]">
            <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
              <div className="grid gap-3 lg:grid-cols-[220px_1fr]">
                <button
                  type="button"
                  onClick={() => setSelectedActionIndex(0)}
                  className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-accent-soft)] p-4 text-left transition hover:border-[var(--cliente-border-strong)] hover:brightness-95"
                >
                  <div className="flex items-center gap-2">
                    <Workflow className="h-4 w-4 text-[var(--cliente-accent)]" />
                    <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Entrada do fluxo</p>
                  </div>
                  <p className="mt-2 text-base font-semibold text-[var(--cliente-card-text)]">{TRIGGER_LABELS[draft.trigger]}</p>
                  <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">
                    {draft.description.trim() || "Defina uma descricao operacional para a equipe entender quando essa regra entra em cena."}
                  </p>
                </button>

                <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Quem entra neste fluxo</p>
                    <StateBadge label={conditionChips.length ? `${conditionChips.length} filtros` : "sem filtros"} tone={conditionChips.length ? "info" : "neutral"} />
                  </div>
                  {conditionChips.length ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {conditionChips.map((chip) => (
                        <StateBadge key={chip} label={chip} tone="neutral" />
                      ))}
                    </div>
                  ) : (
                    <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">
                      Sem filtros adicionais. A regra entra para todo lead ou conversa que bater no gatilho.
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-4">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Cadencia</p>
                  <div className="h-px flex-1 bg-[var(--cliente-border)]" />
                </div>
                <div className="mt-4 grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
                  {orderedDraftActions.map((action, index) => {
                    const issue = getDraftActionIssue(action);
                    const isSelected = selectedActionIndex === action.sourceIndex;
                    return (
                      <button
                        key={`flow_${index}`}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedActionIndex(action.sourceIndex)}
                        className={`rounded-2xl border p-4 text-left transition ${
                          isSelected
                            ? "border-[var(--cliente-selection)] bg-[var(--cliente-selection-soft)]"
                            : "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] hover:bg-[var(--cliente-panel-soft)]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--cliente-card-text-soft)]">Etapa {index + 1}</p>
                            <p className="mt-2 text-sm font-semibold text-[var(--cliente-card-text)]">{ACTION_LABELS[action.type]}</p>
                          </div>
                          <StateBadge
                            label={getCadenceLabel(asNumber(action.waitInHours))}
                            tone={asNumber(action.waitInHours) > 0 ? "warning" : "success"}
                          />
                        </div>
                        <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">
                          {getActionSummary({
                            ...action,
                            dueInHours: action.dueInHours ? Number(action.dueInHours) : null,
                            waitInHours: action.waitInHours ? Number(action.waitInHours) : null,
                          })}
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {action.sequenceOrder ? <StateBadge label={`ordem ${action.sequenceOrder}`} tone="neutral" /> : null}
                          {action.dueInHours ? <StateBadge label={`vence em ${action.dueInHours}h`} tone="info" /> : null}
                          {issue ? <StateBadge label="pendente de ajuste" tone="warning" /> : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--cliente-card-text-soft)]">Detalhe da etapa</p>
                {selectedAction ? (
                  <>
                    <p className="mt-2 text-sm font-semibold text-[var(--cliente-card-text)]">
                      Etapa {selectedActionIndex + 1} · {ACTION_LABELS[selectedAction.type]}
                    </p>
                    <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">
                      {getActionSummary({
                        ...selectedAction,
                        dueInHours: automationFieldNumber(selectedAction.dueInHours),
                        waitInHours: automationFieldNumber(selectedAction.waitInHours),
                      })}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <StateBadge label={getCadenceLabel(asNumber(selectedAction.waitInHours))} tone={asNumber(selectedAction.waitInHours) > 0 ? "warning" : "success"} />
                      {selectedAction.dueInHours ? <StateBadge label={`prazo ${selectedAction.dueInHours}h`} tone="info" /> : null}
                      {getDraftActionIssue(selectedAction) ? (
                        <StateBadge label={getDraftActionIssue(selectedAction) || "ajuste"} tone="warning" />
                      ) : (
                        <StateBadge label="configurada" tone="success" />
                      )}
                    </div>
                  </>
                ) : (
                  <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Adicione a primeira etapa para inspecionar a cadência.</p>
                )}
              </div>

              <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--cliente-card-text-soft)]">Checklist do fluxo</p>
                <div className="mt-3 space-y-2">
                  {validationIssues.length ? (
                    validationIssues.map((issue) => (
                      <div key={issue} className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-warning-soft)] px-3 py-2 text-sm">
                        {issue}
                      </div>
                    ))
                  ) : (
                    <div className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-success-soft)] px-3 py-2 text-sm">
                      Configuração preenchida.
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--cliente-card-text-soft)]">Resumo executivo</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <HealthRow label="Acoes" value={String(orderedDraftActions.length)} />
                  <HealthRow label="Filtros" value={String(conditionChips.length)} />
                  <HealthRow label="Espera total" value={totalWaitInHours ? `${totalWaitInHours}h` : "Agora"} />
                  <HealthRow label="Pendencias" value={String(validationIssues.length)} danger={validationIssues.length > 0} />
                </div>
              </div>
            </div>
          </div>
        </details>

        <div className="space-y-4">
          <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--cliente-card-text-soft)]">Nome e entrada do fluxo</p>
            <div className="mt-3 grid gap-3">
              <input
                aria-label="Nome do fluxo"
                maxLength={120}
                value={draft.name}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                placeholder="Nome do fluxo"
                className="client-input px-3 py-2 text-sm"
              />
              <select
                aria-label="Gatilho"
                value={draft.trigger}
                onChange={(event) => setDraft((current) => ({ ...current, trigger: event.target.value as AutomationTrigger }))}
                className="client-input px-3 py-2 text-sm"
              >
                {Object.entries(TRIGGER_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <textarea
                aria-label="Descrição do fluxo"
                maxLength={280}
                value={draft.description}
                onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))}
                placeholder="Descrição do fluxo (opcional)"
                className="client-input min-h-[120px] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
            <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--cliente-card-text-soft)]">Guia de construcao</p>
            <div className="mt-3 space-y-2 text-sm text-[var(--cliente-card-text-muted)]">
              <p>1. Defina o gatilho que ativa a regra.</p>
              <p>2. Use filtros para restringir origem, canal, etapa e score.</p>
              <p>3. Organize a cadência com espera e prioridade para cada etapa.</p>
              <p>4. Salve e acompanhe o resultado nas listas logo abaixo.</p>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
            <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Filtros do fluxo</p>
        <div className="mt-3 grid gap-3 md:grid-cols-6">
          <AutomationStageFilters stages={stages} selected={draft.stageIn} disabled={!pipelineReady || saving}
            onChange={stageIn => setDraft(current => ({ ...current, stageIn }))} />

          <label className="space-y-2 text-xs text-[var(--cliente-card-text-soft)]">
            <span>Origens (separadas por virgula)</span>
            <textarea
              value={draft.sourceInInput}
              onChange={(event) => setDraft((current) => ({ ...current, sourceInInput: event.target.value }))}
              placeholder="meta ads, whatsapp, indicacao"
              className="client-input min-h-[132px] w-full px-3 py-2 text-sm"
            />
          </label>

          <label className="space-y-2 text-xs text-[var(--cliente-card-text-soft)]">
            <span>Canais (separados por virgula)</span>
            <textarea
              value={draft.channelInInput}
              onChange={(event) => setDraft((current) => ({ ...current, channelInInput: event.target.value }))}
              placeholder="whatsapp, instagram, messenger, site_chat"
              className="client-input min-h-[132px] w-full px-3 py-2 text-sm"
            />
          </label>

          <label className="space-y-2 text-xs text-[var(--cliente-card-text-soft)]">
            <span>Sinais da IA (separados por virgula)</span>
            <textarea
              value={draft.aiNextActionInInput}
              onChange={(event) => setDraft((current) => ({ ...current, aiNextActionInInput: event.target.value }))}
              placeholder="preparar_proposta_comercial, agendar_proximo_passo"
              className="client-input min-h-[132px] w-full px-3 py-2 text-sm"
            />
          </label>

          <label className="space-y-2 text-xs text-[var(--cliente-card-text-soft)]">
            <span>Score minimo</span>
            <input
              value={draft.scoreGte}
              onChange={(event) => setDraft((current) => ({ ...current, scoreGte: event.target.value }))}
              placeholder="80"
              className="client-input px-3 py-2 text-sm"
            />
          </label>

          <label className="space-y-2 text-xs text-[var(--cliente-card-text-soft)]">
            <span>Aguardar ao menos (h)</span>
            <input
              value={draft.waitAtLeastHours}
              onChange={(event) => setDraft((current) => ({ ...current, waitAtLeastHours: event.target.value }))}
              placeholder="2"
              className="client-input px-3 py-2 text-sm"
            />
          </label>
        </div>
      </div>

      <div className="mt-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-white">Acoes</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  actions: sortActionDrafts(current.actions).map((item, actionIndex) => ({
                    ...item,
                    sequenceOrder: String(actionIndex + 1),
                  })),
                }))
              }
              className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-sm text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)]"
            >
              Ordenar cadencia
            </button>
            <button
              type="button"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  actions: [
                    ...current.actions,
                    { ...createEmptyAction(), sequenceOrder: String(current.actions.length + 1) },
                  ],
                }))
              }
              disabled={draft.actions.length >= AUTOMATION_ACTION_LIMIT || saving}
              className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-sm text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)]"
            >
              Adicionar etapa
            </button>
          </div>
        </div>

        <div className="mt-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-accent-soft)] p-3">
          <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Sequência das etapas</p>
          <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-4">
            {orderedDraftActions.map((action, index) => (
              <div
                key={`preview_${index}`}
                className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <StateBadge label={`etapa ${index + 1}`} tone="neutral" />
                  <StateBadge
                    label={getCadenceLabel(asNumber(action.waitInHours))}
                    tone={asNumber(action.waitInHours) > 0 ? "warning" : "success"}
                  />
                </div>
                <p className="mt-3 text-sm font-medium text-[var(--cliente-card-text)]">{ACTION_LABELS[action.type]}</p>
                <p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">
                  {getActionSummary({
                    ...action,
                    dueInHours: automationFieldNumber(action.dueInHours),
                    waitInHours: automationFieldNumber(action.waitInHours),
                  })}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-3 space-y-3">
          {draft.actions.map((action, index) => (
            <div
              key={`${action.type}_${index}`}
              className={`rounded-2xl border p-3 ${
                selectedActionIndex === index
                  ? "border-[var(--cliente-border-strong)] bg-[var(--cliente-accent-soft)]"
                  : "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)]"
              }`}
            >
              <div className="grid gap-3 md:grid-cols-[180px_1fr_auto]">
                <select
                  value={action.type}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      actions: current.actions.map((item, itemIndex) =>
                        itemIndex === index
                          ? {
                              ...createEmptyAction(event.target.value as AutomationActionType),
                              sequenceOrder: item.sequenceOrder,
                              waitInHours: item.waitInHours,
                            }
                          : item
                      ),
                    }))
                  }
                  className="client-input px-3 py-2 text-sm"
                >
                  {Object.entries(ACTION_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>

                <div className="grid gap-3 md:grid-cols-2">
                  <input
                    inputMode="numeric"
                    aria-label={`Ordem da etapa ${index + 1}`}
                    value={action.sequenceOrder}
                    onChange={(event) => updateAction(index, { sequenceOrder: event.target.value })}
                    placeholder="Ordem (ex: 1)"
                    className="client-input px-3 py-2 text-sm"
                  />
                  <input
                    inputMode="decimal"
                    aria-label={`Espera da etapa ${index + 1} em horas`}
                    value={action.waitInHours}
                    onChange={(event) => updateAction(index, { waitInHours: event.target.value })}
                    placeholder="Espera antes da acao (h)"
                    className="client-input px-3 py-2 text-sm"
                  />

                  {action.type === "create_task" || action.type === "follow_up" ? (
                    <>
                      <input
                        value={action.title}
                        onChange={(event) => updateAction(index, { title: event.target.value })}
                        aria-label={`Título da etapa ${index + 1}`}
                        maxLength={180}
                        placeholder={action.type === "create_task" ? "Título da tarefa" : "Título do retorno"}
                        className="client-input px-3 py-2 text-sm"
                      />
                      <input
                        value={action.dueInHours}
                        onChange={(event) => updateAction(index, { dueInHours: event.target.value })}
                        inputMode="decimal"
                        aria-label={`Prazo em horas da etapa ${index + 1}`}
                        placeholder="Prazo em horas"
                        className="client-input px-3 py-2 text-sm"
                      />
                    </>
                  ) : null}

                  {action.type === "move_stage" ? <select aria-label={`Etapa de destino da ação ${index + 1}`} value={action.stageId || ""} disabled={!pipelineReady || saving}
                    onChange={event => updateAction(index, { stageId: event.target.value })} className="client-input min-w-0 px-3 py-2 text-sm">
                    <option value="">Etapa de destino</option>
                    {stages.map(stage => <option key={stage.id} value={stage.id}>{stage.label}</option>)}
                    {action.stageId && !stages.some(stage => stage.id === action.stageId) ? <option value={action.stageId} disabled>{action.stageId} · etapa anterior</option> : null}
                  </select> : null}

                  {action.type === "alert_human" ? <>
                    <input aria-label={`Título do aviso da etapa ${index + 1}`} value={action.title} maxLength={180} placeholder="Título do aviso"
                      onChange={event => updateAction(index, { title: event.target.value })} className="client-input px-3 py-2 text-sm" />
                    <textarea aria-label={`Texto do aviso da etapa ${index + 1}`} value={action.text} maxLength={1600} placeholder="Texto para a equipe"
                      onChange={event => updateAction(index, { text: event.target.value })} className="client-input min-h-20 px-3 py-2 text-sm" />
                  </> : null}

                  {action.type === "add_note" ? (
                    <textarea
                      value={action.text}
                      onChange={(event) => updateAction(index, { text: event.target.value })}
                      placeholder="Texto da nota automatica"
                      className="client-input min-h-[88px] px-3 py-2 text-sm md:col-span-2"
                    />
                  ) : null}

                  {action.type === "send_message" ? (
                    <textarea
                      value={action.text}
                      onChange={(event) => updateAction(index, { text: event.target.value })}
                      placeholder="Mensagem de follow-up automatica"
                      className="client-input min-h-[88px] px-3 py-2 text-sm md:col-span-2"
                    />
                  ) : null}

                  {action.type === "add_tag" ? (
                    <input
                      value={action.tag}
                      onChange={(event) => updateAction(index, { tag: event.target.value })}
                      placeholder="tag-comercial"
                      className="client-input px-3 py-2 text-sm"
                    />
                  ) : null}

                  {action.type === "set_priority" ? (
                    <select
                      value={action.priority}
                      onChange={(event) => updateAction(index, { priority: event.target.value })}
                      className="client-input px-3 py-2 text-sm"
                    >
                      <option value="low">low</option>
                      <option value="medium">medium</option>
                      <option value="high">high</option>
                    </select>
                  ) : null}
                </div>

                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => moveAction(index, -1)}
                    aria-label={`Subir etapa ${index + 1}`}
                    disabled={index === 0}
                    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-sm text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)] disabled:opacity-40"
                  >
                    <MoveUp className="mx-auto h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveAction(index, 1)}
                    aria-label={`Descer etapa ${index + 1}`}
                    disabled={index === draft.actions.length - 1}
                    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-sm text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)] disabled:opacity-40"
                  >
                    <MoveDown className="mx-auto h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        actions: current.actions
                          .filter((_, itemIndex) => itemIndex !== index)
                          .map((item, actionIndex) => ({ ...item, sequenceOrder: String(actionIndex + 1) })),
                      }))
                    }
                    className="rounded-xl border border-rose-400/20 bg-rose-500/10 px-3 py-2 text-sm text-rose-100 transition hover:bg-rose-500/15"
                  >
                    Remover
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedActionIndex(index)}
                    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-muted)]"
                  >
                    Inspecionar
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {validationIssues.length ? <ul aria-label="Pendências do fluxo" className="mt-4 list-disc space-y-1 pl-5 text-sm">
        {validationIssues.map(issue => <li key={issue}>{issue}</li>)}
      </ul> : null}
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={onSave}
          disabled={saving || validationIssues.length > 0}
          className="inline-flex items-center gap-2 rounded-xl bg-[var(--cliente-accent)] px-4 py-2 text-sm font-semibold text-white transition hover:brightness-95 disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Salvar fluxo
        </button>
      </div>
    </PanelCard>
  );
}

function QueuePill({ label, value }: { label: string; value: number }) {
  return (
    <div className="automacoes-queue-pill rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3">
      <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">{label}</p>
      <p className="mt-2 text-xl font-semibold text-white">{value}</p>
    </div>
  );
}

function HealthRow({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
  return (
    <div
      className={`automacoes-health-row rounded-xl border px-3 py-3 ${
        danger
          ? "border-rose-500/30 bg-rose-500/10"
          : "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)]"
      }`}
    >
      <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">{label}</p>
      <p className="mt-2 text-xl font-semibold text-white">{value}</p>
    </div>
  );
}

function Insight({ title, description }: { title: string; description: string }) {
  return (
    <div className="automacoes-insight-card rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3">
      <p className="text-sm font-medium text-[var(--cliente-card-text)]">{title}</p>
      <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">{description}</p>
    </div>
  );
}
