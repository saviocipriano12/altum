"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  ClipboardList,
  Copy,
  FileText,
  Languages,
  Link as LinkIcon,
  Loader2,
  MessageSquareText,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  Sparkles,
  Upload,
  Video,
  Wand2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { auth, storage } from "@/firebaseConfig";
import { ref as storageRef, uploadBytesResumable } from "firebase/storage";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { assistedMeetingContext, validMeetingUrl } from "@/lib/assisted-meeting-context";
import { commercialHref, commercialRecordId } from "@/lib/client-commercial-navigation";
import { fetchInboxJson } from "@/lib/inbox-request";
import {
  CrmBadge,
  CrmButton,
  CrmEmpty,
  CrmHero,
  CrmInput,
  CrmMetric,
  CrmNotice,
  CrmPanel,
  CrmSectionTitle,
  CrmSelect,
  CrmTextarea,
  CrmWorkspace,
  formatCrmDate,
} from "@/app/cliente/painel/components/crm-workspace";

type LeadItem = {
  id: string;
  nome?: string;
  empresa?: string;
  telefone?: string;
};

type AppointmentItem = {
  id: string;
  leadId?: string | null;
  leadName?: string | null;
  leadCompany?: string | null;
  title?: string;
  status?: string;
  startAt?: string;
  meetingUrl?: string | null;
  notes?: string | null;
};

type MeetingSummary = {
  analysisMode?: "model" | "fallback";
  executiveSummary: string;
  leadNeed: string;
  painPoints: string[];
  objections: string[];
  buyingSignals: string[];
  nextSteps: string[];
  sellerCoaching: string[];
  followUpMessage: string;
  crmUpdate: string;
  qualification: {
    temperature: "frio" | "morno" | "quente" | "nao_identificada";
    confidence: number;
    recommendedStage: string;
  };
};

type AssistedMeeting = {
  id: string;
  appointmentId?: string | null;
  leadId?: string | null;
  leadName?: string | null;
  title?: string;
  objective?: string;
  language?: string;
  meetingUrl?: string | null;
  summary?: MeetingSummary | null;
  markdown?: string;
  createdAt?: string | null;
  dossierStatus?: string | null;
};

type MeetingBotSession = {
  id: string;
  meetingUrl?: string;
  platform?: string;
  status?: string;
  transcript?: string;
  createdAt?: string | null;
};

type LiveMeetingCoach = {
  nextBestAction: string;
  sellerPrompts: string[];
  questionsToAvoid: string[];
  risks: string[];
  translation: string;
  followUpDraft: string;
  qualificationHint: {
    temperature: "frio" | "morno" | "quente" | "nao_identificada";
    confidence: number;
  };
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: {
    resultIndex: number;
    results: ArrayLike<{
      isFinal: boolean;
      0: { transcript: string };
    }>;
  }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

const DEFAULT_MEETING_OBJECTIVE = "Definir o próximo passo comercial da reunião.";
const DEFAULT_MEETING_DETAILS = { title: "", meetingUrl: null as string | null, objective: DEFAULT_MEETING_OBJECTIVE };

function statusLabel(status?: string) {
  if (status === "completed") return "concluída";
  if (status === "confirmed") return "confirmada";
  if (status === "canceled") return "cancelada";
  if (status === "no_show") return "ausência";
  return "marcada";
}

function temperatureTone(value?: string) {
  if (value === "quente") return "green" as const;
  if (value === "frio") return "blue" as const;
  return "orange" as const;
}

function buildMeetingDocumentText(session: AssistedMeeting) {
  if (session.markdown?.trim()) return session.markdown.trim();
  const summary = session.summary;
  if (!summary) return session.title || "Reuniao assistida";
  return [
    `# ${session.title || "Reuniao assistida"}`,
    "",
    `Resumo: ${summary.executiveSummary}`,
    `Necessidade: ${summary.leadNeed}`,
    "",
    "Proximos passos:",
    ...summary.nextSteps.map((item) => `- ${item}`),
    "",
    "Coaching do vendedor:",
    ...summary.sellerCoaching.map((item) => `- ${item}`),
    "",
    `Follow-up sugerido: ${summary.followUpMessage}`,
    `CRM: ${summary.crmUpdate}`,
  ].join("\n");
}

export default function AssistedMeetingsPage() {
  const { tenant } = useClienteTenant();
  const searchParams = useSearchParams();
  const appointmentId = commercialRecordId(searchParams.get("appointmentId")) || "";
  const leadId = commercialRecordId(searchParams.get("leadId")) || "";
  const agendaHref = commercialHref("agenda", { tenantId: tenant?.tenantId, appointmentId, leadId });
  const hasPilotAccess = tenant?.tenantRole === "agency_owner" || tenant?.tenantRole === "agency_admin";

  if (!hasPilotAccess) return <AssistedMeetingsComingSoon agendaHref={agendaHref} />;
  return <AssistedMeetingsWorkspace key={JSON.stringify([tenant?.tenantId, tenant?.userId, appointmentId, leadId])}
    appointmentId={appointmentId} leadId={leadId} />;
}

function AssistedMeetingsComingSoon({ agendaHref }: { agendaHref: string }) {
  return (
    <CrmWorkspace className="assisted-meetings-coming-soon">
      <section className="relative isolate overflow-hidden rounded-[28px] border border-indigo-200/70 bg-[linear-gradient(135deg,#eef2ff_0%,#ffffff_52%,#f5f3ff_100%)] px-5 py-12 shadow-[0_28px_80px_-54px_rgba(79,70,229,0.65)] sm:px-8 sm:py-16 lg:px-12">
        <div className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-indigo-300/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-28 left-1/4 h-64 w-64 rounded-full bg-violet-300/20 blur-3xl" />
        <div className="relative mx-auto max-w-3xl text-center">
          <span className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-[22px] bg-[linear-gradient(135deg,#4f46e5,#7c3aed)] text-white shadow-[0_22px_45px_-22px_rgba(79,70,229,0.9)]">
            <Video className="h-7 w-7" />
          </span>
          <span className="mx-auto mt-6 inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-white/80 px-3 py-1.5 text-xs font-black uppercase tracking-[0.14em] text-indigo-700">
            <Sparkles className="h-3.5 w-3.5" />
            Em breve
          </span>
          <h1 className="mt-5 text-3xl font-black tracking-tight text-slate-950 sm:text-4xl">
            Reuniões com IA estão chegando à Cyprian.
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-7 text-slate-600 sm:text-lg">
            Em breve, a Cyprian poderá acompanhar suas reuniões, organizar os pontos importantes e transformar cada conversa em próximos passos claros para sua equipe comercial.
          </p>
          <div className="mx-auto mt-8 grid max-w-2xl gap-3 text-left sm:grid-cols-3">
            {[
              "Resumo automático",
              "Próximas ações",
              "Histórico no CRM",
            ].map((item) => (
              <div key={item} className="flex items-center gap-2 rounded-2xl border border-white/80 bg-white/70 px-4 py-3 text-sm font-bold text-slate-700 shadow-sm backdrop-blur">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-indigo-600" />
                {item}
              </div>
            ))}
          </div>
          <Link href={agendaHref} className="mt-8 inline-flex min-h-11 items-center justify-center rounded-xl bg-indigo-700 px-4 text-sm font-semibold text-white">
            Abrir agenda de reuniões
          </Link>
        </div>
      </section>
    </CrmWorkspace>
  );
}

function AssistedMeetingsWorkspace({ appointmentId, leadId }: { appointmentId: string; leadId: string }) {
  const { tenant, hasCapability } = useClienteTenant();
  const canOperate = hasCapability("edit_leads");
  const [appointments, setAppointments] = useState<AppointmentItem[]>([]);
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [sessions, setSessions] = useState<AssistedMeeting[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<AssistedMeeting | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const shouldKeepListeningRef = useRef(false);
  const recognitionRestartRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [liveNotes, setLiveNotes] = useState("");
  const [coaching, setCoaching] = useState(false);
  const [coach, setCoach] = useState<LiveMeetingCoach | null>(null);
  const [speechSupported, setSpeechSupported] = useState(true);
  const [transcribingMedia, setTranscribingMedia] = useState(false);
  const [transcribingMediaName, setTranscribingMediaName] = useState("");
  const saveRequest = useRef<{signature: string; key: string} | null>(null);
  const saveLock = useRef(false);
  const savedDetails = useRef(DEFAULT_MEETING_DETAILS);
  const loadController = useRef<AbortController | null>(null);
  const [form, setForm] = useState({
    completeAppointment: false,
    appointmentId,
    leadId,
    ...DEFAULT_MEETING_DETAILS,
    language: "pt_BR",
    notes: "",
    transcript: "",
    translateTo: "",
  });

  const loadData = useCallback(async (saved?: AssistedMeeting) => {
    if (!tenant?.tenantId) return;
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setLoading(true);
    setError(null);
    try {
      const loadItems = <T,>(resource: string) => fetchInboxJson<{ items?: T[]; error?: string }>((signal) =>
        authedFetch(`/api/tenant/${tenant.tenantId}/${resource}`, { signal: AbortSignal.any([signal, controller.signal]) }));
      const [appointmentsRes, leadsRes, sessionsRes] = await Promise.all([
        loadItems<AppointmentItem>("appointments"),
        loadItems<LeadItem>("leads"),
        loadItems<AssistedMeeting>("assisted-meetings"),
      ]);
      if (controller.signal.aborted) return;
      if (!appointmentsRes.response.ok || !leadsRes.response.ok || !sessionsRes.response.ok) {
        throw new Error(appointmentsRes.payload.error || leadsRes.payload.error || sessionsRes.payload.error || "Falha ao carregar reuniões assistidas.");
      }
      setAppointments(appointmentsRes.payload.items || []);
      setLeads(leadsRes.payload.items || []);
      const items = sessionsRes.payload.items || [];
      setSessions(saved && !items.some(({ id }) => id === saved.id) ? [saved, ...items] : items);
    } catch (loadError) {
      if (controller.signal.aborted) return;
      setError(loadError instanceof Error ? loadError.message : "Falha ao carregar reunioes assistidas.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    void loadData();
    return () => loadController.current?.abort();
  }, [loadData]);

  useEffect(() => {
    return () => {
      shouldKeepListeningRef.current = false;
      if (recognitionRestartRef.current) clearTimeout(recognitionRestartRef.current);
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  const selectedAppointment = useMemo(
    () => appointments.find((item) => item.id === form.appointmentId) || null,
    [appointments, form.appointmentId]
  );
  const context = assistedMeetingContext(form, selectedAppointment);
  const selectedLead = leads.find((lead) => lead.id === context.leadId);
  const clientName = selectedLead?.nome || selectedLead?.empresa || selectedAppointment?.leadName || "Cliente sem nome";
  const matchingSessions = sessions.filter((item) => form.appointmentId
    ? item.appointmentId === form.appointmentId
    : !context.leadId || item.leadId === context.leadId);
  const visibleSession = matchingSessions.find((item) => item.id === activeSession?.id) || matchingSessions[0] || null;
  const busy = saving || transcribingMedia || coaching;
  const canCapture = canOperate && !context.unavailable && !context.excluded;
  const canJoin = canCapture && selectedAppointment?.status !== "completed";
  const hasMaterial = [form.transcript, form.notes, liveTranscript, liveNotes].some((value) => value.trim());
  const invalidLink = Boolean(context.meetingUrl.trim() && !context.safeUrl);
  const canSave = canCapture && Boolean(context.leadId) && hasMaterial && !invalidLink && !listening && !busy;
  const agendaHref = commercialHref("agenda", {
    tenantId: tenant?.tenantId, appointmentId: selectedAppointment?.id, leadId: context.leadId,
  });

  function changeTarget(next: { appointmentId: string; leadId: string }) {
    if (busy || (form.appointmentId === next.appointmentId && form.leadId === next.leadId)) return;
    const hasDraft = hasMaterial || listening || interimTranscript.trim()
      || form.title !== savedDetails.current.title || form.meetingUrl !== savedDetails.current.meetingUrl
      || form.objective !== savedDetails.current.objective;
    if (hasDraft && !window.confirm("Trocar a reunião? As alterações ainda não salvas serão descartadas.")) return;
    if (recognitionRef.current) {
      recognitionRef.current.onresult = null;
      recognitionRef.current.onend = null;
      recognitionRef.current.onerror = null;
      recognitionRef.current.abort();
    }
    recognitionRef.current = null;
    stopListening();
    setLiveTranscript("");
    setLiveNotes("");
    setCoach(null);
    setError(null);
    setNotice(null);
    setActiveSession(null);
    setSaveError(null);
    setSaveMessage(null);
    saveRequest.current = null;
    savedDetails.current = DEFAULT_MEETING_DETAILS;
    setForm((current) => ({ ...current, ...next, ...DEFAULT_MEETING_DETAILS, transcript: "", notes: "", completeAppointment: false }));
  }

  const pendingAppointments = appointments.filter((item) => item.status !== "completed" && item.status !== "canceled");
  const completedSessions = sessions.length;
  const hotSessions = sessions.filter((item) => item.summary?.qualification.temperature === "quente").length;
  const latest = sessions[0] || null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canSave || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const body = {
          completeAppointment: context.canComplete && form.completeAppointment,
          appointmentId: form.appointmentId || null,
          leadId: context.leadId,
          title: context.title,
          objective: form.objective,
          language: form.language,
          meetingUrl: context.safeUrl,
          transcript: [form.transcript, liveTranscript].filter(Boolean).join("\n\n"),
          notes: [form.notes, liveNotes].filter(Boolean).join("\n\n"),
        };
      const signature = JSON.stringify([tenant.tenantId, body]);
      if (saveRequest.current?.signature !== signature) saveRequest.current = {signature, key: crypto.randomUUID()};
      const requestId = saveRequest.current.key;
      const { response, payload } = await fetchInboxJson<{ item?: AssistedMeeting; error?: string }>((signal) =>
        authedFetch(`/api/tenant/${tenant.tenantId}/assisted-meetings`, {
          method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({...body, requestId}), signal,
        }), 90000);
      if (!response.ok || payload.error || !payload.item) throw new Error(payload.error || "Falha ao gerar o resumo da reunião.");
      const saved = payload.item;
      saveRequest.current = null;
      savedDetails.current = { title: form.title, meetingUrl: form.meetingUrl, objective: form.objective };
      setSessions((current) => [saved, ...current.filter(({ id }) => id !== saved.id)]);
      setActiveSession(saved);
      setForm((current) => ({ ...current, transcript: "", notes: "", completeAppointment: false }));
      setLiveTranscript("");
      setLiveNotes("");
      setInterimTranscript("");
      setSaveMessage(saved.summary?.analysisMode === "fallback"
        ? "Registro salvo para revisão. A análise automática não ficou disponível; a qualificação do cliente foi preservada."
        : "Análise salva no CRM. Revise as sugestões antes de usá-las no atendimento.");
      void loadData(saved);
    } catch (submitError) {
      setSaveError(submitError instanceof Error ? submitError.message : "Falha ao gerar o resumo da reunião.");
    } finally {
      setSaving(false);
      saveLock.current = false;
    }
  }

  async function copyActiveSession() {
    if (!visibleSession) return;
    try {
      await navigator.clipboard.writeText(buildMeetingDocumentText(visibleSession));
      setNotice("Documento da reuniao copiado.");
    } catch {
      setError("Nao foi possivel copiar o documento da reuniao.");
    }
  }

  function startListening() {
    if (!canJoin || busy) return;
    const speechWindow = window as SpeechWindow;
    const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setSpeechSupported(false);
      setError("Este navegador nao liberou transcricao por voz. Cole a transcricao ou use as notas da reuniao.");
      return;
    }
    recognitionRef.current?.abort();
    if (recognitionRestartRef.current) clearTimeout(recognitionRestartRef.current);
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = form.language === "en_US" ? "en-US" : form.language === "es" ? "es-ES" : "pt-BR";
    recognition.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const transcript = event.results[index]?.[0]?.transcript || "";
        if (event.results[index]?.isFinal) finalText += `${transcript} `;
        else interimText += `${transcript} `;
      }
      if (finalText.trim()) {
        setLiveTranscript((current) => `${current}${current ? "\n" : ""}${finalText.trim()}`);
      }
      setInterimTranscript(interimText.trim());
    };
    recognition.onerror = (event) => {
      if (event.error === "no-speech") return;
      if (event.error === "not-allowed" || event.error === "service-not-allowed" || event.error === "audio-capture") {
        shouldKeepListeningRef.current = false;
        setListening(false);
      }
      setError(event.error ? `Falha na captura de áudio: ${event.error}` : "Falha na captura de áudio.");
    };
    recognition.onend = () => {
      if (!shouldKeepListeningRef.current) {
        setListening(false);
        return;
      }
      recognitionRestartRef.current = setTimeout(() => {
        try {
          recognition.start();
          setListening(true);
        } catch {
          shouldKeepListeningRef.current = false;
          setListening(false);
          setError("A escuta foi interrompida pelo navegador. Clique em Ouvir reunião para continuar.");
        }
      }, 350);
    };
    recognitionRef.current = recognition;
    setError(null);
    setSpeechSupported(true);
    shouldKeepListeningRef.current = true;
    setListening(true);
    try {
      recognition.start();
    } catch {
      shouldKeepListeningRef.current = false;
      setListening(false);
      setError("Não foi possível iniciar o microfone. Verifique a permissão do navegador.");
    }
  }

  const stopListening = useCallback(() => {
    shouldKeepListeningRef.current = false;
    if (recognitionRestartRef.current) clearTimeout(recognitionRestartRef.current);
    recognitionRef.current?.stop();
    setListening(false);
    setInterimTranscript("");
  }, []);

  useEffect(() => {
    if (!canJoin && listening) stopListening();
  }, [canJoin, listening, stopListening]);

  async function transcribeMedia(file: File | null) {
    if (!tenant?.tenantId || !file || !canCapture || busy) return;
    setTranscribingMedia(true);
    setTranscribingMediaName(file.name);
    setError(null);
    setNotice(null);
    try {
      if (file.size > 24 * 1024 * 1024) throw new Error("Use uma gravação de até 24 MB.");
      const currentUser = auth.currentUser;
      if (!currentUser) throw new Error("Sua sessão expirou. Entre novamente para transcrever.");
      const extension = (file.name.split(".").pop() || "webm").replace(/[^a-z0-9]/gi, "").slice(0, 8) || "webm";
      const uniqueId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const storagePath = `meeting-media/${tenant.tenantId}/${currentUser.uid}/${uniqueId}.${extension}`;
      let response: Response;
      try {
        const upload = uploadBytesResumable(storageRef(storage, storagePath), file, {
          contentType: file.type || "application/octet-stream",
          customMetadata: { tenantId: tenant.tenantId, uploadedBy: currentUser.uid },
        });
        await new Promise<void>((resolve, reject) => upload.on("state_changed", undefined, reject, resolve));
        response = await authedFetch(`/api/tenant/${tenant.tenantId}/assisted-meetings/transcribe`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ storagePath, fileName: file.name, contentType: file.type, language: form.language }),
        });
      } catch (uploadError) {
        if (file.size > 4 * 1024 * 1024) throw uploadError;
        const data = new FormData();
        data.append("media", file);
        data.append("language", form.language);
        response = await authedFetch(`/api/tenant/${tenant.tenantId}/assisted-meetings/transcribe`, { method: "POST", body: data });
      }
      const payload = (await response.json().catch(() => ({}))) as { transcript?: string; error?: string };
      if (!response.ok || !payload.transcript) throw new Error(payload.error || "Falha ao transcrever a gravação.");
      setForm((current) => ({
        ...current,
        transcript: [current.transcript, payload.transcript].filter(Boolean).join("\n\n"),
      }));
      setNotice("Gravação transcrita. Revise o texto e gere a análise para atualizar o CRM.");
    } catch (transcriptionError) {
      setError(transcriptionError instanceof Error ? transcriptionError.message : "Falha ao transcrever a gravação.");
    } finally {
      setTranscribingMedia(false);
      setTranscribingMediaName("");
      if (mediaInputRef.current) mediaInputRef.current.value = "";
    }
  }

  async function requestLiveCoach() {
    if (!tenant?.tenantId || !canJoin || busy) return;
    const transcript = [form.transcript, liveTranscript, interimTranscript].filter(Boolean).join("\n\n");
    const notes = [form.notes, liveNotes].filter(Boolean).join("\n\n");
    if (!transcript.trim() && !notes.trim()) {
      setError("Fale, cole a transcricao ou escreva notas antes de pedir orientacao da IA.");
      return;
    }
    setCoaching(true);
    setError(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/assisted-meetings/live-coach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: context.leadId,
          transcript,
          notes,
          objective: form.objective,
          language: form.language,
          translateTo: form.translateTo,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { coach?: LiveMeetingCoach; error?: string };
      if (!response.ok || !payload.coach) throw new Error(payload.error || "Falha ao orientar reuniao.");
      setCoach(payload.coach);
      setNotice("IA atualizou a orientacao da reuniao.");
    } catch (coachError) {
      setError(coachError instanceof Error ? coachError.message : "Falha ao orientar reuniao.");
    } finally {
      setCoaching(false);
    }
  }

  return (
    <CrmWorkspace className="assisted-meetings-refined min-w-0 [&_label]:min-w-0 [&_select]:w-full [&_select]:min-w-0 [&_select]:max-w-full [&_textarea]:w-full [&_textarea]:min-w-0 [&_textarea]:max-w-full [&_input:not([type=checkbox])]:w-full [&_input]:min-w-0 [&_input]:max-w-full">
      <CrmHero
        active="Reunioes IA"
        title="Reunioes assistidas por IA, do preparo ao follow-up."
        description="Transforme conversa comercial em resumo, coaching, proximo passo e atualizacao real do CRM."
        assistantTitle="Copiloto comercial"
        assistantSubtitle="Depois da chamada"
        assistantText="A Cyprian registra o que foi falado, identifica sinais de compra e deixa o vendedor com um roteiro claro para continuar."
        assistantBadge="novo"
        action={
          <>
            {canJoin ? <a href="#preparar-reuniao" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--cliente-primary)] px-4 text-sm font-bold text-white">
              <Video className="h-4 w-4" aria-hidden="true" /> Preparar reunião
            </a> : null}
            <a href={visibleSession ? "#resumo-reuniao" : "#encaminhamentos"} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold text-[var(--cliente-primary)] underline underline-offset-2">
              Revisar encaminhamentos
            </a>
            <CrmButton type="button" onClick={() => void loadData()}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Atualizar
            </CrmButton>
          </>
        }
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-4">
          <CrmMetric label="Reunioes abertas" value={String(pendingAppointments.length)} detail="Aguardando analise ou conclusao" icon={Video} tone="blue" />
          <CrmMetric label="Analisadas" value={String(completedSessions)} detail="Resumo salvo no CRM" icon={CheckCircle2} tone="green" />
          <CrmMetric label="Quentes" value={String(hotSessions)} detail="Sinais fortes de compra" icon={Sparkles} tone="orange" />
          <CrmMetric label="Ultima analise" value={latest ? formatCrmDate(latest.createdAt) : "Nenhuma"} detail={latest?.leadName || "Sem reuniao analisada"} icon={ClipboardList} tone="purple" />
        </div>
      </CrmHero>

      {error ? <CrmNotice tone="red">{error}</CrmNotice> : null}
      {notice ? <CrmNotice tone="green">{notice}</CrmNotice> : null}

      <div id="preparar-reuniao" className="scroll-mt-24">
      <CrmPanel className="space-y-4">
        <CrmSectionTitle title="Preparar reunião" />
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
          <label className="space-y-1.5">
            <span className="text-sm font-medium">Compromisso da Agenda</span>
            <CrmSelect value={form.appointmentId} disabled={busy}
              onChange={(event) => changeTarget({ appointmentId: event.target.value, leadId: "" })}>
              <option value="">Sem compromisso da Agenda</option>
              {context.unavailable && <option value={form.appointmentId}>{loading ? "Carregando compromisso…" : "Compromisso indisponível"}</option>}
              {appointments.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title || item.leadName || "Reunião"} · {statusLabel(item.status)} · {formatCrmDate(item.startAt)}
                </option>
              ))}
            </CrmSelect>
          </label>
          {form.appointmentId ? (
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Cliente da reunião</p>
              <p className="break-words text-sm">{context.leadId ? clientName : "Sem cliente vinculado"}</p>
              {selectedAppointment && (
                <p className="text-xs text-[var(--cliente-card-text-soft)]">
                  {formatCrmDate(selectedAppointment.startAt, "Horário a definir")} · {statusLabel(selectedAppointment.status)}
                </p>
              )}
            </div>
          ) : (
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Cliente da reunião</span>
              <CrmSelect value={form.leadId} disabled={busy}
                onChange={(event) => changeTarget({ appointmentId: "", leadId: event.target.value })}>
                <option value="">Selecionar cliente</option>
                {form.leadId && !selectedLead && <option value={form.leadId}>{loading ? "Carregando cliente…" : "Cliente vinculado"}</option>}
                {leads.map((lead) => (
                  <option key={lead.id} value={lead.id}>{lead.nome || lead.empresa || lead.telefone || "Cliente"}</option>
                ))}
              </CrmSelect>
            </label>
          )}
          <label className="space-y-1.5">
            <span className="text-sm font-medium">Título</span>
            <CrmInput value={form.title} disabled={busy || !canOperate}
              onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
              placeholder={context.title || "Reunião comercial"} />
          </label>
          <label className="space-y-1.5">
            <span className="text-sm font-medium">Link da chamada</span>
            <CrmInput value={context.meetingUrl} disabled={busy || !canCapture || listening}
              onChange={(event) => setForm((current) => ({ ...current, meetingUrl: event.target.value }))}
              placeholder="https://…" inputMode="url" aria-invalid={invalidLink}
              aria-describedby={invalidLink ? "assisted-meeting-invalid-url" : undefined} />
            {invalidLink && <span id="assisted-meeting-invalid-url" className="block text-xs text-red-700 dark:text-red-300">
              Informe um endereço completo que comece com https:// ou http://.
            </span>}
          </label>
        </div>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Objetivo comercial</span>
          <CrmTextarea value={form.objective} className="min-h-20" disabled={busy || !canOperate}
            onChange={(event) => setForm((current) => ({ ...current, objective: event.target.value }))} />
        </label>
        {context.excluded ? <CrmNotice tone="orange">O compromisso foi cancelado ou marcado como ausência. O histórico continua disponível.</CrmNotice>
          : context.unavailable && !loading ? <CrmNotice tone="orange">O compromisso está indisponível. Confira seu acesso ou selecione outro compromisso.</CrmNotice>
          : null}
        <div className="flex flex-wrap items-center gap-3">
          {canJoin && context.safeUrl && <a href={context.safeUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--cliente-primary)] px-4 text-sm font-bold text-white">
            <ArrowUpRight className="size-4" aria-hidden="true" /> Entrar na chamada
          </a>}
          <Link href={agendaHref} className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-primary)] underline underline-offset-2">
            {selectedAppointment ? "Abrir compromisso na Agenda" : "Abrir Agenda"}
          </Link>
        </div>
      </CrmPanel>
      </div>

      {canJoin && <div id="sala-ao-vivo" className="scroll-mt-24">
        <LiveMeetingRoom
          key={JSON.stringify([form.appointmentId, context.leadId])}
          listening={listening}
          disabled={busy}
          speechSupported={speechSupported}
          interimTranscript={interimTranscript}
          liveTranscript={liveTranscript}
          liveNotes={liveNotes}
          coach={coach}
          coaching={coaching}
          language={form.language}
          translateTo={form.translateTo}
          meetingUrl={context.safeUrl || ""}
          onStart={startListening}
          onStop={stopListening}
          onCoach={() => void requestLiveCoach()}
          onChangeNotes={setLiveNotes}
          onChangeLanguage={(language) => setForm((current) => ({ ...current, language }))}
          onChangeTranslateTo={(translateTo) => setForm((current) => ({ ...current, translateTo }))}
          onChangeMeetingUrl={(meetingUrl) => setForm((current) => ({ ...current, meetingUrl }))}
        />
      </div>}

      {canJoin && <details className="rounded-xl border border-[var(--cliente-border)] px-4">
        <summary className="cursor-pointer py-3 text-sm font-semibold">Bot de transcrição</summary>
        <InternalMeetingBotPanel
          key={JSON.stringify([form.appointmentId, context.leadId, context.safeUrl])}
          tenantId={tenant?.tenantId || ""}
          meetingUrl={context.safeUrl || ""}
          language={form.language}
          disabled={busy}
          onTranscript={(transcript) => {
            setForm((current) => ({ ...current, transcript }));
            setNotice("Transcrição importada. Revise o material antes de salvar o resumo no CRM.");
          }}
        />
      </details>}

      <div id="encaminhamentos" className="grid min-w-0 scroll-mt-24 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(360px,0.9fr)]">
        <CrmPanel>
          <CrmSectionTitle
            title="Registrar encaminhamentos"
            description="Revise a transcrição ou as notas antes de gerar o resumo."
          />
          <form onSubmit={submit} className="mt-5 space-y-4">
            <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="space-y-1.5">
                <span className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[var(--cliente-card-text-soft)]">
                  <label htmlFor="assisted-meeting-transcript">Transcrição da reunião</label>
                  <button
                    type="button"
                    onClick={() => mediaInputRef.current?.click()}
                    disabled={!canCapture || busy}
                    className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-xs font-bold text-[var(--cliente-primary)] transition hover:bg-[var(--cliente-primary-soft)] disabled:opacity-50"
                  >
                    {transcribingMedia ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                    {transcribingMedia ? `Transcrevendo ${transcribingMediaName}` : "Importar áudio ou vídeo"}
                  </button>
                  <input
                    ref={mediaInputRef}
                    type="file"
                    accept="audio/*,video/*"
                    className="hidden"
                    disabled={!canCapture || busy}
                    onChange={(event) => void transcribeMedia(event.target.files?.[0] || null)}
                  />
                </span>
                <CrmTextarea
                  id="assisted-meeting-transcript"
                  value={form.transcript}
                  disabled={!canCapture || busy}
                  onChange={(event) => setForm((current) => ({ ...current, transcript: event.target.value }))}
                  className="min-h-32 lg:min-h-48"
                  placeholder="Cole a transcrição, importe uma gravação ou use a escuta ao vivo..."
                />
              </div>
              <label className="space-y-1.5">
                <span className="text-xs font-bold text-[var(--cliente-card-text-soft)]">Notas do vendedor</span>
                <CrmTextarea
                  value={form.notes}
                  disabled={!canCapture || busy}
                  onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
                  className="min-h-32 lg:min-h-48"
                  placeholder="Dores, objeccoes, combinados, valor falado, decisores, prazo..."
                />
              </label>
            </div>

            {context.canComplete && canCapture ? <label className="flex min-h-11 items-center gap-3 rounded-xl border border-[var(--cliente-border)] p-3 text-sm">
              <input type="checkbox" checked={form.completeAppointment} disabled={busy}
                onChange={event => setForm(current => ({...current, completeAppointment: event.target.checked}))} className="h-5 w-5" />
              Marcar o compromisso como realizado ao salvar
            </label> : null}

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-[var(--cliente-card-text)]">{context.leadId ? `Ficha de ${clientName}` : "Cliente ainda não selecionado"}</p>
                <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
                  {context.excluded ? "Selecione um compromisso disponível antes de salvar."
                    : !context.leadId ? "Selecione um cliente na preparação. Um compromisso sem cliente pode ser registrado em separado."
                    : listening ? "Encerre a escuta para incluir a transcrição na análise."
                    : !hasMaterial ? "Inclua uma transcrição ou notas para gerar o resumo."
                    : "O resumo e as sugestões de próximos passos ficam na ficha para revisão."}
                </p>
              </div>
              <CrmButton type="submit" tone="purple" disabled={!canSave} className="min-h-11">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bot className="h-4 w-4" />}
                {saving ? "Gerando resumo…" : "Gerar e salvar no CRM"}
              </CrmButton>
            </div>
            {saveError ? <div role="alert"><CrmNotice tone="red">{saveError}</CrmNotice></div> : null}
            {saveMessage ? <div role="status"><CrmNotice tone="green">{saveMessage}</CrmNotice></div> : null}
          </form>
        </CrmPanel>

        <div id="resumo-reuniao" className="scroll-mt-24 space-y-4">
          <CrmPanel>
            <CrmSectionTitle
              eyebrow="Resultado"
              title="Resumo gerado"
              description="O documento fica salvo na ficha e aparece no histórico comercial."
              action={
                visibleSession?.summary ? (
                  <CrmButton type="button" onClick={copyActiveSession}>
                    <Copy className="h-4 w-4" />
                    Copiar documento
                  </CrmButton>
                ) : null
              }
            />
            {visibleSession?.summary ? (
              <div className="mt-4 space-y-4">
                {visibleSession.dossierStatus === "pending" ? <CrmNotice tone="blue">Resumo salvo. A atualização do dossiê comercial está pendente.</CrmNotice> : null}
                {visibleSession.summary.analysisMode === "fallback" ? <CrmNotice tone="orange">A análise automática não está disponível neste registro. Revise as notas antes de qualificar o cliente ou definir o próximo passo.</CrmNotice> : null}
                <div className="flex flex-wrap gap-2">
                  <CrmBadge tone={temperatureTone(visibleSession.summary.qualification.temperature)}>
                    {visibleSession.summary.analysisMode === "fallback" ? "Qualificação não identificada" : visibleSession.summary.qualification.temperature}
                  </CrmBadge>
                  {visibleSession.summary.analysisMode !== "fallback" ? <CrmBadge tone="purple">{visibleSession.summary.qualification.confidence}% confiança</CrmBadge> : null}
                  {visibleSession.summary.qualification.recommendedStage ? <CrmBadge tone="blue">{visibleSession.summary.qualification.recommendedStage}</CrmBadge> : null}
                </div>
                <ResultBlock icon={FileText} title="Resumo executivo" text={visibleSession.summary.executiveSummary} />
                <ResultList icon={Sparkles} title="Próximos passos" items={visibleSession.summary.nextSteps} />
                <ResultList icon={MessageSquareText} title="Coaching do vendedor" items={visibleSession.summary.sellerCoaching} />
                <ResultBlock icon={ClipboardList} title="Follow-up sugerido" text={visibleSession.summary.followUpMessage} />
              </div>
            ) : (
              <div className="mt-4">
                <CrmEmpty title={loading ? "Buscando resumos…" : "Nenhum resumo para a seleção atual"} />
              </div>
            )}
          </CrmPanel>

          <CrmPanel>
            <CrmSectionTitle title={form.appointmentId ? "Histórico deste compromisso" : "Reuniões analisadas"} />
            <div className="mt-4 space-y-2">
              {matchingSessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => setActiveSession(session)}
                  className={`w-full rounded-[16px] border p-3 text-left transition ${
                    visibleSession?.id === session.id
                      ? "border-[var(--cliente-primary)] bg-[var(--cliente-primary-soft)]"
                      : "border-[var(--cliente-border)] bg-[var(--cliente-card)] hover:bg-[var(--cliente-panel-soft)]"
                  }`}
                  aria-pressed={visibleSession?.id === session.id}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-black text-[var(--cliente-card-text)]">{session.title || "Reuniao assistida"}</p>
                      <p className="mt-1 truncate text-xs text-[var(--cliente-card-text-soft)]">{session.leadName || "Lead"} - {formatCrmDate(session.createdAt)}</p>
                    </div>
                    {session.summary?.qualification.temperature ? (
                      <CrmBadge tone={temperatureTone(session.summary.qualification.temperature)}>{session.summary.analysisMode === "fallback" ? "Sem análise" : session.summary.qualification.temperature}</CrmBadge>
                    ) : null}
                  </div>
                </button>
              ))}
            </div>
          </CrmPanel>
        </div>
      </div>
    </CrmWorkspace>
  );
}

function InternalMeetingBotPanel({
  tenantId,
  meetingUrl,
  language,
  disabled,
  onTranscript,
}: {
  tenantId: string;
  meetingUrl: string;
  language: string;
  disabled: boolean;
  onTranscript: (transcript: string) => void;
}) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [session, setSession] = useState<MeetingBotSession | null>(null);
  const [busy, setBusy] = useState<"start" | "refresh" | "stop" | "finalize" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(false);

  const loadSessions = useCallback(async () => {
    if (!tenantId) return;
    const response = await authedFetch(`/api/tenant/${tenantId}/assisted-meetings/bot`);
    const payload = (await response.json().catch(() => ({}))) as { configured?: boolean; items?: MeetingBotSession[]; error?: string };
    if (!response.ok) throw new Error(payload.error || "Falha ao consultar a infraestrutura de reuniões.");
    setConfigured(Boolean(payload.configured));
    setSession(meetingUrl ? payload.items?.find((item) => item.meetingUrl === meetingUrl) || null : null);
  }, [tenantId, meetingUrl]);

  useEffect(() => {
    active.current = true;
    void loadSessions().catch((loadError) => setMessage(loadError instanceof Error ? loadError.message : "Falha ao consultar reuniões."));
    return () => { active.current = false; };
  }, [loadSessions]);

  async function startBot() {
    if (disabled || busy) return;
    if (!meetingUrl.trim()) {
      setMessage("Informe primeiro o link do Google Meet ou Zoom no formulário abaixo.");
      return;
    }
    setBusy("start");
    setMessage(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenantId}/assisted-meetings/bot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meetingUrl, language }),
      });
      const payload = (await response.json().catch(() => ({}))) as { item?: MeetingBotSession; error?: string; detail?: string };
      if (!response.ok || !payload.item) throw new Error(payload.error || payload.detail || "Falha ao enviar o bot.");
      setSession(payload.item);
      setMessage("Bot Cyprian enviado. Autorize a entrada dele na sala.");
    } catch (startError) {
      setMessage(startError instanceof Error ? startError.message : "Falha ao enviar o bot.");
    } finally {
      setBusy(null);
    }
  }

  async function refreshBot() {
    if (!session?.id || busy || disabled) return;
    setBusy("refresh");
    setMessage(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenantId}/assisted-meetings/bot/${session.id}`);
      const payload = (await response.json().catch(() => ({}))) as { item?: MeetingBotSession; error?: string };
      if (!response.ok || !payload.item) throw new Error(payload.error || "Falha ao atualizar o bot.");
      setSession({ ...session, ...payload.item });
    } catch (refreshError) {
      setMessage(refreshError instanceof Error ? refreshError.message : "Falha ao atualizar o bot.");
    } finally {
      setBusy(null);
    }
  }

  async function stopBot() {
    if (!session?.id || busy || disabled) return;
    setBusy("stop");
    setMessage(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenantId}/assisted-meetings/bot/${session.id}`, { method: "DELETE" });
      const payload = (await response.json().catch(() => ({}))) as { item?: MeetingBotSession; error?: string };
      if (!response.ok || !payload.item) throw new Error(payload.error || "Falha ao encerrar o bot.");
      setSession({ ...session, ...payload.item });
      setMessage("Saída solicitada. Aguarde a gravação ser concluída antes de processar.");
    } catch (stopError) {
      setMessage(stopError instanceof Error ? stopError.message : "Falha ao encerrar o bot.");
    } finally {
      setBusy(null);
    }
  }

  async function finalizeBot() {
    if (!session?.id || busy || disabled) return;
    setBusy("finalize");
    setMessage(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenantId}/assisted-meetings/bot/${session.id}/finalize`, { method: "POST" });
      const payload = (await response.json().catch(() => ({}))) as { item?: MeetingBotSession; error?: string };
      if (!response.ok || !payload.item?.transcript) throw new Error(payload.error || "A transcrição ainda não está pronta.");
      setSession({ ...session, ...payload.item });
      if (active.current) onTranscript(payload.item.transcript);
      setMessage("Gravação transcrita pela OpenAI e pronta para análise.");
    } catch (finalizeError) {
      setMessage(finalizeError instanceof Error ? finalizeError.message : "Falha ao processar a gravação.");
    } finally {
      setBusy(null);
    }
  }

  const running = session && !["completed", "failed", "processed"].includes(String(session.status || ""));

  return (
    <CrmPanel className="border-indigo-200/80 bg-[linear-gradient(135deg,var(--cliente-card),var(--cliente-ai-soft))]">
      <CrmSectionTitle
        eyebrow="Teste interno"
        title="Bot Cyprian para Google Meet e Zoom"
        description="O bot entra como participante, grava o áudio na infraestrutura da Cyprian e usa a OpenAI apenas para transcrever depois da reunião."
        action={<CrmBadge tone={configured ? "green" : "orange"}>{configured ? "infraestrutura conectada" : "aguardando configuração"}</CrmBadge>}
      />
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-black text-[var(--cliente-card-text)]">{session?.meetingUrl || meetingUrl || "Informe um link do Meet ou Zoom"}</p>
          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
            {session ? `Status: ${session.status || "solicitado"}` : "Disponível somente para testes da equipe Cyprian durante o lançamento."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!running ? (
            <CrmButton type="button" tone="purple" disabled={!configured || Boolean(busy) || disabled} onClick={() => void startBot()}>
              {busy === "start" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bot className="h-4 w-4" />}
              Enviar bot
            </CrmButton>
          ) : (
            <CrmButton type="button" tone="danger" disabled={Boolean(busy) || disabled} onClick={() => void stopBot()}>
              {busy === "stop" ? <Loader2 className="h-4 w-4 animate-spin" /> : <MicOff className="h-4 w-4" />}
              Encerrar captura
            </CrmButton>
          )}
          {session ? (
            <CrmButton type="button" disabled={Boolean(busy) || disabled} onClick={() => void refreshBot()}>
              {busy === "refresh" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Atualizar status
            </CrmButton>
          ) : null}
          {session && ["completed", "failed", "stopping"].includes(String(session.status || "")) ? (
            <CrmButton type="button" tone="green" disabled={Boolean(busy) || disabled} onClick={() => void finalizeBot()}>
              {busy === "finalize" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              Processar gravação
            </CrmButton>
          ) : null}
        </div>
      </div>
      {message ? <p className="mt-3 text-sm font-semibold text-[var(--cliente-card-text-soft)]">{message}</p> : null}
    </CrmPanel>
  );
}

function LiveMeetingRoom({
  listening,
  disabled,
  speechSupported,
  interimTranscript,
  liveTranscript,
  liveNotes,
  coach,
  coaching,
  language,
  translateTo,
  meetingUrl,
  onStart,
  onStop,
  onCoach,
  onChangeNotes,
  onChangeLanguage,
  onChangeTranslateTo,
  onChangeMeetingUrl,
}: {
  listening: boolean;
  disabled: boolean;
  speechSupported: boolean;
  interimTranscript: string;
  liveTranscript: string;
  liveNotes: string;
  coach: LiveMeetingCoach | null;
  coaching: boolean;
  language: string;
  translateTo: string;
  meetingUrl: string;
  onStart: () => void;
  onStop: () => void;
  onCoach: () => void;
  onChangeNotes: (value: string) => void;
  onChangeLanguage: (value: string) => void;
  onChangeTranslateTo: (value: string) => void;
  onChangeMeetingUrl: (value: string) => void;
}) {
  const liveText = [liveTranscript, interimTranscript].filter(Boolean).join("\n");
  const activeRoomUrl = validMeetingUrl(meetingUrl) || "";
  const [embeddedRoom, setEmbeddedRoom] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState("");
  const canEmbedRoom = /^https:\/\/meet\.jit\.si\/[A-Za-z0-9_-]+/i.test(activeRoomUrl);
  const roomReady = Boolean(activeRoomUrl);

  function createMeetingRoom() {
    const slug = `cyprian-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const url = `https://meet.jit.si/${slug}`;
    onChangeMeetingUrl(url);
    setCopyMessage("");
  }

  async function copyMeetingLink() {
    if (!activeRoomUrl) return;
    try {
      await navigator.clipboard.writeText(activeRoomUrl);
      setCopyMessage("Convite copiado.");
    } catch {
      setCopyMessage("Não foi possível copiar. O endereço está no campo Link da chamada.");
    }
  }

  return (
    <CrmPanel className="overflow-hidden p-0">
      <div className="grid min-w-0 grid-cols-1 gap-0 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="p-4 lg:p-5">
          <div className="mb-4 overflow-hidden rounded-[24px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_22%,var(--cliente-border))] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-primary)_12%,var(--cliente-card)),var(--cliente-card)_55%,color-mix(in_srgb,var(--cliente-success)_10%,var(--cliente-card)))] p-4 shadow-[var(--cliente-shadow-soft)]">
            <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(260px,0.48fr)]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <CrmBadge tone={roomReady ? "green" : "orange"}>{roomReady ? "sala pronta" : "crie a sala"}</CrmBadge>
                  <CrmBadge tone={listening ? "green" : "purple"}>{listening ? "IA escutando" : "copiloto disponivel"}</CrmBadge>
                </div>
                <h2 className="mt-3 text-2xl font-black tracking-normal text-[var(--cliente-card-text)]">
                  {roomReady ? "Entrar na reunião" : "Sala de reunião"}
                </h2>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--cliente-card-text-soft)]">
                  {roomReady
                    ? "Compartilhe o convite. Se for usar a transcrição, avise os participantes antes de ativar a escuta."
                    : "Crie uma sala ou informe um link existente na preparação."}
                </p>
                {roomReady ? (
                  <div className="mt-4 flex min-w-0 items-center gap-2 rounded-[16px] border border-[var(--cliente-border)] bg-white/70 p-2">
                    <LinkIcon className="h-4 w-4 shrink-0 text-[var(--cliente-primary)]" />
                    <p className="truncate text-sm font-semibold text-[var(--cliente-card-text)]">{activeRoomUrl}</p>
                  </div>
                ) : null}
              </div>
              <div className="grid min-w-0 grid-cols-1 content-center gap-2 sm:grid-cols-2 xl:grid-cols-1">
                {roomReady ? (
                  <a
                    href={activeRoomUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-2 rounded-[16px] bg-[var(--cliente-primary)] px-4 py-3 text-sm font-black text-white shadow-[0_16px_28px_-24px_var(--cliente-accent-glow)] transition hover:-translate-y-0.5"
                  >
                    <Video className="h-4 w-4" />
                    Abrir chamada em nova aba
                  </a>
                ) : (
                  <CrmButton type="button" tone="primary" disabled={disabled || listening} className="w-full justify-center py-3" onClick={createMeetingRoom}>
                    <Video className="h-4 w-4" />
                    Criar sala de vídeo
                  </CrmButton>
                )}
                {roomReady ? (
                  <CrmButton type="button" className="w-full justify-center py-3" onClick={() => void copyMeetingLink()}>
                    <LinkIcon className="h-4 w-4" />
                    Copiar convite
                  </CrmButton>
                ) : null}
                <CrmButton type="button" tone={listening ? "danger" : "green"} disabled={disabled && !listening} className="w-full justify-center py-3" onClick={listening ? onStop : onStart}>
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  {listening ? "Parar escuta" : "Ativar escuta"}
                </CrmButton>
                <CrmButton type="button" tone="purple" className="w-full justify-center py-3" onClick={onCoach} disabled={disabled}>
                  {coaching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
                  Orientar agora
                </CrmButton>
              </div>
            </div>
          </div>

          {copyMessage && <p role="status" className="mb-3 text-sm text-[var(--cliente-card-text-soft)]">{copyMessage}</p>}
          {canEmbedRoom && (
            <div className="space-y-3">
              <CrmButton type="button" disabled={disabled} onClick={() => setEmbeddedRoom(embeddedRoom === activeRoomUrl ? null : activeRoomUrl)}>
                {embeddedRoom === activeRoomUrl ? "Fechar vídeo na Cyprian" : "Abrir vídeo na Cyprian"}
              </CrmButton>
              {embeddedRoom === activeRoomUrl && (
              <iframe
                title="Sala de vídeo Cyprian"
                src={`${activeRoomUrl.split("#")[0]}#config.prejoinPageEnabled=true&config.disableDeepLinking=true`}
                allow="camera; microphone; fullscreen; display-capture; clipboard-write"
                allowFullScreen
                className="h-[430px] w-full rounded-xl bg-slate-950 lg:h-[540px]"
              />
              )}
            </div>
          )}

          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <label className="space-y-1.5">
              <span className="text-xs font-bold text-[var(--cliente-card-text-soft)]">Idioma falado</span>
              <CrmSelect value={language} onChange={(event) => onChangeLanguage(event.target.value)}>
                <option value="pt_BR">Portugues Brasil</option>
                <option value="en_US">Ingles</option>
                <option value="es">Espanhol</option>
              </CrmSelect>
            </label>
            <label className="space-y-1.5">
              <span className="text-xs font-bold text-[var(--cliente-card-text-soft)]">Traduzir apoio para</span>
              <CrmSelect value={translateTo} onChange={(event) => onChangeTranslateTo(event.target.value)}>
                <option value="">Sem traducao</option>
                <option value="pt_BR">Portugues Brasil</option>
                <option value="en_US">Ingles</option>
                <option value="es">Espanhol</option>
              </CrmSelect>
            </label>
            <div className="rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3">
              <div className="flex items-center gap-2">
                <Radio className={`h-4 w-4 ${listening ? "text-emerald-500" : "text-[var(--cliente-card-text-soft)]"}`} />
                <p className="text-sm font-black text-[var(--cliente-card-text)]">{listening ? "Escutando agora" : "Escuta parada"}</p>
              </div>
              <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
                {speechSupported ? "A transcricao entra no documento final." : "Use notas ou cole a transcricao manualmente."}
              </p>
            </div>
          </div>

          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-black text-[var(--cliente-card-text)]">Transcricao ao vivo</p>
                <CrmBadge tone={listening ? "green" : "neutral"}>{listening ? "capturando" : "aguardando"}</CrmBadge>
              </div>
              <div className="mt-3 min-h-56 whitespace-pre-wrap rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3 text-sm leading-6 text-[var(--cliente-card-text-soft)]">
                {liveText || "Quando iniciar a escuta, a fala reconhecida aparece aqui."}
              </div>
            </div>

            <label className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3">
              <span className="text-sm font-black text-[var(--cliente-card-text)]">Notas rapidas do vendedor</span>
              <CrmTextarea
                value={liveNotes}
                onChange={(event) => onChangeNotes(event.target.value)}
                className="mt-3 min-h-56"
                placeholder="Anote decisor, dor, verba, prazo, objeccao, combinado e qualquer ponto que a IA precisa considerar."
              />
            </label>
          </div>
        </div>

        <aside className="border-t border-[var(--cliente-border)] bg-[linear-gradient(180deg,var(--cliente-ai-soft),var(--cliente-card))] p-4 lg:border-l lg:border-t-0 lg:p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-[16px] bg-[var(--cliente-ai)] text-white">
                <Languages className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm font-black text-[var(--cliente-card-text)]">Copiloto da chamada</p>
                <p className="text-xs text-[var(--cliente-card-text-soft)]">Direcionamento em tempo real</p>
              </div>
            </div>
            {coach ? <CrmBadge tone={temperatureTone(coach.qualificationHint.temperature)}>{coach.qualificationHint.temperature}</CrmBadge> : null}
          </div>

          {coach ? (
            <div className="mt-4 space-y-3">
              <ResultBlock icon={Sparkles} title="Proxima melhor acao" text={coach.nextBestAction} />
              <ResultList icon={MessageSquareText} title="Fale assim" items={coach.sellerPrompts} />
              <ResultList icon={ClipboardList} title="Evite agora" items={coach.questionsToAvoid} />
              <ResultList icon={FileText} title="Riscos percebidos" items={coach.risks} />
              {coach.translation ? <ResultBlock icon={Languages} title="Traducao / entendimento" text={coach.translation} /> : null}
            </div>
          ) : (
            <div className="mt-4 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
              <p className="text-sm font-bold text-[var(--cliente-card-text)]">Sem orientacao ainda</p>
              <p className="mt-2 text-sm leading-6 text-[var(--cliente-card-text-soft)]">
                Capture alguns minutos da conversa ou escreva notas e clique em Orientar agora.
              </p>
            </div>
          )}
        </aside>
      </div>
    </CrmPanel>
  );
}

function ResultBlock({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text?: string }) {
  return (
    <div className="rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3">
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 text-[var(--cliente-primary)]" />
        <p className="text-sm font-black text-[var(--cliente-card-text)]">{title}</p>
      </div>
      <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-[var(--cliente-card-text-soft)]">{text || "Ainda sem informacao."}</p>
    </div>
  );
}

function ResultList({ icon: Icon, title, items }: { icon: LucideIcon; title: string; items?: string[] }) {
  return (
    <div className="rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3">
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 text-[var(--cliente-primary)]" />
        <p className="text-sm font-black text-[var(--cliente-card-text)]">{title}</p>
      </div>
      <ul className="mt-2 space-y-2 text-sm leading-6 text-[var(--cliente-card-text-soft)]">
        {(items && items.length ? items : ["Ainda sem itens."]).map((item) => (
          <li key={item} className="flex gap-2">
            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--cliente-primary)]" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
