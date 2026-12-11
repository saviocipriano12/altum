"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Instagram, Loader2, MessageCircle, QrCode, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { canManageInboxQrChannel, canPairInboxChannel, inboxChannelSettingsHref, isInboxChannelConnected, type InboxConnectChannel } from "@/lib/inbox-channel-setup";
import { COMPANY_CHANNELS_PATH, rememberChannelProviderReturn } from "@/lib/channel-provider-return";
import { WHATSAPP_QR_DISPLAY_MS, whatsappSessionFeedback } from "@/lib/whatsapp-session-feedback";
import styles from "./conversations.module.css";

type Props = {
  tenantId: string;
  userId: string;
  channels: InboxConnectChannel[];
  channelsLoading: boolean;
  managedQrAvailable: boolean;
  whatsAppAllowed: boolean;
  canManageChannels: boolean;
  canManagePersonalChannel: boolean;
  initialChannelId?: string;
  chatId?: string | null;
  onClose: () => void;
  onConnected: () => Promise<void>;
};

type SessionPayload = { status?: string; qr?: string; error?: string; message?: string };
type Polling = "auto" | "manual" | "stopped";
const NEW_CHANNEL = "new";
const RECOVER_CHANNEL = "recover";
const CHECK_INTERVAL = 5000;

function getPendingSetup(key: string) {
  try { return sessionStorage.getItem(key) || ""; }
  catch { return ""; }
}

function savePendingSetup(key: string, pending: string) {
  try {
    if (pending) sessionStorage.setItem(key, pending);
    else sessionStorage.removeItem(key);
  } catch { /* The open dialog still tracks the attempt. */ }
}

export function InboxConnectDialog({
  tenantId, userId, channels, channelsLoading, managedQrAvailable, whatsAppAllowed, canManageChannels, canManagePersonalChannel, initialChannelId,
  chatId, onClose, onConnected,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const actionInProgress = useRef(false);
  const sessionSetup = useRef("");
  const pendingKey = JSON.stringify(["cyprian-whatsapp-setup", tenantId, userId]);
  const [pendingSetup, setPendingSetup] = useState(() => getPendingSetup(pendingKey));
  const [recoveryMissing, setRecoveryMissing] = useState(false);
  const [step, setStep] = useState<"choose" | "whatsapp">(initialChannelId ? "whatsapp" : "choose");
  const [selectedTarget, setSelectedTarget] = useState(initialChannelId || "");
  const [displayName, setDisplayName] = useState(canManageChannels ? "WhatsApp Comercial" : "Meu WhatsApp");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [sessionChannelId, setSessionChannelId] = useState("");
  const [qr, setQr] = useState("");
  const [qrDeadline, setQrDeadline] = useState(0);
  const [polling, setPolling] = useState<Polling>("stopped");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [connected, setConnected] = useState(false);
  const [resumeLink, setResumeLink] = useState<{ path: string; href: string; copied: boolean } | null>(null);

  const canConnectQr = whatsAppAllowed && (canManageChannels || canManagePersonalChannel);
  const permission = { userId, canManageChannels, canManagePersonalChannel };
  const qrChannels = channels.filter((channel) => canPairInboxChannel(channel, permission));
  const existingTarget = qrChannels.find((channel) => channel.id === selectedTarget);
  const recoverySelected = selectedTarget === RECOVER_CHANNEL && !!pendingSetup;
  const addingChannel = selectedTarget === NEW_CHANNEL && !sessionChannelId;
  const hasQrChoices = qrChannels.length > 0 || managedQrAvailable || !!pendingSetup || !!sessionChannelId;
  const availableTarget = Boolean(sessionChannelId || existingTarget || recoverySelected || (addingChannel && managedQrAvailable && !pendingSetup));
  const pairingChannelId = sessionChannelId || existingTarget?.id;
  const channelSettings = { personal: !canManageChannels, channelId: pairingChannelId };
  const settingsHref = inboxChannelSettingsHref(tenantId, chatId, channelSettings);
  const pairingHref = inboxChannelSettingsHref(tenantId, null, channelSettings);
  const pairingLinkResult = resumeLink?.path === pairingHref ? resumeLink : null;

  const confirmConnection = useCallback(() => {
    if (sessionSetup.current) {
      savePendingSetup(pendingKey, "");
      setPendingSetup("");
    }
    setPolling("stopped");
    setQrDeadline(0);
    setQr("");
    setConnected(true);
    void onConnected();
  }, [onConnected, pendingKey]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const controller = new AbortController();
    requestRef.current = controller;
    dialog?.showModal();
    return () => { controller.abort(); dialog?.close(); };
  }, []);

  useEffect(() => {
    if (!qrDeadline) return;
    const timer = setTimeout(() => {
      setQr("");
      setQrDeadline(0);
      setPolling("stopped");
      setNotice("O tempo de leitura do QR Code terminou. Verifique a conexão ou gere outro código.");
    }, Math.max(0, qrDeadline - Date.now()));
    return () => clearTimeout(timer);
  }, [qrDeadline]);

  useEffect(() => {
    if (polling === "stopped" || !sessionChannelId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;

    const poll = async () => {
      try {
        const response = await authedFetch(
          "/api/tenant/" + tenantId + "/channels/" + encodeURIComponent(sessionChannelId) + "/whatsapp-session?action=status",
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) },
        );
        const payload = await response.json() as SessionPayload;
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(payload.message || payload.error || "Não foi possível verificar a conexão.");
        failures = 0;
        if (payload.status === "connected") {
          confirmConnection();
          return;
        }
        if (["error", "not_configured"].includes(payload.status || "")) {
          setPolling("stopped");
          setQrDeadline(0);
          setQr("");
          setNotice("");
          setError("A conexão não foi concluída. Gere outro QR Code ou revise este canal nas configurações.");
          return;
        }
        if (polling === "manual") {
          setPolling("stopped");
          setNotice(qrDeadline ? "O WhatsApp ainda aguarda o escaneamento." : "O WhatsApp ainda não confirmou a conexão. Gere um novo QR Code para continuar.");
          return;
        }
      } catch (caught) {
        if (controller.signal.aborted) return;
        failures += 1;
        if (polling === "manual" || failures >= 3) {
          setPolling("stopped");
          setError(caught instanceof DOMException && caught.name === "TimeoutError"
            ? "A verificação demorou. Use Verificar conexão para tentar de novo."
            : caught instanceof Error ? caught.message : "Não foi possível verificar a conexão.");
          return;
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, CHECK_INTERVAL);
    };
    timer = setTimeout(poll, polling === "manual" ? 0 : CHECK_INTERVAL);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionChannelId, tenantId, confirmConnection, polling, qrDeadline]);

  function resetQr() {
    setPolling("stopped");
    setQrDeadline(0);
    setQr("");
    setError("");
    setNotice("");
    setResumeLink(null);
    setRecoveryMissing(false);
  }

  async function copyPairingLink() {
    const href = new URL(pairingHref, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(href);
      setResumeLink({ path: pairingHref, href, copied: true });
    } catch {
      setResumeLink({ path: pairingHref, href, copied: false });
    }
  }

  async function generateQr(event: FormEvent) {
    event.preventDefault();
    if (actionInProgress.current || !canConnectQr || !availableTarget) return;
    if (addingChannel && (!displayName.trim() || !/^\+?[\d\s().-]+$/.test(phoneNumber.trim()) ||
        !/^\d{8,15}$/.test(phoneNumber.replace(/\D/g, "")))) {
      setError("Informe o nome do canal e um número de WhatsApp com DDD.");
      return;
    }
    actionInProgress.current = true;
    setBusy(true);
    resetQr();
    const lifetime = requestRef.current?.signal;
    if (!lifetime) { actionInProgress.current = false; setBusy(false); return; }

    let id = sessionChannelId || existingTarget?.id;
    if (!sessionChannelId) {
      sessionSetup.current = existingTarget?.metadata?.sessionId === pendingSetup ? pendingSetup : "";
    }
    try {
      if (!id && recoverySelected) {
        const response = await authedFetch("/api/tenant/" + tenantId + "/channels", {
          signal: AbortSignal.any([lifetime, AbortSignal.timeout(15_000)]),
        });
        const payload = await response.json() as { items?: InboxConnectChannel[]; error?: string };
        if (!response.ok || !Array.isArray(payload.items)) {
          throw new Error(payload.error || "Não foi possível consultar o cadastro. Tente verificar novamente.");
        }
        const recovered = payload.items.find((channel) => channel.metadata?.sessionId === pendingSetup &&
          canManageInboxQrChannel(channel, permission));
        if (!recovered) {
          setRecoveryMissing(true);
          throw new Error("O cadastro ainda não apareceu na lista. Consulte novamente se ele acabou de ser iniciado.");
        }
        id = recovered.id;
        sessionSetup.current = pendingSetup;
        if (isInboxChannelConnected(recovered)) {
          setSessionChannelId(id);
          setPolling("manual");
          return;
        }
      }
      if (!id) {
        const newSetup = "cyprian-" + crypto.randomUUID();
        sessionSetup.current = newSetup;
        savePendingSetup(pendingKey, newSetup);
        setPendingSetup(newSetup);
        const response = await authedFetch("/api/tenant/" + tenantId + "/channels", {
          method: "POST", signal: AbortSignal.any([lifetime, AbortSignal.timeout(25_000)]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "whatsapp", provider: "evolution", displayName: displayName.trim(), phoneNumber: phoneNumber.trim(),
            status: "active", channelScope: canManageChannels ? "shared" : "personal",
            ownerUserId: canManageChannels ? undefined : userId, metadata: { sessionId: newSetup },
          }),
        });
        const payload = await response.json() as { channelId?: string; error?: string };
        if (!response.ok || !payload.channelId) {
          if ([400, 401, 403, 409, 422, 429].includes(response.status)) {
            savePendingSetup(pendingKey, "");
            setPendingSetup("");
            sessionSetup.current = "";
          }
          throw new Error(payload.error || "Não foi possível confirmar o cadastro do WhatsApp.");
        }
        id = payload.channelId;
      }
      if (lifetime.aborted) return;
      setSessionChannelId(id);
      const response = await authedFetch(
        "/api/tenant/" + tenantId + "/channels/" + encodeURIComponent(id) + "/whatsapp-session?action=qr",
        { signal: AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]) }
      );
      const payload = await response.json() as SessionPayload;
      if (lifetime.aborted) return;
      if (!response.ok) throw new Error(payload.message || payload.error || "Não foi possível gerar o QR Code.");
      if (payload.status === "connected") {
        confirmConnection();
        return;
      }
      const feedback = whatsappSessionFeedback("qr", { ok: response.ok, data: payload });
      if (feedback.qr?.kind !== "image") {
        throw new Error(feedback.message || "O QR Code ainda não está disponível. Tente gerar novamente.");
      }
      setQr(feedback.qr.value);
      setQrDeadline(Date.now() + WHATSAPP_QR_DISPLAY_MS);
      setPolling("auto");
    } catch (caught) {
      if (lifetime.aborted) return;
      if (!id && addingChannel && sessionSetup.current) setSelectedTarget(RECOVER_CHANNEL);
      setError(caught instanceof DOMException && caught.name === "TimeoutError"
        ? "A confirmação demorou. Retome o cadastro ou verifique a conexão antes de gerar um novo código."
        : caught instanceof TypeError
          ? "A resposta não chegou. Verifique a conexão ou localize o cadastro para continuar."
        : caught instanceof Error ? caught.message : "Não foi possível conectar. Tente novamente.");
    } finally {
      actionInProgress.current = false;
      if (!lifetime.aborted) setBusy(false);
    }
  }

  async function connectMeta(channelType: "instagram" | "messenger") {
    if (actionInProgress.current || !canManageChannels) return;
    actionInProgress.current = true;
    setBusy(true);
    setError("");
    const signal = requestRef.current?.signal;
    try {
      const response = await authedFetch("/api/integrations/meta/start", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, channelType, redirectPath: COMPANY_CHANNELS_PATH }),
      });
      const payload = await response.json() as { authUrl?: string; error?: string };
      if (signal?.aborted) return;
      if (!response.ok || !payload.authUrl) throw new Error(payload.error || "Não foi possível iniciar a conexão com a Meta.");
      const url = new URL(payload.authUrl);
      if (url.protocol !== "https:") throw new Error("Endereço de autorização inválido.");
      const context = new URLSearchParams({ tenantId, connect: channelType });
      if (chatId) context.set("returnChatId", chatId);
      rememberChannelProviderReturn(tenantId, userId, "meta", context);
      window.location.assign(url.href);
    } catch (caught) {
      if (!signal?.aborted) {
        setError(caught instanceof Error ? caught.message : "Falha ao conectar à Meta.");
        setBusy(false);
      }
    } finally { actionInProgress.current = false; }
  }

  const title = connected ? "WhatsApp conectado" : step === "whatsapp" ? "Conectar WhatsApp" : "Canais de atendimento";

  return (
    <dialog
      ref={dialogRef}
      className={styles.connectDialog}
      aria-labelledby="inbox-connect-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
      }}
    >
      <div className={styles.connectHeader}>
        <h2 id="inbox-connect-title">{title}</h2>
        <button type="button" onClick={onClose} className={styles.iconButton} aria-label="Fechar conexão de canais"><X size={20} /></button>
      </div>
      {error && <p role="alert" className={styles.connectionError}>{error}</p>}
      {connected ? (
        <div className={styles.connectSuccess}>
          <CheckCircle2 size={40} />
          <p role="status">A conexão foi confirmada. As novas mensagens vão aparecer na fila.</p>
          <button type="button" className={styles.primaryButton} onClick={onClose}>{chatId ? "Voltar à conversa" : "Voltar às conversas"}</button>
        </div>
      ) : step === "choose" ? (
        <div className={styles.channelChoices}>
          {canConnectQr && <button type="button" disabled={busy} onClick={() => { setError(""); setStep("whatsapp"); }}>
            <span className={styles.whatsappMark}><QrCode size={24} /></span><span><strong>WhatsApp por QR Code</strong><small>Conecte um número ou retome a conexão.</small></span>
          </button>}
          {canManageChannels && <>
            <button type="button" onClick={() => void connectMeta("instagram")} disabled={busy}><span className={styles.instagramMark}><Instagram size={24} /></span><span><strong>Instagram</strong><small>Autorize a conta pela Meta.</small></span></button>
            <button type="button" onClick={() => void connectMeta("messenger")} disabled={busy}><span className={styles.metaMark}><MessageCircle size={24} /></span><span><strong>Facebook Messenger</strong><small>Autorize as mensagens da sua página.</small></span></button>
            <Link href={settingsHref}><span className={styles.metaMark}><MessageCircle size={24} /></span><span><strong>WhatsApp oficial e outros canais</strong><small>Abra as configurações de canais da empresa.</small></span></Link>
          </>}
          {!canManageChannels && !canConnectQr && <p className={styles.permissionNotice}>Peça a um administrador da empresa para conectar um canal.</p>}
          {busy && <p role="status" className={styles.hint}>Abrindo a autorização…</p>}
        </div>
      ) : (
        <>
          <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
            resetQr(); setSessionChannelId(""); setSelectedTarget(""); setStep("choose");
          }}><ArrowLeft size={15} /> Outros canais</button>
          {channelsLoading && !hasQrChoices ? (
            <p role="status" className={styles.connectIntro}>Consultando os canais da empresa…</p>
          ) : !hasQrChoices ? (
            <div className={styles.permissionNotice}>
              <p>A conexão por QR Code precisa estar disponível para sua empresa.</p>
              <Link href={settingsHref}>Abrir configurações do WhatsApp</Link>
            </div>
          ) : <>
            <p className={styles.connectIntro}>Use o celular do número escolhido para escanear o QR Code. Se você está usando esse mesmo celular, abra a Cyprian em um computador ou outro aparelho e mostre o código por lá.</p>
            <form onSubmit={generateQr} className={styles.connectForm}>
              <label>Qual WhatsApp você quer conectar?
                <select value={selectedTarget} disabled={busy || !!sessionChannelId} onChange={(event) => {
                  resetQr(); setSelectedTarget(event.target.value);
                }}>
                  <option value="">Selecione uma opção</option>
                  {qrChannels.map((channel) => <option value={channel.id} key={channel.id}>
                    {channel.displayName || "WhatsApp"}{channel.phoneNumber ? " · " + channel.phoneNumber : ""}
                  </option>)}
                  {pendingSetup && <option value={RECOVER_CHANNEL}>Retomar cadastro iniciado neste navegador</option>}
                  {(managedQrAvailable && !pendingSetup || selectedTarget === NEW_CHANNEL && sessionChannelId) &&
                    <option value={NEW_CHANNEL}>Adicionar um número</option>}
                </select>
              </label>
              {addingChannel && !pendingSetup && <>
                <label>Nome do canal<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} required maxLength={120} disabled={busy} /></label>
                <label>Número com DDD<input type="tel" autoComplete="tel" value={phoneNumber} onChange={(event) => setPhoneNumber(event.target.value)} placeholder="+55 11 99999-9999" required maxLength={80} disabled={busy} /></label>
                <p className={styles.hint}>{canManageChannels ? "A equipe com acesso poderá atender por este número." : "Este número ficará vinculado ao seu usuário."}</p>
              </>}
              <button type="submit" className={styles.primaryButton} disabled={busy || polling === "manual" || !availableTarget}>
                {busy ? <Loader2 size={18} className="animate-spin" /> : <QrCode size={18} />}
                {busy ? "Preparando conexão…" : recoverySelected && !sessionChannelId ? "Localizar cadastro" : qr ? "Gerar outro QR Code" : "Gerar QR Code"}
              </button>
            </form>
            {pairingChannelId && (
              <div className={styles.contextActions}>
                <button type="button" className={styles.secondaryButton} disabled={busy}
                  onClick={() => void copyPairingLink()}>Copiar link para outro aparelho</button>
                {pairingLinkResult?.copied && <span role="status" className={styles.hint}>Link copiado. Abra no outro aparelho e entre na sua conta.</span>}
                {pairingLinkResult && !pairingLinkResult.copied && <label className={styles.connectForm}>
                  Link para abrir no outro aparelho
                  <input readOnly value={pairingLinkResult.href} onFocus={event => event.currentTarget.select()} />
                </label>}
              </div>
            )}
          </>}
          {qr && <div className={styles.qrPanel}>
            {/* The provider returns a short-lived QR image URL. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr} alt="QR Code para conectar o WhatsApp" width={256} height={256} onError={() => {
              if (!qr) return;
              resetQr();
              setError("A imagem do QR Code não carregou. Gere outro código ou abra a configuração em outro aparelho.");
            }} />
            <p>No WhatsApp, abra <strong>Aparelhos conectados</strong>, toque em <strong>Conectar aparelho</strong> e leia o código.</p>
          </div>}
          {polling !== "stopped" && <p role="status" className={styles.hint}>
            {polling === "manual" ? "Verificando conexão…" : "Aguardando confirmação no WhatsApp…"}
          </p>}
          {notice && <p role="status" className={styles.connectIntro}>{notice}</p>}
          {sessionChannelId && polling === "stopped" && <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
            setError(""); setNotice(""); setPolling("manual");
          }}>Verificar conexão</button>}
          {recoveryMissing && managedQrAvailable && <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
            resetQr(); savePendingSetup(pendingKey, ""); setPendingSetup(""); setSelectedTarget(NEW_CHANNEL);
          }}>Começar novo cadastro</button>}
          {error && hasQrChoices && <Link href={settingsHref} className={styles.textButton}>Revisar canais nas configurações</Link>}
        </>
      )}
    </dialog>
  );
}
