"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { BrandIcon, StateBadge } from "@/app/cliente/painel/components/ui";
import { normalizeShopifyStore } from "@/lib/shopify-connection";
import controls from "../canais/channels.module.css";
import { AutomationPanel, readStoreAutomation } from "./store-automation";
import { activityForStore, activityState, storeDate, storeMoney, storeState, syncNotes,
  type StoreActivity, type StoreConnection, type StoreDirectory, type StoreSyncResponse } from "./store-directory";
import { STORE_PLATFORMS, StoreSetup, type CredentialsForm } from "./store-setup";
import styles from "./stores.module.css";

const PATH = "/cliente/painel/configuracoes/integracoes";
const STORE_SECTIONS = [
  ["sincronizacao", "Sincronização"], ["pedidos", "Pedidos"], ["regras", "Regras e ações"],
] as const;

type SyncBatch = {
  date: string;
  result?: StoreSyncResponse;
};
type OAuthReturn = { provider: string; id?: string; domain?: string; query: string; expires: number };

export default function ClienteIntegracoesPage() {
  const { tenant, hasModule, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <StoreWorkspace key={JSON.stringify([tenant.tenantId, tenant.userId])} tenantId={tenant.tenantId}
    userId={tenant.userId} canManage={hasCapability("manage_channels")}
    canHandleActions={hasCapability("manage_channels") || hasCapability("edit_leads")}
    commerce={hasModule("commerce")} />;
}

function StoreWorkspace({ tenantId, userId, canManage, canHandleActions, commerce }: {
  tenantId: string; userId: string; canManage: boolean; canHandleActions: boolean; commerce: boolean;
}) {
  const search = useSearchParams();
  const scope = search.get("tenantId");
  const inScope = !scope || scope === tenantId;
  const messages = inScope && search.get("secao") === "mensagens";
  const adding = inScope && !messages && search.get("conectar") === "1";
  const routeStoreId = inScope ? search.get("loja") || "" : "";
  const requestedId = messages ? "" : routeStoreId;
  const shopPreset = inScope ? normalizeShopifyStore(search.get("shopifyShop")) : "";
  const section = search.get("aba") === "pedidos" ? "pedidos" : search.get("aba") === "regras" ? "regras" : "sincronizacao";
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/ecommerce";
  const returnKey = JSON.stringify(["cyprian-store-oauth", tenantId, userId]);
  const lifetime = useRef<AbortController | null>(null);
  const requestVersion = useRef(0);
  const processing = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const [directory, setDirectory] = useState<StoreDirectory | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [freshSecrets, setFreshSecrets] = useState<Record<string, string>>({});
  const [batches, setBatches] = useState<Record<string, SyncBatch>>({});
  const accounts = directory?.connections || [];
  const selected = accounts.find(store => store.id === requestedId);
  const activeDetail = adding || Boolean(selected);

  const reload = useCallback(async (signal = lifetime.current?.signal) => {
    if (!signal || signal.aborted || !commerce) return null;
    const version = ++requestVersion.current;
    setLoading(true);
    try {
      const response = await authedFetch(endpoint + "/connections", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      const data = await response.json().catch(() => null) as StoreDirectory | null;
      if (!response.ok || !Array.isArray(data?.connections)) throw new Error("stores_unavailable");
      if (signal.aborted || requestVersion.current !== version) return null;
      setDirectory(data);
      setLoadFailed(false);
      return data;
    } catch {
      if (!signal.aborted && requestVersion.current === version) setLoadFailed(true);
      return null;
    } finally {
      if (!signal.aborted && requestVersion.current === version) setLoading(false);
    }
  }, [commerce, endpoint]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    if (requestedId || adding) title.current?.focus({ preventScroll: true });
  }, [requestedId, adding, activeDetail]);

  useEffect(() => {
    if (!directory || !inScope) return;
    const url = new URL(window.location.href);
    const oauthResult = url.searchParams.get("commerceResult");
    if (!oauthResult) {
      if (shopPreset && !url.searchParams.has("loja") && !url.searchParams.has("conectar")) {
        url.searchParams.set("tenantId", tenantId);
        url.searchParams.set("conectar", "1");
        window.history.replaceState(null, "", url);
      }
      return;
    }
    let saved: OAuthReturn | null = null;
    try {
      const value = sessionStorage.getItem(returnKey);
      sessionStorage.removeItem(returnKey);
      saved = value ? JSON.parse(value) as OAuthReturn : null;
    } catch { /* The list still reflects the company's saved integrations. */ }
    const provider = url.searchParams.get("commerceProvider");
    const current = saved && saved.expires > Date.now() && saved.provider === provider ? saved : null;
    if (current) {
      const original = new URLSearchParams(current.query);
      for (const field of ["from", "settingsGroup", "settingsSearch"]) {
        const value = original.get(field);
        if (value) url.searchParams.set(field, value);
      }
      const store = current.id ? directory.connections.find(item => item.id === current.id && item.provider === provider)
        : current.domain ? singleShopifyStore(directory.connections, current.domain) : null;
      if (store) url.searchParams.set("loja", store.id);
      if (!store && oauthResult === "error") {
        url.searchParams.set("conectar", "1");
        if (current.domain) url.searchParams.set("shopifyShop", current.domain);
      }
    }
    if (oauthResult === "connected" || oauthResult === "connected_with_sync_warning") {
      setNotice(!current ? "Confira na lista a situação das lojas desta empresa."
        : oauthResult === "connected_with_sync_warning"
        ? "Autorização concluída com pendências. Abra a loja para conferir a sincronização e os eventos."
        : "Autorização concluída. Confira na lista a situação dos dados da loja.");
    } else {
      setError(url.searchParams.get("commerceMessage") === "shopify_oauth_scopes_missing"
        ? "A Shopify não liberou todos os acessos. Confira as permissões solicitadas ao reconectar."
        : "A autorização não foi concluída. Confira a loja e tente novamente.");
    }
    url.searchParams.set("tenantId", tenantId);
    for (const field of ["commerceResult", "commerceProvider", "commerceMessage"]) url.searchParams.delete(field);
    window.history.replaceState(null, "", url);
  }, [directory, inScope, returnKey, shopPreset, tenantId]);

  function navigate(fields: Record<string, string>, replace = false) {
    const url = new URL(window.location.href);
    if (url.pathname !== PATH || (url.searchParams.has("tenantId") && url.searchParams.get("tenantId") !== tenantId)) return;
    for (const field of ["secao", "loja", "aba", "conectar", "shopifyShop"]) url.searchParams.delete(field);
    for (const [name, value] of Object.entries(fields)) url.searchParams.set(name, value);
    url.searchParams.set("tenantId", tenantId);
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }

  function go(fields: Record<string, string>) {
    if (busy) return;
    setNotice("");
    setError("");
    navigate(fields);
  }

  async function run(operation: string, task: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || processing.current) return;
    processing.current = true;
    setBusy(operation);
    setError("");
    setNotice("");
    try { await task(signal); }
    catch (caught) {
      if (!signal.aborted) setError(caught instanceof DOMException && caught.name === "TimeoutError"
        ? "A resposta demorou. Atualize a lista e confira a situação antes de repetir."
        : caught instanceof Error ? caught.message : "Não foi possível concluir a ação.");
    } finally {
      processing.current = false;
      if (!signal.aborted) setBusy("");
    }
  }

  async function reviewAutomaticMessages(signal: AbortSignal, action: "sync" | "authorize") {
    const saved = await readStoreAutomation(endpoint, signal);
    if (signal.aborted) return false;
    if (saved.agent.mode !== "automatic") return true;
    return window.confirm(action === "sync"
      ? "O envio automático está ligado. A sincronização pode processar mensagens elegíveis do WhatsApp. Continuar com a sincronização?"
      : "O envio automático está ligado. A primeira sincronização após autorizar a loja pode processar mensagens elegíveis do WhatsApp. Continuar?");
  }

  function create(form: CredentialsForm) {
    if (!canManage || loadFailed) return;
    if (form.provider === "shopify" && form.credentials.accessToken &&
        !normalizeShopifyStore(form.storeId || form.storeUrl)) {
      setError("Informe o domínio .myshopify.com no identificador antes de salvar com token.");
      return;
    }
    return run("create", async signal => {
      const response = await authedFetch(endpoint + "/connections", {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]), body: JSON.stringify(form),
      });
      const data = await response.json().catch(() => null) as { connectionId?: string; webhookSecret?: string } | null;
      if (signal.aborted) return;
      if (!response.ok || !data?.connectionId) throw new Error(response.status === 400
        ? "A plataforma recusou os dados da conexão. Confira o endereço e as credenciais."
        : "Não foi possível confirmar o cadastro. Atualize a lista antes de tentar novamente.");
      const id = data.connectionId;
      if (data.webhookSecret) setFreshSecrets(current => ({ ...current, [id]: data.webhookSecret! }));
      await reload(signal);
      if (signal.aborted) return;
      navigate({ loja: id }, true);
      setNotice("Cadastro criado. Confira o estado da conexão para começar a receber dados.");
    });
  }

  function authorize(provider: "shopify" | "nuvemshop", raw?: string, id?: string) {
    if (!canManage || loadFailed || !directory?.managedConnection?.[provider]) return;
    const domain = provider === "shopify" ? normalizeShopifyStore(raw) : "";
    const existing = id ? accounts.find(item => item.id === id && item.provider === provider) : null;
    if (provider === "shopify" && !domain) {
      setError("Informe o domínio .myshopify.com ou o link do painel da loja.");
      return;
    }
    if (id && !existing) return;
    if (!id && domain) {
      const matching = shopifyStoresForDomain(accounts, domain);
      if (matching.length > 1) {
        setError("Mais de um cadastro usa esse domínio. Abra a loja que deseja reconectar na lista.");
        return;
      }
      const duplicate = matching[0];
      if (duplicate) {
        navigate({ loja: duplicate.id });
        setNotice("Essa loja já está cadastrada. Use a opção de reconexão da própria loja.");
        return;
      }
    }
    return run("authorize", async signal => {
      if (!await reviewAutomaticMessages(signal, "authorize")) return;
      const response = await authedFetch("/api/integrations/commerce/" + provider + "/start", {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        body: JSON.stringify({ tenantId, shopDomain: domain || undefined,
          connectionId: provider === "shopify" ? existing?.id : undefined, redirectPath: PATH }),
      });
      const data = await response.json().catch(() => null) as { authorizationUrl?: string } | null;
      if (signal.aborted) return;
      if (!response.ok || !data?.authorizationUrl) throw new Error("Não foi possível abrir a autorização. Confira a loja e tente novamente.");
      try {
        const pending: OAuthReturn = { provider, id: existing?.id, domain,
          query: window.location.search, expires: Date.now() + 30 * 60_000 };
        sessionStorage.setItem(returnKey, JSON.stringify(pending));
      } catch { /* The list is available even when the browser cannot store the return context. */ }
      window.location.assign(data.authorizationUrl);
    });
  }

  function update(store: StoreConnection, patch: { status?: "active" | "paused"; rotateWebhookSecret?: boolean }) {
    if (!canManage || loadFailed || store.id !== selected?.id) return;
    if (patch.rotateWebhookSecret && !window.confirm("Gerar outra chave? Atualize a plataforma da loja com a nova chave para continuar recebendo eventos.")) return;
    if (patch.status === "paused" && !window.confirm(`Pausar as atualizações de ${store.displayName}?`)) return;
    return run("update", async signal => {
      const response = await authedFetch(endpoint + "/connections/" + encodeURIComponent(store.id), {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]), body: JSON.stringify(patch),
      });
      const data = await response.json().catch(() => null) as { webhookSecret?: string } | null;
      if (signal.aborted) return;
      if (!response.ok) throw new Error("Não foi possível confirmar a alteração da loja.");
      if (data?.webhookSecret) setFreshSecrets(current => ({ ...current, [store.id]: data.webhookSecret! }));
      setNotice(patch.rotateWebhookSecret ? "Nova chave gerada. Copie e atualize a plataforma da loja." : "Cadastro da loja atualizado.");
      await reload(signal);
    });
  }

  function sync(store: StoreConnection) {
    if (!canManage || loadFailed || store.id !== selected?.id || store.status === "paused" || !store.hasApiCredentials) return;
    return run("sync", async signal => {
      if (!await reviewAutomaticMessages(signal, "sync")) return;
      try {
        const response = await authedFetch(endpoint + "/connections/" + encodeURIComponent(store.id) + "/sync", {
          method: "POST", headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(70_000)]), body: JSON.stringify({ limit: 20 }),
        });
        const data = await response.json().catch(() => null) as StoreSyncResponse | null;
        if (signal.aborted) return;
        if (!response.ok || data?.connectionId !== store.id || !data.summary) {
          throw new Error("O lote ficou sem confirmação completa. Confira os registros recebidos antes de sincronizar novamente.");
        }
        setBatches(current => ({ ...current, [store.id]: { date: new Date().toISOString(), result: data } }));
      } catch (caught) {
        if (!signal.aborted) setBatches(current => ({ ...current, [store.id]: { date: new Date().toISOString() } }));
        throw caught;
      } finally {
        if (!signal.aborted) await reload(signal);
      }
    });
  }

  function changeAction(item: StoreActivity, operation: "send" | "done" | "dismissed" | "pending") {
    const canUpdate = messages ? directory?.recent?.actions?.some(action => action.id === item.id)
      : Boolean(selected && item.connectionId === selected.id);
    if (!canHandleActions || loadFailed || !canUpdate) return;
    if (operation === "send" && !window.confirm(`Enviar agora pelo WhatsApp a mensagem de ${item.name || selected?.displayName || "esta ação"}?`)) return;
    return run("action", async signal => {
      const sending = operation === "send";
      const response = await authedFetch(endpoint + "/actions/" + encodeURIComponent(item.id) + (sending ? "/send-template" : ""), {
        method: sending ? "POST" : "PATCH", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
        body: JSON.stringify(sending ? { markDone: true } : { status: operation }),
      });
      const data = await response.json().catch(() => null) as { pending?: boolean } | null;
      if (signal.aborted) return;
      if (data?.pending) setNotice("Envio em confirmação. Confira o resultado antes de repetir.");
      else if (!response.ok) throw new Error(sending ? "O envio não foi confirmado. Confira a ação antes de repetir." : "Não foi possível atualizar a ação.");
      else setNotice(sending ? "Mensagem enviada ao WhatsApp." : "Ação atualizada.");
      await reload(signal);
    });
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setError("");
      setNotice("Copiado.");
    } catch {
      setNotice("");
      setError("O navegador não copiou o valor. Selecione o texto e copie manualmente.");
    }
  }

  return <div className={`${controls.page} ${styles.page}`} data-store-open={activeDetail || undefined}>
    <header className={styles.heading}><h1>Lojas e integrações</h1>
      {commerce && canManage && !messages && !activeDetail && directory && !loadFailed ?
        <button type="button" className={controls.primary} disabled={Boolean(busy)} onClick={() => go({ conectar: "1" })}>Adicionar loja</button> : null}
    </header>
    {commerce ? <nav className={`${styles.tabs} ${styles.mainTabs}`} aria-label="Integrações da empresa">
      <button type="button" aria-current={!messages ? "page" : undefined} disabled={Boolean(busy)} onClick={() => go({})}>Lojas</button>
      <button type="button" aria-current={messages ? "page" : undefined} disabled={Boolean(busy)}
        onClick={() => go({ secao: "mensagens" })}>Mensagens automáticas</button>
      <Link href={`/cliente/painel/configuracoes/canais?tenantId=${encodeURIComponent(tenantId)}`}>Canais de atendimento e anúncios</Link>
    </nav> : null}
    {error ? <p role="alert" className={controls.error}>{error}</p> : null}
    {notice ? <p role="status" className={controls.notice}>{notice}</p> : null}
    {!commerce ? <section className={styles.card}><h2>Lojas virtuais</h2>
      <p className={styles.muted}>O comércio eletrônico está indisponível para esta empresa.</p>
      <Link href={`/cliente/painel/configuracoes/canais?tenantId=${encodeURIComponent(tenantId)}`} className={controls.textAction}>
        Abrir canais de atendimento e anúncios
      </Link>
    </section> : <>
      {!messages ? <>
        {loadFailed ? <div className={controls.empty}>
          <p role="alert">Não foi possível atualizar as lojas da empresa.</p>
          <button type="button" className={controls.secondary} disabled={loading || Boolean(busy)}
            onClick={() => void reload()}>Tentar novamente</button>
        </div> : null}
        {requestedId && !selected && directory && !loading && !loadFailed ? <p className={controls.notice} role="status">
          A loja solicitada está indisponível. Escolha uma loja da empresa.
        </p> : null}
        <div className={styles.layout} data-detail={activeDetail || undefined}>
          <section className={styles.storeList} aria-labelledby="store-list-title">
            <div className={styles.cardHeader}><h2 className={styles.sectionTitle} id="store-list-title">Lojas cadastradas</h2>
              {directory ? <button type="button" className={controls.secondary} disabled={loading || Boolean(busy)}
                onClick={() => void reload()}>Atualizar lista</button> : null}
            </div>
            {loading && !directory ? <p className={controls.empty} role="status">Buscando as lojas…</p> : null}
            {!loading && directory && !accounts.length && !loadFailed ? <p className={controls.empty}>Adicione uma loja para acompanhar produtos e pedidos.</p> : null}
            {accounts.length ? <ul className={styles.rows}>{accounts.map(store => {
              const platform = STORE_PLATFORMS.find(item => item.id === store.provider);
              return <li key={store.id}><button type="button" className={styles.storeRow} disabled={Boolean(busy) || loadFailed}
                aria-current={store.id === selected?.id && !adding ? "true" : undefined}
                onClick={() => go({ loja: store.id })}>
                <span aria-hidden="true"><BrandIcon id={platform?.brand || "generic"} size="sm" /></span>
                <span className={styles.storeIdentity}><strong>{store.displayName}</strong><span>{store.providerLabel || platform?.label}</span></span>
                <span className={styles.storeState}><StateBadge {...storeState(store)} /></span>
                <ChevronRight className={styles.chevron} size={16} aria-hidden="true" />
              </button></li>;
            })}</ul> : null}
          </section>
          {adding && directory ? <section className={styles.card} aria-labelledby="store-detail-title">
            <button type="button" className={controls.textAction} onClick={() => go({})} disabled={Boolean(busy)}>
              <ArrowLeft size={16} aria-hidden="true" /> Lista de lojas
            </button>
            <h2 id="store-detail-title" ref={title} tabIndex={-1}>{selected ? `Autorizar ${selected.displayName}` : "Adicionar loja"}</h2>
            <StoreSetup key={selected?.id || shopPreset || "new"} availability={directory.managedConnection} existing={selected}
              preset={shopPreset} disabled={Boolean(busy) || loadFailed || !canManage}
              onAuthorize={(provider, domain, id) => void authorize(provider, domain, id)} onSave={form => void create(form)} />
          </section> : null}
          {selected && directory && !adding ? <section className={`${styles.card} ${styles.storeDetail}`} aria-labelledby="store-detail-title">
            <button type="button" className={controls.textAction} onClick={() => go({})} disabled={Boolean(busy)}>
              <ArrowLeft size={16} aria-hidden="true" /> Lista de lojas
            </button>
            <header><span aria-hidden="true"><BrandIcon id={STORE_PLATFORMS.find(item => item.id === selected.provider)?.brand || "generic"} size="md" /></span>
              <div><h2 id="store-detail-title" ref={title} tabIndex={-1}>{selected.displayName}</h2>
                <p className={styles.muted}>{selected.storeUrl || selected.storeId || selected.providerLabel}</p></div>
              <StateBadge {...storeState(selected)} />
            </header>
            <nav className={styles.tabs} aria-label="Detalhe da loja">
              {STORE_SECTIONS.map(([value, label]) => <button type="button" key={value}
                disabled={Boolean(busy)} aria-current={section === value ? "page" : undefined}
                onClick={() => go({ loja: selected.id, aba: value })}>{label}</button>)}
            </nav>
            {section === "sincronizacao" ? <>
              <StoreSyncDetails store={selected} batch={batches[selected.id]} busy={busy} />
              <div className={controls.actions}>
                {selected.hasApiCredentials && selected.status !== "paused" ? <button type="button" className={controls.primary}
                  disabled={Boolean(busy) || loadFailed || !canManage} onClick={() => void sync(selected)}>
                  {busy === "sync" ? "Sincronizando…" : "Sincronizar agora"}
                </button> : null}
                {selected.provider === "shopify" && directory.managedConnection?.shopify ? <button type="button"
                  className={selected.hasApiCredentials ? controls.secondary : controls.primary}
                  disabled={Boolean(busy) || loadFailed || !canManage}
                  onClick={() => go({ loja: selected.id, conectar: "1" })}>{selected.hasApiCredentials ? "Reconectar Shopify" : "Autorizar Shopify"}</button> : null}
                {canManage ? <button type="button" className={controls.secondary} disabled={Boolean(busy) || loadFailed}
                  onClick={() => void update(selected, { status: selected.status === "active" ? "paused" : "active" })}>
                  {selected.status === "active" ? "Pausar atualizações" : "Ativar atualizações"}
                </button> : null}
              </div>
              {selected.provider ? <details className={controls.advanced} key={selected.id}>
                <summary>Configuração técnica da loja</summary>
                <div className={styles.summary}>
                  <div><h3>URL de eventos</h3>
                    <p className={styles.muted}>{makeWebhookUrl(tenantId, selected)}</p>
                    <button type="button" className={controls.secondary} onClick={() => void copy(makeWebhookUrl(tenantId, selected))}>Copiar URL</button>
                  </div>
                  <div><h3>Chave de segurança</h3>
                    <p className={styles.muted}>{freshSecrets[selected.id] || selected.webhookSecretMasked || "Disponível após gerar uma chave."}</p>
                    <div className={controls.actions}>
                      {freshSecrets[selected.id] ? <button type="button" className={controls.secondary}
                        onClick={() => void copy(freshSecrets[selected.id])}>Copiar chave</button> : null}
                      <button type="button" className={controls.secondary} disabled={Boolean(busy) || loadFailed || !canManage}
                        onClick={() => void update(selected, { rotateWebhookSecret: true })}>Gerar nova chave</button>
                    </div>
                  </div>
                  {selected.provider === "checkout_externo" ? <p className={styles.muted}>
                    Configure a chave no cabeçalho x-altum-webhook-token da plataforma de checkout.
                  </p> : null}
                </div>
              </details> : null}
            </> : section === "pedidos" ? <>
              <RecentActivity title="Pedidos recentes" tenantId={tenantId} forOrder
                empty={selected.orderCount ? "Nenhum pedido desta loja aparece no recorte recente da empresa." : "Nenhum pedido recebido desta loja no recorte disponível."}
                items={activityForStore(directory.recent?.orders, selected.id)} />
              <details className={controls.advanced}><summary>Carrinhos e produtos recentes</summary>
                <RecentActivity title="Carrinhos" empty="Nenhum carrinho desta loja no recorte recente."
                  tenantId={tenantId} items={activityForStore(directory.recent?.carts, selected.id)} />
                <RecentActivity title="Produtos" empty="Nenhum produto desta loja no recorte recente."
                  tenantId={tenantId} items={activityForStore(directory.recent?.products, selected.id)} />
              </details>
            </> : <>
              <p className={styles.muted}>A loja segue as regras de mensagem da empresa. Revise as ações desta loja abaixo.</p>
              <div><button type="button" className={controls.secondary} onClick={() => go({ secao: "mensagens", loja: selected.id })}
                disabled={Boolean(busy)}>Abrir regras e prévia sem envio</button></div>
              <RecentActivity title="Ações recentes desta loja" empty="Nenhuma ação desta loja no recorte recente."
                tenantId={tenantId} items={activityForStore(directory.recent?.actions, selected.id)}
                onAction={canHandleActions && !loadFailed ? changeAction : undefined} disabled={Boolean(busy)} />
            </>}
          </section> : null}
        </div>
      </> : null}
      {messages && routeStoreId && accounts.some(store => store.id === routeStoreId) ?
        <button type="button" className={`${controls.textAction} justify-self-start`} disabled={Boolean(busy)}
          onClick={() => go({ loja: routeStoreId, aba: "regras" })}>
          <ArrowLeft size={16} aria-hidden="true" /> Voltar às regras da loja
        </button> : null}
      <AutomationPanel endpoint={endpoint} active={messages} canManage={canManage} onChanged={() => void reload()} />
      {messages && directory ? <div className={styles.card}>
        {loadFailed ? <p className={controls.notice}>A lista de ações está desatualizada. Volte a Lojas para atualizar.</p> : null}
        <RecentActivity title="Ações recentes da empresa" empty="Nenhuma ação recente nesta empresa."
          tenantId={tenantId} items={directory.recent?.actions || []}
          onAction={canHandleActions && !loadFailed ? changeAction : undefined} disabled={Boolean(busy)} />
      </div> : null}
    </>}
  </div>;
}

function shopifyStoresForDomain(stores: StoreConnection[], domain: string) {
  return stores.filter(store => store.provider === "shopify" &&
    (normalizeShopifyStore(store.storeId) || normalizeShopifyStore(store.storeUrl)) === domain);
}

function singleShopifyStore(stores: StoreConnection[], domain: string) {
  const matches = shopifyStoresForDomain(stores, domain);
  return matches.length === 1 ? matches[0] : null;
}

function makeWebhookUrl(tenantId: string, store: StoreConnection) {
  if (typeof window === "undefined" || !store.provider) return "";
  return window.location.origin + "/api/webhooks/ecommerce/" + encodeURIComponent(store.provider)
    + "?" + new URLSearchParams({ tenantId, connectionId: store.id }).toString();
}

function StoreSyncDetails({ store, batch, busy }: { store: StoreConnection; batch?: SyncBatch; busy: string }) {
  const date = storeDate(store.lastSyncAt);
  const event = storeDate(store.lastEventAt);
  const result = batch?.result;
  const notes = result ? syncNotes(result) : [];
  const failed = store.status === "error" || store.connectionStatus === "error";
  return <div className={styles.summary}>
    <h3>Atualização da loja</h3>
    <p className={styles.muted}>
      {store.status === "paused" ? "Atualizações da loja pausadas." : store.hasApiCredentials ?
        date ? `Última sincronização registrada em ${date}.` : "Ainda não há uma sincronização registrada."
        : event ? `Último evento recebido em ${event}.` : "A Cyprian ainda aguarda dados enviados pela plataforma da loja."}
    </p>
    {failed ? <p className={controls.notice}>A integração precisa de atenção. Confira os dados recebidos e a autorização da loja antes de tentar outra vez.</p> : null}
    {store.realtime?.failed ? <p className={controls.notice}>{store.realtime.failed} evento(s) em tempo real precisam de revisão.</p> : null}
    <dl className={styles.metrics}>
      <div><dt>Produtos</dt><dd>{store.productCount || 0}</dd></div>
      <div><dt>Pedidos</dt><dd>{store.orderCount || 0}</dd></div>
      <div><dt>Carrinhos</dt><dd>{store.cartCount || 0}</dd></div>
    </dl>
    {busy === "sync" ? <p className={controls.notice} role="status">Verificando a loja e preparando a sincronização…</p> : null}
    {batch ? <section className={controls.notice} role="status">
      <h3>Lote solicitado em {storeDate(batch.date)}</h3>
      {result?.summary ? <>
        <p>{result.summary.products || 0} produto(s), {result.summary.orders || 0} pedido(s) e {result.summary.carts || 0} carrinho(s) retornados pela plataforma.</p>
        {typeof result.processed === "number" ? <p>{result.processed} evento(s) conferido(s) no lote.</p> : null}
        {notes.length ? <ul className="ml-4 list-disc">{notes.map(note => <li key={note}>{note}</li>)}</ul> : null}
      </> : <p>O total afetado não foi confirmado. Veja os dados recebidos em Pedidos antes de repetir.</p>}
    </section> : null}
  </div>;
}

function RecentActivity({ title, items, empty, tenantId, forOrder, onAction, disabled }: {
  title: string; items: StoreActivity[]; empty: string; tenantId: string; forOrder?: boolean;
  onAction?: (item: StoreActivity, operation: "send" | "done" | "dismissed" | "pending") => void;
  disabled?: boolean;
}) {
  return <section className={styles.summary}>
    <h3>{title}</h3>
    {items.length ? <ul className={styles.rows}>{items.map(item => <li className={styles.activityRow} key={item.id}>
      <span><strong>{item.name || "Registro da loja"}</strong>
        {item.detail ? <small>{item.detail}</small> : null}
        {typeof item.totalPrice === "number" ? <small>{storeMoney(item.totalPrice, item.currency)}</small> : null}
        {storeDate(item.updatedAt || item.createdAt) ? <small>{storeDate(item.updatedAt || item.createdAt)}</small> : null}
      </span>
      {item.status ? <StateBadge {...activityState(item.status, forOrder)} /> : null}
      {item.leadId || onAction ? <div className={styles.activityActions}>
        {item.leadId ? <Link href={`/cliente/painel/crm?${new URLSearchParams({ tenantId, leadId: item.leadId })}`}
          className={controls.textAction}>Abrir cliente</Link> : null}
        {onAction && item.status === "pending" ? <>
          <button type="button" className={controls.secondary} disabled={disabled} onClick={() => onAction(item, "send")}>Enviar WhatsApp</button>
          <button type="button" className={controls.secondary} disabled={disabled} onClick={() => onAction(item, "done")}>Concluir</button>
          <button type="button" className={controls.secondary} disabled={disabled} onClick={() => onAction(item, "dismissed")}>Dispensar</button>
        </> : null}
        {onAction && item.status === "failed" ? <button type="button" className={controls.secondary}
          disabled={disabled} onClick={() => onAction(item, "pending")}>Recolocar na fila</button> : null}
      </div> : null}
    </li>)}</ul> : <p className={styles.muted}>{empty}</p>}
  </section>;
}
