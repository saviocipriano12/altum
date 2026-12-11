import { normalizeConnectionStatus } from "@/app/lib/server/integration-oauth";
import { hasStoredSecret } from "@/app/lib/server/secret-crypto";
import { isOfficialWhatsAppProvider } from "@/app/lib/server/whatsapp-channel";
import { commercialRecordId } from "@/lib/client-commercial-navigation";

const messagingTypes = new Set(["whatsapp", "instagram", "messenger"]);
const disconnected = new Set(["disconnected", "offline", "degraded", "error", "reauth_required", "revoked"]);
const awaitingAuthorization = new Set(["auth_pending", "connecting", "qr_required"]);

function text(value: unknown, max = 400) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function isExternalMessagingChannel(type: string) {
  return messagingTypes.has(type);
}

export function isMessagingChannelOperational(channel: Record<string, unknown>) {
  return isExternalMessagingChannel(text(channel.type, 40).toLowerCase()) &&
    text(channel.status, 40).toLowerCase() === "active" &&
    ["ready", "connected"].includes(text(channel.connectionStatus, 40).toLowerCase()) &&
    channel.inboundReady === true && channel.outboundReady === true && channel.routingReady === true &&
    (channel.channelScope === "personal" || channel.distributionEnabled !== false);
}

export function whatsappDeliveryCheckPhoneId(channel: Record<string, unknown>, readiness: { inboundReady: boolean; outboundReady: boolean }) {
  if (channel.type !== "whatsapp" || channel.channelScope === "personal" ||
    !isOfficialWhatsAppProvider(text(channel.provider, 80)) || !readiness.inboundReady || !readiness.outboundReady) return null;
  return commercialRecordId(channel.phoneNumberId);
}

export function readChannelConnectionStatus(value: unknown) {
  const status = text(value, 40).toLowerCase();
  return disconnected.has(status) || awaitingAuthorization.has(status) ? status : normalizeConnectionStatus(status);
}

export function projectTenantChannelReadiness(data: Record<string, unknown>, options: {
  metaWebhookConfigured: boolean;
  googleAdsConfigured?: boolean;
}) {
  const type = text(data.type, 60).toLowerCase();
  const status = text(data.status, 40).toLowerCase() || "draft";
  const active = status === "active";
  const metadata = data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
    ? data.metadata as Record<string, unknown> : {};
  const messaging = isExternalMessagingChannel(type);
  const externalAccount = Boolean(text(data.externalAccountId, 180));
  const metaMapping = externalAccount || Boolean(text(data.pageId, 180));
  const phoneMapped = Boolean(text(data.phoneNumberId, 180));
  const hasAccessToken = hasStoredSecret(data.accessToken);
  const hasRefreshToken = hasStoredSecret(data.refreshToken);
  const usesGlobalMetaWebhook = (type === "instagram" || type === "messenger" || type === "meta_ads") &&
    text(metadata.oauthManaged, 20).toLowerCase() === "true" && options.metaWebhookConfigured;
  const hasVerifyToken = Boolean(text(data.verifyToken) || text(metadata.verifyToken) || text(metadata.webhookVerifyToken)) || usesGlobalMetaWebhook;
  const hasAppSecret = hasStoredSecret(data.appSecret) || Boolean(text(metadata.appSecret)) || usesGlobalMetaWebhook;
  const serverReady = type !== "google_ads" || options.googleAdsConfigured === true;
  let inboundReady = false;
  let outboundReady = false;
  let syncReady = false;

  if (active) {
    if (type === "whatsapp") {
      if (isOfficialWhatsAppProvider(text(data.provider, 80))) {
        inboundReady = phoneMapped && hasVerifyToken && hasAppSecret;
        outboundReady = phoneMapped && hasAccessToken;
      } else {
        const gateway = Boolean(text(metadata.gatewayEndpoint) || text(metadata.endpointUrl) || text(metadata.apiBaseUrl) || text(metadata.webhookUrl));
        inboundReady = gateway;
        outboundReady = gateway && hasAccessToken;
      }
    } else if (type === "instagram" || type === "messenger") {
      inboundReady = metaMapping && hasVerifyToken && hasAppSecret;
      outboundReady = metaMapping && hasAccessToken;
    } else if (type === "meta_ads") {
      inboundReady = hasAccessToken && metaMapping && hasVerifyToken && hasAppSecret;
      syncReady = hasAccessToken && externalAccount;
    } else if (type === "google_ads") {
      syncReady = serverReady && externalAccount && (hasRefreshToken || hasAccessToken);
    }
  }

  let connectionStatus = readChannelConnectionStatus(data.connectionStatus);
  if (active && connectionStatus === "draft") {
    if (type === "instagram" || type === "messenger") {
      if (text(data.lastError)) connectionStatus = "webhook_pending";
      else if (inboundReady && outboundReady) connectionStatus = "ready";
      else if (metaMapping && hasAccessToken) connectionStatus = "webhook_pending";
    } else if (type === "whatsapp") {
      if (inboundReady && outboundReady) connectionStatus = "ready";
      else if (outboundReady) connectionStatus = "webhook_pending";
    } else if (type === "meta_ads") {
      if (syncReady && inboundReady) connectionStatus = "ready";
      else if (syncReady || (hasAccessToken && metaMapping)) connectionStatus = "connected";
    } else if (type === "google_ads") {
      if (syncReady) connectionStatus = "ready";
      else if ((hasRefreshToken || hasAccessToken) && metaMapping) connectionStatus = "connected";
    }
  }

  const outboundConfigured = outboundReady;
  if (messaging) {
    if (disconnected.has(connectionStatus) || awaitingAuthorization.has(connectionStatus)) {
      inboundReady = false;
      outboundReady = false;
    } else if (connectionStatus === "webhook_pending") {
      inboundReady = false;
    }
  }

  return {
    type, status, connectionStatus, hasAccessToken, hasRefreshToken, hasVerifyToken, hasAppSecret, serverReady,
    inboundReady, outboundReady, outboundConfigured, syncReady, routingReady: type === "meta_ads" ? inboundReady : inboundReady && outboundReady,
    requiresWebhook: messaging || type === "meta_ads",
    requiresExternalMapping: type !== "whatsapp" && (messaging || type === "meta_ads" || type === "google_ads"),
  };
}
