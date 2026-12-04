import { notFound } from "next/navigation";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizeCaptureFields } from "@/lib/capture-form";
import { defaultCaptureLandingConfig, normalizeCaptureLandingConfig } from "@/lib/capture-landing";
import PublicCaptureForm from "./public-capture-form";

type Props = {
  params: Promise<{ formId: string }>;
};

async function getForm(formId: string) {
  const formSnap = await adminDb.collection("capture_forms").doc(formId).get();
  if (!formSnap.exists) return null;

  const data = formSnap.data() as Record<string, unknown>;
  if (String(data.status || "draft") !== "active") return null;

  const tenantId = String(data.tenantId || "").trim();
  if (!tenantId) return null;

  const settingsSnap = await adminDb.collection("tenant_settings").doc(tenantId).get();
  const settings = settingsSnap.exists ? (settingsSnap.data() as Record<string, unknown>) : {};

  return {
    id: formSnap.id,
    tenantId,
    title: String(data.name || "Formulario"),
    description: String(data.description || ""),
    successMessage: String(data.successMessage || "Lead recebido com sucesso."),
    submitLabel: String(data.submitLabel || "Enviar"),
    widgetGreeting: String(data.widgetGreeting || ""),
    requirePhone: Boolean(data.requirePhone),
    requireEmail: Boolean(data.requireEmail),
    collectCompany: data.collectCompany !== false,
    collectMessage: data.collectMessage !== false,
    fields: normalizeCaptureFields(data.fields),
    landing: normalizeCaptureLandingConfig(data.landing),
    companyName: String(settings.name || "Fale com nossa equipe"),
    niche: String(settings.niche || ""),
  };
}

export default async function PublicFormPage({ params }: Props) {
  const { formId } = await params;
  const form = await getForm(formId);

  if (!form) notFound();
  const defaults = defaultCaptureLandingConfig();
  const metrics = form.landing.metrics.filter(metric => !defaults.metrics.some(item => item.label === metric.label && item.value === metric.value));
  const customCardTitle = form.landing.formCardTitle !== defaults.formCardTitle;
  const customCardDescription = form.landing.formCardDescription !== defaults.formCardDescription;

  return (
    <main className="min-h-screen bg-[#0b0b0b] text-white">
      <div className="mx-auto flex min-h-screen max-w-6xl items-center px-3 py-5 sm:px-4 sm:py-10">
        <div className="grid min-w-0 w-full gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,520px)] lg:gap-6">
          <section className="min-w-0 rounded-[24px] border border-white/10 bg-[radial-gradient(circle_at_top,_rgba(59,130,246,0.15),_transparent_28%)] p-4 [overflow-wrap:anywhere] sm:p-8">
            <p className="text-[12px] font-bold italic tracking-widest text-white/78">CYPRIAN</p>
            {form.landing.badge !== defaults.badge && <p className="mt-4 text-sm text-blue-100">{form.landing.badge}</p>}
            <h1 className="mt-5 max-w-xl text-4xl font-semibold tracking-tight text-white md:text-5xl">
              {form.landing.heroTitle || form.companyName}
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-7 text-white/64">
              {form.landing.heroDescription || form.description || "Preencha o formulário para receber um retorno."}
            </p>
            <a href="#formulario" className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-white/30 px-4 text-sm font-semibold text-white lg:hidden">
              Ir ao formulário
            </a>
            {metrics.length > 0 && <div className="mt-8 grid gap-3 md:grid-cols-3">
              {metrics.map((metric) => (
                <PublicInfo key={`${metric.label}_${metric.value}`} title={metric.label} value={metric.value} />
              ))}
            </div>}
            {form.landing.highlights.length ? (
              <div className="mt-8 grid gap-3 md:grid-cols-2">
                {form.landing.highlights.map((highlight) => (
                  <div key={highlight} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-white/76">
                    {highlight}
                  </div>
                ))}
              </div>
            ) : null}
            {form.landing.testimonials.length ? (
              <div className="mt-8 grid gap-3">
                {form.landing.testimonials.slice(0, 2).map((item) => (
                  <div key={`${item.author}_${item.quote}`} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                    <p className="text-sm leading-6 text-white/74">&ldquo;{item.quote}&rdquo;</p>
                    <p className="mt-3 text-xs uppercase tracking-[0.14em] text-white/42">
                      {item.author}
                      {item.role ? ` · ${item.role}` : ""}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
            {form.niche ? (
              <p className="mt-6 text-sm uppercase tracking-[0.14em] text-white/42">{form.niche}</p>
            ) : null}
            {form.landing.ctaNote !== defaults.ctaNote && <p className="mt-6 text-sm text-white/65">{form.landing.ctaNote}</p>}
            {form.landing.faq.length ? (
              <div className="mt-8 space-y-3">
                <h2 className="text-sm font-semibold text-white">Perguntas frequentes</h2>
                {form.landing.faq.slice(0, 3).map((item) => (
                  <details key={item.question} className="rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-1">
                    <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-white">{item.question}</summary>
                    <p className="pb-3 text-sm leading-6 text-white/72">{item.answer}</p>
                  </details>
                ))}
              </div>
            ) : null}
          </section>

          <section id="formulario" tabIndex={-1} className="min-w-0 scroll-mt-4 rounded-[24px] border border-white/10 bg-[#101010] p-4 [overflow-wrap:anywhere] shadow-[0_24px_80px_rgba(0,0,0,0.45)] sm:p-6">
            {(customCardTitle || customCardDescription) && <div className="mb-4">
              {customCardTitle && <p className="text-sm font-semibold text-white">{form.landing.formCardTitle}</p>}
              {customCardDescription && <p className="mt-1 text-sm leading-6 text-white/72">{form.landing.formCardDescription}</p>}
            </div>}
            <PublicCaptureForm
              formId={form.id}
              title={form.title}
              description={form.description}
              successMessage={form.successMessage}
              submitLabel={form.submitLabel}
              requirePhone={form.requirePhone}
              requireEmail={form.requireEmail}
              collectCompany={form.collectCompany}
              collectMessage={form.collectMessage}
              widgetGreeting={form.widgetGreeting}
              fields={form.fields}
            />
          </section>
        </div>
      </div>
    </main>
  );
}

function PublicInfo({ title, value }: { title: string; value: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <p className="text-[11px] uppercase tracking-[0.14em] text-white/42">{title}</p>
      <p className="mt-2 text-sm font-medium text-white">{value}</p>
    </div>
  );
}
