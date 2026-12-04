import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  Bot,
  BrainCircuit,
  Check,
  ListChecks,
  ShieldCheck,
  UserRound,
  Waypoints,
} from "lucide-react";
import { SiteShell } from "@/components/public/site-shell";
import { buildMarketingMetadata } from "@/lib/public-site";

export const metadata: Metadata = buildMarketingMetadata({
  title: "IA para Vendas, Qualificação e Atendimento Comercial",
  description:
    "IA para vendas da CYPRIAN: responda, qualifique leads, extraia contexto, atualize o CRM, sugira próximas ações e faça handoff para a equipe.",
  path: "/ia-para-vendas",
});

const actions = [
  [
    BrainCircuit,
    "Entende intenção e contexto",
    "A IA usa o histórico da conversa e informações do negócio para decidir como avançar.",
  ],
  [
    ListChecks,
    "Extrai informações úteis",
    "Objetivo, urgência, orçamento e outros campos podem virar dados estruturados do lead.",
  ],
  [
    Waypoints,
    "Orienta a próxima ação",
    "A resposta pode resultar em qualificação, tarefa, atualização do CRM ou encaminhamento.",
  ],
  [
    BookOpen,
    "Responde com conhecimento do negócio",
    "FAQs, catálogo e políticas formam uma base de conhecimento ligada ao agente.",
  ],
  [
    ShieldCheck,
    "Opera com regras e guardrails",
    "Perguntas obrigatórias, temas de escalação e limites de autonomia ajudam a manter controle.",
  ],
  [
    UserRound,
    "Transfere com contexto",
    "Quando uma pessoa assume, recebe histórico e informações já organizadas para continuar a conversa.",
  ],
] as const;

const steps = [
  "Mensagem recebida",
  "Intenção identificada",
  "Campos extraídos",
  "Lead qualificado",
  "CRM atualizado",
  "Próxima ação ou handoff",
];

export default function IaParaVendasPage() {
  return (
    <SiteShell>
      <section className="px-5 pb-20 pt-24 lg:px-8 lg:pb-28 lg:pt-32">
        <div className="mx-auto grid max-w-[1280px] gap-12 xl:grid-cols-[0.82fr_1.18fr] xl:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
              IA para vendas
            </p>
            <h1 className="mt-6 max-w-[19ch] text-[clamp(2.7rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
              IA que participa da operação comercial — não apenas responde
              mensagens.
            </h1>
            <p className="mt-7 max-w-xl text-lg leading-8 text-slate-600">
              A CYPRIAN usa contexto, regras e sinais do CRM para responder,
              qualificar, estruturar informações, sugerir próximas ações e
              transferir a conversa quando uma pessoa precisa entrar.
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row">
              <Link
                href="/contato?interest=demonstracao"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#292a2d] px-6 py-3.5 text-sm font-semibold text-white transition hover:bg-[#ff5c0b]"
              >
                Ver a IA em ação <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/ia-no-whatsapp"
                className="inline-flex items-center justify-center rounded-lg border border-slate-200 px-6 py-3.5 text-sm font-semibold text-slate-600 transition hover:bg-white"
              >
                IA no WhatsApp
              </Link>
            </div>
          </div>
          <div className="overflow-hidden rounded-[1.6rem] border border-slate-200 bg-[#f4f8fc] p-2.5 shadow-[0_30px_90px_rgba(0,0,0,0.5)]">
            <Image
              src="/images/platform/marketing/platform-ai-assistant.png"
              alt="Assistente de inteligência artificial da CYPRIAN atuando na operação comercial"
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
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-center gap-x-5 gap-y-3">
          {steps.map((item, index) => (
            <div
              key={item}
              className="flex items-center gap-3 text-sm text-slate-600"
            >
              <span className="rounded-md border border-slate-200 bg-white px-3 py-2">
                {item}
              </span>
              {index < steps.length - 1 ? (
                <ArrowRight className="h-3.5 w-3.5 text-[#292a2d]" />
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <section className="px-5 py-24 lg:px-8 lg:py-32">
        <div className="mx-auto max-w-[1180px]">
          <div className="max-w-3xl">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#292a2d]">
              Uma camada operacional
            </p>
            <h2 className="mt-5 text-[clamp(2.6rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
              A resposta é só uma parte do trabalho.
            </h2>
            <p className="mt-6 text-lg leading-8 text-slate-600">
              Uma operação comercial precisa entender o lead, guardar
              informação, priorizar, executar rotinas e saber quando um humano
              deve assumir. É nesse ciclo que a IA da CYPRIAN participa.
            </p>
          </div>
          <div className="mt-14 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {actions.map(([Icon, title, text]) => (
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
              Controle e observabilidade
            </p>
            <h2 className="mt-5 text-[clamp(2.7rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em]">
              Autonomia não precisa significar caixa-preta.
            </h2>
            <p className="mt-6 max-w-xl text-lg leading-8 text-slate-600">
              A plataforma mantém regras, níveis de autonomia, base de
              conhecimento, logs de decisão e sinais de confiança para que a
              equipe consiga acompanhar o comportamento da IA.
            </p>
            <div className="mt-8 flex flex-wrap gap-2">
              {[
                "Copilot",
                "Híbrido",
                "Autônomo",
                "Guardrails",
                "Base de conhecimento",
                "Logs",
              ].map((item) => (
                <span
                  key={item}
                  className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600"
                >
                  <Check className="h-3.5 w-3.5 text-[#292a2d]" />
                  {item}
                </span>
              ))}
            </div>
          </div>
          <div className="overflow-hidden rounded-[1.5rem] border border-slate-200 bg-white p-2.5 shadow-[0_20px_60px_rgba(20,20,20,0.08)]">
            <Image
              src="/images/platform/marketing/platform-crm-pipeline.png"
              alt="CRM e pipeline recebendo contexto da IA da CYPRIAN"
              width={1586}
              height={992}
              sizes="(min-width:1024px) 55vw, 96vw"
              className="h-auto w-full rounded-[1rem]"
            />
          </div>
        </div>
      </section>

      <section className="px-5 py-24 lg:px-8">
        <div className="mx-auto max-w-[980px] rounded-[1.7rem] border border-slate-200 bg-[#f4f8fc] p-8 md:p-12">
          <Bot className="h-6 w-6 text-[#292a2d]" />
          <h2 className="mt-6 max-w-[19ch] text-[clamp(2.6rem,4.6vw,4rem)] font-semibold leading-[1.12] tracking-[-0.04em] text-[#292a2d]">
            Veja a IA trabalhando com o CRM, o Inbox e o pipeline.
          </h2>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-600">
            A melhor forma de entender a CYPRIAN é acompanhar uma conversa
            entrando, sendo estruturada e avançando pela operação comercial.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/crm"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-5 py-3 text-sm font-semibold text-[#292a2d]"
            >
              Conhecer o CRM <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/contato?interest=demonstracao"
              className="inline-flex items-center gap-2 rounded-lg bg-[#292a2d] px-5 py-3 text-sm font-semibold text-white"
            >
              Agendar demonstração <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>
    </SiteShell>
  );
}
