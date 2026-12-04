"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { BrandIcon, StateBadge } from "@/app/cliente/painel/components/ui";
import { inboxChannelReturnHref } from "@/lib/inbox-channel-setup";
import { WHATSAPP_QR_DISPLAY_MS, whatsappSessionFeedback } from "@/lib/whatsapp-session-feedback";
import channelStyles from "../canais/channels.module.css";
import { assignedWhatsApps, isWorkQrProvider, numberHasAnotherChannel, workSessionId,
  workWhatsAppCondition, workWhatsAppNumber, type PersonalChannel } from "./personal-whatsapp";
import styles from "./personal-whatsapp.module.css";

type Directory = { items: PersonalChannel[]; managedProviders?: { evolution?: boolean } };
type Feedback = ReturnType<typeof whatsappSessionFeedback>;
type PairingCode = NonNullable<Feedback["qr"]> & { channelId: string; expiresAt: number };
type Operation = "directory" | "save" | "pause" | "resume" | "qr" | "status";

const SETUP_NAME = "Meu WhatsApp";

function readPending(key: string) {
  try { return sessionStorage.getItem(key) || ""; }
  catch { return ""; }
}

function canEditBinding(channel: PersonalChannel, managedAvailable: boolean) {
  return isWorkQrProvider(channel) && (!managedAvailable || channel.metadata?.evolutionManaged === "true");
}

export default function MeuWhatsAppPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const search = useSearchParams();
  if (!tenant?.tenantId) return null;
  const requestedId = search.get("tenantId") === tenant.tenantId ? search.get("channelId") : null;
  const returnHref = inboxChannelReturnHref(tenant.tenantId, search);
  const returnLink = returnHref ? <Link href={returnHref} className={channelStyles.textAction}>
    <ArrowLeft size={16} aria-hidden="true" /> Voltar à conversa
  </Link> : null;
  if (!hasCapability("manage_personal_channel") || !hasModule("whatsapp")) {
    return <div className={channelStyles.page}>
      <header className={channelStyles.header}>{returnLink}<h1>Meu WhatsApp de trabalho</h1></header>
      <p className={channelStyles.notice}>
        Peça a quem administra sua empresa para liberar o WhatsApp de trabalho para o seu perfil.
      </p>
    </div>;
  }
  return <WorkWhatsApp key={JSON.stringify([tenant.tenantId, tenant.userId, requestedId])}
    tenantId={tenant.tenantId} userId={tenant.userId} returnLink={returnLink} returnHref={returnHref}
    requestedId={requestedId} />;
}

function WorkWhatsApp({ tenantId, userId, requestedId, returnLink, returnHref }: {
  tenantId: string; userId: string; requestedId: string | null;
  returnLink: React.ReactNode; returnHref: string | null;
}) {
  const listEndpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/channels";
  const pendingKey = JSON.stringify(["cyprian-work-whatsapp-setup", tenantId, userId]);
  const request = useRef<AbortController | null>(null);
  const running = useRef(false);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [pending, setPending] = useState(() => readPending(pendingKey));
  const [busy, setBusy] = useState<Operation | null>("directory");
  const [directoryError, setDirectoryError] = useState(false);
  const [banner, setBanner] = useState<{ tone: "error" | "notice"; message: string } | null>(null);
  const [feedback, setFeedback] = useState<{ channelId: string; result: Feedback } | null>(null);
  const [qr, setQr] = useState<PairingCode | null>(null);
  const [expiredId, setExpiredId] = useState("");
  const accounts = assignedWhatsApps(directory?.items || [], userId);
  const targetId = selection ?? requestedId ?? (accounts.length === 1 ? accounts[0].id : "");
  const selected = accounts.find(item => item.id === targetId);
  const missing = Boolean(directory && targetId && !selected);
  const managedAvailable = directory?.managedProviders?.evolution === true;
  const canEdit = selected ? canEditBinding(selected, managedAvailable) : managedAvailable;
  const paused = selected?.status === "inactive";
  const canPair = Boolean(selected && selected.status === "active" && isWorkQrProvider(selected));
  const condition = selected ? workWhatsAppCondition(selected) : null;
  const qrForChannel = selected && qr?.channelId === selected.id && qr.expiresAt > Date.now() ? qr : null;
  const sessionResult = feedback?.channelId === selected?.id ? feedback?.result : null;

  const rememberPending = useCallback((sessionId: string) => {
    setPending(sessionId);
    try {
      if (sessionId) sessionStorage.setItem(pendingKey, sessionId);
      else sessionStorage.removeItem(pendingKey);
    } catch { /* The open screen still tracks the attempt. */ }
  }, [pendingKey]);

  const fetchDirectory = useCallback(async (lifetime: AbortSignal) => {
    const response = await authedFetch(listEndpoint, {
      signal: AbortSignal.any([lifetime, AbortSignal.timeout(15_000)]),
    });
    const payload = await response.json().catch(() => null) as Directory | null;
    if (!response.ok || !payload || !Array.isArray(payload.items)) {
      throw new Error("Não foi possível consultar seus números. Tente novamente.");
    }
    if (!lifetime.aborted) {
      setDirectory(payload);
      setDirectoryError(false);
    }
    return payload;
  }, [listEndpoint]);

  const recover = useCallback((data: Directory, sessionId: string) => {
    if (!sessionId) return false;
    const account = assignedWhatsApps(data.items, userId).find(item => item.metadata?.sessionId === sessionId);
    if (!account) return false;
    setSelection(account.id);
    rememberPending("");
    setBanner({ tone: "notice", message: "Número encontrado. Confira a situação e conecte o aparelho se precisar." });
    return true;
  }, [rememberPending, userId]);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    void fetchDirectory(controller.signal).then(data => {
      if (!controller.signal.aborted && !requestedId) recover(data, readPending(pendingKey));
    }).catch(() => {
      if (!controller.signal.aborted) setDirectoryError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(null);
    });
    return () => controller.abort();
  }, [fetchDirectory, pendingKey, recover, requestedId]);

  useEffect(() => {
    if (selection && selected?.id === selection) detailHeading.current?.focus({ preventScroll: true });
  }, [selection, selected?.id]);

  useEffect(() => {
    if (!qr) return;
    const expire = () => {
      setQr(current => current === qr ? null : current);
      setExpiredId(qr.channelId);
    };
    const timeout = window.setTimeout(expire, Math.max(0, qr.expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [qr]);

  function openAccount(id: string) {
    if (busy) return;
    setSelection(id);
    setQr(null);
    setExpiredId("");
    setFeedback(null);
    setBanner(null);
  }

  async function run(operation: Operation, work: (lifetime: AbortSignal) => Promise<void>) {
    const lifetime = request.current?.signal;
    if (busy || running.current || !lifetime || lifetime.aborted) return;
    running.current = true;
    setBusy(operation);
    setBanner(null);
    try {
      await work(lifetime);
    } catch (error) {
      if (lifetime.aborted) return;
      const message = error instanceof DOMException && error.name === "TimeoutError"
        ? "A resposta demorou. Confira a situação antes de tentar novamente."
        : error instanceof Error ? error.message : "Não foi possível concluir a ação. Tente novamente.";
      setBanner({ tone: "error", message });
    } finally {
      running.current = false;
      if (!lifetime.aborted) setBusy(null);
    }
  }

  function refresh() {
    return run("directory", async lifetime => {
      const data = await fetchDirectory(lifetime);
      if (!lifetime.aborted && pending && !recover(data, pending)) {
        setBanner({ tone: "notice", message: "O cadastro ainda não apareceu. Consulte novamente. Se continuar assim, peça ajuda à administração da empresa." });
      }
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!directory || !canEdit || missing || pending || busy) return;
    const values = new FormData(event.currentTarget);
    const name = String(values.get("name") || "").trim();
    const phoneNumber = selected?.phoneNumber || String(values.get("phone") || "").trim();
    const number = workWhatsAppNumber(phoneNumber);
    const customSession = String(values.get("session") || "").trim();
    if (!name || (!selected?.phoneNumber && !number)) {
      setBanner({ tone: "error", message: "Informe um nome e um número de WhatsApp com DDD." });
      return;
    }
    if (!selected && customSession && !/^[A-Za-z0-9_-]{3,80}$/.test(customSession)) {
      setBanner({ tone: "error", message: "A identificação da sessão deve ter de 3 a 80 letras, números, hífens ou sublinhados." });
      return;
    }

    await run("save", async lifetime => {
      const current = await fetchDirectory(lifetime);
      if (lifetime.aborted) return;
      const own = assignedWhatsApps(current.items, userId);
      const existing = own.find(item => item.id === selected?.id);
      if (selected && (!existing || workSessionId(existing) !== workSessionId(selected) ||
          existing.phoneNumber !== selected.phoneNumber || !canEditBinding(existing, current.managedProviders?.evolution === true))) {
        throw new Error("Este número mudou. Confira o cadastro antes de salvar novamente.");
      }
      if (!selected && (own.length || !current.managedProviders?.evolution)) {
        throw new Error("A lista ou a configuração da empresa mudou. Confira seus números antes de continuar.");
      }
      if (!selected?.phoneNumber && numberHasAnotherChannel(current.items, number, selected?.id)) {
        throw new Error("Esse telefone já aparece em outro canal. Peça à administração para revisar o vínculo.");
      }
      if (!existing && customSession && current.items.some(item => isWorkQrProvider(item) && workSessionId(item) === customSession)) {
        throw new Error("Essa identificação já aparece em outro canal. Peça à administração para revisar o vínculo.");
      }
      const sessionId = existing ? workSessionId(existing) : customSession || "cyprian-" + crypto.randomUUID();
      if (!existing) rememberPending(sessionId);
      const id = await writeChannel(lifetime, {
        channelId: existing?.id, displayName: name, phoneNumber,
        status: existing?.status || "active",
        connectionStatus: existing ? undefined : "auth_pending",
        metadata: { sessionId },
      }, !existing);
      const next = await fetchDirectory(lifetime);
      if (lifetime.aborted) return;
      if (!assignedWhatsApps(next.items, userId).some(item => item.id === id)) {
        throw new Error("O cadastro ainda não apareceu na lista. Confira antes de tentar novamente.");
      }
      rememberPending("");
      setSelection(id);
      setBanner({ tone: "notice", message: existing ? "Dados salvos." : "Número cadastrado. Gere o QR Code para conectar o aparelho." });
    });
  }

  async function writeChannel(lifetime: AbortSignal, input: {
    channelId?: string; displayName: string; phoneNumber: string;
    status: string; connectionStatus?: string; metadata: { sessionId: string };
  }, creating = false) {
    const response = await authedFetch(listEndpoint, {
      method: "POST", signal: AbortSignal.any([lifetime, AbortSignal.timeout(25_000)]),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "whatsapp", provider: "evolution", channelScope: "personal", ownerUserId: userId, ...input }),
    });
    const data = await response.json().catch(() => null) as { channelId?: string; code?: string; error?: string } | null;
    if (!response.ok || !data?.channelId || (input.channelId && input.channelId !== data.channelId)) {
      const setupUnavailable = response.status === 503 && data?.error?.startsWith("WhatsApp por QR indisponivel.");
      if (creating && ([400, 401, 403, 409, 422, 429].includes(response.status) || setupUnavailable)) rememberPending("");
      if (data?.code === "tenant_limit_exceeded") {
        throw new Error("A empresa atingiu o limite de números do plano. Peça à administração para revisar os canais.");
      }
      if (setupUnavailable) throw new Error("O pareamento por QR Code está indisponível. Peça à administração para conferir a configuração da empresa.");
      if (response.status === 403) throw new Error("O seu perfil não pode concluir essa alteração. Peça à administração para revisar seu acesso.");
      throw new Error(creating && response.status >= 500
        ? "O cadastro ainda não foi confirmado. Use Conferir cadastro antes de tentar novamente."
        : "Não foi possível confirmar a alteração. Confira o número e tente novamente.");
    }
    return data.channelId;
  }

  function changePause(pause: boolean) {
    if (!selected || !canEdit || directoryError || busy ||
        (pause && !window.confirm("Pausar o atendimento deste número na Cyprian? O cadastro e as conversas ficam guardados. O aparelho continua vinculado ao WhatsApp."))) return;
    return run(pause ? "pause" : "resume", async lifetime => {
      const current = await fetchDirectory(lifetime);
      if (lifetime.aborted) return;
      const account = assignedWhatsApps(current.items, userId).find(item => item.id === selected.id);
      if (!account || account.status !== selected.status || workSessionId(account) !== workSessionId(selected) ||
          !canEditBinding(account, current.managedProviders?.evolution === true)) {
        throw new Error("Este número mudou. Confira a situação antes de tentar novamente.");
      }
      setQr(null);
      setExpiredId("");
      setFeedback(null);
      await writeChannel(lifetime, {
        channelId: account.id, displayName: account.displayName || SETUP_NAME, phoneNumber: account.phoneNumber || "",
        status: pause ? "inactive" : "active", connectionStatus: pause ? "revoked" : "auth_pending",
        metadata: { sessionId: workSessionId(account) },
      });
      const next = await fetchDirectory(lifetime);
      if (lifetime.aborted) return;
      const updated = assignedWhatsApps(next.items, userId).find(item => item.id === account.id);
      if (updated?.status !== (pause ? "inactive" : "active")) {
        throw new Error("A alteração ainda não apareceu na lista. Atualize a página para conferir.");
      }
      setBanner({ tone: "notice", message: pause ? "Atendimento pausado. Seu cadastro está guardado." : "Atendimento reativado. Verifique se o aparelho ainda está conectado." });
    });
  }

  function checkSession(action: "qr" | "status") {
    if (!selected || !canPair || directoryError || busy) return;
    const id = selected.id;
    return run(action, async lifetime => {
      setFeedback(null);
      if (action === "qr") {
        setQr(null);
        setExpiredId("");
      }
      const response = await authedFetch(listEndpoint + "/" + encodeURIComponent(id) + "/whatsapp-session?action=" + action, {
        signal: AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]),
      });
      const payload = await response.json().catch(() => null) as { status?: string; code?: string } | null;
      if (lifetime.aborted) return;
      if (payload?.code === "EVOLUTION_INSTANCE_ALREADY_BOUND") {
        throw new Error("Esta sessão já está vinculada a outro canal. Peça à administração para revisar o vínculo antes de tentar novamente.");
      }
      const result = whatsappSessionFeedback(action, { ok: response.ok, data: payload });
      setFeedback({ channelId: id, result });
      if (result.qr) setQr({ ...result.qr, channelId: id, expiresAt: Date.now() + WHATSAPP_QR_DISPLAY_MS });
      if (result.tone === "success") {
        setQr(null);
        setExpiredId("");
      }
      if (response.ok || [404, 409, 503].includes(response.status)) await fetchDirectory(lifetime);
    });
  }

  function accountForm(channel?: PersonalChannel) {
    return <form className={styles.form} onSubmit={save}>
      <fieldset disabled={Boolean(busy) || directoryError}>
        <label>Nome do canal <input name="name" defaultValue={channel?.displayName || SETUP_NAME} maxLength={120} required /></label>
        {!channel?.phoneNumber ? <label>Número de WhatsApp
          <input name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+55 11 99999-9999" maxLength={30} required />
        </label> : null}
        {!channel ? <details className={channelStyles.advanced}>
          <summary>Identificação de sessão fornecida pela empresa</summary>
          <label>Identificação da sessão <input name="session" maxLength={80} autoComplete="off" /></label>
        </details> : null}
        <button type="submit" className={channelStyles.primary}>
          {busy === "save" ? "Salvando…" : channel ? "Salvar dados" : "Cadastrar número"}
        </button>
      </fieldset>
    </form>;
  }

  return <div className={`${channelStyles.page} ${styles.page}`}>
    <header className={channelStyles.header}>{returnLink}<h1>Meu WhatsApp de trabalho</h1></header>
    {banner ? <p className={banner.tone === "error" ? channelStyles.error : channelStyles.notice}
      role={banner.tone === "error" ? "alert" : "status"}>{banner.message}</p> : null}
    {directoryError ? <section className={channelStyles.empty}>
      <p role="alert">Não foi possível consultar seus números.</p>
      <button type="button" className={channelStyles.secondary} disabled={Boolean(busy)} onClick={() => void refresh()}>
        Tentar novamente
      </button>
    </section> : !directory ? <p className={channelStyles.empty} role="status">Consultando seus números…</p> : <>
      {missing ? <p className={channelStyles.notice} role="status">O número solicitado não está entre os seus canais.</p> : null}
      {pending ? <section className={channelStyles.empty}>
        <p>O cadastro do novo número aguarda confirmação.</p>
        <button type="button" className={channelStyles.secondary} disabled={Boolean(busy)} onClick={() => void refresh()}>
          Conferir cadastro
        </button>
      </section> : null}
      {selected && condition ? <section className={`${channelStyles.editor} ${styles.detail}`} aria-labelledby="work-number-title">
        {accounts.length > 1 ? <button type="button" className={channelStyles.textAction} disabled={Boolean(busy)}
          onClick={() => openAccount("")}><ArrowLeft size={16} aria-hidden="true" /> Meus números</button> : null}
        <header className={channelStyles.editorHeader}>
          <span aria-hidden="true"><BrandIcon id="whatsapp" size="md" /></span>
          <div><h2 id="work-number-title" tabIndex={-1} ref={detailHeading}>{selected.displayName || SETUP_NAME}</h2>
            <p>{selected.phoneNumber || "Número ainda não informado"}</p></div>
          <StateBadge {...(paused ? { label: "Atendimento pausado", tone: "neutral" as const } : condition)} />
        </header>
        {canPair ? <section className={channelStyles.session} aria-labelledby="work-connection-title">
          <h3 id="work-connection-title">{condition.tone === "success" ? "Conexão do aparelho" : "Conecte seu aparelho"}</h3>
          {condition.tone !== "success" || qrForChannel ? <p>No WhatsApp, abra Aparelhos conectados e toque em Conectar aparelho. Para escanear com este celular, mostre o código em outro aparelho.</p> : null}
          <div className={channelStyles.actions}>
            <button type="button" className={condition.tone === "success" ? channelStyles.secondary : channelStyles.primary}
              disabled={Boolean(busy)} onClick={() => void checkSession("qr")}>
              {expiredId === selected.id ? "Gerar outro QR Code" : "Gerar QR Code"}
            </button>
            <button type="button" className={condition.tone === "success" ? channelStyles.primary : channelStyles.secondary}
              disabled={Boolean(busy)} onClick={() => void checkSession("status")}>Verificar conexão</button>
          </div>
          {busy === "status" || busy === "qr" ? <p role="status">Consultando o WhatsApp…</p> : null}
          {sessionResult && (expiredId !== selected.id || !sessionResult.qr) ? <div role="status">
            <StateBadge label={sessionResult.label} tone={sessionResult.tone} />
            {sessionResult.message ? <p>{sessionResult.message}</p> : null}
          </div> : null}
          {expiredId === selected.id ? <p role="status">O QR Code expirou. Gere outro ou verifique a conexão se você já escaneou.</p> : null}
          {qrForChannel ? <>
            {qrForChannel.kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qrForChannel.value} alt="QR Code para conectar o WhatsApp" className={channelStyles.qr}
                onError={() => {
                  setQr(current => current === qrForChannel ? null : current);
                  setBanner({ tone: "error", message: "A imagem do QR Code não carregou. Tente gerar novamente." });
                }} />
            ) : <pre className={channelStyles.qrText}>{qrForChannel.value}</pre>}
            <p>O código aparece por até 90 segundos. Depois de escanear, selecione Verificar conexão.</p>
          </> : null}
          {(returnHref && (condition.tone === "success" || sessionResult?.tone === "success")) ?
            <Link href={returnHref} className={channelStyles.textAction}>Retomar atendimento</Link> : null}
        </section> : canEdit ? <section className={channelStyles.session}>
          <p>Ative o atendimento deste número na Cyprian para conferir o vínculo do aparelho.</p>
          <div><button type="button" className={channelStyles.primary} disabled={Boolean(busy)}
            onClick={() => void changePause(false)}>{busy === "resume" ? "Ativando…" : paused ? "Retomar atendimento neste número" : "Ativar atendimento neste número"}</button></div>
        </section> : <p className={channelStyles.notice}>Peça à administração da empresa para revisar a conexão deste número.</p>}
        {canEdit ? <>
          <details className={channelStyles.advanced} key={selected.id}>
            <summary>Dados do canal</summary>
            {accountForm(selected)}
          </details>
          {!paused ? <details className={channelStyles.advanced}>
            <summary>Pausar atendimento</summary>
            <p className={styles.hint}>Para desvincular o aparelho, remova a conexão em Aparelhos conectados no WhatsApp.</p>
            <button type="button" className={channelStyles.secondary} disabled={Boolean(busy)}
              onClick={() => void changePause(true)}>{busy === "pause" ? "Pausando…" : "Pausar este número"}</button>
          </details> : null}
        </> : null}
      </section> : accounts.length ? <section aria-labelledby="work-list-title">
        <h2 className={styles.listTitle} id="work-list-title">Meus números</h2>
        <ul className={styles.numbers}>{accounts.map(account => <li key={account.id}>
          <button type="button" disabled={Boolean(busy)} onClick={() => openAccount(account.id)}>
            <span><strong>{account.displayName || SETUP_NAME}</strong><small>{account.phoneNumber}</small></span>
            <StateBadge {...workWhatsAppCondition(account)} /><ChevronRight size={16} aria-hidden="true" />
          </button>
        </li>)}</ul>
      </section> : !missing && !pending ? <section className={channelStyles.editor} aria-labelledby="work-new-title">
        <h2 className={styles.listTitle} id="work-new-title">Conecte seu número</h2>
        {managedAvailable ? <>
          <p className={styles.hint}>Cadastre o número que você usa para atender. Depois, conecte seu aparelho por QR Code.</p>
          {accountForm()}
        </> : <p className={styles.hint}>A empresa ainda precisa preparar a conexão por QR Code. Peça ajuda a quem administra o WhatsApp da empresa.</p>}
      </section> : missing && !pending ? <button type="button" className={channelStyles.secondary} onClick={() => openAccount("")}>
        Voltar aos meus números
      </button> : null}
    </>}
  </div>;
}
