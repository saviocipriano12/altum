"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Bot,
  CheckCircle2,
  Headphones,
  Loader2,
  Mic2,
  Package,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  UsersRound,
  Volume2,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { BUSINESS_ASK_PATH } from "@/lib/client-business-chat";
import { fetchInboxJson } from "@/lib/inbox-request";
import { OTHER_AI_VOICES, RECOMMENDED_AI_VOICES, resolveAiVoice } from "@/lib/ai-voice-options";
import {
  ClientActionButton,
  PageHeader,
  PanelCard,
  SectionHeader,
  StatStrip,
  StateBadge,
} from "@/app/cliente/painel/components/ui";
import { CommercialAgentActionQueue } from "@/app/cliente/painel/components/commercial-agent-action-queue";
import AutomaticFollowUpSettings from "./automatic-follow-up-settings";
import { getBusinessProfile, type BusinessProfileId } from "@/lib/business-profiles";
import { AI_GUIDED_PREVIEWS } from "@/lib/ai-guided-preview";
import { DEFAULT_AI_PROVIDERS } from "@/lib/server/ai/operating-layer";
import {
  AI_EVALUATION_SCENARIOS,
  evaluateAiScenario,
  summarizeAiEvaluation,
  type AiEvaluationPreview,
  type AiEvaluationRunItem,
} from "@/lib/ai-evaluation";
import {
  ALTUM_ASSISTANT_ROLES,
  assistantRoleLabel,
  type AltumAssistantRole,
} from "@/lib/ai-assistant-role";

type AiSettings = {
  enabled: boolean;
  responsePaused?: boolean;
  agentName?: string;
  assistantRole?: AltumAssistantRole;
  toneOfVoice: string;
  businessSummary: string;
  objective?: string;
  commercialBrain?: {
    businessModel?: string;
    idealCustomer?: string;
    revenuePriorities?: string;
    diagnosisStyle?: string;
    customSolutionPolicy?: string;
    handoffCriteria?: string;
    proposalStyle?: string;
    followUpStrategy?: string;
    forbiddenSalesMoves?: string;
  };
  responsiblePhone: string;
  handoffNotifyEnabled?: boolean;
  handoffNotifyPhones?: string[];
  voiceReplyEnabled?: boolean;
  voiceReplyVoice?: string;
  voiceReplyMode?: "audio_only" | "smart" | "always";
  voiceReplyMaxChars?: number;
  guardrails: string[];
  mandatoryQuestions?: string[];
  escalationTopics?: string[];
  whatsappTemplateFollowUpEnabled?: boolean;
  whatsappTemplateFollowUpName?: string;
  whatsappTemplateFollowUpLanguage?: string;
  whatsappTemplateFollowUpParams?: string[];
  tier?: "essential" | "growth" | "premium" | "elite" | "enterprise";
  autonomyMode?: "copilot" | "hybrid" | "autonomous";
  reasoningLevel?: "fast" | "balanced" | "deep";
  responseStyle?: "concise" | "consultative" | "premium_sales" | "closer";
  allowPremiumModels?: boolean;
  preferredProviders?: Array<"altum_rules" | "openai" | "anthropic" | "gemini" | "mistral">;
  conversationModelOverride?: string;
  extractionModelOverride?: string;
  monthlyBudgetUsd?: number;
  monthlyUsageCap?: number;
  rolloutMode?: "automatic" | "shadow";
  rolloutPercent?: number;
  agentVersion?: string;
  testOnly?: boolean;
  testChatIds?: string[];
};

type KbDoc = {
  id: string;
  type: "faq" | "catalog" | "policy";
  content: string;
  productName?: string | null;
};

type AiLog = {
  id: string;
  decision?: "respond" | "ask_more" | "handoff" | "skip";
  confidence?: number | null;
};

type PreviewResult = AiEvaluationPreview & {
  commerce?: { context?: unknown; status?: string; checkedAt?: string | null } | null;
};

type SimTurn = {
  id: string;
  sender: "client" | "ai";
  text: string;
  decision?: string;
  sources?: string[];
};

const EMPTY_SETTINGS: AiSettings = {
  enabled: true,
  agentName: "",
  assistantRole: "sales",
  toneOfVoice: "consultivo, natural e direto",
  businessSummary: "",
  objective: "",
  commercialBrain: {
    businessModel: "",
    idealCustomer: "",
    revenuePriorities: "",
    diagnosisStyle: "",
    customSolutionPolicy: "",
    handoffCriteria: "",
    proposalStyle: "",
    followUpStrategy: "",
    forbiddenSalesMoves: "",
  },
  responsiblePhone: "",
  handoffNotifyEnabled: true,
  handoffNotifyPhones: [],
  voiceReplyEnabled: false,
  voiceReplyVoice: "marin",
  voiceReplyMode: "audio_only",
  voiceReplyMaxChars: 460,
  guardrails: [],
  mandatoryQuestions: [],
  escalationTopics: [],
  whatsappTemplateFollowUpEnabled: true,
  whatsappTemplateFollowUpName: "follow_up_geral",
  whatsappTemplateFollowUpLanguage: "pt_BR",
  whatsappTemplateFollowUpParams: [],
  tier: "growth",
  autonomyMode: "hybrid",
  reasoningLevel: "balanced",
  responseStyle: "consultative",
  allowPremiumModels: false,
  preferredProviders: [...DEFAULT_AI_PROVIDERS],
  conversationModelOverride: "",
  extractionModelOverride: "",
  monthlyBudgetUsd: 100,
  monthlyUsageCap: 1500,
  rolloutMode: "automatic",
  rolloutPercent: 100,
  agentVersion: "conversation-v1",
  testOnly: false,
  testChatIds: [],
};

const RESPONSE_STYLES: ReadonlyArray<{
  id: NonNullable<AiSettings["responseStyle"]>;
  label: string;
  hint: string;
}> = [
  { id: "concise", label: "Direto e curto", hint: "Mensagens curtas estilo WhatsApp, ideal p/ varejo e agilidade" },
  { id: "consultative", label: "Consultivo", hint: "Entende o cenário antes de recomendar a solução" },
  { id: "closer", label: "Focado em fechamento", hint: "Conduz objeções e puxa proposta, PIX ou agenda" },
  { id: "premium_sales", label: "Alto valor", hint: "Atendimento executivo e detalhado para ticket alto" },
];

function audioBase64ToObjectUrl(base64: string, mimeType = "audio/mpeg") {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function formatDecisionPt(decision?: string) {
  if (decision === "handoff") return { label: "Passou p/ humano", tone: "warning" as const };
  if (decision === "ask_more") return { label: "Qualificou cliente", tone: "info" as const };
  if (decision === "skip") return { label: "Ignorou", tone: "neutral" as const };
  return { label: "Respondeu", tone: "success" as const };
}

export default function ClienteIaPage() {
  const { tenant } = useClienteTenant();
  return <AssistantWorkspace key={JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole])} />;
}

function AssistantWorkspace() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canManage = hasCapability("manage_ai");
  const canEditLeads = hasCapability("edit_leads");
  const canManageCommercial = hasCapability("manage_commercial");
  const isCommerceTenant = hasModule("commerce");

  const [loading, setLoading] = useState(true);
  const [settingsReady, setSettingsReady] = useState(false);
  const [hasKnowledge, setHasKnowledge] = useState(false);
  const [hasLogs, setHasLogs] = useState(false);
  const [indicatorsLoading, setIndicatorsLoading] = useState(true);
  const loadRequest = useRef<AbortController | null>(null);
  const configurationWriting = useRef(false);
  const workspaceActive = useRef(true);
  const voiceSampleRequest = useRef<AbortController | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingActive, setTogglingActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [businessProfileId, setBusinessProfileId] = useState<BusinessProfileId>("generic");

  const [settings, setSettings] = useState<AiSettings>(EMPTY_SETTINGS);
  const [operatingPlanStatus, setOperatingPlanStatus] = useState<{ tenantId: string; status: "active" | "suspended" } | null>(null);
  const [guardrailsText, setGuardrailsText] = useState("");
  const [mandatoryQuestionsText, setMandatoryQuestionsText] = useState("");
  const [escalationTopicsText, setEscalationTopicsText] = useState("");
  const [handoffNotifyPhonesText, setHandoffNotifyPhonesText] = useState("");
  const [testChatIdsText, setTestChatIdsText] = useState("");

  const [kbDocs, setKbDocs] = useState<KbDoc[]>([]);
  const [logs, setLogs] = useState<AiLog[]>([]);

  // Simulador WhatsApp ao vivo
  const [simInput, setSimInput] = useState("");
  const [simTurns, setSimTurns] = useState<SimTurn[]>([]);
  const [runningPreview, setRunningPreview] = useState(false);
  const simulatorRequest = useRef<AbortController | null>(null);
  const simulatorInput = useRef<HTMLInputElement>(null);
  const [simulatorError, setSimulatorError] = useState<string | null>(null);
  const [guidedPreview, setGuidedPreview] = useState<{ id: typeof AI_GUIDED_PREVIEWS[number]["id"]; step: number } | null>(null);
  const guidedScenario = AI_GUIDED_PREVIEWS.find(scenario => scenario.id === guidedPreview?.id);
  const nextPreviewPrompt = guidedScenario?.prompts[guidedPreview?.step ?? 0];
  const [lastCommerceContext, setLastCommerceContext] = useState<unknown>(undefined);

  // Bateria de qualidade (avançado)
  const [runningBatch, setRunningBatch] = useState(false);
  const [batchResults, setBatchResults] = useState<AiEvaluationRunItem[]>([]);

  // Teste de voz
  const [voiceSample, setVoiceSample] = useState<{ voice: string; url: string } | null>(null);
  const [runningVoice, setRunningVoice] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [savedPilot, setSavedPilot] = useState(false);

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId || !canManage) return;
    loadRequest.current?.abort();
    const controller = new AbortController();
    loadRequest.current = controller;
    const base = `/api/tenant/${encodeURIComponent(tenant.tenantId)}`;
    const get = <T,>(path: string) => fetchInboxJson<T>(signal => authedFetch(base + path, {
      signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
    }), 18_000);
    setIndicatorsLoading(true);
    void get<{ settings?: { businessProfileId?: BusinessProfileId } }>("/settings").then(({ response, payload }) => {
      if (!controller.signal.aborted && response.ok) setBusinessProfileId(payload?.settings?.businessProfileId || "generic");
    }).catch(() => undefined);
    void Promise.allSettled([
      get<{ items?: KbDoc[] }>("/kb-docs").then(({ response, payload }) => response.ok && Array.isArray(payload.items) ? payload.items : null)
        .catch(() => null).then((items) => {
          if (!controller.signal.aborted) {
            setHasKnowledge(items !== null);
            setKbDocs(items || []);
          }
        }),
      get<{ items?: AiLog[] }>("/ai-logs").then(({ response, payload }) => response.ok && Array.isArray(payload.items) ? payload.items : null)
        .catch(() => null).then((items) => {
          if (!controller.signal.aborted) {
            setHasLogs(items !== null);
            setLogs(items || []);
          }
        }),
    ]).then(() => {
      if (controller.signal.aborted) return;
      setIndicatorsLoading(false);
    });
    try {
      setLoading(true);
      setError(null);
      const { response, payload: settingsPayload } = await get<{
        ai?: AiSettings; tenantId?: string; error?: string; commercialExecution?: { status: "active" | "suspended" } | null;
      }>("/settings/ai");
      if (controller.signal.aborted) return;
      if (response.ok && settingsPayload?.ai
        && (!settingsPayload.tenantId || settingsPayload.tenantId === tenant.tenantId)) {
        setOperatingPlanStatus(settingsPayload.commercialExecution
          ? { tenantId: tenant.tenantId, status: settingsPayload.commercialExecution.status } : null);
        const raw = { ...EMPTY_SETTINGS, ...(settingsPayload.ai || {}) };
        const nextSettings: AiSettings = {
          ...raw,
          preferredProviders: raw.preferredProviders?.length ? raw.preferredProviders : [...DEFAULT_AI_PROVIDERS],
        };
        setSettings(nextSettings);
        setSavedPilot(Boolean(nextSettings.testOnly));
        setGuardrailsText((nextSettings.guardrails || []).join("\n"));
        setMandatoryQuestionsText((nextSettings.mandatoryQuestions || []).join("\n"));
        setEscalationTopicsText((nextSettings.escalationTopics || []).join("\n"));
        setHandoffNotifyPhonesText((nextSettings.handoffNotifyPhones || []).join("\n"));
        setTestChatIdsText((nextSettings.testChatIds || []).join("\n"));
        setSettingsReady(true);
      } else {
        setSettingsReady(false);
        setError(settingsPayload?.error || "Falha ao carregar configurações do assistente.");
      }
    } catch {
      if (!controller.signal.aborted) {
        setSettingsReady(false);
        setError("Falha ao carregar Assistente Cyprian.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [canManage, tenant?.tenantId]);

  useEffect(() => {
    workspaceActive.current = true;
    setVoiceSample(null);
    setRunningVoice(false);
    setVoiceError("");
    void loadData();
    return () => {
      workspaceActive.current = false;
      loadRequest.current?.abort();
      voiceSampleRequest.current?.abort();
      voiceSampleRequest.current = null;
      simulatorRequest.current?.abort();
      simulatorRequest.current = null;
    };
  }, [loadData]);

  const voicePreviewUrl = voiceSample?.url || "";
  useEffect(
    () => () => {
      if (voicePreviewUrl.startsWith("blob:")) URL.revokeObjectURL(voicePreviewUrl);
    },
    [voicePreviewUrl]
  );

  const businessProfile = useMemo(() => getBusinessProfile(businessProfileId), [businessProfileId]);

  const respondedCount = useMemo(() => logs.filter((l) => l.decision === "respond").length, [logs]);
  const handoffCount = useMemo(() => logs.filter((l) => l.decision === "handoff").length, [logs]);
  const catalogDocsCount = useMemo(() => kbDocs.filter((d) => d.type === "catalog").length, [kbDocs]);

  const isAssistantLive = settings.enabled && !settings.responsePaused;
  const selectedVoice = resolveAiVoice(settings.voiceReplyVoice);

  const operatingStatus = operatingPlanStatus?.tenantId === tenant?.tenantId ? operatingPlanStatus?.status : undefined;

  function buildSavePayload() {
    const merged = settings;
    const { enabled, responsePaused, testOnly, ...assistantSettings } = merged;
    return {
      ...assistantSettings,
      ...(operatingStatus ? {} : { enabled, responsePaused, testOnly }),
      handoffNotifyEnabled: merged.handoffNotifyEnabled !== false,
      handoffNotifyPhones: handoffNotifyPhonesText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      guardrails: guardrailsText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      mandatoryQuestions: mandatoryQuestionsText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      escalationTopics: escalationTopicsText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      testChatIds: operatingStatus ? undefined : testChatIdsText
        .split(/[\n,]/)
        .map((line) => line.trim())
        .filter(Boolean),
      preferredProviders: merged.preferredProviders?.length ? merged.preferredProviders : [...DEFAULT_AI_PROVIDERS],
    };
  }

  async function handleSaveSettings(event?: FormEvent) {
    event?.preventDefault();
    if (!tenant?.tenantId || !canManage || !settingsReady || configurationWriting.current) return;
    configurationWriting.current = true;
    setSavingSettings(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/settings/ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildSavePayload()),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!workspaceActive.current) return;
      if (!res.ok) {
        setError(payload.error || "Não foi possível salvar as configurações.");
        return;
      }
      setSuccess("Configurações do Assistente Cyprian salvas.");
      await loadData();
    } catch {
      setError("Não foi possível salvar as configurações.");
    } finally {
      configurationWriting.current = false;
      setSavingSettings(false);
    }
  }

  async function toggleAssistantLive() {
    if (!tenant?.tenantId || !canManage || !settingsReady || operatingStatus || configurationWriting.current) return;
    configurationWriting.current = true;
    setTogglingActive(true);
    setError(null);
    setSuccess(null);
    const nextLive = !isAssistantLive;
    const override: Partial<AiSettings> = nextLive
      ? { enabled: true, responsePaused: false }
      : { responsePaused: true };
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/settings/ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(override),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string; ai?: AiSettings };
      if (!workspaceActive.current) return;
      if (!res.ok) throw new Error(payload.error || "Falha ao alterar status.");
      setSettings((prev) => ({ ...prev, ...override }));
      const pilot = payload.ai ? Boolean(payload.ai.testOnly) : savedPilot;
      setSavedPilot(pilot);
      setSuccess(
        nextLive
          ? pilot ? "Respostas ativadas no modo piloto." : "Respostas automáticas ativadas."
          : "Respostas automáticas pausadas."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao alterar status.");
    } finally {
      configurationWriting.current = false;
      setTogglingActive(false);
    }
  }

  function applyQuickPreset(preset: "ecommerce" | "b2b_sdr" | "profile_default") {
    if (!canManage) return;
    if (preset === "ecommerce") {
      setSettings((prev) => ({
        ...prev,
        assistantRole: "sales",
        responseStyle: "concise",
        toneOfVoice: "ágil, simpático e direto ao ponto",
        objective:
          "Tirar dúvidas de produtos, tamanho/estoque, prazo de entrega e conduzir para o link de checkout ou PIX.",
        commercialBrain: {
          ...(prev.commercialBrain || {}),
          handoffCriteria:
            "Passar para humano quando houver troca/devolução complexa, atraso de transportadora ou pedido atacado especial.",
        },
      }));
      setMandatoryQuestionsText(
        ["Qual produto ou categoria você procura?", "Qual seu CEP para calcularmos o envio?"].join("\n")
      );
      setGuardrailsText(
        [
          "Nunca inventar estoque, cupom de desconto ou prazo de entrega.",
          "Usar apenas preços e links reais cadastrados no catálogo.",
          "Escrever mensagens curtas e fáceis de ler no celular.",
        ].join("\n")
      );
      setEscalationTopicsText(["Troca ou estorno", "Pedido atrasado", "Compra em grande volume / atacado"].join("\n"));
      setSuccess("Modelo Loja / E-commerce aplicado! Revise e clique em Salvar.");
      return;
    }

    if (preset === "b2b_sdr") {
      setSettings((prev) => ({
        ...prev,
        assistantRole: "sdr",
        responseStyle: "consultative",
        toneOfVoice: "consultivo, humano e objetivo, fazendo uma pergunta por vez",
        objective:
          "Entender rapidamente o cenário e a necessidade do cliente, qualificar perfil/urgência e agendar reunião com o especialista (Closer).",
        commercialBrain: {
          ...(prev.commercialBrain || {}),
          handoffCriteria:
            "Assim que o cliente demonstrar fit comercial, pedir proposta personalizada ou aceitar agendar reunião com o Closer.",
        },
      }));
      setMandatoryQuestionsText(
        [
          "Qual o principal desafio ou meta que vocês querem resolver agora?",
          "Como funciona a operação ou tamanho da equipe hoje?",
          "Qual o melhor horário para uma conversa rápida de 20 min com nosso especialista?",
        ].join("\n")
      );
      setGuardrailsText(
        [
          "Nunca fazer várias perguntas na mesma mensagem (evitar tom de interrogatório).",
          "Nunca inventar valores fechados de projetos sob medida sem diagnóstico.",
          "Ser cordial, direto e focado em destravar o próximo passo.",
        ].join("\n")
      );
      setEscalationTopicsText(
        ["Cliente pronto para reunião / Closer", "Negociação de contrato ou desconto", "Dúvida técnica específica"].join(
          "\n"
        )
      );
      setSuccess("Modelo SDR + Closer B2B aplicado! Revise e clique em Salvar.");
      return;
    }

    setSettings((prev) => ({
      ...prev,
      toneOfVoice: businessProfile.ai.toneOfVoice,
      objective: businessProfile.ai.objective,
    }));
    setGuardrailsText(businessProfile.ai.guardrails.join("\n"));
    setMandatoryQuestionsText(businessProfile.ai.mandatoryQuestions.join("\n"));
    setEscalationTopicsText(businessProfile.ai.escalationTopics.join("\n"));
    setSuccess(`Sugestões do perfil ${businessProfile.label} preenchidas. Clique em Salvar para confirmar.`);
  }

  async function sendSimulatorMessage(customText?: string) {
    const message = (customText ?? simInput).trim();
    if (!tenant?.tenantId || !settingsReady || !message || simulatorRequest.current) return;

    const request = new AbortController();
    simulatorRequest.current = request;
    const turnId = crypto.randomUUID();
    const historyPayload = simTurns.map((t) => ({
      sender: t.sender === "client" ? ("client" as const) : ("agent" as const),
      text: t.text,
    }));

    setRunningPreview(true);
    setSimulatorError(null);
    setSimInput(message);

    try {
      const { response, payload } = await fetchInboxJson<{ error?: string; preview?: PreviewResult }>(signal =>
        authedFetch(`/api/tenant/${tenant.tenantId}/ai-preview`, {
        method: "POST",
        signal: AbortSignal.any([signal, request.signal]),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          messageType: "text",
          history: historyPayload,
          assistantRole: settings.assistantRole || "sales",
          businessProfileId,
          commerceContext: lastCommerceContext,
        }),
      }), 45_000);
      if (simulatorRequest.current !== request || request.signal.aborted) return;
      if (!response.ok || !payload.preview) {
        throw new Error(payload.error || "Não foi possível simular a resposta agora.");
      }
      const preview = payload.preview;
      if (preview.commerce?.context !== undefined) {
        setLastCommerceContext(preview.commerce.context);
      }
      const decision = preview.plannerDecision?.decision;
      const sources = (preview.matchedKbDocs || [])
        .map((doc) => doc.preview?.slice(0, 32) || doc.type)
        .filter(Boolean);
      setSimTurns((prev) => [
        ...prev,
        { id: `u-${turnId}`, sender: "client", text: message },
        {
          id: `a-${turnId}`,
          sender: "ai",
          text:
            preview.responseText ||
            (decision === "handoff"
              ? "[Conversa encaminhada para atendimento humano]"
              : "[Sem resposta de texto gerada]"),
          decision,
          sources,
        },
      ]);
      setSimInput("");
      setGuidedPreview(current => current && guidedScenario && current.step < guidedScenario.prompts.length
        ? { ...current, step: current.step + 1 } : current);
    } catch (err) {
      if (simulatorRequest.current === request && !request.signal.aborted) {
        setSimulatorError(err instanceof Error && err.name !== "TimeoutError" && err.name !== "AbortError"
          ? err.message : "A resposta demorou. Você pode reenviar a mesma mensagem.");
      }
    } finally {
      if (simulatorRequest.current === request) {
        simulatorRequest.current = null;
        setRunningPreview(false);
      }
    }
  }

  function resetSimulator() {
    simulatorRequest.current?.abort();
    simulatorRequest.current = null;
    setRunningPreview(false);
    setSimTurns([]);
    setSimInput("");
    setGuidedPreview(null);
    setSimulatorError(null);
    setLastCommerceContext(undefined);
  }

  function clearVoiceSample() {
    voiceSampleRequest.current?.abort();
    voiceSampleRequest.current = null;
    setRunningVoice(false);
    setVoiceError("");
    setVoiceSample(null);
  }

  async function handleVoiceSample() {
    if (!tenant?.tenantId || !canManage || voiceSampleRequest.current) return;
    const controller = new AbortController();
    voiceSampleRequest.current = controller;
    setRunningVoice(true);
    setVoiceError("");
    setVoiceSample(null);
    try {
      const sampleText = `Olá! Aqui é ${settings.agentName?.trim() || "o assistente da equipe"}. Como posso te ajudar hoje?`;
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ai-voice/preview`, {
        method: "POST",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: sampleText,
          voice: selectedVoice.id,
          maxChars: settings.voiceReplyMaxChars || 460,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        audioBase64?: string;
        audioUrl?: string;
        audioMimeType?: string;
      };
      if (voiceSampleRequest.current !== controller) return;
      if (!res.ok || (!payload.audioBase64 && !payload.audioUrl)) {
        throw new Error(payload.error || "Não foi possível gerar amostra de voz.");
      }
      const url = payload.audioBase64
        ? audioBase64ToObjectUrl(payload.audioBase64, payload.audioMimeType || "audio/mpeg")
        : payload.audioUrl || "";
      setVoiceSample({ voice: selectedVoice.id, url });
    } catch (err) {
      if (voiceSampleRequest.current === controller) {
        setVoiceError(err instanceof Error && err.name !== "TimeoutError" ? err.message : "A amostra não ficou pronta. Tente ouvir a voz novamente.");
      }
    } finally {
      if (voiceSampleRequest.current === controller) {
        voiceSampleRequest.current = null;
        setRunningVoice(false);
      }
    }
  }

  async function handleRunEvaluationBatch() {
    if (!tenant?.tenantId || runningBatch) return;
    setRunningBatch(true);
    setError(null);
    try {
      const results: AiEvaluationRunItem[] = [];
      for (const scenario of AI_EVALUATION_SCENARIOS) {
        const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ai-preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: scenario.message,
            messageType: scenario.messageType || "text",
            history: scenario.history || [],
            leadMemory: scenario.leadMemory || null,
            assistantRole: scenario.assistantRole,
            businessProfileId: scenario.businessProfileId,
            evaluationScenarioId: scenario.id,
          }),
        });
        const payload = (await res.json().catch(() => ({}))) as { error?: string; preview?: PreviewResult };
        const preview = res.ok ? payload.preview || null : null;
        results.push({
          scenarioId: scenario.id,
          label: scenario.label,
          preview,
          error: res.ok ? null : payload.error || "Falha",
          verdict: preview
            ? evaluateAiScenario(preview, scenario)
            : { passed: false, issues: [payload.error || "Sem resposta"] },
        });
      }
      setBatchResults(results);
      await authedFetch(`/api/tenant/${tenant.tenantId}/ai-evaluations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "manual_console",
          results: results.map((item) => ({
            scenarioId: item.scenarioId,
            proofId: item.preview?.evaluationProofId || null,
          })),
        }),
      }).catch(() => undefined);
      const summary = summarizeAiEvaluation(results);
      setSuccess(`Teste completo finalizado: ${summary.approved}/${summary.total} cenários aprovados.`);
    } catch {
      setError("Falha ao rodar bateria de testes.");
    } finally {
      setRunningBatch(false);
    }
  }

  const quickPrompts = isCommerceTenant
    ? [
        "Oi! Quais produtos vocês têm a pronta entrega?",
        "Qual o prazo de entrega para o CEP 01310-100?",
        "Consigo pagar no PIX com desconto?",
        "Quero falar com um atendente sobre meu pedido",
      ]
    : [
        "Oi, vi o anúncio de vocês e queria entender como funciona",
        "Quanto custa em média para uma empresa de 10 pessoas?",
        "Podemos agendar uma conversa rápida amanhã às 15h?",
        "Prefiro falar direto com um consultor humano",
      ];

  if (!canManage) {
    return <div className="client-daily-page space-y-3">
      <PageHeader title="Assistente Cyprian" />
      <PanelCard className="p-4">
        <p className="text-sm">Você precisa de permissão para alterar o atendimento automático.</p>
        <Link href={BUSINESS_ASK_PATH} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline">Perguntar à Cyprian</Link>
      </PanelCard>
    </div>;
  }

  if (loading) {
    return (
      <div role="status" className="flex min-h-[35vh] items-center justify-center gap-2 text-sm">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--cliente-ai)]" aria-hidden="true" /> Carregando o Assistente…
      </div>
    );
  }

  if (!settingsReady) {
    return <div className="client-daily-page space-y-3">
      <PageHeader title="Assistente Cyprian" />
      <PanelCard className="p-4">
        <p role="alert" className="text-sm">{error || "As configurações do Assistente estão indisponíveis."}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <ClientActionButton type="button" onClick={() => void loadData()}>Tentar novamente</ClientActionButton>
          <Link href={BUSINESS_ASK_PATH} className="inline-flex min-h-11 items-center text-sm font-semibold underline">Perguntar à Cyprian</Link>
        </div>
      </PanelCard>
    </div>;
  }

  const activeAssistant = operatingStatus ? operatingStatus === "active" : settings.enabled && !settings.responsePaused;
  const pilot = !operatingStatus && savedPilot;
  const assistantStatus = activeAssistant
    ? operatingStatus ? "Plano ativo" : pilot ? "Modo piloto" : "Atendendo ao vivo"
    : pilot ? "Piloto pausado" : "Pausado";

  return (
    <div className="client-daily-page space-y-4">
      <PageHeader
        title="Assistente Cyprian"
        subtitle={settings.agentName?.trim() ? `Atendimento automático de ${settings.agentName}` : "Configure e teste o atendimento automático."}
        badge={
          <StateBadge
            label={assistantStatus}
            tone={!activeAssistant ? "warning" : pilot ? "info" : "ai"}
          />
        }
        actions={
          <>
            <a href="#simulador-whatsapp" className="inline-flex min-h-11 items-center rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-semibold sm:min-h-9">Testar atendimento</a>
            {canManage ? (
              <Link href="/cliente/painel/ia/plano" className="inline-flex min-h-10 items-center rounded-xl border border-[var(--cliente-border)] px-3 py-2 text-sm font-semibold">
                Plano de atendimento
              </Link>
            ) : null}
            {canManage && !operatingStatus ? (
              <ClientActionButton
                type="button"
                variant="secondary"
                disabled={togglingActive || savingSettings}
                onClick={() => void toggleAssistantLive()}
              >
                {togglingActive ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isAssistantLive ? (
                  <PauseCircle className="h-3.5 w-3.5 text-[var(--cliente-warning)]" />
                ) : (
                  <PlayCircle className="h-3.5 w-3.5 text-[var(--cliente-success)]" />
                )}
                {isAssistantLive ? "Pausar respostas" : "Ativar respostas"}
              </ClientActionButton>
            ) : null}

            {canManage ? (
              <ClientActionButton
                type="button"
                variant="primary"
                disabled={savingSettings || togglingActive}
                onClick={() => void handleSaveSettings()}
              >
                {savingSettings ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Salvar configurações
              </ClientActionButton>
            ) : null}
          </>
        }
      />

      <details className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5">
        <summary className="cursor-pointer py-1 text-sm font-semibold">Indicadores do Assistente</summary>
        <div className="mt-2"><StatStrip
        items={[
          {
            label: "Papel atual",
            value: assistantRoleLabel(settings.assistantRole || "sales"),
            tone: "ai",
          },
          {
            label: "Respostas recentes",
            value: hasLogs ? String(respondedCount) : "—",
            tone: "success",
          },
          {
            label: "Encaminhadas à equipe",
            value: hasLogs ? String(handoffCount) : "—",
            tone: handoffCount > 0 ? "warning" : "neutral",
          },
          {
            label: "Base & catálogo",
            value: hasKnowledge ? `${kbDocs.length} itens` : "—",
            subvalue: hasKnowledge ? catalogDocsCount ? `${catalogDocsCount} ofertas` : "Adicionar conhecimento" : undefined,
            tone: kbDocs.length > 0 ? "info" : "warning",
          },
        ]}
        /></div>
      </details>

      {canManage && hasCapability("respond_inbox") && hasModule("crm") && tenant?.tenantId
        ? <AutomaticFollowUpSettings tenantId={tenant.tenantId} /> : null}

      {error ? (
        <div role="alert" className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-danger)_28%,var(--cliente-border))] bg-[var(--cliente-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {error}
        </div>
      ) : null}

      {success ? (
        <div role="status" className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-success)_28%,var(--cliente-border))] bg-[var(--cliente-success-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {success}
        </div>
      ) : null}

      {!indicatorsLoading && (!hasKnowledge || !hasLogs) ? <p role="status" className="text-sm text-[var(--cliente-card-text-muted)]">
        {!hasKnowledge && !hasLogs ? "A base de conhecimento e a atividade recente estão indisponíveis." : !hasKnowledge ? "A base de conhecimento está indisponível." : "A atividade recente está indisponível."}
      </p> : null}

      {tenant?.tenantId ? (
        <CommercialAgentActionQueue
          key={tenant.tenantId}
          tenantId={tenant.tenantId}
          canEditLeads={canEditLeads}
          canManageCommercial={canManageCommercial}
        />
      ) : null}

      {/* Atalhos rápidos para alimentar o cérebro da IA sem poluir esta tela */}
      <div className="grid gap-2.5 sm:grid-cols-3">
        <Link
          href="/cliente/painel/conhecimento"
          className="flex items-center justify-between rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 transition hover:border-[var(--cliente-border-strong)]"
        >
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-4 w-4 text-[var(--cliente-ai)]" />
            <div>
              <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Base de conhecimento</p>
              <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Perguntas frequentes, prazos e políticas</p>
            </div>
          </div>
          <StateBadge label={hasKnowledge ? String(kbDocs.length) : "—"} tone="neutral" />
        </Link>

        <Link
          href="/cliente/painel/produtos-servicos"
          className="flex items-center justify-between rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 transition hover:border-[var(--cliente-border-strong)]"
        >
          <div className="flex items-center gap-2.5">
            <Package className="h-4 w-4 text-[var(--cliente-primary)]" />
            <div>
              <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Catálogo & Ofertas</p>
              <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Preços e links que a IA recomenda</p>
            </div>
          </div>
          <StateBadge label={hasKnowledge ? String(catalogDocsCount) : "—"} tone="neutral" />
        </Link>

        <Link
          href="/cliente/painel/handoffs"
          className="flex items-center justify-between rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 transition hover:border-[var(--cliente-border-strong)]"
        >
          <div className="flex items-center gap-2.5">
            <Headphones className="h-4 w-4 text-[var(--cliente-warning)]" />
            <div>
              <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Pediram humano</p>
              <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Conversas escaladas para a equipe</p>
            </div>
          </div>
          <StateBadge label={hasLogs ? String(handoffCount) : "—"} tone={handoffCount > 0 ? "warning" : "neutral"} />
        </Link>
      </div>

      {/* Layout 2 Colunas: Configuração Guiada (Esq) + Simulador WhatsApp Sticky (Dir) */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_410px] xl:items-start">
        <form onSubmit={handleSaveSettings} className="space-y-4">
          {/* Modelos prontos de 1 clique */}
          {canManage ? (
            <PanelCard className="p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">
                    Começar com modelo pronto de operação
                  </p>
                  <p className="text-[11.5px] text-[var(--cliente-card-text-soft)]">
                    Preenche perguntas, postura e regras ideais para o seu tipo de venda em 1 clique.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <ClientActionButton
                    type="button"
                    variant="secondary"
                    onClick={() => applyQuickPreset("ecommerce")}
                  >
                    <ShoppingBag className="h-3.5 w-3.5 text-[var(--cliente-primary)]" />
                    Loja / E-commerce
                  </ClientActionButton>
                  <ClientActionButton
                    type="button"
                    variant="secondary"
                    onClick={() => applyQuickPreset("b2b_sdr")}
                  >
                    <UsersRound className="h-3.5 w-3.5 text-[var(--cliente-ai)]" />
                    Time SDR + Closer B2B
                  </ClientActionButton>
                </div>
              </div>
            </PanelCard>
          ) : null}

          {/* PASSO 1: IDENTIDADE E PAPEL */}
          <PanelCard className="space-y-4 p-4">
            <SectionHeader
              eyebrow="Passo 1"
              title="Quem é o assistente e o que você vende"
              subtitle="Explique o básico como você explicaria para um vendedor novo no primeiro dia."
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="assistant-agent-name" className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                  Nome do assistente
                </label>
                <input
                  id="assistant-agent-name"
                  value={settings.agentName || ""}
                  disabled={!canManage}
                  onChange={(e) => setSettings((p) => ({ ...p, agentName: e.target.value }))}
                  placeholder="Ex.: Sofia, Lucas, Atendimento Cyprian"
                  className="client-input h-9 w-full rounded-[8px] border px-3 text-[16px] outline-none sm:text-[13px]"
                />
              </div>

              <div>
                <label htmlFor="assistant-role" className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                  Função principal
                </label>
                <select
                  id="assistant-role"
                  value={settings.assistantRole || "sales"}
                  disabled={!canManage}
                  onChange={(e) =>
                    setSettings((p) => ({ ...p, assistantRole: e.target.value as AltumAssistantRole }))
                  }
                  className="client-input h-9 w-full rounded-[8px] border px-3 text-[16px] outline-none sm:text-[13px]"
                >
                  {ALTUM_ASSISTANT_ROLES.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.label} — {role.description.slice(0, 52)}...
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <p id="assistant-answer-style" className="mb-1.5 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                Estilo das respostas no WhatsApp
              </p>
              <div role="group" aria-labelledby="assistant-answer-style" className="grid gap-2 sm:grid-cols-2">
                {RESPONSE_STYLES.map((style) => {
                  const selected = (settings.responseStyle || "consultative") === style.id;
                  return (
                    <button
                      key={style.id}
                      type="button"
                      aria-pressed={selected}
                      disabled={!canManage}
                      onClick={() => setSettings((p) => ({ ...p, responseStyle: style.id }))}
                      className={
                        selected
                          ? "rounded-[8px] border border-[var(--cliente-selection)] bg-[var(--cliente-selection-soft)] p-2.5 text-left"
                          : "rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-2.5 text-left transition hover:border-[var(--cliente-border-strong)]"
                      }
                    >
                      <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">{style.label}</p>
                      <p className="mt-0.5 text-[11px] text-[var(--cliente-card-text-soft)]">{style.hint}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="assistant-business-summary" className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                Sobre sua empresa, produtos e diferenciais
              </label>
              <textarea
                id="assistant-business-summary"
                rows={3}
                value={settings.businessSummary}
                disabled={!canManage}
                onChange={(e) => setSettings((p) => ({ ...p, businessSummary: e.target.value }))}
                placeholder="Ex.: Somos uma loja especializada em suplementos com entrega expressa em SP, ou uma consultoria B2B de energia solar para empresas..."
                className="client-input w-full rounded-[8px] border p-3 text-[16px] outline-none sm:text-[13px]"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="assistant-objective" className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                  Objetivo da conversa
                </label>
                <input
                  id="assistant-objective"
                  value={settings.objective || ""}
                  disabled={!canManage}
                  onChange={(e) => setSettings((p) => ({ ...p, objective: e.target.value }))}
                  placeholder="Ex.: Qualificar e agendar reunião / Enviar link PIX"
                  className="client-input h-9 w-full rounded-[8px] border px-3 text-[16px] outline-none sm:text-[13px]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                  Tom de voz
                </label>
                <input
                  value={settings.toneOfVoice}
                  disabled={!canManage}
                  onChange={(e) => setSettings((p) => ({ ...p, toneOfVoice: e.target.value }))}
                  placeholder="Ex.: Próximo, educado e objetivo"
                  className="client-input h-9 w-full rounded-[8px] border px-3 text-[16px] outline-none sm:text-[13px]"
                />
              </div>
            </div>
          </PanelCard>

          {/* PASSO 2: QUALIFICAÇÃO, LIMITES E VOZ */}
          <PanelCard className="space-y-4 p-4">
            <SectionHeader
              eyebrow="Passo 2"
              title="Perguntas de qualificação, limites e voz"
              subtitle="O que a IA precisa descobrir do cliente e o que ela nunca pode prometer."
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                  Perguntas que a IA faz durante a conversa (1 por linha)
                </label>
                <textarea
                  rows={4}
                  value={mandatoryQuestionsText}
                  disabled={!canManage}
                  onChange={(e) => setMandatoryQuestionsText(e.target.value)}
                  placeholder={"Qual produto você procura?\nQual seu CEP ou cidade?"}
                  className="client-input w-full rounded-[8px] border p-3 text-[16px] outline-none sm:text-[12.5px]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                  O que a IA NUNCA deve fazer (1 regra por linha)
                </label>
                <textarea
                  rows={4}
                  value={guardrailsText}
                  disabled={!canManage}
                  onChange={(e) => setGuardrailsText(e.target.value)}
                  placeholder={"Nunca inventar desconto\nNão prometer prazo sem consultar"}
                  className="client-input w-full rounded-[8px] border p-3 text-[16px] outline-none sm:text-[12.5px]"
                />
              </div>
            </div>

            {/* Resposta em áudio opcional */}
            <div className="rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-[var(--cliente-card-text)]">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.voiceReplyEnabled)}
                    disabled={!canManage}
                    onChange={(e) => {
                      clearVoiceSample();
                      setSettings((p) => ({ ...p, voiceReplyEnabled: e.target.checked }));
                    }}
                    className="h-4 w-4 rounded accent-[var(--cliente-ai)]"
                  />
                  <Mic2 className="h-4 w-4 text-[var(--cliente-ai)]" />
                  Permitir que a IA responda com áudio natural no WhatsApp
                </label>

                {settings.voiceReplyEnabled ? (
                  <ClientActionButton
                    type="button"
                    variant="secondary"
                    disabled={runningVoice || !canManage}
                    onClick={() => void handleVoiceSample()}
                  >
                    {runningVoice ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Volume2 className="h-3.5 w-3.5" />}
                    {runningVoice ? "Gerando amostra…" : "Ouvir voz"}
                  </ClientActionButton>
                ) : null}
              </div>

              {settings.voiceReplyEnabled ? (
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="assistant-voice" className="mb-1 block text-[11px] font-medium text-[var(--cliente-card-text-soft)]">
                      Voz escolhida
                    </label>
                    <select
                      id="assistant-voice"
                      value={selectedVoice.id}
                      disabled={!canManage}
                      onChange={(e) => {
                        clearVoiceSample();
                        setSettings((p) => ({ ...p, voiceReplyVoice: e.target.value }));
                      }}
                      className="client-input min-h-11 w-full rounded-[7px] border px-2.5 text-base outline-none sm:text-[12.5px]"
                    >
                      <optgroup label="Recomendadas">
                        {RECOMMENDED_AI_VOICES.map((voice) => (
                          <option key={voice.id} value={voice.id}>{voice.label} — {voice.profile}</option>
                        ))}
                      </optgroup>
                      <optgroup label="Outras vozes">
                        {OTHER_AI_VOICES.map((voice) => (
                          <option key={voice.id} value={voice.id}>{voice.label}</option>
                        ))}
                      </optgroup>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--cliente-card-text-soft)]">
                      Quando mandar áudio
                    </label>
                    <select
                      value={settings.voiceReplyMode || "audio_only"}
                      disabled={!canManage}
                      onChange={(e) =>
                        setSettings((p) => ({
                          ...p,
                          voiceReplyMode: e.target.value as "audio_only" | "smart" | "always",
                        }))
                      }
                      className="client-input h-8 w-full rounded-[7px] border px-2.5 text-[12.5px] outline-none"
                    >
                      <option value="audio_only">Quando o cliente mandar áudio</option>
                      <option value="smart">Modo inteligente (explicações curtas)</option>
                      <option value="always">Sempre que possível</option>
                    </select>
                  </div>

                  {voiceError ? <p role="alert" className="text-sm text-[var(--cliente-danger)] sm:col-span-2">{voiceError}</p> : null}
                  {voiceSample?.voice === selectedVoice.id ? (
                    <div className="sm:col-span-2">
                      <audio controls aria-label={`Amostra de ${selectedVoice.label}`} src={voicePreviewUrl} className="h-9 w-full" />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </PanelCard>

          {/* PASSO 3: PASSAGEM PARA HUMANO (HANDOFF) */}
          <PanelCard className="space-y-4 p-4">
            <SectionHeader
              eyebrow="Passo 3"
              title="Quando passar para um vendedor humano"
              subtitle="Garanta que negociações quentes ou casos delicados avisem sua equipe na hora."
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                  Assuntos que exigem humano (1 por linha)
                </label>
                <textarea
                  rows={3}
                  value={escalationTopicsText}
                  disabled={!canManage}
                  onChange={(e) => setEscalationTopicsText(e.target.value)}
                  placeholder={"Cliente pronto para fechar\nPedido de desconto especial\nReclamação ou troca"}
                  className="client-input w-full rounded-[8px] border p-3 text-[16px] outline-none sm:text-[12.5px]"
                />
              </div>

              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--cliente-card-text-soft)]">
                    WhatsApp do responsável p/ receber alerta
                  </label>
                  <input
                    value={settings.responsiblePhone}
                    disabled={!canManage}
                    onChange={(e) => setSettings((p) => ({ ...p, responsiblePhone: e.target.value }))}
                    placeholder="Ex.: 5511999999999"
                    className="client-input h-9 w-full rounded-[8px] border px-3 text-[16px] outline-none sm:text-[13px]"
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--cliente-card-text-muted)]">
                  <input
                    type="checkbox"
                    checked={settings.handoffNotifyEnabled !== false}
                    disabled={!canManage}
                    onChange={(e) => setSettings((p) => ({ ...p, handoffNotifyEnabled: e.target.checked }))}
                    className="h-4 w-4 rounded accent-[var(--cliente-primary)]"
                  />
                  Avisar no WhatsApp da equipe quando um cliente pedir humano
                </label>
              </div>
            </div>
          </PanelCard>

          {/* CONTROLES AVANÇADOS (Recolhido para não poluir a operação diária) */}
          {canManage ? (
            <details className="rounded-[12px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
              <summary className="flex cursor-pointer list-none items-center justify-between text-[13px] font-semibold text-[var(--cliente-card-text)]">
                <span className="inline-flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-[var(--cliente-card-text-soft)]" />
                  Controles avançados
                </span>
                <span className="text-[11.5px] font-normal text-[var(--cliente-card-text-soft)]">Abrir</span>
              </summary>

              <div className="mt-4 space-y-4 border-t border-[var(--cliente-border)] pt-4">
                {!operatingStatus ? <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[var(--cliente-card-text)]">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.testOnly)}
                    onChange={(e) => setSettings((p) => ({ ...p, testOnly: e.target.checked }))}
                    className="h-4 w-4 rounded accent-[var(--cliente-primary)]"
                  />
                  Modo piloto: responder apenas conversas/IDs de teste listados abaixo
                </label> : null}

                {!operatingStatus && settings.testOnly ? (
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">
                      IDs das conversas liberadas para piloto (1 por linha)
                    </label>
                    <textarea
                      rows={2}
                      value={testChatIdsText}
                      onChange={(e) => setTestChatIdsText(e.target.value)}
                      placeholder="Cole o ID da conversa de teste"
                      className="client-input w-full rounded-[8px] border p-2.5 text-[12.5px] outline-none"
                    />
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">
                      Autonomia
                    </label>
                    <select
                      value={settings.autonomyMode || "hybrid"}
                      onChange={(e) =>
                        setSettings((p) => ({
                          ...p,
                          autonomyMode: e.target.value as "copilot" | "hybrid" | "autonomous",
                        }))
                      }
                      className="client-input h-8 w-full rounded-[7px] border px-2.5 text-[12.5px] outline-none"
                    >
                      <option value="copilot">Apenas sugerir à equipe</option>
                      <option value="hybrid">Híbrido (responde e escala)</option>
                      <option value="autonomous">Autônomo completo</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">
                      Profundidade de raciocínio
                    </label>
                    <select
                      value={settings.reasoningLevel || "balanced"}
                      onChange={(e) =>
                        setSettings((p) => ({
                          ...p,
                          reasoningLevel: e.target.value as "fast" | "balanced" | "deep",
                        }))
                      }
                      className="client-input h-8 w-full rounded-[7px] border px-2.5 text-[12.5px] outline-none"
                    >
                      <option value="fast">Mais rápido</option>
                      <option value="balanced">Equilibrado</option>
                      <option value="deep">Mais profundo</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">
                      Teto mensal de conversas IA
                    </label>
                    <input
                      type="number"
                      min="100"
                      value={settings.monthlyUsageCap ?? 1500}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, monthlyUsageCap: Number(e.target.value || 1500) }))
                      }
                      className="client-input h-8 w-full rounded-[7px] border px-2.5 text-[12.5px] outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                  <div>
                    <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">
                      Bateria automática de segurança
                    </p>
                    <p className="text-[11px] text-[var(--cliente-card-text-soft)]">
                      Testa {AI_EVALUATION_SCENARIOS.length} cenários críticos (preço, objeção e escalada humana).
                    </p>
                  </div>
                  <ClientActionButton
                    type="button"
                    variant="secondary"
                    disabled={runningBatch}
                    onClick={() => void handleRunEvaluationBatch()}
                  >
                    {runningBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                    Testar bateria
                  </ClientActionButton>
                </div>

                {batchResults.length > 0 ? (
                  <div className="space-y-1.5">
                    {batchResults.map((item) => (
                      <div
                        key={item.scenarioId}
                        className="flex items-center justify-between rounded-[7px] border border-[var(--cliente-border)] px-3 py-1.5 text-[12px]"
                      >
                        <span className="truncate font-medium text-[var(--cliente-card-text)]">{item.label}</span>
                        <StateBadge
                          label={item.verdict?.passed ? "Aprovado" : "Revisar"}
                          tone={item.verdict?.passed ? "success" : "warning"}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </details>
          ) : null}

          {canManage ? (
            <div className="flex justify-end">
              <ClientActionButton type="submit" variant="primary" disabled={savingSettings || togglingActive}>
                {savingSettings ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                Salvar configurações do Assistente
              </ClientActionButton>
            </div>
          ) : null}
        </form>

        {/* COLUNA DIREITA STICKY: SIMULADOR DE WHATSAPP AO VIVO */}
        <aside id="simulador-whatsapp" tabIndex={-1} className="scroll-mt-28 xl:sticky xl:top-[68px]">
          <PanelCard className="flex flex-col overflow-hidden p-0">
            {/* Cabeçalho estilo WhatsApp */}
            <div className="flex items-center justify-between border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3.5 py-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]">
                  <Bot className="h-4 w-4" />
                </span>
                <div>
                  <p className="text-[13px] font-semibold text-[var(--cliente-card-text)]">
                    Simulador WhatsApp
                  </p>
                  <p className="text-[11px] text-[var(--cliente-card-text-soft)]">
                    Converse como cliente para testar agora
                  </p>
                </div>
              </div>
              {simTurns.length > 0 || guidedPreview || runningPreview ? (
                <button
                  type="button"
                  onClick={resetSimulator}
                  className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[11.5px] font-medium text-[var(--cliente-card-text-muted)] hover:bg-[var(--cliente-card)] hover:text-[var(--cliente-card-text)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reiniciar
                </button>
              ) : null}
            </div>

            <details className="border-b border-[var(--cliente-border)] px-3.5 py-1">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Cenários de pré-vendas</summary>
              {guidedScenario ? <div className="space-y-2 pb-3 text-sm">
                <p className="font-semibold">{guidedScenario.label}</p>
                <p className="text-[var(--cliente-card-text-soft)]">{guidedScenario.observe}</p>
                {nextPreviewPrompt && !simInput && <button type="button" disabled={runningPreview}
                  className="min-h-11 text-left font-semibold text-[var(--cliente-ai)] underline"
                  onClick={() => { setSimInput(nextPreviewPrompt); simulatorInput.current?.focus(); }}>Preencher próxima mensagem</button>}
                {!nextPreviewPrompt && <p role="status">Roteiro concluído. Você pode continuar a conversa ou reiniciar.</p>}
              </div> : <div className="space-y-2 pb-3 text-sm">
                {simTurns.length || simInput.trim() ? <p className="text-[var(--cliente-card-text-soft)]">Reinicie a conversa ou limpe o rascunho para começar um cenário.</p> : null}
                <div className="flex flex-wrap gap-2">
                  {AI_GUIDED_PREVIEWS.map(scenario => <button key={scenario.id} type="button"
                    disabled={!settingsReady || runningPreview || simTurns.length > 0 || Boolean(simInput.trim())}
                    className="min-h-11 rounded-lg border border-[var(--cliente-border)] px-2.5 text-left font-medium hover:bg-[var(--cliente-surface-muted)] disabled:opacity-50"
                    onClick={() => {
                      setGuidedPreview({ id: scenario.id, step: 0 });
                      setSimulatorError(null);
                      setSimInput(scenario.prompts[0]);
                      simulatorInput.current?.focus();
                    }}>{scenario.label}</button>)}
                </div>
              </div>}
            </details>

            {!guidedScenario && (
            <div className="border-b border-[var(--cliente-border)] px-3.5 py-2.5">
              <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[var(--cliente-card-text-soft)]">
                Testar pergunta rápida:
              </p>
              <div className="flex flex-wrap gap-1.5">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={!settingsReady || runningPreview || Boolean(simInput.trim())}
                    onClick={() => void sendSimulatorMessage(prompt)}
                    className="rounded-full border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-2.5 py-1 text-left text-[11px] font-medium text-[var(--cliente-card-text-muted)] transition hover:border-[var(--cliente-border-strong)] hover:text-[var(--cliente-card-text)]"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>)}

            {/* Área de mensagens */}
            <div className="min-h-[300px] max-h-[420px] space-y-2.5 overflow-y-auto bg-[var(--cliente-bg)] p-3.5">
              {simTurns.length === 0 && !runningPreview ? (
                <div className="flex h-[260px] flex-col items-center justify-center text-center px-4">
                  <Sparkles className="h-6 w-6 text-[var(--cliente-ai)]" />
                  <p className="mt-2 text-[13px] font-semibold text-[var(--cliente-card-text)]">
                    Simule um atendimento real
                  </p>
                  <p className="mt-1 text-[12px] text-[var(--cliente-card-text-soft)]">
                    Escolha um cenário ou digite como cliente. O teste usa o papel selecionado e as regras salvas.
                  </p>
                </div>
              ) : (
                simTurns.map((turn) => {
                  if (turn.sender === "client") {
                    return (
                      <div key={turn.id} className="flex justify-end">
                        <div
                          data-v4-solid=""
                          className="max-w-[85%] rounded-[12px] rounded-tr-[3px] bg-[var(--cliente-success)] px-3 py-2 text-[12.5px] leading-relaxed text-white shadow-xs"
                        >
                          {turn.text}
                        </div>
                      </div>
                    );
                  }
                  const badge = formatDecisionPt(turn.decision);
                  return (
                    <div key={turn.id} className="flex flex-col items-start gap-1">
                      <div className="max-w-[90%] whitespace-pre-line rounded-[12px] rounded-tl-[3px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--cliente-card-text)] shadow-xs">
                        {turn.text}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pl-1">
                        <StateBadge label={badge.label} tone={badge.tone} />
                        {turn.sources?.slice(0, 2).map((src) => (
                          <span
                            key={src}
                            className="rounded bg-[var(--cliente-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--cliente-card-text-soft)]"
                          >
                            Fonte: {src}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}

              {runningPreview ? (
                <div role="status" className="flex items-center gap-2 text-[12px] text-[var(--cliente-card-text-soft)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--cliente-ai)]" />
                  Digitando resposta...
                </div>
              ) : null}
            </div>

            {/* Composer do simulador */}
            {simulatorError && <p role="alert" className="border-t border-[var(--cliente-border)] px-3 py-2 text-sm">{simulatorError}</p>}
            <div className="flex items-center gap-2 border-t border-[var(--cliente-border)] bg-[var(--cliente-card)] p-2.5">
              <input
                ref={simulatorInput}
                aria-label="Mensagem de teste"
                readOnly={runningPreview}
                maxLength={1400}
                value={simInput}
                onChange={(e) => setSimInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendSimulatorMessage();
                  }
                }}
                placeholder="Digite como um cliente..."
                className="client-input h-9 flex-1 rounded-[8px] border px-3 text-[16px] outline-none sm:text-[13px]"
              />
              <button
                type="button"
                disabled={!settingsReady || runningPreview || !simInput.trim()}
                onClick={() => void sendSimulatorMessage()}
                data-v4-solid=""
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-[var(--cliente-ai)] text-white transition hover:brightness-95 disabled:opacity-50"
                aria-label="Enviar mensagem de teste"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </PanelCard>
        </aside>
      </div>
    </div>
  );
}
