"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  ClipboardPen,
  Copy,
  ExternalLink,
  GripVertical,
  Loader2,
  Megaphone,
  Plus,
  Settings2,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { fetchInboxJson } from "@/lib/inbox-request";
import { commercialHref, commercialRecordId } from "@/lib/client-commercial-navigation";
import { useClienteShell } from "@/app/cliente/painel/components/cliente-shell";
import {
  CardTitle,
  ClientActionButton,
  EmptyState,
  MetricCard,
  PanelCard,
  SectionHeader,
  StateBadge,
} from "@/app/cliente/painel/components/ui";
import {
  defaultCaptureLandingConfig,
  normalizeCaptureLandingConfig,
  type CaptureLandingConfig,
} from "@/lib/capture-landing";
import {
  type CaptureFieldDefinition,
  type CaptureFieldType,
} from "@/lib/capture-form";
import {
  getBusinessProfile,
  getBusinessProfileCapturePreset,
  getBusinessProfilePipelineStages,
  type BusinessProfileId,
} from "@/lib/business-profiles";

type CaptureForm = {
  id: string;
  name: string;
  description?: string;
  sourceLabel?: string;
  defaultPipelineStage?: string;
  defaultOwnerId?: string;
  defaultOwnerName?: string;
  tags?: string[];
  status?: string;
  successMessage?: string;
  submitLabel?: string;
  widgetLauncherLabel?: string;
  widgetGreeting?: string;
  requirePhone?: boolean;
  requireEmail?: boolean;
  collectCompany?: boolean;
  collectMessage?: boolean;
  fields?: CaptureFieldDefinition[];
  landing?: CaptureLandingConfig;
  submissionsCount?: number;
  lastSubmissionAt?: string | null;
  updatedAt?: string | null;
};

type CaptureSubmission = {
  id: string;
  formId: string;
  formName: string;
  leadId: string;
  leadName: string;
  chatId?: string | null;
  canOpenLead?: boolean;
  canOpenLeadConversations?: boolean;
  phone?: string;
  email?: string;
  sourceLabel?: string;
  createdAt?: string | null;
};

type FormsPayload = {
  forms?: CaptureForm[];
  recentSubmissions?: CaptureSubmission[];
  topSources?: Array<{ label: string; total: number }>;
  topCampaigns?: Array<{ label: string; total: number }>;
  formPerformance?: Array<{ id: string; name: string; total: number; lastSubmissionAt?: string | null }>;
  error?: string;
};

type UserPayload = {
  items?: Array<{ userId?: string; name?: string; role?: string; status?: string; capabilities?: string[] }>;
};

type ChannelsPayload = {
  items?: Array<{ type?: string; phoneNumber?: string; status?: string }>;
};

type SettingsPayload = {
  settings?: {
    businessProfileId?: BusinessProfileId | string;
  };
};

function formatDate(value?: string | null) {
  if (!value) return "--";
  return new Date(value).toLocaleString("pt-BR");
}

function emptyFormState() {
  return {
    id: "",
    name: "",
    description: "",
    sourceLabel: "Formulario site",
    defaultPipelineStage: "captado",
    defaultOwnerId: "",
    tagsInput: "",
    status: "draft",
    successMessage: "Contato recebido com sucesso.",
    submitLabel: "Enviar",
    widgetLauncherLabel: "Abrir chat",
    widgetGreeting: "Digite sua mensagem para iniciar o atendimento.",
    requirePhone: false,
    requireEmail: false,
    collectCompany: true,
    collectMessage: true,
    fields: [] as CaptureFieldDefinition[],
    landing: defaultCaptureLandingConfig(),
  };
}

type EditorState = ReturnType<typeof emptyFormState>;

function formEditorState(form: CaptureForm): EditorState {
  return {
    id: form.id,
    name: form.name || "",
    description: form.description || "",
    sourceLabel: form.sourceLabel || "Formulário do site",
    defaultPipelineStage: form.defaultPipelineStage || "captado",
    defaultOwnerId: form.defaultOwnerId || "",
    tagsInput: (form.tags || []).join(", "),
    status: form.status || "draft",
    successMessage: form.successMessage || "Contato recebido com sucesso.",
    submitLabel: form.submitLabel || "Enviar",
    widgetLauncherLabel: form.widgetLauncherLabel || "Abrir chat",
    widgetGreeting: form.widgetGreeting || "Digite sua mensagem para iniciar o atendimento.",
    requirePhone: Boolean(form.requirePhone),
    requireEmail: Boolean(form.requireEmail),
    collectCompany: form.collectCompany !== false,
    collectMessage: form.collectMessage !== false,
    fields: form.fields || [],
    landing: normalizeCaptureLandingConfig(form.landing),
  };
}

function storedDraft(storageKey: string, id: string): EditorState | null {
  try {
    const data = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as EditorState | null;
    if (!data || data.id !== id || typeof data.name !== "string" || !Array.isArray(data.fields) || !data.landing) return null;
    return { ...emptyFormState(), ...data, landing: normalizeCaptureLandingConfig(data.landing) };
  } catch {
    return null;
  }
}

function metricsToText(metrics: CaptureLandingConfig["metrics"]) {
  return metrics.map((item) => `${item.label}: ${item.value}`).join("\n");
}

function testimonialsToText(testimonials: CaptureLandingConfig["testimonials"]) {
  return testimonials.map((item) => `${item.quote} | ${item.author}${item.role ? ` | ${item.role}` : ""}`).join("\n");
}

function faqToText(faq: CaptureLandingConfig["faq"]) {
  return faq.map((item) => `${item.question} | ${item.answer}`).join("\n");
}

function parseLineList(value: string) {
  return value
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseMetrics(value: string) {
  return parseLineList(value)
    .map((line) => {
      const [label, metricValue] = line.split(":").map((item) => item.trim());
      if (!label || !metricValue) return null;
      return { label, value: metricValue };
    })
    .filter(Boolean) as CaptureLandingConfig["metrics"];
}

function parseTestimonials(value: string) {
  return parseLineList(value)
    .map((line) => {
      const [quote, author, role] = line.split("|").map((item) => item.trim());
      if (!quote || !author) return null;
      return { quote, author, role: role || "" };
    })
    .filter(Boolean) as CaptureLandingConfig["testimonials"];
}

function parseFaq(value: string) {
  return parseLineList(value)
    .map((line) => {
      const [question, answer] = line.split("|").map((item) => item.trim());
      if (!question || !answer) return null;
      return { question, answer };
    })
    .filter(Boolean) as CaptureLandingConfig["faq"];
}

function createEmptyField(index: number): CaptureFieldDefinition {
  return {
    id: `campo_${index}`,
    label: `Campo ${index}`,
    type: "text",
    required: false,
    placeholder: "",
    helperText: "",
    options: [],
    step: 1,
    showWhenFieldId: "",
    showWhenEquals: "",
  };
}

export default function ClienteCaptacaoPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <CaptureEditor key={tenant.tenantId + "/" + tenant.userId} tenantId={tenant.tenantId} userId={tenant.userId}
    canManage={hasCapability("manage_settings")} />;
}

function CaptureEditor({ tenantId, userId, canManage }: { tenantId: string; userId: string; canManage: boolean }) {
  const { experienceMode, setExperienceMode } = useClienteShell();
  const searchParams = useSearchParams();
  const requestedEntryId = commercialRecordId(searchParams.get("submissionId"));
  const requestedEntryLead = commercialRecordId(searchParams.get("leadId"));
  const formFromQuery = useRef(searchParams.get("formId"));
  const creating = useRef(searchParams.get("novo") === "1");
  const base = "/api/tenant/" + encodeURIComponent(tenantId);
  const storagePrefix = ["cyprian", "capture-draft", "v1", tenantId, userId].map(encodeURIComponent).join(":") + ":";
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  const memoryDrafts = useRef(new Map<string, { data: EditorState; persisted: boolean }>());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [forms, setForms] = useState<CaptureForm[]>([]);
  const [submissions, setSubmissions] = useState<CaptureSubmission[]>([]);
  const [users, setUsers] = useState<Array<{ userId?: string; name?: string }>>([]);
  const [channels, setChannels] = useState<Array<{ type?: string; phoneNumber?: string; status?: string }>>([]);
  const [businessProfileId, setBusinessProfileId] = useState<BusinessProfileId>("generic");
  const [topSources, setTopSources] = useState<Array<{ label: string; total: number }>>([]);
  const [topCampaigns, setTopCampaigns] = useState<Array<{ label: string; total: number }>>([]);
  const [formPerformance, setFormPerformance] = useState<Array<{ id: string; name: string; total: number; lastSubmissionAt?: string | null }>>([]);
  const [selectedFormId, setSelectedFormId] = useState<string | null>(null);
  const [siteOrigin, setSiteOrigin] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [formState, setFormState] = useState(emptyFormState());
  const [localDraft, setLocalDraft] = useState<"stored" | "memory" | null>(null);
  const [confirmation, setConfirmation] = useState<"pause" | "delete" | null>(null);
  const [editorMode, setEditorMode] = useState<"edit" | "preview">("edit");
  const [previewWidth, setPreviewWidth] = useState<"wide" | "narrow">("wide");
  const [fieldToRemove, setFieldToRemove] = useState<string | null>(null);
  const [needsCheck, setNeedsCheck] = useState<{ previousIds: string[]; name: string; status: string } | null>(null);

  const allowAdvanced = experienceMode === "completo";

  useEffect(() => {
    setSiteOrigin(window.location.origin);
    if (creating.current) {
      const saved = storedDraft(storagePrefix + "new", "");
      if (saved) { setFormState(saved); setLocalDraft("stored"); }
    }
  }, [storagePrefix]);

  const loadData = useCallback(async (quiet = false) => {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    if (!quiet) setLoading(true);
    setError(null);
    const load = async <T,>(path: string) => fetchInboxJson<T>(signal =>
      authedFetch(base + path, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }));
    const auxiliary = Promise.allSettled([load<UserPayload>("/users"), load<ChannelsPayload>("/channels"), load<SettingsPayload>("/settings")]);
    let received: CaptureForm[] | null = null;
    try {
      const { response, payload } = await load<FormsPayload>("/capture/forms" +
        (requestedEntryId ? `?submissionId=${encodeURIComponent(requestedEntryId)}` : ""));
      if (controller.signal.aborted) return null;
      if (!response.ok || !Array.isArray(payload.forms)) throw new Error(payload.error || "Falha ao carregar os formulários.");
      received = payload.forms;
      const updated = received;
      setForms(updated);
      setSubmissions(payload.recentSubmissions || []);
      setTopSources(payload.topSources || []);
      setTopCampaigns(payload.topCampaigns || []);
      setFormPerformance(payload.formPerformance || []);
      setSelectedFormId(current => {
        if (creating.current) return null;
        if (current) return updated.some(item => item.id === current) ? current : null;
        const requested = formFromQuery.current;
        return requested ? updated.find(item => item.id === requested)?.id || null : updated[0]?.id || null;
      });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Falha ao carregar os formulários.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
    const [people, connections, settings] = await auxiliary;
    if (controller.signal.aborted) return null;
    if (people.status === "fulfilled" && people.value.response.ok) {
      setUsers((people.value.payload.items || []).filter(item =>
        item.userId && item.status === "active" && item.capabilities?.includes("edit_leads") &&
        ["client_owner", "client_admin", "client_agent"].includes(item.role || "")
      ));
    }
    if (connections.status === "fulfilled" && connections.value.response.ok) setChannels(connections.value.payload.items || []);
    if (settings.status === "fulfilled" && settings.value.response.ok) {
      setBusinessProfileId((settings.value.payload.settings?.businessProfileId as BusinessProfileId) || "generic");
    }
    return received;
  }, [base, requestedEntryId]);

  useEffect(() => {
    void loadData();
    return () => { read.current?.abort(); write.current?.abort(); };
  }, [loadData]);

  const selectedForm = useMemo(
    () => forms.find((item) => item.id === selectedFormId) || null,
    [forms, selectedFormId]
  );
  const businessProfile = useMemo(() => getBusinessProfile(businessProfileId), [businessProfileId]);
  const capturePreset = useMemo(() => getBusinessProfileCapturePreset(businessProfileId), [businessProfileId]);
  const pipelineStages = useMemo(() => getBusinessProfilePipelineStages(businessProfileId), [businessProfileId]);

  useEffect(() => {
    if (!selectedForm) return;
    const inMemory = memoryDrafts.current.get(selectedForm.id);
    const saved = inMemory?.data ?? storedDraft(storagePrefix + selectedForm.id, selectedForm.id);
    const canonical = formEditorState(selectedForm);
    setFormState(saved ? { ...saved, status: canonical.status } : canonical);
    setLocalDraft(saved ? (inMemory?.persisted === false ? "memory" : "stored") : null);
  }, [selectedForm, storagePrefix]);

  const dirty = JSON.stringify(formState) !== JSON.stringify(selectedForm ? formEditorState(selectedForm) : emptyFormState());

  function updateLocation(formId: string | null) {
    const url = new URL(window.location.href);
    url.searchParams.set("tenantId", tenantId);
    if (formId) {
      url.searchParams.set("formId", formId);
      url.searchParams.delete("novo");
    } else {
      url.searchParams.delete("formId");
      if (creating.current) url.searchParams.set("novo", "1");
      else url.searchParams.delete("novo");
    }
    window.history.replaceState(null, "", url);
  }

  function saveLocalDraft(withFeedback = false) {
    const key = formState.id || "new";
    let persisted = false;
    try {
      window.sessionStorage.setItem(storagePrefix + key, JSON.stringify(formState));
      persisted = true;
    } catch { /* Keep the draft in memory when browser storage is unavailable. */ }
    memoryDrafts.current.set(key, { data: formState, persisted });
    setLocalDraft(persisted ? "stored" : "memory");
    if (withFeedback) {
      setError(null);
      setNotice(persisted ? "Rascunho salvo nesta aba. A versão pública continua a mesma."
        : "Rascunho mantido enquanto o editor estiver aberto. A versão pública continua a mesma.");
    }
  }

  function clearLocalDraft(key: string) {
    memoryDrafts.current.delete(key);
    try { window.sessionStorage.removeItem(storagePrefix + key); } catch { /* Browser storage may be disabled. */ }
    setLocalDraft(null);
  }

  function pickForm(formId: string) {
    if (write.current || formId === selectedFormId) return;
    if (canManage && dirty) saveLocalDraft();
    creating.current = false;
    formFromQuery.current = formId;
    setSelectedFormId(formId);
    setConfirmation(null);
    setFieldToRemove(null);
    setEditorMode("edit");
    setNotice(null);
    setError(null);
    updateLocation(formId);
  }

  const activeForms = useMemo(() => forms.filter((item) => item.status === "active").length, [forms]);
  const totalSubmissions = useMemo(() => forms.reduce((sum, item) => sum + Number(item.submissionsCount || 0), 0), [forms]);
  const captureView = searchParams.get("view");
  const entriesVisible = captureView === "entradas" || (!captureView && !searchParams.get("formId") && searchParams.get("novo") !== "1" && submissions.length > 0);
  const selectedEntry = useRef<HTMLLIElement>(null);
  const showSelectedEntry = Boolean(requestedEntryId && submissions.some(item => item.id === requestedEntryId && (!requestedEntryLead || item.leadId === requestedEntryLead)));
  useEffect(() => {
    if (!loading && entriesVisible && showSelectedEntry) {
      const selected = selectedEntry.current;
      selected?.focus({ preventScroll: true });
      selected?.scrollIntoView({ block: "nearest" });
    }
  }, [loading, entriesVisible, requestedEntryId, showSelectedEntry]);
  const activeWhatsApp = useMemo(
    () => channels.find((channel) => channel.type === "whatsapp" && channel.status === "active" && channel.phoneNumber),
    [channels]
  );
  const normalizedWhatsAppPhone = useMemo(
    () => String(activeWhatsApp?.phoneNumber || "").replace(/\D/g, ""),
    [activeWhatsApp?.phoneNumber]
  );
  const publishedId = selectedForm?.status === "active" ? encodeURIComponent(selectedForm.id) : "";
  const publicUrl = publishedId && siteOrigin ? `${siteOrigin}/f/${publishedId}` : "";
  const launcherLabel = JSON.stringify(selectedForm?.widgetLauncherLabel || "Abrir chat").replace(/</g, "\\u003c");
  const embedCode = publicUrl
    ? `<iframe title="Formulário de contato" src="${siteOrigin}/embed/f/${publishedId}" width="100%" height="720" style="border:0;border-radius:24px;overflow:hidden"></iframe>`
    : "";
  const launcherCode = publicUrl
    ? `<script>(function(){const b=document.createElement('button');b.innerText=${launcherLabel};Object.assign(b.style,{position:'fixed',right:'24px',bottom:'24px',zIndex:'9999',background:'#2563eb',color:'#fff',border:'0',borderRadius:'999px',padding:'14px 18px',font:'600 14px sans-serif',cursor:'pointer',boxShadow:'0 12px 30px rgba(0,0,0,.24)'});const o=document.createElement('div');o.innerHTML='<div style="position:fixed;inset:0;background:rgba(0,0,0,.55);display:none;align-items:center;justify-content:center;padding:20px;z-index:9998"><div style="width:min(440px,100%);height:min(760px,100%);position:relative"><button style="position:absolute;right:12px;top:12px;z-index:2;background:#111;color:#fff;border:0;border-radius:999px;width:36px;height:36px;cursor:pointer">x</button><iframe src="${siteOrigin}/widget/f/${publishedId}" style="width:100%;height:100%;border:0;border-radius:28px;overflow:hidden"></iframe></div></div>';const overlay=o.firstChild;const closeBtn=overlay.querySelector('button');b.onclick=()=>overlay.style.display='flex';closeBtn.onclick=()=>overlay.style.display='none';overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.style.display='none'});document.body.appendChild(b);document.body.appendChild(overlay);})();</script>`
    : "";
  const widgetCode = publicUrl
    ? `<iframe src="${siteOrigin}/widget/f/${publishedId}" width="100%" height="760" style="border:0;border-radius:24px;overflow:hidden"></iframe>`
    : "";
  const whatsappCode = normalizedWhatsAppPhone
    ? `<a href="https://wa.me/${normalizedWhatsAppPhone}" target="_blank" rel="noreferrer" style="position:fixed;right:24px;bottom:24px;z-index:9999;background:#25D366;color:#08140c;text-decoration:none;border-radius:999px;padding:14px 18px;font:700 14px sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.24)">WhatsApp</a>`
    : "";

  const focusSignals = useMemo(() => {
    const items: Array<{
      id: string;
      href: string;
      title: string;
      detail: string;
      badge: string;
      tone: "neutral" | "success" | "warning" | "danger" | "info";
    }> = [];

    if (activeForms === 0) {
      items.push({
        id: "no_active_form",
        href: "/cliente/painel/captacao",
        title: "Nenhum formulario ativo",
        detail: "Ative ao menos um formulario para receber contatos publicamente.",
        badge: "configurar",
        tone: "warning",
      });
    }

    if (totalSubmissions === 0) {
      items.push({
        id: "no_submissions",
        href: "/cliente/painel/captacao",
        title: "Sem capturas recentes",
        detail: "Ainda nao houve envios; vale revisar publicacao, embed e origem de trafego.",
        badge: "trafego",
        tone: "info",
      });
    }

    if (!normalizedWhatsAppPhone) {
      items.push({
        id: "no_whatsapp",
        href: "/cliente/painel/configuracoes/canais",
        title: "WhatsApp nao conectado para widget",
        detail: "Conecte um numero ativo para habilitar o botao direto de captacao.",
        badge: "canal",
        tone: "warning",
      });
    }

    if (selectedFormId && publicUrl) {
      items.push({
        id: "current_form",
        href: publicUrl,
        title: "Formulario atual pronto para publicar",
        detail: "Abra a pagina publica e valide a experiencia de captura ponta a ponta.",
        badge: "publico",
        tone: "success",
      });
    }

    return items.slice(0, 4);
  }, [activeForms, normalizedWhatsAppPhone, publicUrl, selectedFormId, totalSubmissions]);

  function handleCreate() {
    if (!canManage || write.current) return;
    if (dirty) saveLocalDraft();
    creating.current = true;
    formFromQuery.current = null;
    setSelectedFormId(null);
    const inMemory = memoryDrafts.current.get("new");
    const saved = inMemory?.data ?? storedDraft(storagePrefix + "new", "");
    setLocalDraft(saved ? (inMemory?.persisted === false ? "memory" : "stored") : null);
    setFormState(saved ?? {
      ...emptyFormState(),
      name: capturePreset.nameSuggestion || "Formulário " + (forms.length + 1),
      description: capturePreset.descriptionSuggestion,
      sourceLabel: capturePreset.sourceLabel,
      defaultPipelineStage: capturePreset.defaultPipelineStage,
      tagsInput: capturePreset.tags.join(", "),
      submitLabel: capturePreset.submitLabel,
      widgetLauncherLabel: capturePreset.widgetLauncherLabel,
      widgetGreeting: capturePreset.widgetGreeting,
      successMessage: capturePreset.successMessage,
      fields: capturePreset.fields,
      landing: capturePreset.landing,
    });
    setConfirmation(null);
    setFieldToRemove(null);
    setEditorMode("edit");
    setNotice(null);
    setError(null);
    updateLocation(null);
  }

  function applyBusinessPreset() {
    if (!canManage) return;
    setFormState((current) => ({
      ...current,
      sourceLabel: capturePreset.sourceLabel,
      defaultPipelineStage: capturePreset.defaultPipelineStage,
      tagsInput: capturePreset.tags.join(", "),
      submitLabel: capturePreset.submitLabel,
      widgetLauncherLabel: capturePreset.widgetLauncherLabel,
      widgetGreeting: capturePreset.widgetGreeting,
      successMessage: capturePreset.successMessage,
      fields: capturePreset.fields,
      landing: capturePreset.landing,
      description: current.description || capturePreset.descriptionSuggestion,
      name: current.name || capturePreset.nameSuggestion,
    }));
    setNotice(`Preset aplicado para ${businessProfile.label}.`);
  }

  async function copyValue(key: string, value: string) {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setNotice("Conteudo copiado.");
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      setError("Falha ao copiar conteudo.");
    }
  }

  async function saveVersion(action: "draft" | "publish" | "pause" | "delete") {
    if (!canManage || write.current || needsCheck) return;
    if (formState.id && !selectedForm) { setError("Escolha um formulário disponível na lista."); return; }
    if (action === "draft" && selectedForm && selectedForm.status !== "draft") {
      saveLocalDraft(true);
      return;
    }
    if ((action === "pause" || action === "delete") && (!formState.id || confirmation !== action)) return;
    if ((action === "publish" || action === "draft") && !formState.name.trim()) {
      setError("Informe o nome do formulário.");
      return;
    }
    if (action !== "delete") saveLocalDraft();
    const controller = new AbortController();
    write.current = controller;
    const id = formState.id;
    const status = action === "publish" ? "active" : action === "pause" ? "inactive" : "draft";
    const previousIds = forms.map(form => form.id);
    setSaving(action !== "delete");
    setDeleting(action === "delete");
    setError(null);
    setNotice(null);
    let sent = false;
    try {
      if (id) {
        const latest = await fetchInboxJson<FormsPayload>(signal =>
          authedFetch(base + "/capture/forms", { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }));
        if (controller.signal.aborted) return;
        if (!latest.response.ok || !Array.isArray(latest.payload.forms)) {
          throw new Error(latest.payload.error || "Não foi possível conferir a versão salva. Tente novamente.");
        }
        const live = latest.payload.forms.find(form => form.id === id);
        if (!live || !selectedForm || JSON.stringify(formEditorState(live)) !== JSON.stringify(formEditorState(selectedForm))) {
          setForms(latest.payload.forms);
          setConfirmation(null);
          setError("A versão salva mudou em outra sessão. Confira o formulário antes de alterar novamente.");
          return;
        }
      }

      const body = action === "pause" ? { status } : {
        name: formState.name, description: formState.description, sourceLabel: formState.sourceLabel,
        defaultPipelineStage: formState.defaultPipelineStage, defaultOwnerId: formState.defaultOwnerId || null,
        tags: formState.tagsInput, status, successMessage: formState.successMessage, submitLabel: formState.submitLabel,
        widgetLauncherLabel: formState.widgetLauncherLabel, widgetGreeting: formState.widgetGreeting,
        requirePhone: formState.requirePhone, requireEmail: formState.requireEmail,
        collectCompany: formState.collectCompany, collectMessage: formState.collectMessage, fields: formState.fields, landing: formState.landing,
      };
      const collection = base + "/capture/forms";
      sent = true;
      const { response, payload } = await fetchInboxJson<{ error?: string; ok?: boolean; formId?: string }>(signal =>
        authedFetch(id ? collection + "/" + encodeURIComponent(id) : collection, {
          method: action === "delete" ? "DELETE" : id ? "PATCH" : "POST",
          signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" },
          ...(action === "delete" ? {} : { body: JSON.stringify(body) }),
        }));
      if (controller.signal.aborted) return;
      if (response.status >= 400 && response.status < 500) {
        sent = false;
        throw new Error(payload.error || "A alteração foi recusada.");
      }
      if (!response.ok || !payload.ok || (!id && !payload.formId)) throw new Error();

      if (action !== "pause") clearLocalDraft(id || "new");
      const nextId = action === "delete" ? null : payload.formId || id;
      creating.current = false;
      formFromQuery.current = nextId;
      setSelectedFormId(nextId);
      setConfirmation(null);
      if (action === "delete") setFormState(emptyFormState());
      else if (nextId) setFormState(current => ({ ...current, id: nextId, status }));
      updateLocation(nextId);
      const updated = await loadData(true);
      if (controller.signal.aborted) return;
      setNotice(action === "delete" ? "Formulário removido."
        : action === "pause" ? "Página pausada. Seu rascunho continua nesta aba."
        : action === "publish" ? "Versão publicada."
        : "Rascunho salvo na empresa.");
      if (!updated) setError("A alteração foi confirmada. Atualize a lista para conferir a versão atual.");
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (sent) {
        setNeedsCheck({ previousIds, name: formState.name.trim(), status: action === "delete" ? "deleted" : status });
        setConfirmation(null);
        setError("A resposta da alteração se perdeu. Confira a versão salva antes de tentar novamente.");
      } else {
        setError(cause instanceof Error && cause.message ? cause.message : "Falha ao preparar a alteração.");
      }
    } finally {
      write.current = null;
      if (!controller.signal.aborted) { setSaving(false); setDeleting(false); }
    }
  }

  async function checkVersion() {
    if (write.current) return;
    if (dirty) saveLocalDraft();
    const latest = await loadData(true);
    if (!latest) return;
    const pending = needsCheck;
    setNeedsCheck(null);
    if (pending && !formState.id) {
      const matches = latest.filter(form => !pending.previousIds.includes(form.id) && form.name === pending.name && form.status === pending.status);
      if (matches.length === 1) {
        pickForm(matches[0].id);
        setNotice("Um formulário com esse nome apareceu na lista. Confira a versão antes de publicar novamente.");
        return;
      }
    }
    if (pending?.status === "deleted" && formState.id && !latest.some(form => form.id === formState.id)) {
      clearLocalDraft(formState.id);
      setFormState(emptyFormState());
      setNotice("A consulta confirmou que o formulário foi removido.");
      return;
    }
    setNotice("Lista atualizada. Confira o estado da versão pública antes de alterar novamente.");
  }

  function addField() {
    if (!canManage) return;
    setFormState((current) => ({
      ...current,
      fields: [...current.fields, createEmptyField(current.fields.length + 1)],
    }));
  }

  function updateField(fieldId: string, patch: Partial<CaptureFieldDefinition>) {
    setFormState((current) => ({
      ...current,
      fields: current.fields.map((field) => {
        if (field.id !== fieldId) return field;
        const next = { ...field, ...patch };
        if (patch.type && patch.type !== "select") {
          next.options = [];
        }
        if (!next.showWhenFieldId) {
          next.showWhenEquals = "";
        }
        return next;
      }),
    }));
  }

  function removeField(fieldId: string) {
    if (!canManage) return;
    setFormState(current => ({
      ...current,
      fields: current.fields.filter(field => field.id !== fieldId).map(field =>
        field.showWhenFieldId === fieldId ? { ...field, showWhenFieldId: "", showWhenEquals: "" } : field),
    }));
    setFieldToRemove(null);
  }

  function moveField(fieldId: string, direction: "up" | "down") {
    if (!canManage) return;
    setFormState((current) => {
      const index = current.fields.findIndex((field) => field.id === fieldId);
      if (index < 0) return current;
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= current.fields.length) return current;
      const nextFields = [...current.fields];
      const [item] = nextFields.splice(index, 1);
      nextFields.splice(targetIndex, 0, item);
      return { ...current, fields: nextFields };
    });
  }

  const fieldSummary = useMemo(() => {
    const fields = formState.fields || [];
    const stepCount = Math.max(0, ...fields.map((field) => Number(field.step || 1)));
    return {
      total: fields.length,
      required: fields.filter((field) => field.required).length,
      conditional: fields.filter((field) => field.showWhenFieldId).length,
      steps: stepCount,
    };
  }, [formState.fields]);
  const landingSummary = useMemo(() => {
    const landing = normalizeCaptureLandingConfig(formState.landing);
    return {
      highlights: landing.highlights.length,
      metrics: landing.metrics.length,
      testimonials: landing.testimonials.length,
      faq: landing.faq.length,
    };
  }, [formState.landing]);

  if (loading) {
    return (
      <div className="flex min-h-[45vh] items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-[var(--cliente-accent)]" />
      </div>
    );
  }

  function openCaptureView(view: "entradas" | "formularios") {
    if (view === "entradas" && canManage && dirty) saveLocalDraft();
    const url = new URL(window.location.href);
    url.searchParams.set("tenantId", tenantId);
    url.searchParams.set("view", view);
    url.searchParams.delete("submissionId");
    url.searchParams.delete("leadId");
    window.history.pushState(null, "", url);
  }

  const captureViews = (
    <div role="group" aria-label="Visão da captação" className="flex flex-wrap gap-2">
      <ClientActionButton type="button" tone={entriesVisible ? "primary" : "secondary"} aria-pressed={entriesVisible}
        disabled={saving || deleting} onClick={() => openCaptureView("entradas")}>Entradas</ClientActionButton>
      <ClientActionButton type="button" tone={entriesVisible ? "secondary" : "primary"} aria-pressed={!entriesVisible}
        disabled={saving || deleting} onClick={() => openCaptureView("formularios")}>Formulários</ClientActionButton>
    </div>
  );
  if (entriesVisible) {
    const destinationClass = "inline-flex min-h-11 items-center rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium hover:bg-[var(--cliente-surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cliente-primary)]";
    return (
      <div className="captacao-refined client-daily-page space-y-4">
        <SectionHeader title="Captação" action={captureViews} />
        <PanelCard className="max-w-4xl overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cliente-border)] p-4">
            <h2 className="text-base font-semibold text-[var(--cliente-card-text)]">Entradas recentes</h2>
            <ClientActionButton type="button" tone="secondary" onClick={() => void loadData(true)}>Atualizar entradas</ClientActionButton>
          </div>
          {error ? <p role="alert" className="px-4 py-3 text-sm">{error}</p> : null}
          {requestedEntryId && !showSelectedEntry && !error ? <p role="status" className="px-4 py-3 text-sm">Esta entrada não está disponível.</p> : null}
          {submissions.length ? (
            <ul className="divide-y divide-[var(--cliente-border)]">
              {submissions.map(submission => {
                const leadId = commercialRecordId(submission.leadId);
                const selected = submission.id === requestedEntryId && (!requestedEntryLead || requestedEntryLead === leadId);
                const origin = commercialHref("capture", { tenantId, leadId, submissionId: submission.id, view: "entradas" });
                return (
                  <li key={submission.id} ref={selected ? selectedEntry : undefined} tabIndex={selected ? -1 : undefined}
                    className={`grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center ${selected ? "bg-[var(--cliente-primary-soft)]" : ""}`}>
                    <div className="min-w-0 space-y-1">
                      <p className="break-words text-sm font-semibold text-[var(--cliente-card-text)]">{submission.leadName}</p>
                      {submission.email || submission.phone ? <p className="break-words text-sm text-[var(--cliente-card-text-soft)]">{submission.email || submission.phone}</p> : null}
                      <p className="break-words text-xs text-[var(--cliente-card-text-soft)]">{submission.formName} · {formatDate(submission.createdAt)}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {leadId && submission.canOpenLead ? <Link className={destinationClass}
                        href={commercialHref("crm", { tenantId, leadId, returnTo: origin })}>Abrir cliente</Link> : null}
                      {leadId && (submission.chatId || submission.canOpenLeadConversations) ? <Link className={destinationClass}
                        href={commercialHref("inbox", { tenantId, leadId, chatId: submission.chatId, returnTo: origin })}>
                        {submission.chatId ? "Abrir conversa" : "Ver conversas do cliente"}
                      </Link> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : !error ? <div className="p-5"><EmptyState title="Ainda não chegaram contatos" description="Os envios de formulários e conversas iniciadas no site aparecem aqui." /></div> : null}
        </PanelCard>
      </div>
    );
  }

  return (
    <div className="captacao-refined client-daily-page space-y-6">
      <SectionHeader
        title="Captação"
        action={captureViews}
      />

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Formularios" value={String(forms.length)} icon={ClipboardPen} trend="ativos e em rascunho" />
        <MetricCard label="Ativos" value={String(activeForms)} icon={ShieldCheck} trend="prontos para receber contatos" />
        <MetricCard label="Envios" value={String(totalSubmissions)} icon={Megaphone} trend="capturas acumuladas" />
        <MetricCard label="Responsaveis" value={String(users.length)} icon={Plus} trend="time disponivel para distribuicao" />
      </section>

      <section className="grid gap-3 xl:grid-cols-4">
        {focusSignals.length === 0 ? (
          <PanelCard className="p-4 xl:col-span-4">
            <p className="text-sm font-semibold text-white">Captacao sem alertas criticos</p>
            <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">
              Os formularios e canais principais ja estao em um estado razoavel para operacao.
            </p>
          </PanelCard>
        ) : (
          focusSignals.map((item) =>
            item.href.startsWith("http") ? (
              <a
                key={item.id}
                href={item.href}
                target="_blank"
                rel="noreferrer"
                className="block rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4 transition hover:bg-[var(--cliente-surface-muted)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-white">{item.title}</p>
                    <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{item.detail}</p>
                  </div>
                  <StateBadge label={item.badge} tone={item.tone} />
                </div>
              </a>
            ) : (
              <Link
                key={item.id}
                href={item.href}
                className="block rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4 transition hover:bg-[var(--cliente-surface-muted)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-white">{item.title}</p>
                    <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{item.detail}</p>
                  </div>
                  <StateBadge label={item.badge} tone={item.tone} />
                </div>
              </Link>
            )
          )
        )}
      </section>

      <PanelCard className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle
            title={`Modo do negocio: ${businessProfile.label}`}
            subtitle="Use o perfil ativo da conta para acelerar configuracao de formulario, pagina e qualificacao."
          />
          <div className="flex flex-wrap gap-2">
            <StateBadge label={businessProfile.id} tone="info" />
            {canManage ? (
              <button
                type="button"
                onClick={applyBusinessPreset}
                className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border-strong)] bg-[var(--cliente-accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-accent)] transition hover:brightness-95"
              >
                <Save className="h-3.5 w-3.5" />
                Aplicar preset do modo
              </button>
            ) : null}
          </div>
        </div>
        <div className="mt-4 grid gap-3 xl:grid-cols-[1fr_1fr]">
          <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
            <p className="text-sm font-semibold text-white">Campos sugeridos para captacao</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {businessProfile.crm.leadFields.map((field) => (
                <StateBadge key={field} label={field.replaceAll("_", " ")} tone="neutral" />
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
            <p className="text-sm font-semibold text-white">Movimento comercial esperado</p>
            <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">{businessProfile.commercialMotion}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {businessProfile.metrics.map((metric) => (
                <StateBadge key={metric} label={metric} tone="info" />
              ))}
            </div>
          </div>
        </div>
      </PanelCard>

      <section className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
        <PanelCard className="p-4">
          <div className="flex items-center justify-between gap-3">
            <CardTitle title="Formularios" subtitle={`${forms.length} configurados`} />
            {canManage ? (
              <button
                type="button"
                onClick={handleCreate}
                className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-muted)]"
              >
                <Plus className="h-3.5 w-3.5" />
                Novo
              </button>
            ) : null}
          </div>

          <div className="mt-4 space-y-2">
            {forms.length === 0 ? (
              <EmptyState title="Nenhuma captura criada" description="Crie a primeira pagina ou formulario para capturar leads com origem e campanha." />
            ) : (
              forms.map((form) => (
                <button
                  key={form.id}
                  type="button"
                  onClick={() => pickForm(form.id)}
                  className={`w-full rounded-2xl border px-3 py-3 text-left transition ${
                    selectedFormId === form.id
                      ? "border-[var(--cliente-border-strong)] bg-[var(--cliente-accent-soft)]"
                      : "border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] hover:bg-[var(--cliente-surface-muted)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-white">{form.name}</p>
                      <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{form.sourceLabel || "Formulario"}</p>
                    </div>
                    <StateBadge label={form.status || "draft"} tone={form.status === "active" ? "success" : form.status === "inactive" ? "warning" : "neutral"} />
                  </div>
                  <div className="mt-3 flex items-center justify-between text-xs text-[var(--cliente-card-text-soft)]">
                    <span>{form.submissionsCount || 0} envios</span>
                    <span>{formatDate(form.lastSubmissionAt)}</span>
                  </div>
                </button>
              ))
            )}
          </div>
        </PanelCard>

        <div className="min-w-0 space-y-4">
          <div role="group" aria-label="Modo do editor" className="flex flex-wrap gap-2 xl:hidden">
            <ClientActionButton type="button" tone={editorMode === "edit" ? "primary" : undefined} aria-pressed={editorMode === "edit"}
              aria-controls="capture-editor" onClick={() => setEditorMode("edit")}>Editar</ClientActionButton>
            <ClientActionButton type="button" tone={editorMode === "preview" ? "primary" : undefined} aria-pressed={editorMode === "preview"}
              aria-controls="capture-preview" onClick={() => setEditorMode("preview")}>Visualizar</ClientActionButton>
          </div>
          <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(230px,0.62fr)]">
          <div id="capture-editor" className={"min-w-0 xl:block" + (editorMode === "preview" ? " hidden" : "")}>
          <PanelCard className="p-4 md:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <CardTitle title={formState.id ? "Editar formulário" : "Novo formulário"} />
              {!canManage ? <StateBadge label="Somente leitura" tone="neutral" /> : null}
            </div>
            <nav aria-label="Partes do formulário" className="mt-3 flex flex-wrap gap-3">
              <a className="text-sm font-medium underline" href="#destino-captacao">Destino</a>
              {allowAdvanced ? <><a className="text-sm font-medium underline" href="#campos-captacao">Campos</a>
                <a className="text-sm font-medium underline" href="#conteudo-captacao">Conteúdo</a></> : null}
            </nav>

            <h3 id="destino-captacao" className="mt-4 scroll-mt-24 font-semibold">Destino e identificação</h3>
            <div className="mt-3 grid gap-3 2xl:grid-cols-2">
              <Field label="Nome" value={formState.name} onChange={(value) => setFormState((current) => ({ ...current, name: value }))} placeholder="Formulario principal" disabled={!canManage || saving || deleting} />
              <Field label="Origem" value={formState.sourceLabel} onChange={(value) => setFormState((current) => ({ ...current, sourceLabel: value }))} placeholder="Landing page" disabled={!canManage || saving || deleting} />
              <label className="block space-y-1">
                <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-muted)]">Etapa inicial</span>
                <select
                  value={formState.defaultPipelineStage}
                  onChange={(event) => setFormState((current) => ({ ...current, defaultPipelineStage: event.target.value }))}
                  disabled={!canManage || saving || deleting}
                  className="client-input w-full rounded-xl px-3 py-2.5 text-sm"
                >
                  {pipelineStages.map((stage) => (
                    <option key={stage.id} value={stage.id}>
                      {stage.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-muted)]">Responsável padrão</span>
                <select
                  value={formState.defaultOwnerId}
                  onChange={(event) => setFormState((current) => ({ ...current, defaultOwnerId: event.target.value }))}
                  disabled={!canManage || saving || deleting}
                  className="client-input w-full rounded-xl px-3 py-2.5 text-sm"
                >
                  <option value="">Sem responsável padrão</option>
                  {formState.defaultOwnerId && !users.some(user => user.userId === formState.defaultOwnerId)
                    ? <option value={formState.defaultOwnerId}>Responsável atual · a conferir</option> : null}
                  {users.map((user) => (
                    <option key={user.userId} value={user.userId}>
                      {user.name}
                    </option>
                  ))}
                </select>
                <span className="block text-xs text-[var(--cliente-card-text-muted)]">Define o responsável na ficha de clientes novos do formulário e do chat do site.</span>
              </label>
              <label className="block space-y-1 md:col-span-2">
                <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-muted)]">Descricao</span>
                <textarea
                  value={formState.description}
                  onChange={(event) => setFormState((current) => ({ ...current, description: event.target.value }))}
                  disabled={!canManage || saving || deleting}
                  placeholder="Explique onde este formulario sera usado e qual campanha alimenta esta captacao."
                  className="client-input min-h-[96px] w-full rounded-2xl px-3 py-3 text-sm"
                />
              </label>
              <Field label="Tags iniciais" value={formState.tagsInput} onChange={(value) => setFormState((current) => ({ ...current, tagsInput: value }))} placeholder="lp, meta_ads, topo_funil" disabled={!canManage || saving || deleting} />
              <div className="rounded-lg border border-[var(--cliente-border)] p-3">
                <p className="text-sm font-semibold">Versão pública</p>
                <p className="mt-1 text-sm" role="status">
                  {selectedForm?.status === "active" ? "Publicada" : selectedForm?.status === "inactive" ? "Pausada" : "Ainda não publicada"}
                </p>
                {localDraft ? <p className="mt-1 text-xs">{localDraft === "stored" ? "Rascunho salvo nesta aba" : "Rascunho disponível enquanto o editor estiver aberto"}</p> : null}
                {needsCheck ? <p className="mt-1 text-xs">A última alteração está sem confirmação.</p> : null}
              </div>
              <Field label="Mensagem de sucesso" value={formState.successMessage} onChange={(value) => setFormState((current) => ({ ...current, successMessage: value }))} placeholder="Recebemos seu contato" disabled={!canManage || saving || deleting} />
              <Field label="CTA do formulario" value={formState.submitLabel} onChange={(value) => setFormState((current) => ({ ...current, submitLabel: value }))} placeholder="Enviar" disabled={!canManage || saving || deleting} />
              <Field label="Texto do botao" value={formState.widgetLauncherLabel} onChange={(value) => setFormState((current) => ({ ...current, widgetLauncherLabel: value }))} placeholder="Abrir chat" disabled={!canManage || saving || deleting} />
              <label className="block space-y-1 md:col-span-2">
                <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-muted)]">Mensagem inicial do widget</span>
                <textarea
                  value={formState.widgetGreeting}
                  onChange={(event) => setFormState((current) => ({ ...current, widgetGreeting: event.target.value }))}
                  disabled={!canManage || saving || deleting}
                  placeholder="Digite sua mensagem para iniciar o atendimento."
                  className="client-input min-h-[96px] w-full rounded-2xl px-3 py-3 text-sm disabled:opacity-60"
                />
              </label>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <ToggleTile
                label="Exigir telefone"
                description="Forca o contato a informar telefone antes do envio."
                checked={Boolean(formState.requirePhone)}
                onChange={(checked) => setFormState((current) => ({ ...current, requirePhone: checked }))}
                disabled={!canManage || saving || deleting}
              />
              <ToggleTile
                label="Exigir email"
                description="Usa email como dado obrigatorio da captacao."
                checked={Boolean(formState.requireEmail)}
                onChange={(checked) => setFormState((current) => ({ ...current, requireEmail: checked }))}
                disabled={!canManage || saving || deleting}
              />
              <ToggleTile
                label="Coletar empresa"
                description="Exibe o campo empresa no formulario e no widget."
                checked={formState.collectCompany !== false}
                onChange={(checked) => setFormState((current) => ({ ...current, collectCompany: checked }))}
                disabled={!canManage || saving || deleting}
              />
              <ToggleTile
                label="Coletar mensagem"
                description="Mantem campo aberto para contexto inicial do contato."
                checked={formState.collectMessage !== false}
                onChange={(checked) => setFormState((current) => ({ ...current, collectMessage: checked }))}
                disabled={!canManage || saving || deleting}
              />
            </div>

            {allowAdvanced ? (
            <>
            <div className="mt-5 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p id="campos-captacao" className="scroll-mt-24 text-sm font-semibold">Campos do formulário</p>
                  <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
                    Crie etapas de qualificacao, perguntas condicionais e dados que ajudam a vender melhor.
                  </p>
                </div>
                {canManage ? (
                  <button
                    type="button"
                    onClick={addField}
                    className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Novo campo
                  </button>
                ) : null}
              </div>

              <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <MetricCard label="Campos customizados" value={String(fieldSummary.total)} icon={Settings2} trend="perguntas extras da conta" />
                <MetricCard label="Obrigatorios" value={String(fieldSummary.required)} icon={ShieldCheck} trend="dados criticos da captacao" />
                <MetricCard label="Condicionais" value={String(fieldSummary.conditional)} icon={GripVertical} trend="logica por resposta" />
                <MetricCard label="Etapas extras" value={String(fieldSummary.steps)} icon={ClipboardPen} trend="passos alem do bloco base" />
              </div>

              <div className="mt-4 space-y-3">
                {(formState.fields || []).length === 0 ? (
                  <EmptyState
                    title="Sem campos customizados"
                    description="Use perguntas estruturadas para qualificar melhor o lead antes de cair no atendimento."
                  />
                ) : (
                  (formState.fields || []).map((field, index) => (
                    <div key={field.id}>
                    <CaptureFieldCard
                      index={index}
                      field={field}
                      fields={formState.fields}
                      disabled={!canManage || saving || deleting}
                      onUpdate={updateField}
                      onRemove={setFieldToRemove}
                      onMove={moveField}
                    />
                    {fieldToRemove === field.id ? <div className="mt-2 space-y-2 rounded-lg border border-[var(--cliente-border)] p-3">
                      <p className="text-sm">O campo sai da edição atual. As respostas recebidas ficam no histórico e as condições ligadas a ele serão limpas.</p>
                      <ClientActionButton type="button" onClick={() => setFieldToRemove(null)}>Cancelar remoção do campo</ClientActionButton>
                      <ClientActionButton type="button" tone="danger" className="ml-2" onClick={() => removeField(field.id)}>Remover campo do rascunho</ClientActionButton>
                    </div> : null}
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="mt-5 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p id="conteudo-captacao" className="scroll-mt-24 text-sm font-semibold">Conteúdo da página pública</p>
                  <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
                    Monte a narrativa da pagina publica com hero, prova, depoimentos e FAQ, mantendo o mesmo formulario.
                  </p>
                </div>
                <StateBadge label="pagina publica" tone="info" />
              </div>

              <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <MetricCard label="Destaques" value={String(landingSummary.highlights)} icon={Megaphone} trend="blocos de valor" />
                <MetricCard label="Metricas" value={String(landingSummary.metrics)} icon={Settings2} trend="provas do hero" />
                <MetricCard label="Depoimentos" value={String(landingSummary.testimonials)} icon={ShieldCheck} trend="prova social" />
                <MetricCard label="FAQ" value={String(landingSummary.faq)} icon={ClipboardPen} trend="objecoes resolvidas" />
              </div>

              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <Field
                  label="Badge"
                  value={formState.landing.badge}
                  onChange={(value) =>
                    setFormState((current) => ({
                      ...current,
                      landing: { ...current.landing, badge: value },
                    }))
                  }
                  placeholder="Captacao premium"
                  disabled={!canManage || saving || deleting}
                />
                <Field
                  label="Titulo principal"
                  value={formState.landing.heroTitle}
                  onChange={(value) =>
                    setFormState((current) => ({
                      ...current,
                      landing: { ...current.landing, heroTitle: value },
                    }))
                  }
                  placeholder="Atraia contatos com atendimento consultivo e automacao"
                  disabled={!canManage || saving || deleting}
                />
                <label className="block space-y-1 md:col-span-2">
                  <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Descricao do hero</span>
                  <textarea
                    value={formState.landing.heroDescription}
                    onChange={(event) =>
                      setFormState((current) => ({
                        ...current,
                        landing: { ...current.landing, heroDescription: event.target.value },
                      }))
                    }
                    disabled={!canManage || saving || deleting}
                    placeholder="Explique a proposta de valor da campanha e como o contato sera atendido."
                    className="client-input min-h-[110px] w-full rounded-2xl px-3 py-3 text-sm placeholder:text-[var(--cliente-card-text-soft)]"
                  />
                </label>
                <Field
                  label="Titulo do card do formulario"
                  value={formState.landing.formCardTitle}
                  onChange={(value) =>
                    setFormState((current) => ({
                      ...current,
                      landing: { ...current.landing, formCardTitle: value },
                    }))
                  }
                  placeholder="Solicite um contato"
                  disabled={!canManage || saving || deleting}
                />
                <Field
                  label="Nota de CTA"
                  value={formState.landing.ctaNote}
                  onChange={(value) =>
                    setFormState((current) => ({
                      ...current,
                      landing: { ...current.landing, ctaNote: value },
                    }))
                  }
                  placeholder="Resposta comercial com contexto e roteamento."
                  disabled={!canManage || saving || deleting}
                />
                <label className="block space-y-1 md:col-span-2">
                  <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Descricao do card do formulario</span>
                  <textarea
                    value={formState.landing.formCardDescription}
                    onChange={(event) =>
                      setFormState((current) => ({
                        ...current,
                        landing: { ...current.landing, formCardDescription: event.target.value },
                      }))
                    }
                    disabled={!canManage || saving || deleting}
                    placeholder="Oriente o contato sobre o que acontece depois do envio."
                    className="client-input min-h-[96px] w-full rounded-2xl px-3 py-3 text-sm placeholder:text-[var(--cliente-card-text-soft)]"
                  />
                </label>
              </div>

              <div className="mt-4 grid gap-3 xl:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Destaques da oferta</span>
                  <textarea
                    value={formState.landing.highlights.join("\n")}
                    onChange={(event) =>
                      setFormState((current) => ({
                        ...current,
                        landing: { ...current.landing, highlights: parseLineList(event.target.value) },
                      }))
                    }
                    disabled={!canManage || saving || deleting}
                    placeholder={"Linha por linha.\nEx: Atendimento consultivo em minutos"}
                    className="client-input min-h-[150px] w-full rounded-2xl px-3 py-3 text-sm placeholder:text-[var(--cliente-card-text-soft)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Metricas do hero</span>
                  <textarea
                    value={metricsToText(formState.landing.metrics)}
                    onChange={(event) =>
                      setFormState((current) => ({
                        ...current,
                        landing: { ...current.landing, metrics: parseMetrics(event.target.value) },
                      }))
                    }
                    disabled={!canManage || saving || deleting}
                    placeholder={"Uma por linha.\nFluxo: Site -> CRM -> Conversas"}
                    className="client-input min-h-[150px] w-full rounded-2xl px-3 py-3 text-sm placeholder:text-[var(--cliente-card-text-soft)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Depoimentos</span>
                  <textarea
                    value={testimonialsToText(formState.landing.testimonials)}
                    onChange={(event) =>
                      setFormState((current) => ({
                        ...current,
                        landing: { ...current.landing, testimonials: parseTestimonials(event.target.value) },
                      }))
                    }
                    disabled={!canManage || saving || deleting}
                    placeholder={'Uma por linha. Formato: "Quote" | Nome | Cargo'}
                    className="client-input min-h-[150px] w-full rounded-2xl px-3 py-3 text-sm placeholder:text-[var(--cliente-card-text-soft)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">FAQ</span>
                  <textarea
                    value={faqToText(formState.landing.faq)}
                    onChange={(event) =>
                      setFormState((current) => ({
                        ...current,
                        landing: { ...current.landing, faq: parseFaq(event.target.value) },
                      }))
                    }
                    disabled={!canManage || saving || deleting}
                    placeholder={"Uma por linha. Formato: Pergunta | Resposta"}
                    className="client-input min-h-[150px] w-full rounded-2xl px-3 py-3 text-sm placeholder:text-[var(--cliente-card-text-soft)]"
                  />
                </label>
              </div>


            </div>

            <div className="mt-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
              <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Pagina publica</p>
              <p className="mt-2 break-all text-sm text-[var(--cliente-card-text)]/90">
                {publicUrl || "Publique o formulário para disponibilizar o link de captura."}
              </p>
              <p className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">
                Use este link em campanhas, site ou bio. Cada envio entra como lead com origem e campanha registradas.
              </p>
              {publicUrl ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void copyValue("public", publicUrl)}
                    className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedKey === "public" ? "Copiado" : "Copiar URL"}
                  </button>
                  <a
                    href={publicUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Abrir
                  </a>
                </div>
              ) : null}
              <p className="mt-4 text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Incorporar no site</p>
              <pre className="mt-2 overflow-x-auto rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-xs text-[var(--cliente-card-text)]/80">
                {embedCode || "Salve o formulario para gerar o embed."}
              </pre>
              {embedCode ? (
                <button
                  type="button"
                  onClick={() => void copyValue("embed", embedCode)}
                  className="mt-2 inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedKey === "embed" ? "Copiado" : "Copiar embed"}
                </button>
              ) : null}
              <p className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">
                A pagina publica preserva UTMs, origem, campanha e campos personalizados salvos neste formulario.
              </p>
              <p className="mt-4 text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Botao flutuante</p>
              <pre className="mt-2 overflow-x-auto rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-xs text-[var(--cliente-card-text)]/80">
                {launcherCode || "Salve o formulario para gerar o botao flutuante."}
              </pre>
              {launcherCode ? (
                <button
                  type="button"
                  onClick={() => void copyValue("launcher", launcherCode)}
                  className="mt-2 inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedKey === "launcher" ? "Copiado" : "Copiar botao flutuante"}
                </button>
              ) : null}
              <p className="mt-4 text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Widget no site</p>
              <pre className="mt-2 overflow-x-auto rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-xs text-[var(--cliente-card-text)]/80">
                {widgetCode || "Salve o formulario para gerar o widget."}
              </pre>
              {widgetCode ? (
                <button
                  type="button"
                  onClick={() => void copyValue("widget", widgetCode)}
                  className="mt-2 inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedKey === "widget" ? "Copiado" : "Copiar widget"}
                </button>
              ) : null}
              <p className="mt-4 text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Botao WhatsApp</p>
              <pre className="mt-2 overflow-x-auto rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-xs text-[var(--cliente-card-text)]/80">
                {whatsappCode || "Configure um canal WhatsApp ativo para gerar o botao direto."}
              </pre>
              {whatsappCode ? (
                <button
                  type="button"
                  onClick={() => void copyValue("whatsapp", whatsappCode)}
                  className="mt-2 inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedKey === "whatsapp" ? "Copiado" : "Copiar botao"}
                </button>
              ) : null}
            </div>
            </>
            ) : (
              <div className="mt-5 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
                <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Modo essencial ativo</p>
                <p className="mt-2 text-sm text-[var(--cliente-card-text-soft)]">
                  Escondemos estrutura avancada, construtor da pagina e codigos de incorporacao para manter a operacao simples no dia a dia.
                </p>
                <button
                  type="button"
                  onClick={() => setExperienceMode("completo")}
                  className="mt-3 inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border-strong)] bg-[var(--cliente-accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-accent)] transition hover:brightness-95"
                >
                  Abrir modo completo
                </button>
              </div>
            )}

            {canManage ? (
              <div className="mt-4 space-y-2 border-t border-[var(--cliente-border)] pt-4">
                {selectedForm?.status === "active" && dirty ? <p className="text-sm">A página pública continua com a última versão publicada.</p> : null}
                <div className="flex flex-wrap gap-2">
                  <ClientActionButton type="button" disabled={saving || deleting || Boolean(needsCheck) || !formState.name.trim()}
                    onClick={() => void saveVersion("draft")}><Save aria-hidden="true" className="h-4 w-4" /> Salvar rascunho</ClientActionButton>
                  <ClientActionButton type="button" tone="primary" disabled={saving || deleting || Boolean(needsCheck) || !formState.name.trim()}
                    onClick={() => void saveVersion("publish")}>
                    {saving ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
                    {selectedForm?.status === "active" ? "Publicar alterações" : "Publicar formulário"}
                  </ClientActionButton>
                  {selectedForm?.status === "active" ? <ClientActionButton type="button" disabled={saving || deleting || Boolean(needsCheck)} aria-expanded={confirmation === "pause"}
                    onClick={() => setConfirmation(current => current === "pause" ? null : "pause")}>Pausar publicação</ClientActionButton> : null}
                  {selectedForm?.id ? <ClientActionButton type="button" disabled={saving || deleting || Boolean(needsCheck)} aria-expanded={confirmation === "delete"}
                    onClick={() => setConfirmation(current => current === "delete" ? null : "delete")}>
                    <Trash2 aria-hidden="true" className="h-4 w-4" /> Remover formulário
                  </ClientActionButton> : null}
                  {needsCheck ? <ClientActionButton type="button" onClick={() => void checkVersion()}>Conferir versão salva</ClientActionButton> : null}
                </div>
                {confirmation ? <div className="space-y-2 rounded-lg border border-[var(--cliente-border)] p-3">
                  <p className="text-sm">{confirmation === "pause" ? "A página, a incorporação e o chat deixam de receber novos envios. O conteúdo pode ser publicado novamente."
                    : "A página, a incorporação e o chat deixarão de receber envios. A remoção do formulário é definitiva."}</p>
                  <ClientActionButton type="button" onClick={() => setConfirmation(null)}>Cancelar</ClientActionButton>
                  <ClientActionButton type="button" tone="danger" className="ml-2" disabled={saving || deleting}
                    onClick={() => void saveVersion(confirmation)}>{confirmation === "pause" ? "Confirmar pausa" : "Confirmar remoção"}</ClientActionButton>
                </div> : null}
              </div>
            ) : null}
          </PanelCard>

          </div>
          <aside id="capture-preview" className={"min-w-0 self-start xl:sticky xl:top-[86px] xl:block" + (editorMode === "edit" ? " hidden" : "")}>
            <PanelCard className="min-w-0 p-4">
              <h2 className="text-lg font-semibold">Prévia do formulário</h2>
              <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">Conteúdo da edição atual.</p>
              <div role="group" aria-label="Largura da prévia" className="mt-2 flex gap-2">
                <ClientActionButton type="button" aria-pressed={previewWidth === "wide"} tone={previewWidth === "wide" ? "primary" : undefined}
                  onClick={() => setPreviewWidth("wide")}>Larga</ClientActionButton>
                <ClientActionButton type="button" aria-pressed={previewWidth === "narrow"} tone={previewWidth === "narrow" ? "primary" : undefined}
                  onClick={() => setPreviewWidth("narrow")}>Estreita</ClientActionButton>
              </div>
              <div className={"mx-auto mt-3 min-w-0 space-y-3 rounded-lg border border-[var(--cliente-border)] p-3 [overflow-wrap:anywhere]" + (previewWidth === "narrow" ? " max-w-[300px]" : "")}>
                {formState.landing.badge ? <p className="text-xs font-medium">{formState.landing.badge}</p> : null}
                <h3 className="text-xl font-semibold">{formState.landing.heroTitle || formState.name || "Título do formulário"}</h3>
                {formState.landing.heroDescription || formState.description ? <p className="text-sm">{formState.landing.heroDescription || formState.description}</p> : null}
                {formState.landing.highlights.length ? <ul className="list-inside list-disc space-y-1 text-sm">
                  {formState.landing.highlights.map((highlight, index) => <li key={index}>{highlight}</li>)}
                </ul> : null}
                <h4 className="font-semibold">{formState.landing.formCardTitle || "Solicite um contato"}</h4>
                {formState.landing.formCardDescription ? <p className="text-sm">{formState.landing.formCardDescription}</p> : null}
                <div className="space-y-2" aria-label="Campos visíveis na prévia">
                  {(formState.fields.length ? formState.fields : [
                    { id: "name", label: "Nome", required: true, showWhenFieldId: "" },
                    ...(formState.requireEmail ? [{ id: "email", label: "E-mail", required: true, showWhenFieldId: "" }] : []),
                    ...(formState.requirePhone ? [{ id: "phone", label: "Telefone", required: true, showWhenFieldId: "" }] : []),
                    ...(formState.collectCompany ? [{ id: "company", label: "Empresa", required: false, showWhenFieldId: "" }] : []),
                    ...(formState.collectMessage ? [{ id: "message", label: "Mensagem", required: false, showWhenFieldId: "" }] : []),
                  ]).map(field => <div key={field.id} className="rounded-lg border border-[var(--cliente-border)] p-2 text-sm">
                    {field.label}{field.required ? " · obrigatório" : ""}{field.showWhenFieldId ? " · condicional" : ""}
                  </div>)}
                </div>
                <p className="rounded-lg bg-[var(--cliente-primary-soft)] p-2 text-center text-sm font-semibold text-[var(--cliente-primary)]">{formState.submitLabel || "Enviar"}</p>
                {formState.landing.metrics.length || formState.landing.testimonials.length || formState.landing.faq.length ? <details>
                  <summary className="cursor-pointer py-2 text-sm font-medium">Outros blocos da página</summary>
                  <div className="space-y-2 text-sm">
                    {formState.landing.metrics.map((metric, index) => <p key={index}>{metric.label} · {metric.value}</p>)}
                    {formState.landing.testimonials.map((item, index) => <blockquote key={index}>{item.quote} · {item.author}</blockquote>)}
                    {formState.landing.faq.map((item, index) => <div key={index}><p className="font-medium">{item.question}</p><p>{item.answer}</p></div>)}
                  </div>
                </details> : null}
              </div>
            </PanelCard>
          </aside>
          </div>

          <section className="grid gap-4 xl:grid-cols-3">
            <PanelCard className="p-5">
              <CardTitle title="Top origens" subtitle="De onde os leads estao chegando" />
              <div className="mt-4 space-y-2">
                {topSources.length === 0 ? (
                  <p className="text-sm text-[var(--cliente-card-text-soft)]">Sem atribuicao de origem ainda.</p>
                ) : (
                  topSources.map((item) => (
                    <Link
                      key={item.label}
                      href={`/cliente/painel/crm?source=${encodeURIComponent(item.label)}`}
                      className="flex items-center justify-between rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 transition hover:bg-[var(--cliente-surface-hover)]"
                    >
                      <span className="text-sm text-[var(--cliente-card-text)]/84">{item.label}</span>
                      <StateBadge label={`${item.total} contatos`} tone="neutral" />
                    </Link>
                  ))
                )}
              </div>
            </PanelCard>

            <PanelCard className="p-5">
              <CardTitle title="Top campanhas" subtitle="Campanhas que mais geram entrada comercial" />
              <div className="mt-4 space-y-2">
                {topCampaigns.length === 0 ? (
                  <p className="text-sm text-[var(--cliente-card-text-soft)]">Sem campanhas identificadas ainda.</p>
                ) : (
                  topCampaigns.map((item) => (
                    <div key={item.label} className="flex items-center justify-between rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2">
                      <span className="text-sm text-[var(--cliente-card-text)]/84">{item.label}</span>
                      <StateBadge label={`${item.total} entradas`} tone="info" />
                    </div>
                  ))
                )}
              </div>
            </PanelCard>

            <PanelCard className="p-5">
              <CardTitle title="Performance por captura" subtitle="Quais paginas e formularios estao puxando mais oportunidades" />
              <div className="mt-4 space-y-2">
                {formPerformance.length === 0 ? (
                  <p className="text-sm text-[var(--cliente-card-text-soft)]">Sem performance registrada ainda.</p>
                ) : (
                  formPerformance.map((item) => (
                    <div key={item.id} className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-sm font-medium text-[var(--cliente-card-text)]">{item.name}</p>
                        <StateBadge label={`${item.total} envios`} tone="success" />
                      </div>
                      <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{formatDate(item.lastSubmissionAt)}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => pickForm(item.id)}
                          className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                        >
                          Editar formulario
                        </button>
                        {siteOrigin ? (
                          <a
                            href={`${siteOrigin}/f/${item.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                          >
                            Abrir pagina publica
                          </a>
                        ) : null}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </PanelCard>
          </section>
        </div>
      </section>

      {error ? (
        <div className="rounded-[24px] border border-rose-400/18 bg-rose-500/8 px-4 py-3 text-sm text-rose-700 dark:text-rose-100">{error}</div>
      ) : null}
      {notice ? (
        <div className="rounded-[24px] border border-emerald-400/18 bg-emerald-500/8 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-100">{notice}</div>
      ) : null}
    </div>
  );
}

function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">{props.label}</span>
      <input
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        disabled={props.disabled}
        className="client-input w-full rounded-xl px-3 py-2.5 text-sm placeholder:text-[var(--cliente-card-text-soft)] disabled:opacity-60"
      />
    </label>
  );
}

const FIELD_TYPE_OPTIONS: Array<{ value: CaptureFieldType; label: string }> = [
  { value: "text", label: "Texto curto" },
  { value: "textarea", label: "Texto longo" },
  { value: "select", label: "Selecao" },
  { value: "number", label: "Numero" },
  { value: "date", label: "Data" },
  { value: "checkbox", label: "Checkbox" },
];

function CaptureFieldCard(props: {
  index: number;
  field: CaptureFieldDefinition;
  fields: CaptureFieldDefinition[];
  disabled: boolean;
  onUpdate: (fieldId: string, patch: Partial<CaptureFieldDefinition>) => void;
  onRemove: (fieldId: string) => void;
  onMove: (fieldId: string, direction: "up" | "down") => void;
}) {
  const availableDependencies = props.fields.filter((item) => item.id !== props.field.id);

  return (
    <div className="captacao-field-card rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-white">
            Pergunta {props.index + 1}: {props.field.label}
          </p>
          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
            Campo interno: {props.field.id} · etapa {props.field.step || 1}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => props.onMove(props.field.id, "up")}
            disabled={props.disabled || props.index === 0}
            className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)]/84 transition hover:bg-[var(--cliente-surface-hover)] disabled:opacity-50"
          >
            Subir
          </button>
          <button
            type="button"
            onClick={() => props.onMove(props.field.id, "down")}
            disabled={props.disabled || props.index === props.fields.length - 1}
            className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)]/84 transition hover:bg-[var(--cliente-surface-hover)] disabled:opacity-50"
          >
            Descer
          </button>
          <button
            type="button"
            onClick={() => props.onRemove(props.field.id)}
            disabled={props.disabled}
            className="rounded-xl border border-rose-300/25 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-100 transition hover:bg-rose-500/16 disabled:opacity-50"
          >
            Remover
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <Field
          label="Pergunta"
          value={props.field.label}
          onChange={(value) => props.onUpdate(props.field.id, { label: value })}
          placeholder="Orcamento estimado"
          disabled={props.disabled}
        />
        <Field
          label="Nome interno"
          value={props.field.id}
          onChange={(value) =>
            props.onUpdate(props.field.id, {
              id: value.trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 80) || props.field.id,
            })
          }
          placeholder="orcamento_estimado"
          disabled={props.disabled}
        />
        <label className="block space-y-1">
          <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Tipo</span>
          <select
            value={props.field.type}
            onChange={(event) => props.onUpdate(props.field.id, { type: event.target.value as CaptureFieldType })}
            disabled={props.disabled}
            className="client-input w-full rounded-xl px-3 py-2.5 text-sm"
          >
            {FIELD_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <Field
          label="Exemplo no campo"
          value={props.field.placeholder || ""}
          onChange={(value) => props.onUpdate(props.field.id, { placeholder: value })}
          placeholder="Digite a resposta"
          disabled={props.disabled}
        />
        <Field
          label="Texto de apoio"
          value={props.field.helperText || ""}
          onChange={(value) => props.onUpdate(props.field.id, { helperText: value })}
          placeholder="Use para orientar a resposta"
          disabled={props.disabled}
        />
        <Field
          label="Etapa da captura"
          value={String(props.field.step || 1)}
          onChange={(value) => props.onUpdate(props.field.id, { step: Math.max(1, Math.min(12, Number(value || 1) || 1)) })}
          placeholder="1"
          disabled={props.disabled}
        />
        <label className="block space-y-1">
          <span className="text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Aparece depois de</span>
          <select
            value={props.field.showWhenFieldId || ""}
            onChange={(event) =>
              props.onUpdate(props.field.id, {
                showWhenFieldId: event.target.value,
                showWhenEquals: event.target.value ? props.field.showWhenEquals || "" : "",
              })
            }
            disabled={props.disabled}
            className="client-input w-full rounded-xl px-3 py-2.5 text-sm"
          >
            <option value="">Sempre visivel</option>
            {availableDependencies.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <Field
          label="Mostrar quando for"
          value={props.field.showWhenEquals || ""}
          onChange={(value) => props.onUpdate(props.field.id, { showWhenEquals: value })}
          placeholder={props.field.type === "checkbox" ? "true" : "Premium"}
          disabled={props.disabled || !props.field.showWhenFieldId}
        />
      </div>

      {props.field.type === "select" ? (
        <div className="mt-3">
          <Field
          label="Opcoes de resposta"
            value={(props.field.options || []).join(", ")}
            onChange={(value) =>
              props.onUpdate(props.field.id, {
                options: value
                  .split(",")
                  .map((item) => item.trim())
                  .filter(Boolean)
                  .slice(0, 20),
              })
            }
            placeholder="Basico, Intermediario, Premium"
            disabled={props.disabled}
          />
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <ToggleTile
          label="Obrigatorio"
          description="Exige resposta antes de concluir esta etapa."
          checked={props.field.required}
          onChange={(checked) => props.onUpdate(props.field.id, { required: checked })}
          disabled={props.disabled}
        />
      </div>
    </div>
  );
}

function ToggleTile(props: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => !props.disabled && props.onChange(!props.checked)}
      disabled={props.disabled}
      className={`captacao-toggle-card rounded-2xl border p-4 text-left transition ${
        props.checked ? "border-[var(--cliente-accent)]/25 bg-[var(--cliente-accent-soft)]" : "border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)]"
      } disabled:opacity-60`}
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-white">{props.label}</p>
          <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{props.description}</p>
        </div>
        <StateBadge label={props.checked ? "ativo" : "desligado"} tone={props.checked ? "success" : "neutral"} />
      </div>
    </button>
  );
}


