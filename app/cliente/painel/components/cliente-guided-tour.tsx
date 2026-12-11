"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, CheckCircle2, Compass, ExternalLink, X } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CLIENTE_PRIMARY_NAV } from "./cliente-navigation";
import { writeClientPreference } from "@/lib/client-storage";
import { clientReadinessHref, CLIENT_READINESS_PATH } from "@/lib/client-readiness-navigation";
import { getClientRouteAccessRule } from "@/lib/client-route-access";
import { canOpenClientSettings, CLIENT_SETTINGS_INDEX } from "@/lib/client-settings-index";
import { workspaceReturnHref } from "@/lib/client-workspaces";
import { getTenantModuleForClientPath } from "@/lib/tenant-entitlements";

const STORAGE_KEY = "altum_guided_tour_v3";

const STEPS = [
  { title: "Implantação", description: "Abra Minha conta para preparar a empresa, testar os canais e acompanhar a verificação.", route: CLIENT_READINESS_PATH, action: "Abrir Implantação", target: "account-control" },
  { title: "Início", description: "Veja as conversas que precisam de resposta, os retornos de hoje e as pendências da operação.", route: "/cliente/painel", action: "Abrir Início", target: "inicio" },
  { title: "Conversas", description: "Atenda por WhatsApp, Instagram e site. Consulte o histórico e assuma a conversa quando precisar.", route: "/cliente/painel/inbox", action: "Abrir Conversas", target: "conversas" },
  { title: "Clientes e oportunidades", description: "Consulte a ficha de cada cliente e acompanhe a próxima ação no funil.", route: "/cliente/painel/crm", action: "Abrir Clientes", target: "clientes" },
  { title: "Agenda", description: "Veja suas reuniões, acompanhe os retornos e agende novos compromissos.", route: "/cliente/painel/agenda", action: "Abrir Agenda", target: "agenda" },
  { title: "Catálogo", description: "Cadastre os produtos e serviços que a equipe usa em propostas e no atendimento.", route: "/cliente/painel/produtos-servicos", action: "Abrir Catálogo", target: "produtos" },
  { title: "Campanhas", description: "Veja de onde vieram os contatos e quais campanhas geraram oportunidades e vendas.", route: "/cliente/painel/campanhas", action: "Abrir Campanhas", target: "campanhas" },
  { title: "Automação do Instagram", description: "Escolha posts ou reels, revise a mensagem e teste a automação antes de publicar.", route: "/cliente/painel/automacao-instagram", action: "Abrir automação", target: "campanhas" },
  { title: "Relatórios", description: "Acompanhe os resultados de vendas, atendimento e campanhas.", route: "/cliente/painel/metricas", action: "Abrir Relatórios", target: "relatorios" },
  { title: "Assistente Cyprian", description: "Configure o que o Assistente sabe, seus limites e quando deve chamar alguém da equipe.", route: "/cliente/painel/ia", action: "Abrir Assistente", target: "assistente" },
  { title: "Configurações", description: "Encontre os dados da empresa, equipe, canais, integrações e faturamento.", route: CLIENT_SETTINGS_INDEX, action: "Abrir Configurações", target: "configuracoes" },
] as const;

type Rect = { top: number; left: number; width: number; height: number };

export function ClienteGuidedTour({ onClose, onNavigate }: { onClose: () => void; onNavigate: () => void }) {
  const router = useRouter();
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const modal = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const activeSteps = STEPS.filter(({ route, target }) => {
    const nav = CLIENTE_PRIMARY_NAV.find(item => item.tourKey === target);
    const tab = nav?.subTabs?.find(item => item.href === route);
    const moduleId = tab?.module || getTenantModuleForClientPath(route) || nav?.module;
    const capability = getClientRouteAccessRule(route)?.capability || tab?.capability || nav?.capability;
    return (!moduleId || hasModule(moduleId)) && (!capability || hasCapability(capability)) &&
      (!tab?.anyCapability || tab.anyCapability.some(hasCapability)) &&
      (route !== CLIENT_SETTINGS_INDEX || canOpenClientSettings(hasCapability));
  });
  const currentIndex = Math.min(step, activeSteps.length - 1);
  const current = activeSteps[currentIndex];
  const targetHref = current.route === CLIENT_READINESS_PATH && tenant?.tenantId
    ? clientReadinessHref(tenant.tenantId) : workspaceReturnHref(current.route, tenant?.tenantId) || current.route;

  useEffect(() => {
    const dialog = modal.current;
    if (!dialog) return;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  useEffect(() => { router.prefetch(targetHref); }, [router, targetHref]);

  useEffect(() => {
    const element = document.querySelector<HTMLElement>(`[data-tour-key="${current.target}"]`) ||
      document.querySelector<HTMLElement>("[data-tour-key=page-content]");
    if (!element) return;
    element.scrollIntoView({ block: "nearest" });
    let frame = 0;

    const locate = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const box = element.getBoundingClientRect();
        const gap = 7;
        setRect({
          top: Math.max(8, box.top - gap),
          left: Math.max(8, box.left - gap),
          width: Math.min(window.innerWidth - 16, box.width + gap * 2),
          height: Math.min(window.innerHeight - 16, box.height + gap * 2),
        });
      });
    };

    locate();
    window.addEventListener("resize", locate);
    window.addEventListener("scroll", locate, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", locate);
      window.removeEventListener("scroll", locate, true);
    };
  }, [current.target]);

  function finish(value: "completed" | "dismissed") {
    writeClientPreference(STORAGE_KEY, value);
    modal.current?.close();
    onClose();
  }

  function openArea() {
    writeClientPreference(STORAGE_KEY, "explored");
    modal.current?.close();
    onNavigate();
    router.push(targetHref, { scroll: false });
  }

  const last = currentIndex === activeSteps.length - 1;
  const position = currentIndex + 1;
  const tooltipTop = rect ? Math.max(16, Math.min(window.innerHeight - 310, rect.top)) : 90;
  const placeRight = rect ? rect.left + rect.width + 390 < window.innerWidth : false;
  const tooltipPosition = rect && window.innerWidth >= 640 ? {
    top: tooltipTop, bottom: "auto",
    ...(placeRight ? { left: rect.left + rect.width + 14, right: "auto" } : { right: 24 }),
  } : rect && rect.top > window.innerHeight / 2 ? { top: 16, bottom: "auto" } : undefined;

  return (
    <dialog ref={modal} aria-labelledby="cliente-tour-heading" onCancel={event => { event.preventDefault(); finish("dismissed"); }}
      className="fixed inset-0 m-0 h-[100dvh] w-full max-h-none max-w-none overflow-hidden bg-transparent p-0 text-[var(--cliente-text)] backdrop:bg-transparent">
      {rect ? <div className="pointer-events-none fixed rounded-xl border-2 border-[var(--cliente-selection)] shadow-[0_0_0_9999px_rgba(0,0,0,0.66)] transition-[left,top,width,height] duration-300 ease-out motion-reduce:transition-none" style={rect} /> : <div className="fixed inset-0 bg-black/65" />}
      <section className="fixed bottom-4 left-4 right-4 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5 shadow-2xl sm:left-auto sm:right-6 sm:w-[370px]" style={tooltipPosition}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--cliente-selection-soft)]"><Compass size={18} aria-hidden="true" /></span>
            <div>
              <p className="text-xs text-[var(--cliente-text-muted)]" aria-live="polite">Conheça a Cyprian · {position}/{activeSteps.length}</p>
              <h2 id="cliente-tour-heading" className="mt-0.5 text-base font-semibold">{current.title}</h2>
            </div>
          </div>
          <button type="button" autoFocus onClick={() => finish("dismissed")} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)]" aria-label="Fechar tour"><X size={18} aria-hidden="true" /></button>
        </div>
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-[var(--cliente-surface-muted)]" aria-hidden="true"><div className="h-full rounded-full bg-[var(--cliente-selection)]" style={{ width: `${(position / activeSteps.length) * 100}%` }} /></div>
        <p className="mt-3 text-sm leading-6 text-[var(--cliente-text-muted)]">{current.description}</p>
        <button type="button" onClick={openArea} className="mt-1 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-[var(--cliente-primary)] hover:underline">{current.action} <ExternalLink size={14} aria-hidden="true" /></button>
        <div className="mt-2 flex items-center justify-between gap-2">
          <button type="button" onClick={() => setStep(currentIndex - 1)} disabled={currentIndex === 0} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-3 text-sm font-medium disabled:opacity-40"><ArrowLeft size={16} aria-hidden="true" /> Voltar</button>
          <button type="button" onClick={last ? () => finish("completed") : () => setStep((value) => value + 1)}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--cliente-primary)] px-4 text-sm font-semibold text-[var(--cliente-on-primary)] hover:bg-[var(--cliente-primary-hover)]">
            {last ? <>Concluir <CheckCircle2 size={16} aria-hidden="true" /></> : <>Próximo <ArrowRight size={16} aria-hidden="true" /></>}
          </button>
        </div>
      </section>
    </dialog>
  );
}
