import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, ArrowRight, Code2, TrendingUp, Workflow } from "lucide-react";
import { services, commercialBase } from "./catalogo";

export const metadata: Metadata = {
  title: { absolute: "Cyprian Company | Tecnologia, inteligência e crescimento" },
  description: "Desenvolvimento de software, estratégias digitais e automações para empresas. Conheça nossos serviços e solicite um diagnóstico.",
  alternates: { canonical: "https://cyprian.company/comercial" },
  openGraph: { title: "Cyprian Company | Soluções para empresas", description: "Software, crescimento digital e inteligência artificial.", url: "https://cyprian.company/comercial", siteName: "Cyprian Company" },
};

const pillars = [
  { title: "Software", detail: "Aplicativos, sistemas, sites e comércio digital.", icon: Code2 },
  { title: "Crescimento", detail: "Aquisição de clientes, tráfego e presença orgânica.", icon: TrendingUp },
  { title: "Inteligência", detail: "Automação e soluções integradas à sua operação.", icon: Workflow },
];

export default function CommercialPage() {
  return (
    <main className="min-h-screen bg-[#0b0b0b] text-white">
      <header className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-6 sm:px-10">
        <Link href={commercialBase} className="text-xl font-extrabold tracking-tight">CYPRIAN<span className="text-[#ff7924]">.</span></Link>
        <nav aria-label="Navegação comercial" className="flex flex-wrap items-center gap-4 text-sm text-zinc-300"><a href="#servicos">Serviços</a><Link href="/portfolio">Portfólio</Link><Link href="/login">Acessar plataforma</Link></nav>
      </header>
      <section className="relative mx-auto max-w-7xl overflow-hidden px-5 py-20 sm:px-10 sm:py-28">
        <div aria-hidden="true" className="pointer-events-none absolute right-0 top-0 h-80 w-80 rounded-full bg-[#ff7924]/15 blur-[120px]" />
        <p className="mb-6 text-xs font-semibold uppercase tracking-[0.22em] text-[#ff7924]">Tecnologia · Inteligência · Crescimento</p>
        <h1 className="max-w-4xl text-4xl font-extrabold leading-tight tracking-tight sm:text-7xl">Transformamos desafios empresariais em <span className="text-[#ff7924]">soluções digitais.</span></h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-zinc-300">Da aquisição de clientes ao desenvolvimento de software, construímos soluções que conectam tecnologia aos objetivos reais da sua empresa.</p>
        <div className="mt-9 flex flex-wrap gap-4"><Link href={commercialBase + "/diagnostico"} className="inline-flex items-center gap-3 rounded-xl bg-[#ff7924] px-6 py-4 font-bold text-black">Fazer diagnóstico gratuito <ArrowRight size={18}/></Link><a href="#servicos" className="rounded-xl border border-zinc-700 px-6 py-4 font-semibold">Explorar serviços</a></div>
      </section>
      <section className="mx-auto grid max-w-7xl gap-4 px-5 sm:grid-cols-3 sm:px-10">
        {pillars.map(({title, detail, icon: Icon}) => <article key={title} className="rounded-2xl border border-zinc-800 bg-[#151515] p-7"><Icon className="mb-6 text-[#ff7924]" size={28}/><h2 className="text-xl font-bold">{title}</h2><p className="mt-2 text-zinc-400">{detail}</p></article>)}
      </section>
      <section id="servicos" className="mx-auto max-w-7xl scroll-mt-6 px-5 py-20 sm:px-10">
        <p className="text-xs uppercase tracking-widest text-[#ff7924]">O que fazemos</p><h2 className="mt-3 text-3xl font-bold sm:text-5xl">Encontre a solução certa.</h2>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{services.map(service => <Link key={service.slug} href={commercialBase + "/servicos/" + service.slug} className="group flex flex-col rounded-2xl border border-zinc-800 bg-[#131313] p-6 transition hover:border-[#ff7924]"><span className="text-xs uppercase tracking-widest text-[#ff7924]">{service.category}</span><h3 className="mt-4 text-xl font-bold">{service.title}</h3><p className="mt-3 flex-1 leading-relaxed text-zinc-400">{service.description}</p><div className="mt-6 flex items-center justify-between gap-3 text-sm font-semibold"><span>{service.price}</span><ArrowUpRight className="text-[#ff7924]" size={19}/></div></Link>)}</div>
      </section>
      <section className="mx-auto max-w-7xl px-5 pb-16 sm:px-10"><div className="rounded-2xl border border-zinc-800 p-8 sm:p-12"><h2 className="text-3xl font-bold">Não sabe por onde começar?</h2><p className="mt-3 max-w-xl text-zinc-400">Responda algumas perguntas e descubra quais serviços fazem sentido para o momento da sua empresa.</p><Link href={commercialBase + "/diagnostico"} className="mt-6 inline-flex rounded-xl bg-[#ff7924] px-6 py-4 font-bold text-black">Começar diagnóstico</Link></div></section>
      <footer className="mx-auto flex max-w-7xl flex-wrap justify-between gap-4 border-t border-zinc-800 px-5 py-8 text-sm text-zinc-400 sm:px-10"><span>Cyprian Company</span><Link href="/politica-de-privacidade">Privacidade</Link><Link href="/contato">Contato</Link></footer>
    </main>
  );
}
