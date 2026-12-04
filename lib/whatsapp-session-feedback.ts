export const WHATSAPP_QR_DISPLAY_MS = 90_000;

type SessionFeedback = {
  label: string;
  tone: "success" | "warning" | "danger";
  message: string;
  qr: { kind: "image" | "text"; value: string } | null;
};

export function whatsappSessionFeedback(action: "status" | "qr", response: {
  ok: boolean;
  data?: unknown;
}): SessionFeedback {
  const { data } = response;
  const payload = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown> : {};
  const status = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
  const message = typeof payload.message === "string" ? payload.message.trim() : "";
  const qr = typeof payload.qr === "string" ? payload.qr.trim() : "";

  if (status === "unavailable") {
    return { label: "Consulta indisponível", tone: "warning", qr: null,
      message: message || "Não foi possível consultar a conexão do WhatsApp agora." };
  }
  if (!response.ok || payload.ok === false || status === "error") {
    const error = typeof payload.error === "string" ? payload.error.trim() : "";
    return { label: "Falha na consulta", tone: "danger", qr: null,
      message: error || message || "Não foi possível consultar a sessão do WhatsApp. Tente novamente." };
  }
  if (status === "connected") {
    return { label: "Conectado", tone: "success", qr: null,
      message: message || (action === "qr" ? "Este número já está conectado ao WhatsApp." : "") };
  }
  if (status === "not_configured") {
    return { label: "Indisponível", tone: "warning", qr: null,
      message: message || "Este canal ainda não oferece a consulta solicitada." };
  }
  if (action === "qr" && qr) {
    if (/^(?:https?:\/\/|data:image\/[^;,]+;base64,)/i.test(qr)) {
      return { label: "Pareamento pendente", tone: "warning", qr: { kind: "image", value: qr }, message: "" };
    }
    return { label: "Pareamento pendente", tone: "warning", qr: { kind: "text", value: qr },
      message: "O provedor retornou um código em texto. Se precisar escanear, tente gerar a imagem novamente." };
  }
  if (status === "connecting") {
    return { label: "Conectando", tone: "warning", qr: null,
      message: message || (action === "qr" ? "A sessão está iniciando. Aguarde alguns segundos e tente gerar o QR novamente." : "") };
  }
  return {
    label: status === "disconnected" ? "Desconectado" : status === "qr_required" ? "Pareamento pendente" : "Status indisponível",
    tone: "warning", qr: null,
    message: message || (action === "qr"
      ? "O provedor ainda não retornou o QR. Tente gerar novamente."
      : status === "qr_required" ? "Gere o QR para parear este número." : ""),
  };
}
