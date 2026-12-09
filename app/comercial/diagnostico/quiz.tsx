"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CheckCircle2 } from "lucide-react";
import { commercialBase, services, whatsappLink } from "../catalogo";

const questions = [
  { label:"Qual é o seu principal objetivo?", options:["Conquistar mais clientes","Automatizar processos","Desenvolver um aplicativo ou sistema","Melhorar meu atendimento","Fortalecer minha presença digital"] },
  { label:"Qual é o segmento da sua empresa?", options:["Comércio e varejo","Prestação de serviços","Indústria","E-commerce","Tecnologia","Outro segmento"] },
  { label:"Qual é o tamanho da sua equipe?", options:["Trabalho sozinho","2 a 5 pessoas","6 a 20 pessoas","21 a 50 pessoas","Mais de 50 pessoas"] },
  { label:"Qual é o faturamento mensal aproximado?", options:["Até R$ 10 mil","R$ 10 mil a R$ 50 mil","R$ 50 mil a R$ 100 mil","R$ 100 mil a R$ 500 mil","Acima de R$ 500 mil","Prefiro não informar"] },
  { label:"Qual estrutura você utiliza atualmente?", options:["Principalmente WhatsApp","CRM e sistemas de gestão","Site ou loja virtual","Automações e inteligência artificial","Nenhuma estrutura organizada"] },
  { label:"Quanto pretende investir na solução?", options:["Até R$ 1.000","R$ 1.000 a R$ 3.000","R$ 3.000 a R$ 10.000","Acima de R$ 10.000","Preciso entender as possibilidades"] },
  { label:"Quando pretende implementar?", options:["Imediatamente","Nos próximos 30 dias","Nos próximos 90 dias","Estou pesquisando"] },
] as const;

const suggestions = [["trafego-pago","sites","seo"],["inteligencia-artificial","sistemas-personalizados"],["aplicativos","sistemas-personalizados"],["inteligencia-artificial","sistemas-personalizados"],["sites","seo","ecommerce"]];

export default function Diagnostic() {
  const [step,setStep] = useState(0);
  const [answers,setAnswers] = useState<number[]>([]);
  const [company,setCompany] = useState("");
  const [name,setName] = useState("");
  const total = questions.length;
  const complete = step === total;
  const recommendations = services.filter(s => suggestions[answers[0] ?? 0].includes(s.slug));
  const message = ["Olá! Fiz o diagnóstico empresarial da Cyprian e gostaria de conversar.",name.trim() ? "Nome: " + name.trim() : "",company.trim() ? "Empresa: " + company.trim() : "",...questions.map((q,i)=>q.label + " " + (q.options[answers[i]] ?? "Não informado")), "Soluções de interesse: " + recommendations.map(s=>s.title).join(", ")].filter(Boolean).join("\n");
  return (
    <main className="min-h-screen bg-[#0b0b0b] px-5 py-8 text-white">
      <header className="mx-auto flex max-w-2xl items-center justify-between gap-4"><Link href={commercialBase} className="text-xl font-extrabold">CYPRIAN<span className="text-[#ff7924]">.</span></Link><span className="text-xs text-zinc-400">Diagnóstico gratuito</span></header>
      <section className="mx-auto mt-14 max-w-2xl rounded-2xl border border-zinc-800 bg-[#151515] p-6 sm:p-10">
        <div role="progressbar" aria-label="Progresso do diagnóstico" aria-valuemin={0} aria-valuemax={total} aria-valuenow={step} className="h-1.5 overflow-hidden rounded-full bg-zinc-800"><div className="h-full bg-[#ff7924] transition-all" style={{width: (step / total * 100) + "%"}}/></div>
        {!complete ? <>
          <p className="mt-7 text-xs uppercase tracking-widest text-[#ff7924]">Etapa {step+1} de {total}</p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight">{questions[step].label}</h1>
          <div className="mt-7 grid gap-3">{questions[step].options.map((option,i)=><button key={option} type="button" onClick={()=>{setAnswers(old=>[...old.slice(0,step),i]);setStep(step+1);}} className={"flex w-full items-center justify-between gap-4 rounded-xl border p-4 text-left font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#ff7924] " + (answers[step]===i?"border-[#ff7924]":"border-zinc-700 hover:border-[#ff7924]")}><span>{option}</span><ArrowRight size={16} className="shrink-0 text-[#ff7924]"/></button>)}</div>
          <button type="button" disabled={step===0} onClick={()=>setStep(step-1)} className="mt-6 inline-flex items-center gap-2 text-sm text-zinc-300 disabled:opacity-30"><ArrowLeft size={16}/> Voltar</button>
        </> : <>
          <CheckCircle2 className="mt-8 text-[#ff7924]" size={36}/><h1 className="mt-4 text-3xl font-bold">Suas oportunidades de crescimento</h1><p className="mt-3 text-zinc-400">Com base no seu objetivo, estas são soluções iniciais para avaliar com nossa equipe. Não se trata de uma auditoria técnica.</p>
          <div className="mt-6 grid gap-3">{recommendations.map(s=><Link href={commercialBase+"/servicos/"+s.slug} key={s.slug} className="rounded-xl border border-zinc-700 p-4 hover:border-[#ff7924]"><span className="font-semibold">{s.title}</span><span className="mt-1 block text-sm text-zinc-400">{s.price}</span></Link>)}</div>
          <div className="mt-7 grid gap-4"><label className="grid gap-2 text-sm">Seu nome (opcional)<input value={name} onChange={e=>setName(e.target.value)} maxLength={100} autoComplete="name" className="rounded-lg border border-zinc-700 bg-[#0b0b0b] p-3 text-white"/></label><label className="grid gap-2 text-sm">Empresa (opcional)<input value={company} onChange={e=>setCompany(e.target.value)} maxLength={120} autoComplete="organization" className="rounded-lg border border-zinc-700 bg-[#0b0b0b] p-3 text-white"/></label></div>
          <p className="mt-5 text-xs leading-relaxed text-zinc-400">As respostas ficam nesta página até você sair ou reiniciar. Ao abrir o WhatsApp, o texto será preenchido para você conferir e decidir se deseja enviá-lo. <Link className="underline" href="/politica-de-privacidade">Política de privacidade</Link>.</p>
          <a href={whatsappLink(message)} target="_blank" rel="noopener noreferrer" className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[#ff7924] p-4 font-bold text-black">Conversar com a Cyprian <ArrowRight size={18}/></a>
          <button type="button" onClick={()=>{setStep(0);setAnswers([]);setName("");setCompany("");}} className="mt-5 text-sm text-zinc-300 underline">Refazer diagnóstico</button>
        </>}
      </section>
    </main>
  );
}
