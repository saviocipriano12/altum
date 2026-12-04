"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, Send, ShieldCheck } from "lucide-react";
import {
  groupCaptureFieldsByStep,
  isCaptureFieldVisible,
  type CaptureFieldDefinition,
} from "@/lib/capture-form";
import { fetchInboxJson } from "@/lib/inbox-request";
import { CaptureField, DynamicField, ReturnToSite } from "@/components/public-capture-fields";

type Props = {
  formId: string;
  title: string;
  description?: string;
  successMessage: string;
  submitLabel?: string;
  widgetGreeting?: string;
  requirePhone?: boolean;
  requireEmail?: boolean;
  collectCompany?: boolean;
  collectMessage?: boolean;
  fields?: CaptureFieldDefinition[];
};

export default function PublicCaptureForm({
  formId,
  title,
  description,
  successMessage,
  submitLabel,
  widgetGreeting,
  requirePhone,
  requireEmail,
  collectCompany,
  collectMessage,
  fields = [],
}: Props) {
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<"editing" | "sending" | "sent" | "unconfirmed" | "closed">("editing");
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    nome: "",
    email: "",
    telefone: "",
    empresa: "",
    mensagem: "",
  });
  const [customFields, setCustomFields] = useState<Record<string, string | number | boolean>>({});
  const [currentStep, setCurrentStep] = useState(1);
  const request = useRef<AbortController | null>(null);
  const formElement = useRef<HTMLFormElement>(null);
  const stepHeading = useRef<HTMLParagraphElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(1);

  const utm = useMemo(
    () => ({
      utmSource: searchParams.get("utm_source") || "",
      utmMedium: searchParams.get("utm_medium") || "",
      utmCampaign: searchParams.get("utm_campaign") || "",
      utmTerm: searchParams.get("utm_term") || "",
      utmContent: searchParams.get("utm_content") || "",
      gclid: searchParams.get("gclid") || "",
      fbclid: searchParams.get("fbclid") || "",
      landingPage: typeof window !== "undefined" ? window.location.href : "",
      referrer: typeof document !== "undefined" ? document.referrer : "",
    }),
    [searchParams]
  );
  const visibleFields = useMemo(
    () => fields.filter((field) => isCaptureFieldVisible(field, customFields)),
    [customFields, fields]
  );
  const steps = useMemo(() => groupCaptureFieldsByStep(visibleFields), [visibleFields]);
  const totalSteps = Math.max(1, steps.length + 1);
  const step = Math.min(currentStep, totalSteps);
  const currentCustomStep = steps[step - 2];

  useEffect(() => () => request.current?.abort(), [formId]);

  useEffect(() => {
    if (previousStep.current !== step) stepHeading.current?.focus();
    previousStep.current = step;
  }, [step]);

  useEffect(() => {
    if (status === "sent" || status === "closed") resultHeading.current?.focus();
  }, [status]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (request.current || status !== "editing") return;
    const missing = step === 1
      ? [["nome", "Nome", form.nome, true], ["email", "E-mail", form.email, requireEmail], ["telefone", "Telefone", form.telefone, requirePhone]]
        .find(([, , value, required]) => required && !String(value).trim())
      : currentCustomStep?.items.filter(field => field.required).map(field => [field.id, field.label, customFields[field.id]])
        .find(([, , value]) => typeof value === "boolean" ? !value : !String(value ?? "").trim());
    if (missing) {
      setError(`Preencha ${missing[1]} para continuar.`);
      const field = Array.from(formElement.current?.querySelectorAll<HTMLElement>("[data-capture-field]") ?? [])
        .find(element => element.dataset.captureField === missing[0]);
      field?.focus();
      return;
    }
    if (step < totalSteps) {
      setError(null);
      setCurrentStep(step + 1);
      return;
    }
    void send();
  }

  async function send() {
    if (request.current || status !== "editing") return;
    if (!formElement.current?.reportValidity()) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("sending");
    setError(null);

    try {
      const values = Object.fromEntries(visibleFields.map(field => [field.id, customFields[field.id]]));
      const { response, payload } = await fetchInboxJson<{ ok?: boolean; error?: string }>(signal =>
        fetch(`/api/public/forms/${encodeURIComponent(formId)}/submit`, {
          method: "POST", signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...form, customFields: values, ...utm }),
        }));
      if (controller.signal.aborted) return;
      if (response.status === 404 || response.status === 403) {
        setStatus("closed");
        return;
      }
      if (response.status >= 400 && response.status < 500) {
        setStatus("editing");
        setError(payload.error || "Revise os dados antes de enviar.");
        return;
      }
      if (!response.ok || !payload.ok) throw new Error();
      setStatus("sent");
      setForm({ nome: "", email: "", telefone: "", empresa: "", mensagem: "" });
      setCustomFields({});
    } catch {
      if (!controller.signal.aborted) setStatus("unconfirmed");
    } finally {
      request.current = null;
    }
  }

  if (status === "sent" || status === "closed") {
    return (
      <div className="flex min-h-48 flex-col items-center justify-center py-6 text-center">
        <div className="inline-flex rounded-full border border-emerald-300/25 bg-emerald-500/10 p-3 text-emerald-100">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <h2 ref={resultHeading} tabIndex={-1} className="mt-4 text-2xl font-semibold text-white">
          {status === "sent" ? "Recebemos seu contato" : "Formulário indisponível"}
        </h2>
        <p className="mt-3 max-w-md text-sm leading-6 text-white/62">
          {status === "sent" ? successMessage : "O formulário parou de receber envios enquanto estava aberto."}
        </p>
        <ReturnToSite referrer={utm.referrer} />
      </div>
    );
  }

  return (
    <div>
      <h2 className="mt-3 text-2xl font-semibold tracking-tight text-white">{title}</h2>
      <p className="mt-2 text-sm leading-6 text-white/58">
        {description || "Preencha seus dados para receber um retorno."}
      </p>
      {widgetGreeting ? <p className="mt-2 text-xs text-white/42">{widgetGreeting}</p> : null}

      <form ref={formElement} onSubmit={handleSubmit} className="mt-4 space-y-3">
        {totalSteps > 1 ? <p ref={stepHeading} tabIndex={-1} className="text-sm font-medium text-white/72">
          Etapa {step} de {totalSteps} · {step === 1 ? "Seus dados" : "Sobre o contato"}
        </p> : null}
        <fieldset disabled={status === "sending" || status === "unconfirmed"} className="min-w-0 space-y-3">
          {step === 1 ? (
            <>
              <CaptureField label="Nome" fieldKey="nome" autoComplete="name" value={form.nome} onChange={(value) => setForm((current) => ({ ...current, nome: value }))} placeholder="Seu nome" required />
              <CaptureField label="Telefone" fieldKey="telefone" autoComplete="tel" type="tel" value={form.telefone} onChange={(value) => setForm((current) => ({ ...current, telefone: value }))} placeholder="+55 11 99999-9999" required={Boolean(requirePhone)} />
              <CaptureField label="E-mail" fieldKey="email" autoComplete="email" type="email" value={form.email} onChange={(value) => setForm((current) => ({ ...current, email: value }))} placeholder="voce@empresa.com" required={Boolean(requireEmail)} />
              {collectCompany !== false ? (
                <CaptureField label="Empresa" autoComplete="organization" value={form.empresa} onChange={(value) => setForm((current) => ({ ...current, empresa: value }))} placeholder="Nome da empresa" />
              ) : null}
              {collectMessage !== false ? (
                <label className="block space-y-1">
                  <span className="text-xs uppercase tracking-[0.14em] text-white/55">Mensagem</span>
                  <textarea
                    value={form.mensagem}
                    onChange={(event) => setForm((current) => ({ ...current, mensagem: event.target.value }))}
                    placeholder="Conte um pouco do seu momento, objetivo ou demanda."
                    className="min-h-[120px] w-full rounded-2xl border border-white/12 bg-black/30 px-3 py-3 text-sm text-white outline-none placeholder:text-white/35"
                  />
                </label>
              ) : null}
            </>
          ) : (
            currentCustomStep?.items.map((field) => (
              <DynamicField
                key={field.id}
                field={field}
                value={customFields[field.id]}
                onChange={(value) => setCustomFields((current) => ({ ...current, [field.id]: value }))}
              />
            ))
          )}
        </fieldset>
        {error ? <p role="alert" className="rounded-xl border border-rose-300/25 bg-rose-500/10 p-3 text-sm text-rose-100">{error}</p> : null}
        {status === "unconfirmed" ? <div className="space-y-2 rounded-xl border border-white/15 p-3 text-sm">
          <p role="status">O envio ficou sem confirmação. Seus dados continuam aqui. Aguarde o retorno ou use outro canal de atendimento do site.</p>
          <ReturnToSite referrer={utm.referrer} />
        </div> : <div className="flex flex-wrap gap-2">
          {step > 1 ? <button type="button" disabled={status === "sending"}
            onClick={() => { setError(null); setCurrentStep(step - 1); }}
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-2xl border border-white/12 px-4 text-sm font-semibold text-white/82">
            Voltar
          </button> : null}
          <button type="submit" disabled={status === "sending"}
            className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
            {status === "sending" ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : step === totalSteps ? <Send aria-hidden="true" className="h-4 w-4" /> : null}
            {status === "sending" ? "Enviando…" : step < totalSteps ? "Próxima etapa" : submitLabel || "Enviar"}
          </button>
        </div>}
      </form>
    </div>
  );
}
