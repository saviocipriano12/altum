"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Loader2 } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { authedFetch } from "@/app/lib/authed-fetch";
import type { BusinessBlueprint } from "@/lib/business-blueprint";
import {
  onboardingRecoveryKey, onboardingRecoveryStatus, readOnboardingRecovery, writeOnboardingRecovery, type OnboardingRecovery,
} from "@/lib/client-onboarding-recovery";
import type { ProductOnboardingState } from "@/lib/product-onboarding-state";
import {
  availableSetupChannels, ChannelTasks, CompanyFields, ImportTasks, OfferFields, SalesFields, salesMotions, setupChannelUrl, type SetupConnections,
} from "./onboarding-fields";
import styles from "./onboarding.module.css";

type AppliedPlan = {
  pipelineApplied: boolean; pipelinePreserved?: boolean;
  automationsCreated: number; automationsUpdated: number; knowledgeDocsCreated: number;
};

type Snapshot = SetupConnections & {
  state: ProductOnboardingState;
  status: string;
  revision: string | null;
  hasPendingDraft?: boolean;
  blueprint?: { draft?: BusinessBlueprint; draftRevision?: string | null; appliedRevision?: string; appliedResult?: AppliedPlan };
};

type ApiPayload = {
  product?: Snapshot; code?: string; error?: string;
  blueprint?: BusinessBlueprint; draftRevision?: string | null; applied?: AppliedPlan;
  interpreted?: Partial<Pick<ProductOnboardingState, "company" | "offer" | "sales">> & { missingInformation?: string[] };
  warning?: string;
};

type Review = { blueprint: BusinessBlueprint; revision: string };
type Operation = "save" | "leave" | "interpret" | "preview" | "apply" | "check" | "checkSave";
type SaveIntent = OnboardingRecovery & { attemptedStep: number; destination?: string };

const steps = [
  { id: 1, title: "Sua empresa", description: "Use o nome que a equipe conhece e informe seu segmento." },
  { id: 2, title: "O que você vende", description: "A oferta principal ajuda a organizar o atendimento e o funil." },
  { id: 3, title: "Canais de atendimento", description: "Conecte um canal agora ou retome essa configuração mais tarde." },
  { id: 4, title: "Como a venda acontece", description: "Escolha o caminho mais comum para fechar uma venda." },
  { id: 5, title: "Trazer seus dados", description: "Você pode importar sua base agora ou começar com a estrutura inicial." },
  { id: 6, title: "Revisar e aplicar", description: "Confira suas respostas e veja o plano antes de aplicar." },
] as const;

function savedReview(snapshot: Snapshot): Review | null {
  if (snapshot.blueprint?.draft && snapshot.blueprint.draftRevision) {
    return { blueprint: snapshot.blueprint.draft, revision: snapshot.blueprint.draftRevision };
  }
  return null;
}

function missingAnswers(state: ProductOnboardingState, step: number) {
  if ((step === 1 || step === 6) && (!state.company.name.trim() || !state.company.segment.trim())) {
    return { step: 1, message: "Preencha o nome e o segmento da empresa." };
  }
  if ((step === 2 || step === 6) && !state.offer.summary.trim()) {
    return { step: 2, message: "Informe o que sua empresa vende." };
  }
  return null;
}

function scopedHref(path: string, tenantId: string, returnToSetup = false) {
  const url = new URL(path, "https://cyprian.invalid");
  url.searchParams.set("tenantId", tenantId);
  if (returnToSetup) url.searchParams.set("from", "onboarding");
  return url.pathname + url.search + url.hash;
}

export default function ClienteOnboardingPage() {
  const { tenant, hasCapability } = useClienteTenant();
  return <OnboardingContent key={JSON.stringify([tenant?.tenantId, tenant?.userId, hasCapability("manage_settings")])} />;
}

function OnboardingContent() {
  const { tenant, hasCapability } = useClienteTenant();
  const tenantId = tenant?.tenantId || "";
  const canManage = hasCapability("manage_settings");
  const canConnect = hasCapability("manage_channels");
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [state, setState] = useState<ProductOnboardingState | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [confirmPending, setConfirmPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saveIntent, setSaveIntent] = useState<SaveIntent | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const checkSaveButton = useRef<HTMLButtonElement>(null);
  const stepsMenu = useRef<HTMLDetailsElement>(null);
  const busy = useRef(false);
  const active = useRef(false);
  const skipRecovery = useRef(false);
  const recoveryKey = onboardingRecoveryKey(tenantId, tenant?.userId);
  const root = `/api/tenant/${encodeURIComponent(tenantId)}/onboarding`;
  const home = scopedHref("/cliente/painel", tenantId);
  const isReady = snapshot?.status === "ready" && !snapshot.hasPendingDraft && !dirty;
  const currentStep = state?.currentStep || 1;

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (!saveIntent || operation || accessDenied) return;
    const button = checkSaveButton.current;
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "center" });
  }, [accessDenied, operation, saveIntent]);

  useEffect(() => {
    if (!tenantId || !canManage) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    void authedFetch(`${root}?view=setup`, { cache: "no-store", signal }).then(async response => {
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setAccessDenied(true);
        return;
      }
      const payload = await response.json() as ApiPayload;
      if (controller.signal.aborted) return;
      if (!response.ok || !payload.product) throw new Error();
      const latest = payload.product;
      const recovery = recoveryKey && !skipRecovery.current ? readOnboardingRecovery(recoveryKey) : null;
      skipRecovery.current = false;
      const restored = recovery ? onboardingRecoveryStatus(recovery, latest) : null;
      setSnapshot(latest);
      if (recovery && restored !== "saved") {
        setState(recovery.state);
        setReview(null);
        setDirty(true);
        setConflict(restored === "conflict");
        if (restored === "conflict") setError("O rascunho salvo mudou. Suas respostas desta aba continuam abertas para consulta.");
        else setNotice("Recuperamos as respostas desta aba. Salve para continuar.");
      } else {
        setState({ ...latest.state, currentStep: latest.status === "ready" && !latest.hasPendingDraft ? 6 : latest.state.currentStep });
        setReview(savedReview(latest));
        setDirty(false);
        setConflict(false);
        if (recovery) setNotice("Seu rascunho já estava salvo.");
      }
      setLoadError(false);
      setAccessDenied(false);
    }).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [canManage, recoveryKey, reload, root, tenantId]);

  useEffect(() => {
    if (!snapshot || !state || !canManage || accessDenied) return;
    if (conflict) return;
    const recovery = saveIntent ? { state: saveIntent.state, baseRevision: saveIntent.baseRevision, attemptedStep: saveIntent.attemptedStep }
      : dirty ? { state, baseRevision: snapshot.revision, attemptedStep: null } : null;
    const retained = recoveryKey && writeOnboardingRecovery(recoveryKey, recovery);
    if (!recovery || retained) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [accessDenied, canManage, conflict, dirty, recoveryKey, saveIntent, snapshot, state]);

  function focusStep() {
    requestAnimationFrame(() => heading.current?.focus());
  }

  function jump(step: number) {
    setState(previous => previous ? { ...previous, currentStep: step } : previous);
    if (stepsMenu.current) stepsMenu.current.open = false;
    focusStep();
  }

  function update(change: (previous: ProductOnboardingState) => ProductOnboardingState) {
    setState(previous => previous ? change(previous) : previous);
    setDirty(true);
    setReview(null);
    setNotice("");
  }

  async function post(path: string, body: object, timeout = 25_000) {
    const response = await authedFetch(path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
    if (response.status === 401 || response.status === 403) setAccessDenied(true);
    return { response, payload: await response.json() as ApiPayload };
  }

  function begin(action: Operation) {
    if (busy.current) return false;
    busy.current = true;
    setOperation(action);
    setError("");
    setNotice("");
    return true;
  }

  function finish() {
    busy.current = false;
    setOperation(null);
  }

  function savedDraft(latest: Snapshot, intent: SaveIntent) {
    if (!active.current) return;
    setSaveIntent(null);
    setState(latest.state);
    setSnapshot(latest);
    setReview(savedReview(latest));
    setDirty(false);
    if (intent.destination) router.push(intent.destination);
    else {
      setNotice("Rascunho salvo.");
      focusStep();
    }
  }

  function settleSave(product: Snapshot, intent: SaveIntent) {
    if (!active.current) return;
    const result = onboardingRecoveryStatus(intent, product);
    if (result === "saved") {
      savedDraft(product, intent);
      return;
    }
    setSaveIntent(null);
    if (result === "conflict") {
      setConflict(true);
      setError("O rascunho salvo mudou. Suas respostas desta aba continuam abertas para consulta.");
    } else {
      setError("A última consulta ainda não confirmou o salvamento. Suas respostas continuam aqui. Tente salvar novamente.");
    }
  }

  async function verifySave(intent: SaveIntent) {
    if (!active.current) return;
    try {
      const response = await authedFetch(`${root}?view=setup`, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
      if (!active.current) return;
      if (response.status === 401 || response.status === 403) {
        setAccessDenied(true);
        return;
      }
      const { product } = await response.json() as ApiPayload;
      if (!response.ok || !product) throw new Error();
      settleSave(product, intent);
    } catch {
      setError("A confirmação do salvamento não chegou. Confira o rascunho salvo antes de continuar.");
    }
  }

  async function checkSavedDraft() {
    if (!saveIntent || !begin("checkSave")) return;
    try { await verifySave(saveIntent); } finally { finish(); }
  }

  async function save(step: number, destination?: string) {
    if (!snapshot || !state || !canManage || conflict || confirmPending || saveIntent) return;
    const missing = destination ? null : missingAnswers(state, currentStep);
    if (missing) { setError(missing.message); return; }
    if (!begin(destination ? "leave" : "save")) return;
    const intent = { state, baseRevision: snapshot.revision, attemptedStep: step, destination };
    setSaveIntent(intent);
    try {
      const { response, payload } = await post(root, {
        action: "save_draft", data: state, currentStep: step, expectedRevision: snapshot.revision,
      });
      if (response.ok && payload.product) settleSave(payload.product, intent);
      else if (response.status >= 500 || response.ok) await verifySave(intent);
      else {
        if (payload.code === "draft_changed") setConflict(true);
        setSaveIntent(null);
        setError(payload.error || "Não foi possível salvar o rascunho.");
      }
    } catch {
      await verifySave(intent);
    } finally {
      finish();
    }
  }

  function reloadSavedDraft() {
    setError("");
    setNotice("");
    setLoadError(false);
    setAccessDenied(false);
    setSnapshot(null);
    setState(null);
    setReview(null);
    setSaveIntent(null);
    setReload(value => value + 1);
  }

  function discardLocalAnswers() {
    skipRecovery.current = true;
    if (recoveryKey) writeOnboardingRecovery(recoveryKey, null);
    reloadSavedDraft();
  }

  async function interpret() {
    if (!state || conflict || confirmPending || !begin("interpret")) return;
    const brief = state.sales.operationNarrative.trim();
    try {
      const { response, payload } = await post(`${root}/blueprint`, { action: "interpret", brief, current: state }, 60_000);
      const suggested = payload.interpreted;
      if (!response.ok || !suggested) {
        setError(payload.error || "Não foi possível sugerir respostas agora. Você pode preencher os campos.");
        return;
      }
      update(current => ({ ...current, company: { ...current.company, ...suggested.company },
        offer: { ...current.offer, ...suggested.offer }, sales: { ...current.sales, ...suggested.sales, operationNarrative: brief } }));
      setNotice(payload.warning || "Confira as sugestões nos campos antes de continuar.");
    } catch {
      setError("Não foi possível sugerir respostas agora. Você pode preencher os campos.");
    } finally {
      finish();
    }
  }

  function conclude(latest: Snapshot) {
    setSnapshot(latest);
    setState({ ...latest.state, currentStep: 6 });
    setDirty(false);
    setReview(null);
    setConfirmPending(false);
    setNotice("Preparação concluída.");
    focusStep();
  }

  async function prepare() {
    if (!snapshot || !state || conflict || confirmPending) return;
    const missing = missingAnswers(state, 6);
    if (missing) { jump(missing.step); setError(missing.message); return; }
    if (!begin(review ? "apply" : "preview")) return;
    try {
      const { response, payload } = await post(`${root}/blueprint`, {
        action: review ? "apply" : "preview", data: { ...state, currentStep: 6 }, onboarding: true,
        expectedRevision: snapshot.revision, reviewedFingerprint: review?.blueprint.fingerprint, reviewedRevision: review?.revision,
      }, 55_000);
      if (payload.code === "draft_changed" || payload.code === "review_required") {
        setReview(null);
        setConflict(true);
      }
      if (!response.ok) {
        if (review && response.status >= 500) setConfirmPending(true);
        setError(payload.error || "Não foi possível preparar a empresa agora.");
        return;
      }
      if (review && payload.applied) {
        conclude({ ...snapshot, state, status: "ready", hasPendingDraft: false,
          blueprint: { ...snapshot.blueprint, appliedResult: payload.applied, appliedRevision: review.revision } });
        return;
      }
      if (!review && payload.blueprint && payload.draftRevision) {
        setSnapshot({ ...snapshot, revision: payload.draftRevision, state });
        setReview({ blueprint: payload.blueprint, revision: payload.draftRevision });
        setDirty(false);
        setNotice("Prévia pronta para revisar.");
        focusStep();
        return;
      }
      if (review) setConfirmPending(true);
      setError("Não foi possível confirmar o resultado.");
    } catch {
      if (review) setConfirmPending(true);
      setError(review ? "A confirmação da aplicação não chegou. Confira o estado antes de repetir."
        : "Não foi possível carregar a prévia. Tente gerar novamente.");
    } finally {
      finish();
    }
  }

  async function checkApplication() {
    if (!review || !begin("check")) return;
    try {
      const response = await authedFetch(`${root}?view=setup`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (response.status === 401 || response.status === 403) {
        setAccessDenied(true);
        return;
      }
      const { product } = await response.json() as ApiPayload;
      if (!response.ok || !product) throw new Error();
      if (product.status === "ready" && product.blueprint?.appliedRevision === review.revision) {
        conclude(product);
      } else if (product.blueprint?.draftRevision === review.revision) {
        setConfirmPending(false);
        setError("A última consulta ainda não confirmou a aplicação. Você pode tentar novamente com a mesma revisão.");
      } else {
        setConfirmPending(false);
        setConflict(true);
        setReview(null);
        setError("O rascunho mudou. Confira a versão salva antes de preparar outro plano.");
      }
    } catch {
      setError("Não conseguimos conferir a aplicação. Tente consultar novamente.");
    } finally {
      finish();
    }
  }

  if (!canManage || accessDenied || !snapshot || !state) {
    return <section className={styles.fallback}>
      <h1>Preparar empresa</h1>
      {!canManage ? <p>Um administrador da empresa pode preparar a operação.</p>
        : accessDenied ? <><p role="alert">O acesso à preparação está indisponível para esta sessão.</p><button type="button" className={styles.secondary} onClick={reloadSavedDraft}>Conferir acesso</button></>
        : loadError ? <><p role="alert">Não foi possível carregar a configuração.</p><button type="button" className={styles.secondary} onClick={reloadSavedDraft}>Tentar novamente</button></>
          : <p role="status"><Loader2 size={17} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> Carregando a configuração…</p>}
      <Link className={styles.textAction} href={home}><ArrowLeft size={16} aria-hidden="true" /> Voltar ao Início</Link>
    </section>;
  }

  const step = steps.find(item => item.id === currentStep) || steps[0];
  const result = snapshot.blueprint?.appliedResult;
  const primaryLabel = currentStep < 6 ? "Continuar" : review ? "Aplicar plano" : "Gerar prévia";
  const progressLabel: Partial<Record<Operation, string>> = {
    preview: "Montando a prévia…", apply: "Aplicando o plano…", check: "Conferindo a aplicação…",
    save: "Salvando…", leave: "Salvando antes de sair…", checkSave: "Conferindo o rascunho salvo…",
  };
  const blocked = operation !== null || confirmPending || saveIntent !== null;
  const statusLabel = (id: number) => isReady && id === 6 ? "Aplicado"
    : id === currentStep ? "Etapa atual"
      : id === 1 && !missingAnswers(state, 1) || id === 2 && !missingAnswers(state, 2) ? "Preenchida"
        : id === 3 || id === 5 ? "Opcional" : id === 6 && review ? "Prévia pronta" : "A revisar";
  const visitTask = (path: string) => void save(currentStep, scopedHref(path, tenantId, true));
  const messagingChannels = availableSetupChannels(snapshot);
  const hasReadyChannel = messagingChannels.some(channel => channel.readyForMessaging);
  const needsChannel = snapshot.modules.inbox && !hasReadyChannel;
  const nextTask = snapshot.modules.inbox && hasReadyChannel ? { href: "/cliente/painel/inbox", label: "Abrir Conversas" }
    : needsChannel && canConnect ? {
      href: setupChannelUrl(messagingChannels),
      label: messagingChannels.length ? "Revisar conexão" : "Conectar primeiro canal",
      returnToSetup: true,
    }
      : snapshot.modules.crm ? { href: "/cliente/painel/crm", label: "Ver clientes e oportunidades" }
        : null;
  const channelInstruction = messagingChannels.length ? "Revise a conexão para receber e responder às primeiras mensagens."
    : "Conecte um canal para receber as primeiras conversas.";

  function navigation() {
    return <ol>{steps.map(item => <li key={item.id}>
      <button type="button" aria-current={currentStep === item.id ? "step" : undefined}
        disabled={blocked} onClick={() => jump(item.id)}>
        <span className={styles.stepName}>{item.title}</span><span className={styles.stepStatus}>{statusLabel(item.id)}</span>
      </button>
    </li>)}</ol>;
  }

  return <div className={styles.page}>
    <header className={styles.pageHeader}>
      <h1>Preparar empresa</h1>
    </header>
    <div className={styles.layout}>
      <nav className={styles.desktopSteps} aria-label="Etapas da preparação">{navigation()}</nav>
      <details ref={stepsMenu} className={styles.mobileSteps}>
        <summary>Etapa {currentStep} de {steps.length}<span>Ver etapas</span></summary>
        <nav aria-label="Etapas da preparação">{navigation()}</nav>
      </details>
      <section className={styles.surface} aria-labelledby="onboarding-heading">
        <header className={styles.stepHeader}>
          <h2 id="onboarding-heading" ref={heading} tabIndex={-1}>{isReady && currentStep === 6 ? "Base comercial preparada" : step.title}</h2>
          <p>{isReady && currentStep === 6 ? "Veja o que foi aplicado e abra a próxima tarefa." : step.description}</p>
        </header>

        <fieldset className={styles.stepBody} disabled={blocked || conflict} aria-busy={Boolean(operation)}>
          {currentStep === 1 && <CompanyFields state={state} update={update} interpret={() => void interpret()} interpreting={operation === "interpret"} />}
          {currentStep === 2 && <OfferFields state={state} update={update} />}
          {currentStep === 3 && <ChannelTasks snapshot={snapshot} canConnect={canConnect} visit={visitTask} />}
          {currentStep === 4 && <SalesFields state={state} update={update} />}
          {currentStep === 5 && <ImportTasks snapshot={snapshot} canConnect={canConnect} canImportContacts={hasCapability("edit_leads")}
            canManageKnowledge={hasCapability("manage_ai")} visit={visitTask} />}
          {currentStep === 6 && (isReady ? <div className={styles.stack}>
            <h3 className={styles.completed}><Check size={18} aria-hidden="true" /> Plano aplicado</h3>
            {result && <dl className={styles.results}>
              <div><dt>Funil</dt><dd>{result.pipelineApplied ? "Estrutura sugerida aplicada" : "Funil existente preservado"}</dd></div>
              <div><dt>Automações criadas</dt><dd>{result.automationsCreated}</dd></div>
              <div><dt>Automações atualizadas</dt><dd>{result.automationsUpdated}</dd></div>
              <div><dt>Documentos preparados</dt><dd>{result.knowledgeDocsCreated}</dd></div>
            </dl>}
            {needsChannel && <p className={styles.muted}>{canConnect ? channelInstruction
              : "Peça a quem gerencia os canais para preparar o primeiro atendimento."}</p>}
            {nextTask && <Link href={scopedHref(nextTask.href, tenantId, nextTask.returnToSetup)} className={styles.primary}>
              {nextTask.label} <ArrowRight size={16} aria-hidden="true" />
            </Link>}
          </div> : <ReviewPlan state={state} review={review} jump={jump} />)}
        </fieldset>

        {(notice || error || operation || dirty) && <div className={styles.feedback}>
          {notice && <p role="status">{notice}</p>}
          {dirty && !notice && !error && !operation && <p role="status">Alterações ainda não salvas.</p>}
          {progressLabel[operation || "interpret"] && <p role="status"><Loader2 size={17} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> {progressLabel[operation || "interpret"]}</p>}
          {error && <p role="alert">{error}</p>}
          {conflict && <button type="button" disabled={operation !== null} className={styles.secondary} onClick={discardLocalAnswers}>Descartar alterações e carregar rascunho salvo</button>}
          {saveIntent && !operation && <button ref={checkSaveButton} type="button" className={styles.secondary} onClick={() => void checkSavedDraft()}>Conferir salvamento</button>}
          {confirmPending && <button type="button" disabled={operation !== null} className={styles.secondary} onClick={() => void checkApplication()}>Conferir aplicação</button>}
        </div>}

        <footer className={styles.actions}>
          <button type="button" className={styles.secondary} disabled={currentStep === 1 || blocked} onClick={() => jump(currentStep - 1)}>
            <ArrowLeft size={16} aria-hidden="true" /> Voltar
          </button>
          {!(isReady && currentStep === 6) && <button type="button" className={`${styles.textAction} ${styles.leave}`}
            disabled={blocked || conflict} onClick={() => void save(currentStep, home)}>Salvar e sair</button>}
          {currentStep < 6 || !isReady ? <button type="button" className={`${styles.primary} ${styles.next}`} disabled={blocked || conflict}
            onClick={() => currentStep < 6 ? void save(currentStep + 1) : void prepare()}>{primaryLabel}
            <ArrowRight size={16} aria-hidden="true" />
          </button> : <Link href={home} className={`${styles.secondary} ${styles.next}`}>Ir para o Início</Link>}
        </footer>
      </section>
    </div>
  </div>;
}

function ReviewPlan({ state, review, jump }: { state: ProductOnboardingState; review: Review | null; jump: (step: number) => void }) {
  const rows = [
    { title: "Empresa", value: [state.company.name, state.company.segment].filter(Boolean).join(" · "), step: 1 },
    { title: "Oferta", value: state.offer.summary, step: 2 },
    { title: "Fechamento", value: salesMotions[state.sales.salesMotion], step: 4 },
  ];
  const plan = review?.blueprint;
  return <div className={styles.stack}>
    <dl className={styles.answers}>{rows.map(row => <div key={row.step}>
      <dt>{row.title}</dt><dd>{row.value || "Preencher"}</dd>
      <button type="button" aria-label={`Editar ${row.title.toLowerCase()}`} className={styles.textAction} onClick={() => jump(row.step)}>Editar</button>
    </div>)}</dl>
    {plan ? <section className={styles.preview} aria-labelledby="onboarding-preview">
      <h3 id="onboarding-preview">Prévia do plano</h3>
      <p>{plan.closing.primaryAction}</p>
      <dl className={styles.results}>
        <div><dt>Funil sugerido</dt><dd>{plan.pipeline.length} etapas</dd></div>
        <div><dt>Primeiro retorno</dt><dd>Em {plan.cadence.firstFollowUpHours} horas</dd></div>
        <div><dt>Automações</dt><dd>{plan.automations.filter(item => item.enabled).length} prontas para ativar</dd></div>
      </dl>
      <p>O funil manual da empresa será preservado. Aplicar o plano ativa as automações indicadas abaixo.</p>
      <details className={styles.optional}><summary>Ver etapas, automações e atendimento</summary>
        <div className={styles.optionalFields}>
          <ul>{plan.pipeline.map(stage => <li key={stage.id}>{stage.label}</li>)}</ul>
          <ul>{plan.automations.map(item => <li key={item.key}>{item.name} · {item.enabled ? "Será ativada" : "Ficará pausada"}</li>)}</ul>
          <p>{plan.aiPolicy.toneOfVoice}</p>
        </div>
      </details>
    </section> : null}
  </div>;
}
