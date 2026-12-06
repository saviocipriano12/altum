import { FieldValue } from "firebase-admin/firestore";
import { decryptSecret } from "@/app/lib/server/secret-crypto";
import { getMetaEnv } from "@/app/lib/server/integration-oauth";
import { isOfficialWhatsAppProvider, whatsappChannelFromSnapshot } from "@/app/lib/server/whatsapp-channel";
import type { SupportConnectionResult, SupportConnectionState } from "@/lib/client-support";
import { subscribeMetaPageWebhook, verifyMetaAccessToken } from "./health";

function outcome(state: SupportConnectionState, canRepair = false): SupportConnectionResult {
  return { state, canRepair };
}

async function readMessageSubscription(input: { pageId: string; appId: string; token: string; graphVersion: string }) {
  const query = new URLSearchParams({ fields: "id,subscribed_fields", limit: "100" });
  const url = `https://graph.facebook.com/${input.graphVersion}/${encodeURIComponent(input.pageId)}/subscribed_apps?${query}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${input.token}` }, cache: "no-store", signal: AbortSignal.timeout(8_000),
  });
  const payload = await response.json().catch(() => null) as {
    data?: Array<{ id?: string; subscribed_fields?: string[] }>; paging?: { next?: string };
  } | null;
  if (!response.ok || !Array.isArray(payload?.data)) return null;
  const app = payload.data.find(item => item?.id === input.appId);
  if (!app) return payload.paging?.next ? null : [];
  return Array.isArray(app.subscribed_fields) ? app.subscribed_fields : null;
}

/** Diagnose a single previously authorized channel. Only an explicit repair may change its provider or saved status. */
export async function checkSupportChannelConnection(snapshot: FirebaseFirestore.DocumentSnapshot, repair: boolean): Promise<SupportConnectionResult> {
  const channel = snapshot.data();
  if (!channel || channel.status === "inactive" || channel.connectionStatus === "revoked") return outcome("paused");
  const type = channel.type;
  const { appId, graphVersion } = getMetaEnv();
  let repairRequested = false;
  try {
    if (type === "whatsapp") {
      if (!isOfficialWhatsAppProvider(channel.provider)) return outcome("use_channel_settings");
      const official = whatsappChannelFromSnapshot(snapshot);
      if (!official) return outcome("reconnect");
      const check = await verifyMetaAccessToken(official.accessToken, graphVersion);
      return outcome(check.ok && check.identity ? "credential_ok" : check.authorizationRequired ? "reconnect" : "unavailable");
    }
    if (type !== "instagram" && type !== "messenger") return outcome("use_channel_settings");
    const token = decryptSecret(channel.accessToken).trim();
    const pageId = typeof channel.pageId === "string" ? channel.pageId.trim() : "";
    if (!token || !/^\d{1,40}$/.test(pageId)) return outcome("reconnect");
    const check = await verifyMetaAccessToken(token, graphVersion);
    if (!check.ok) return outcome(check.authorizationRequired ? "reconnect" : "unavailable");
    if (!check.identity) return outcome("unavailable");
    if (check.identity !== pageId) return outcome("reconnect");
    if (!/^\d{1,40}$/.test(appId)) return outcome("credential_ok");

    const input = { pageId, appId, token, graphVersion };
    const fields = await readMessageSubscription(input);
    if (fields === null) return outcome("credential_ok");
    const current = fields.includes("messages");
    const managed = channel.metadata?.oauthManaged === "true" || channel.metadata?.oauthManaged === true;
    if (current && (channel.connectionStatus === "ready" || !managed)) return outcome("receiving");
    if (!repair || !managed) return outcome(current ? "status_outdated" : "webhook_missing", managed);

    const latest = await snapshot.ref.get();
    if (!snapshot.updateTime || !latest.updateTime?.isEqual(snapshot.updateTime)) return outcome("changed");
    repairRequested = true;
    if (!current) {
      const result = await subscribeMetaPageWebhook({
        channelType: type, pageId, pageToken: token, graphVersion,
        preserveFields: ["messages", ...fields.filter(field => typeof field === "string" && /^[a-z_0-9]{1,100}$/i.test(field))],
      });
      if (!result.ok || !(await readMessageSubscription(input))?.includes("messages")) return outcome("repair_unconfirmed");
    }
    await snapshot.ref.update({
      connectionStatus: "ready", lastError: "", lastHealthCheckAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    }, { lastUpdateTime: snapshot.updateTime });
    return outcome("repaired");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error.code === 5 || error.code === 9)) return outcome("changed");
    return outcome(repairRequested ? "repair_unconfirmed" : "unavailable");
  }
}
