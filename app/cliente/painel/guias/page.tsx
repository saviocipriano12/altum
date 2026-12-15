"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Search } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { availableClientGuides, clientGuideHref } from "@/lib/client-guides";
import { canManageClientBilling } from "@/lib/tenant-billing-access";
import { workspaceReturnHref } from "@/lib/client-workspaces";
import styles from "./guides.module.css";

export default function ClientGuidesPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const search = useSearchParams();
  const catalogId = useId();
  const [query, setQuery] = useState("");
  const [browse, setBrowse] = useState(() => !search.get("guia"));
  const title = useRef<HTMLHeadingElement>(null);
  const selectionPending = useRef(false);
  const requested = search.get("guia");
  useEffect(() => {
    if (!selectionPending.current) return;
    selectionPending.current = false;
    title.current?.focus({ preventScroll: window.matchMedia("(min-width: 900px)").matches });
  }, [requested]);
  if (!tenant) return null;
  const guides = availableClientGuides({ hasCapability, hasModule, billing: canManageClientBilling(tenant.tenantRole) });
  const selected = requested ? guides.find(guide => guide.id === requested) : guides[0];
  const normalized = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const term = normalized(query.trim());
  const filtered = guides.filter(guide => normalized([guide.title, guide.description, guide.group, ...guide.steps].join(" ")).includes(term));
  const groups = [...new Set(filtered.map(guide => guide.group))];
  const destination = selected && workspaceReturnHref(selected.path, tenant.tenantId);
  return <div className={styles.page}>
    <header className={styles.heading}><h1>Guias de uso</h1><p>Encontre o passo a passo da área que você precisa usar.</p></header>
    <div className={styles.layout}>
      <aside className={styles.index}>
        <button type="button" className={styles.browse} aria-expanded={browse} aria-controls={catalogId} onClick={() => setBrowse(value => !value)}>{browse ? "Ocultar lista de guias" : "Escolher outro guia"}</button>
        <div id={catalogId} className={styles.catalog} data-open={browse}>
          <label className={styles.search}><Search size={17} aria-hidden="true" /><span className="sr-only">Buscar guia</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} maxLength={100} placeholder="Buscar guia" /></label>
          {!filtered.length ? <p role="status" className={styles.empty}>Nenhum guia encontrado. Tente outra palavra.</p> : null}
          <nav aria-label="Guias por área">{groups.map(group => <section key={group}><h2>{group}</h2>
            {filtered.filter(guide => guide.group === group).map(guide => <Link key={guide.id} href={clientGuideHref(tenant.tenantId, guide.id)} scroll={false}
              aria-current={selected?.id === guide.id ? "page" : undefined} onNavigate={() => {
                setBrowse(false);
                if (requested === guide.id) title.current?.focus();
                else selectionPending.current = true;
              }}>{guide.title}</Link>)}
          </section>)}</nav>
        </div>
      </aside>
      {selected ? <article className={styles.guide} aria-labelledby="client-guide-title">
        <h2 ref={title} tabIndex={-1} id="client-guide-title">{selected.title}</h2><p className={styles.description}>{selected.description}</p>
        <section><h3>Antes de começar</h3><p>{selected.before}</p></section>
        <section><h3>Passo a passo</h3><ol>{selected.steps.map(step => <li key={step}>{step}</li>)}</ol></section>
        <section><h3>O que conferir ao terminar</h3><p>{selected.result}</p></section>
        {destination && <Link href={destination} className={styles.action}>Abrir esta área <ArrowRight size={17} aria-hidden="true" /></Link>}
      </article> : <p role="status" className={styles.guide}>Este guia não está disponível para seu acesso. Escolha uma área na lista.</p>}
    </div>
  </div>;
}
