"use client";

import { useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { browserAlertSettingsEvent, isAlertPromptDismissed, updateBrowserAlertSettings } from "@/lib/client-alert-preferences";
import { useClienteShell } from "../components/cliente-shell";
import { CrmButton } from "../components/crm-workspace";
import styles from "./account.module.css";

type Permission = NotificationPermission | "checking" | "unsupported";

const permissionLabels: Record<Permission, string> = {
  checking: "Verificando disponibilidade…",
  unsupported: "Alertas do navegador indisponíveis neste dispositivo.",
  default: "O navegador ainda precisa da sua permissão.",
  denied: "Alertas bloqueados. Permita notificações nas configurações deste site no navegador.",
  granted: "O navegador permite alertas da Cyprian.",
};

export function AccountPreferences() {
  const { tenant } = useClienteTenant();
  const { theme, setTheme, density, setDensity } = useClienteShell();
  const [permission, setPermission] = useState<Permission>("checking");
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const inFlight = useRef(false);

  useEffect(() => {
    function sync(event?: Event) {
      setPermission("Notification" in window ? Notification.permission : "unsupported");
      const changed = event instanceof CustomEvent ? event.detail : undefined;
      setDismissed(typeof changed === "boolean" ? changed : isAlertPromptDismissed());
    }
    sync();
    window.addEventListener("focus", sync);
    window.addEventListener("storage", sync);
    window.addEventListener(browserAlertSettingsEvent, sync);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("storage", sync);
      window.removeEventListener(browserAlertSettingsEvent, sync);
    };
  }, []);

  async function perform(action: "allow" | "test") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setResult("");
    try {
      if (action === "allow") {
        await Notification.requestPermission();
        updateBrowserAlertSettings();
      } else {
        const response = await authedFetch(`/api/client-portal/push/test?tenantId=${encodeURIComponent(tenant?.tenantId || "")}`,
          { method: "POST", signal: AbortSignal.timeout(12_000) });
        const payload = await response.json() as { result?: { sent?: number }; retryAfterSeconds?: number };
        if (response.status === 429) {
          setResult(`Tente novamente em ${payload.retryAfterSeconds || 60} segundos.`);
        } else if (!response.ok) {
          setResult("O serviço de notificações está indisponível no momento. Os avisos do painel continuam disponíveis.");
        } else {
          setResult((payload.result?.sent ?? 0) > 0 ? "O teste foi enviado aos dispositivos inscritos na sua conta."
            : "Nenhum dispositivo inscrito recebeu o teste. Confira a permissão do navegador e tente novamente.");
        }
      }
    } catch {
      setResult(action === "allow" ? "Não foi possível abrir o pedido de permissão. Confira as configurações deste site."
        : "Não foi possível confirmar o teste. Verifique sua conexão e tente novamente.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className={styles.groups}>
      <section className={styles.group} aria-labelledby="account-appearance">
        <h3 id="account-appearance">Aparência</h3>
        <p>As escolhas abaixo valem para este navegador.</p>
        <label className={styles.row}>
          <span>Aparência <small className="block text-[var(--cliente-text-muted)]">Tema claro ou escuro</small></span>
          <select value={theme} onChange={event => setTheme(event.target.value === "dark" ? "dark" : "light")}>
            <option value="light">Clara</option><option value="dark">Escura</option>
          </select>
        </label>
        <label className={styles.row}>
          <span>Espaçamento <small className="block text-[var(--cliente-text-muted)]">Ajusta a distância entre elementos do painel.</small></span>
          <select value={density} onChange={event => setDensity(event.target.value === "compact" ? "compact" : "comfortable")}>
            <option value="comfortable">Confortável</option><option value="compact">Compacto</option>
          </select>
        </label>
      </section>
      <section className={styles.group} aria-labelledby="account-alerts">
        <h3 id="account-alerts">Notificações</h3>
        <p role="status">{permissionLabels[permission]}</p>
        <p>Os avisos da operação continuam disponíveis no painel.</p>
        <div className={`${styles.actions} mt-3`}>
          {permission === "default" ? <CrmButton type="button" disabled={busy} onClick={() => void perform("allow")}>
            {busy ? "Aguardando…" : "Permitir alertas neste navegador"}
          </CrmButton> : null}
          {permission === "granted" ? <CrmButton type="button" disabled={busy} onClick={() => void perform("test")}>
            {busy ? "Testando…" : "Enviar alerta de teste"}
          </CrmButton> : null}
        </div>
        <label className="mt-1 flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={dismissed} onChange={event => updateBrowserAlertSettings(event.target.checked)} />
          Ocultar sugestões para ativar alertas
        </label>
        {result ? <p role="status">{result}</p> : null}
      </section>
      <div className={styles.actions}>
        <CrmButton type="button" onClick={() => {
          setTheme("light");
          setDensity("comfortable");
          updateBrowserAlertSettings(false);
          setResult("Preferências deste navegador restauradas.");
        }}>Restaurar preferências padrão</CrmButton>
      </div>
    </div>
  );
}
