import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Check,
  History,
  MessageCircleMore,
  Route,
  Tags,
  UserRoundCheck,
} from "lucide-react";
import { SiteShell } from "@/components/public/site-shell";
import { buildMarketingMetadata } from "@/lib/public-site";
import { buildFaqSchema, toJsonLdScript } from "@/lib/schema";

export const metadata: Metadata = buildMarketingMetadata({
  title: "Central de Atendimento Omnichannel para WhatsApp e Instagram",
  description:
    "Central de atendimento omnichannel para WhatsApp, Instagram e equipe, conectada ao CRM, IA, responsáveis e histórico comercial na CYPRIAN.",
  path: "/inbox",
});

const features = [
  [
    MessageCircleMore,
    "Conversas em uma fila comercial",
    "Canais e atendimentos deixam de ficar espalhados entre celulares, abas e pessoas.",
  ],
  [
    History,
    "Histórico preservado",
    "A equipe enxerga o que já aconteceu com o cliente antes de responder ou assumir a conversa.",
  ],
  [
    UserRoundCheck,
    "Responsável claro",
    "Cada conversa pode ter dono, prioridade e transferência sem perder contexto.",
  ],
  [
    Bot,
    "IA junto da equipe",
    "A IA pode responder, resumir, sugerir ações e escalar para uma pessoa quando necessário.",
  ],
  [
    Tags,
    "Origem e contexto",
    "Canal, tags, origem e dados comerciais ajudam a entender por que aquele contato chegou.",
  ],
  [
    Route,
    "Da mensagem ao CRM",
    "A conversa pode alimentar lead, oportunidade, tarefa, follow-up e próxima ação no mesmo fluxo.",
  ],
] as const;

const faqs = [
  {
    question: "O que é uma central de atendimento omnichannel?",
    answer:
      "Uma central de atendimento omnichannel reúne conversas de diferentes canais em uma operação única, preservando histórico, contexto e responsabilidade para que a equipe não precise alternar entre ferramentas isoladas.",
  },
  {
    question:
      "Qual a diferença entre inbox unificada e central de atendimento?",
    answer:
      "Inbox unificada normalmente descreve a interface onde as conversas ficam reunidas. Uma central de atendimento vai além e organiza também responsáveis, filas, prioridade, histórico, integrações e continuidade do processo.",
  },
  {
    question: "Quais canais podem entrar na central da CYPRIAN?",
    answer:
      "Na implementação atual, a CYPRIAN possui conectores verificados para WhatsApp, Instagram e Facebook Messenger. A disponibilidade final depende da configuração e das credenciais de cada canal.",
  },
  {
    question: "A central de atendimento pode ser integrada ao CRM?",
    answer:
      "Sim. Na CYPRIAN, a conversa pode permanecer ligada ao lead e ao contexto comercial, permitindo continuidade para CRM, pipeline, tarefas, follow-up e outras ações do processo de vendas.",
  },
  {
    question: "IA pode participar do atendimento omnichannel?",
    answer:
      "Sim. A IA pode apoiar respostas, resumo, identificação de intenção, extração de informações e handoff para uma pessoa, de acordo com as regras e o nível de autonomia definidos pela empresa.",
  },
] as const;

export default function InboxPage() {
  const faqSchema = buildFaqSchema(
    faqs.map((faq) => ({ question: faq.question, answer: faq.answer })),
  );

  return (
    <SiteShell>
      <section className="px-5 pb-20 pt-24 lg:px-8 lg:pb-28 lg:pt-32">
        <div className="mx-auto grid max-w-[1280px] gap-12 xl:grid-cols-[0.82fr_1.18fr] xl:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
              Central de atendimento omnichannel
            </p>
            <h1 className="mt-6 max-w-[19ch] text-[clamp(2.7rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
              Todas as conversas em uma fila que sabe o que precisa acontecer
              depois.
            </h1>
            <p className="mt-7 max-w-xl text-lg leading-8 text-slate-600">
              WhatsApp, Instagram, equipe e IA compartilham histórico,
              responsável, prioridade e contexto comercial — sem transformar
              atendimento em uma coleção de abas.
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row">
              <Link
                href="/contato?interest=demonstracao"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#292a2d] px-6 py-3.5 text-sm font-semibold text-white transition hover:bg-[#ff5c0b]"
              >
                Ver a central em ação <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/crm"
                className="inline-flex items-center justify-center rounded-lg border border-slate-200 px-6 py-3.5 text-sm font-semibold text-slate-600 transition hover:bg-white"
              >
                Conhecer o CRM
              </Link>
            </div>
          </div>
          <div className="overflow-hidden rounded-[1.6rem] border border-slate-200 bg-[#f4f8fc] p-2.5 shadow-[0_30px_90px_rgba(0,0,0,0.5)]">
            <Image
              src="/images/platform/marketing/platform-conversations.png"
              alt="Central de atendimento omnichannel da CYPRIAN"
              width={1586}
              height={992}
              priority
              sizes="(min-width:1280px) 58vw, 96vw"
              className="h-auto w-full rounded-[1.15rem]"
            />
          </div>
        </div>
      </section>

      <section className="border-y border-slate-200 bg-[#f4f8fc] px-5 py-8 lg:px-8">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-center gap-3 text-sm text-slate-600">
          {["WhatsApp", "Instagram", "Messenger", "IA", "Equipe", "CRM"].map(
            (item) => (
              <span
                key={item}
                className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2"
              >
                <Check className="h-3.5 w-3.5 text-[#292a2d]" />
                {item}
              </span>
            ),
          )}
        </div>
      </section>

      <section className="px-5 py-20 lg:px-8 lg:py-24">
        <div className="mx-auto max-w-[980px] rounded-[1.6rem] border border-slate-200 bg-white p-7 md:p-10">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
            Resposta rápida
          </p>
          <h2 className="mt-4 text-3xl font-semibold tracking-[-0.04em] text-[#292a2d] md:text-4xl">
            O que é uma central de atendimento omnichannel?
          </h2>
          <p className="mt-5 text-lg leading-8 text-slate-600">
            É uma operação que reúne conversas de diferentes canais em um único
            ambiente, preservando histórico, contexto e responsabilidade. Em
            vendas, isso ajuda a fazer a conversa continuar como lead,
            oportunidade, tarefa e próxima ação.
          </p>
          <div className="mt-7 grid gap-3 md:grid-cols-2">
            {[
              "Reúne canais em uma única fila",
              "Mantém histórico e responsável",
              "Permite IA e handoff humano",
              "Conecta atendimento ao CRM e pipeline",
            ].map((item) => (
              <div
                key={item}
                className="flex gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-600"
              >
                <Check className="mt-1 h-4 w-4 shrink-0 text-[#292a2d]" />
                {item}
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="px-5 py-24 lg:px-8 lg:py-32">
        <div className="mx-auto max-w-[1180px]">
          <div className="max-w-3xl">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
              Atendimento com continuidade
            </p>
            <h2 className="mt-5 text-[clamp(2.6rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
              Responder rápido ajuda. Saber o que fazer depois vende mais.
            </h2>
            <p className="mt-6 text-lg leading-8 text-slate-600">
              A central da CYPRIAN não termina na mensagem respondida. Ela conecta
              atendimento ao cliente, oportunidade, responsável, prioridade e
              próxima ação.
            </p>
          </div>
          <div className="mt-14 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {features.map(([Icon, title, text]) => (
              <article
                key={title}
                className="rounded-[1.3rem] border border-slate-200 bg-white p-6"
              >
                <Icon className="h-5 w-5 text-[#292a2d]" />
                <h3 className="mt-5 text-xl font-semibold tracking-[-0.025em] text-[#292a2d]">
                  {title}
                </h3>
                <p className="mt-3 text-sm leading-6 text-slate-600">{text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="bg-[#e9f0f7] px-5 py-24 text-black lg:px-8 lg:py-28">
        <div className="mx-auto grid max-w-[1180px] gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
              Central + IA + CRM
            </p>
            <h2 className="mt-5 text-[clamp(2.7rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em]">
              A conversa vira contexto comercial sem copiar tudo à mão.
            </h2>
            <p className="mt-6 max-w-xl text-lg leading-8 text-slate-600">
              A IA pode identificar intenção, resumir, extrair sinais e ajudar a
              encaminhar o próximo passo. O CRM mantém esse contexto vivo quando
              a venda sai da conversa e entra no pipeline.
            </p>
            <div className="mt-8 flex flex-wrap gap-5 text-sm font-semibold">
              <Link
                href="/ia-para-vendas"
                className="inline-flex items-center gap-2 text-[#c84500]"
              >
                Ver IA para vendas <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/crm"
                className="inline-flex items-center gap-2 text-[#c84500]"
              >
                Ver CRM <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
          <div className="overflow-hidden rounded-[1.5rem] border border-slate-200 bg-white p-2.5 shadow-[0_20px_60px_rgba(20,20,20,0.08)]">
            <Image
              src="/images/platform/marketing/platform-crm-pipeline.png"
              alt="Pipeline comercial conectado à central de atendimento da CYPRIAN"
              width={1586}
              height={992}
              sizes="(min-width:1024px) 55vw, 96vw"
              className="h-auto w-full rounded-[1rem]"
            />
          </div>
        </div>
      </section>

      <section className="px-5 py-24 lg:px-8 lg:py-28">
        <div className="mx-auto max-w-[980px]">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
            Perguntas frequentes
          </p>
          <h2 className="mt-5 text-[clamp(2.5rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
            O que empresas procuram em uma central de atendimento moderna.
          </h2>
          <div className="mt-10 space-y-3">
            {faqs.map((faq) => (
              <article
                key={faq.question}
                className="rounded-2xl border border-slate-200 bg-white p-6"
              >
                <h3 className="text-lg font-semibold text-[#292a2d]">
                  {faq.question}
                </h3>
                <p className="mt-3 text-sm leading-7 text-slate-600">
                  {faq.answer}
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="px-5 py-24 lg:px-8">
        <div className="mx-auto max-w-[980px] rounded-[1.7rem] border border-slate-200 bg-[#f4f8fc] p-8 md:p-12">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
            Centralize sem perder contexto
          </p>
          <h2 className="mt-5 max-w-[19ch] text-[clamp(2.6rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
            Veja como sua operação pode atender, qualificar e continuar a venda
            no mesmo sistema.
          </h2>
          <div className="mt-7 flex flex-wrap gap-5 text-sm font-semibold">
            <Link href="/crm-para-whatsapp" className="text-[#292a2d]">
              CRM para WhatsApp
            </Link>
            <Link href="/ia-no-whatsapp" className="text-[#292a2d]">
              Automação WhatsApp
            </Link>
            <Link href="/integracoes" className="text-[#292a2d]">
              Integrações
            </Link>
          </div>
          <Link
            href="/contato?interest=demonstracao"
            className="mt-9 inline-flex items-center gap-2 rounded-lg bg-[#292a2d] px-6 py-3.5 text-sm font-semibold text-white"
          >
            Agendar demonstração <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </section>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={toJsonLdScript(faqSchema)}
      />
    </SiteShell>
  );
}
