import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { services, commercialBase, whatsappLink } from "../../catalogo";

type Props = { params: Promise<{ slug: string }> };
export function generateStaticParams() { return services.map(({slug}) => ({slug})); }
export async function generateMetadata({params}: Props): Promise<Metadata> {
  const {slug} = await params;
  const service = services.find(item => item.slug === slug);
  if (!service) return {title: {absolute: "Serviço não encontrado | Cyprian Company"}};
  const url = "https://cyprian.company" + commercialBase + "/servicos/" + service.slug;
  return {title:{absolute: service.title + " | Cyprian Company"}, description:service.description, alternates:{canonical:url}, openGraph:{title:service.title + " | Cyprian Company",description:service.description,url,siteName:"Cyprian Company"}};
}
export default async function ServicePage({params}: Props) {
  const {slug} = await params;
  const service = services.find(item => item.slug === slug);
  if (!service) notFound();
  const contact = whatsappLink("Olá! Conheci a Cyprian e gostaria de conversar sobre " + service.title.toLowerCase() + ".");
  return (
    <main className="min-h-screen bg-[#0b0b0b] text-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-6 sm:px-10"><Link href={commercialBase} className="text-xl font-extrabold">CYPRIAN<span className="text-[#ff7924]">.</span></Link><Link href={commercialBase + "#servicos"} className="text-sm text-zinc-300">Todos os serviços</Link></header>
      <section className="mx-auto max-w-6xl px-5 py-16 sm:px-10 sm:py-24"><p className="text-xs font-semibold uppercase tracking-widest text-[#ff7924]">{service.category} / {service.title}</p><h1 className="mt-5 max-w-4xl text-4xl font-extrabold leading-tight tracking-tight sm:text-6xl">{service.headline}</h1><p className="mt-6 max-w-2xl text-lg leading-relaxed text-zinc-300">{service.description}</p><p className="mt-6 text-2xl font-bold text-[#ff7924]">{service.price}</p><div className="mt-8 flex flex-wrap gap-3"><a href={contact} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-3 rounded-xl bg-[#ff7924] px-6 py-4 font-bold text-black">Conversar sobre meu projeto <ArrowRight size={18}/></a><Link href={commercialBase + "/diagnostico"} className="rounded-xl border border-zinc-700 px-6 py-4">Fazer diagnóstico</Link></div></section>
      <section className="mx-auto max-w-6xl px-5 pb-16 sm:px-10"><h2 className="text-3xl font-bold">O que podemos entregar</h2><div className="mt-7 grid gap-4 sm:grid-cols-2">{service.deliverables.map(item=><div key={item} className="flex items-start gap-3 rounded-xl border border-zinc-800 bg-[#151515] p-5"><CheckCircle2 size={22} className="shrink-0 text-[#ff7924]"/><span>{item}</span></div>)}</div><p className="mt-6 text-sm leading-relaxed text-zinc-400">{service.note}</p></section>
      <section className="mx-auto max-w-6xl px-5 pb-16 sm:px-10"><h2 className="text-3xl font-bold">Como trabalhamos</h2><ol className="mt-6 grid gap-4 sm:grid-cols-3">{["Entendemos sua necessidade","Definimos escopo e investimento","Executamos com critérios de entrega"].map((item,index)=><li key={item} className="rounded-xl border border-zinc-800 p-6"><span className="text-[#ff7924]">0{index+1}</span><p className="mt-3 font-semibold">{item}</p></li>)}</ol><a href={contact} target="_blank" rel="noopener noreferrer" className="mt-8 inline-flex rounded-xl bg-[#ff7924] px-6 py-4 font-bold text-black">Solicitar avaliação</a></section>
      <footer className="mx-auto flex max-w-6xl flex-wrap gap-6 border-t border-zinc-800 px-5 py-8 text-sm text-zinc-400 sm:px-10"><Link href={commercialBase}>Cyprian Company</Link><Link href="/portfolio">Portfólio</Link><Link href="/politica-de-privacidade">Privacidade</Link></footer>
    </main>
  );
}
