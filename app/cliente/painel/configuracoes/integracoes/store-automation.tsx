"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { StateBadge } from "@/app/cliente/painel/components/ui";
import controls from "../canais/channels.module.css";
import styles from "./stores.module.css";
import { storeMoney } from "./store-directory";

type Template = { enabled: boolean; templateName: string; languageCode: string; params: string[] };

export type StoreAutomation = {
  autoSendEnabled: boolean;
  agent: {
    mode: "off" | "shadow" | "automatic";
    agentVersion: string;
    rolloutPercent: number;
    maxActionsPerRun: number;
    experiment: {
      enabled: boolean; challengerVersion: string; challengerPercent: number; autoRollback: boolean;
      minSampleSize: number; maxFailureRate: number; maxRelativeConversionDrop: number;
    };
  };
  purchaseConfirmation: Template;
  trackingAvailable: Template;
  abandonedCartRecovery: Template;
  postPurchaseUpsell: Template;
};

type ActionResult = { actionId: string; status: string; reason?: string };
type ActionRun = { processed?: number; sent?: number; skipped?: number; failed?: number;
  pendingDelivery?: number; results?: ActionResult[] };

type Performance = {
  champion?: { version: string; mature: number; conversions: number; revenue: number };
  challenger?: { version: string; mature: number; conversions: number; revenue: number };
  verdict?: { status: string };
};

const rules = [
  ["purchaseConfirmation", "Compra confirmada"],
  ["trackingAvailable", "Rastreio disponível"],
  ["abandonedCartRecovery", "Carrinho abandonado"],
  ["postPurchaseUpsell", "Recompra e oferta pós-venda"],
] as const;
const modeNames = { off: "Desligado", shadow: "Simulação", automatic: "Automático" };

export async function readStoreAutomation(endpoint: string, signal: AbortSignal) {
  const response = await authedFetch(endpoint + "/automation", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  const json = await response.json().catch(() => null) as { ecommerceAutomation?: StoreAutomation } | null;
  if (!response.ok || !json?.ecommerceAutomation?.agent) throw new Error("Não foi possível carregar as regras de mensagem.");
  return json.ecommerceAutomation;
}

export function AutomationPanel({ endpoint, active, canManage, onChanged }: {
  endpoint: string; active: boolean; canManage: boolean; onChanged: () => void;
}) {
  const [saved, setSaved] = useState<StoreAutomation | null>(null);
  const [draft, setDraft] = useState<StoreAutomation | null>(null);
  const [result, setResult] = useState<{ dryRun: boolean; data: ActionRun } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [performance, setPerformance] = useState<Performance | null>(null);
  const [performanceMessage, setPerformanceMessage] = useState("");
  const lifetime = useRef<AbortController | null>(null);
  const running = useRef(false);
  const loaded = useRef(false);
  const dirty = draft !== saved;

  useEffect(() => {
    const current = new AbortController();
    lifetime.current = current;
    return () => current.abort();
  }, []);

  const run = useCallback(async (task: (signal: AbortSignal) => Promise<void>) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || running.current) return;
    setMessage("");
    setError("");
    setBusy(true);
    running.current = true;
    try { await task(signal); }
    catch (caught) {
      if (!signal.aborted) setError(caught instanceof Error ? caught.message : "Não foi possível concluir a ação.");
    } finally {
      running.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  const reload = useCallback(() => run(async signal => {
    const next = await readStoreAutomation(endpoint, signal);
    if (signal.aborted) return;
    loaded.current = true;
    setSaved(next);
    setDraft(next);
  }), [endpoint, run]);

  useEffect(() => {
    if (active && !loaded.current) void reload();
  }, [active, reload]);

  function patchAgent(patch: Partial<StoreAutomation["agent"]>) {
    setDraft(current => current ? { ...current, agent: { ...current.agent, ...patch } } : current);
  }

  function patchExperiment(patch: Partial<StoreAutomation["agent"]["experiment"]>) {
    setDraft(current => current ? {
      ...current, agent: { ...current.agent, experiment: { ...current.agent.experiment, ...patch } },
    } : current);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || !draft || !dirty || busy) return;
    if (draft.agent.mode === "automatic" && saved?.agent.mode !== "automatic" &&
        !window.confirm("Ativar envio automático de mensagens da loja? Os próximos eventos elegíveis poderão gerar envios.")) return;
    return run(async signal => {
      const response = await authedFetch(endpoint + "/automation", {
        method: "PATCH", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ecommerceAutomation: { ...draft, autoSendEnabled: draft.agent.mode === "automatic" } }),
      });
      const json = await response.json().catch(() => null) as { ecommerceAutomation?: StoreAutomation } | null;
      if (!response.ok || !json?.ecommerceAutomation) throw new Error("Não foi possível confirmar o salvamento das regras.");
      if (signal.aborted) return;
      setSaved(json.ecommerceAutomation);
      setDraft(json.ecommerceAutomation);
      setResult(null);
      setMessage("Regras salvas.");
    });
  }

  function process(dryRun: boolean) {
    if (!canManage || !saved || busy || (!dryRun && (dirty || saved.agent.mode !== "automatic"))) return;
    if (!dryRun && !window.confirm("Processar mensagens pendentes da empresa? As mensagens elegíveis poderão ser enviadas agora pelo WhatsApp.")) return;
    return run(async signal => {
      setResult(null);
      const response = await authedFetch(endpoint + "/actions/process", {
        method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 10, dryRun }),
      });
      const json = await response.json().catch(() => null) as ActionRun | null;
      if (!response.ok || !json || !Array.isArray(json.results)) {
        throw new Error(dryRun ? "Não foi possível gerar a prévia. Tente novamente." :
          "Não foi possível confirmar o envio. Confira os resultados antes de repetir.");
      }
      if (signal.aborted) return;
      setResult({ dryRun, data: json });
      if (!dryRun) onChanged();
    });
  }

  async function loadPerformance() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || performance) return;
    setPerformanceMessage("Buscando resultados…");
    try {
      const response = await authedFetch(endpoint + "/agent-performance", { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
      const data = await response.json() as Performance;
      if (!response.ok) throw new Error();
      if (!signal.aborted) {
        setPerformance(data);
        setPerformanceMessage(data.champion || data.challenger ? "" : "Ainda não há resultados suficientes.");
      }
    } catch {
      if (!signal.aborted) setPerformanceMessage("Resultados indisponíveis. Tente consultar novamente.");
    }
  }

  return <section className={styles.card} hidden={!active} aria-labelledby="store-rules-title">
    <div className={styles.cardHeader}>
      <div><h2 id="store-rules-title">Mensagens automáticas</h2><p>As regras valem para as lojas da empresa.</p></div>
      {saved ? <StateBadge label={`Modo salvo · ${modeNames[saved.agent.mode]}`} tone={saved.agent.mode === "automatic" ? "info" : "neutral"} /> : null}
    </div>
    {error ? <p role="alert" className={controls.error}>{error}</p> : null}
    {message ? <p role="status" className={controls.notice}>{message}</p> : null}
    {draft ? <>
      <form className={styles.form} onSubmit={save}>
        <label>Modo das mensagens
          <select value={draft.agent.mode} disabled={busy || !canManage} onChange={event => {
            const mode = event.target.value as StoreAutomation["agent"]["mode"];
            patchAgent({ mode, rolloutPercent: mode === "off" ? 0 : draft.agent.rolloutPercent || 100 });
          }}>
            <option value="off">Desligado</option>
            <option value="shadow">Simulação sem envio</option>
            <option value="automatic">Envio automático</option>
          </select>
        </label>
        {draft.agent.mode === "automatic" ? <p className={styles.muted}>Compras e outros eventos elegíveis podem disparar mensagens pelo WhatsApp.</p> : null}
        <details className={controls.advanced}>
          <summary>Regras e modelos de mensagem</summary>
          {rules.map(([key, label]) => {
            const rule = draft[key];
            const update = (patch: Partial<Template>) => setDraft({ ...draft, [key]: { ...rule, ...patch } });
            return <details className={controls.advanced} key={key}>
              <summary>{label}</summary>
              <div className={styles.form}>
                <label className="!flex items-center gap-2"><input type="checkbox" checked={rule.enabled}
                  onChange={event => update({ enabled: event.target.checked })} disabled={busy || !canManage} /> Usar esta regra</label>
                <div className={styles.formGrid}>
                  <label>Nome do modelo <input value={rule.templateName} onChange={event => update({ templateName: event.target.value })}
                    disabled={busy || !canManage} /></label>
                  <label>Idioma do modelo <input value={rule.languageCode} onChange={event => update({ languageCode: event.target.value })}
                    disabled={busy || !canManage} /></label>
                </div>
                <label>Parâmetros do modelo, separados por vírgula <input key={`${key}:${saved?.[key].params.join(",")}`}
                  defaultValue={rule.params.join(", ")} onChange={event => update({ params: event.target.value.split(",").map(value => value.trim()).filter(Boolean) })}
                  disabled={busy || !canManage} /></label>
              </div>
            </details>;
          })}
        </details>
        <details className={controls.advanced}>
          <summary>Configuração avançada e experimentos</summary>
          <div className={styles.form}>
            <label>Clientes incluídos · {draft.agent.rolloutPercent}%
              <input type="range" min={0} max={100} value={draft.agent.rolloutPercent}
                onChange={event => patchAgent({ rolloutPercent: Number(event.target.value) })}
                disabled={busy || !canManage || draft.agent.mode === "off"} />
            </label>
            <label>Versão em operação <input value={draft.agent.agentVersion}
              onChange={event => patchAgent({ agentVersion: event.target.value })} disabled={busy || !canManage} /></label>
            <label>Versão de comparação <input value={draft.agent.experiment.challengerVersion}
              onChange={event => patchExperiment({ challengerVersion: event.target.value })} disabled={busy || !canManage} /></label>
            <label>Clientes na comparação · {draft.agent.experiment.challengerPercent}%
              <input type="range" min={1} max={50} value={draft.agent.experiment.challengerPercent}
                onChange={event => patchExperiment({ challengerPercent: Number(event.target.value) })} disabled={busy || !canManage} />
            </label>
            <label className="!flex items-center gap-2"><input type="checkbox" checked={draft.agent.experiment.enabled}
              onChange={event => patchExperiment({ enabled: event.target.checked })}
              disabled={busy || !canManage || !draft.agent.experiment.challengerVersion} /> Ativar comparação</label>
            <label className="!flex items-center gap-2"><input type="checkbox" checked={draft.agent.experiment.autoRollback}
              onChange={event => patchExperiment({ autoRollback: event.target.checked })}
              disabled={busy || !canManage} /> Voltar automaticamente à versão anterior se a comparação piorar</label>
            <button type="button" className={controls.secondary} onClick={() => void loadPerformance()}>Consultar resultados</button>
            {performanceMessage ? <p role="status">{performanceMessage}</p> : null}
            {performance ? <ul>
              {[performance.champion, performance.challenger].filter(item => Boolean(item?.version)).map(item => item ? <li key={item.version}>
                {item.version} · {item.conversions}/{item.mature} conversões · {storeMoney(item.revenue)}
              </li> : null)}
            </ul> : null}
          </div>
        </details>
        <div className={controls.actions}>
          <button type="submit" disabled={busy || !canManage || !dirty} className={controls.primary}>Salvar regras</button>
          {dirty ? <button type="button" disabled={busy} className={controls.secondary} onClick={() => setDraft(saved)}>Descartar alterações</button> : null}
        </div>
      </form>
      <section className={styles.summary} aria-labelledby="preview-store-messages">
        <h3 id="preview-store-messages">Mensagens pendentes</h3>
        <p className={styles.muted}>A prévia usa as regras salvas e não envia mensagens.</p>
        <div className={controls.actions}>
          <button type="button" className={controls.secondary} disabled={busy || !canManage} onClick={() => void process(true)}>Gerar prévia sem envio</button>
          {saved?.agent.mode === "automatic" ? <button type="button" className={controls.secondary}
            disabled={busy || dirty || !canManage} onClick={() => void process(false)}>Enviar mensagens pendentes</button> : null}
        </div>
        {result ? <p role="status" className={controls.notice}>{result.dryRun
          ? `Prévia sem envio. ${result.data.processed || 0} ação(ões) analisada(s) e ${result.data.results?.filter(item => item.status === "ready").length || 0} elegível(is).`
          : `Resultado do processamento. ${result.data.sent || 0} enviada(s), ${result.data.pendingDelivery || 0} em confirmação, ${result.data.failed || 0} com falha e ${result.data.skipped || 0} ignorada(s).`}</p> : null}
      </section>
    </> : busy ? <p role="status">Buscando regras…</p>
      : <button type="button" className={controls.secondary} onClick={() => void reload()}>Tentar carregar regras</button>}
  </section>;
}
