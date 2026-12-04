import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Check,
  Clock3,
  MessageCircleMore,
  Route,
  Target,
  UserRoundCheck,
} from "lucide-react";
import { SiteShell } from "@/components/public/site-shell";
import { buildMarketingMetadata } from "@/lib/public-site";
import { buildFaqSchema, toJsonLdScript } from "@/lib/schema";

export const metadata: Metadata = buildMarketingMetadata({
  title: "CRM para WhatsApp com IA, Pipeline e Follow-up",
  description:
    "CRM para WhatsApp que conecta conversas, histórico, pipeline, IA, tarefas e follow-up. Entenda como funciona e veja a CYPRIAN em ação.",
  path: "/crm-para-whatsapp",
});

const benefits = [
  [
    MessageCircleMore,
    "WhatsApp ligado ao histórico",
    "A conversa acompanha o contato e evita que o vendedor precise reconstruir contexto em outra ferramenta.",
  ],
  [
    Target,
    "Conversa vira oportunidade",
    "O contato pode seguir para pipeline com etapa, valor, responsável e próxima ação.",
  ],
  [
    Bot,
    "IA ajuda a qualificar",
    "A IA pode identificar intenção, sinais e informações úteis antes de a equipe assumir.",
  ],
  [
    Clock3,
    "Follow-up conectado",
    "Prazos e tarefas ficam ligados ao lead para reduzir vendas esquecidas depois da primeira conversa.",
  ],
  [
    UserRoundCheck,
    "Handoff com contexto",
    "Quando uma pessoa assume, recebe histórico e dados comerciais já organizados.",
  ],
  [
    Route,
    "Fluxo comercial contínuo",
    "Inbox, CRM, automação e pipeline compartilham o mesmo contexto ao longo da venda.",
  ],
] as const;

const faqs = [
  {
    question: "O que é CRM para WhatsApp?",
    answer:
      "CRM para WhatsApp é um sistema que conecta as conversas do WhatsApp à gestão de clientes e oportunidades. Em vez de deixar histórico, responsáveis, etapas e tarefas separados, o CRM registra o contexto comercial e ajuda a acompanhar cada contato até a próxima ação e o fechamento.",
  },
  {
    question: "Como funciona um CRM integrado ao WhatsApp?",
    answer:
      "As conversas entram vinculadas ao contato e podem alimentar o CRM com histórico, responsável, etapa do funil, tarefas e próxima ação. Dependendo da configuração, automações e inteligência artificial também podem ajudar na triagem, qualificação e continuidade do atendimento.",
  },
  {
    question:
      "Qual a diferença entre usar só o WhatsApp Business e usar CRM com WhatsApp?",
    answer:
      "O WhatsApp Business organiza o canal de conversa. Um CRM conectado acrescenta gestão comercial: histórico centralizado, pipeline, responsável, valor da oportunidade, tarefas, follow-up e visão do resultado de cada negociação.",
  },
  {
    question: "Um CRM para WhatsApp pode usar inteligência artificial?",
    answer:
      "Sim. Na CYPRIAN, a IA pode apoiar a leitura do contexto, identificar intenção e informações relevantes, ajudar na qualificação e sugerir a próxima ação, preservando a possibilidade de transferência para uma pessoa quando necessário.",
  },
  {
    question:
      "É possível vários vendedores atenderem o mesmo WhatsApp com CRM?",
    answer:
      "Em uma operação configurada para atendimento em equipe, conversas podem ser distribuídas entre responsáveis mantendo histórico, contexto e dados do cliente. A disponibilidade depende do canal, provedor e configuração adotada pela empresa.",
  },
  {
    question: "Como colocar CRM no WhatsApp da empresa?",
    answer:
      "O primeiro passo é conectar o canal de WhatsApp a uma plataforma compatível e definir como contatos, responsáveis, etapas, tarefas e automações serão tratados. A CYPRIAN pode centralizar esse fluxo e conectar a conversa ao processo comercial da empresa.",
  },
];

export default function CrmParaWhatsappPage() {
  const faqSchema = buildFaqSchema(faqs);

  return (
    <SiteShell>
      <section className="px-5 pb-20 pt-24 lg:px-8 lg:pb-28 lg:pt-32">
        <div className="mx-auto grid max-w-[1280px] gap-12 xl:grid-cols-[0.82fr_1.18fr] xl:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
              CRM para WhatsApp
            </p>
            <h1 className="mt-6 max-w-[19ch] text-[clamp(2.7rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
              Transforme conversa no WhatsApp em processo de venda — sem copiar
              tudo para outro lugar.
            </h1>
            <p className="mt-7 max-w-xl text-lg leading-8 text-slate-600">
              A CYPRIAN conecta WhatsApp, CRM, IA, pipeline e follow-up para que o
              atendimento continue até a próxima ação e o fechamento.
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row">
              <Link
                href="/contato?interest=demonstracao"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#292a2d] px-6 py-3.5 text-sm font-semibold text-white transition hover:bg-[#ff5c0b]"
              >
                Ver no meu processo <ArrowRight className="h-4 w-4" />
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
              alt="WhatsApp conectado ao CRM da CYPRIAN"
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
        <div className="mx-auto flex max-w-[1180px] flex-wrap gap-3 text-sm text-slate-600">
          {["WhatsApp", "Inbox", "CRM", "Pipeline", "IA", "Follow-up"].map(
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
            O que é CRM para WhatsApp?
          </h2>
          <p className="mt-5 text-lg leading-8 text-slate-600">
            CRM para WhatsApp é um sistema que conecta as conversas do WhatsApp
            à gestão de clientes e oportunidades. Ele mantém histórico,
            responsáveis, etapas, tarefas e próximas ações ligados ao contato
            para que a empresa acompanhe a venda sem depender de mensagens
            soltas ou planilhas paralelas.
          </p>
          <div className="mt-7 grid gap-3 md:grid-cols-2">
            {[
              "Centraliza conversas e histórico do cliente",
              "Organiza oportunidades em pipeline",
              "Define responsável, tarefa e próxima ação",
              "Pode usar IA e automações para qualificar e acompanhar",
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
              Além da caixa de entrada
            </p>
            <h2 className="mt-5 text-[clamp(2.6rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
              O problema não é só responder mensagens. É não perder o que
              acontece depois delas.
            </h2>
            <p className="mt-6 text-lg leading-8 text-slate-600">
              Quando WhatsApp e CRM trabalham separados, histórico, prioridade e
              próxima ação se perdem entre ferramentas. A CYPRIAN mantém a
              conversa dentro do processo comercial.
            </p>
          </div>
          <div className="mt-14 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {benefits.map(([Icon, title, text]) => (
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
              Do WhatsApp ao pipeline
            </p>
            <h2 className="mt-5 text-[clamp(2.7rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em]">
              O atendimento vira dado comercial útil sem criar trabalho
              duplicado.
            </h2>
            <p className="mt-6 max-w-xl text-lg leading-8 text-slate-600">
              Contexto, intenção, responsável e próxima ação podem acompanhar a
              oportunidade. Assim o CRM deixa de ser uma planilha que alguém
              precisa alimentar depois.
            </p>
            <div className="mt-8 flex flex-wrap gap-5 text-sm font-semibold">
              <Link
                href="/pipeline"
                className="inline-flex items-center gap-2 text-[#c84500]"
              >
                Ver pipeline <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/qualificacao-de-leads-com-ia"
                className="inline-flex items-center gap-2 text-[#c84500]"
              >
                Ver qualificação com IA <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
          <div className="overflow-hidden rounded-[1.5rem] border border-slate-200 bg-white p-2.5 shadow-[0_20px_60px_rgba(20,20,20,0.08)]">
            <Image
              src="/images/platform/marketing/platform-crm-pipeline.png"
              alt="Pipeline conectado ao WhatsApp na CYPRIAN"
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
            O que empresas procuram antes de integrar CRM e WhatsApp.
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
            WhatsApp + CRM de verdade
          </p>
          <h2 className="mt-5 max-w-[19ch] text-[clamp(2.6rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
            Veja como a CYPRIAN conecta atendimento e vendas no seu fluxo real.
          </h2>
          <div className="mt-7 flex flex-wrap gap-5 text-sm font-semibold">
            <Link href="/inbox" className="text-[#292a2d]">
              Ver Inbox
            </Link>
            <Link href="/follow-up" className="text-[#292a2d]">
              Ver Follow-up
            </Link>
            <Link href="/ia-para-vendas" className="text-[#292a2d]">
              Ver IA para vendas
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
