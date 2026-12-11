import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageInboxQrChannel, canPairInboxChannel, inboxChannelNeedsAttention, inboxChannelReturnHref, inboxExternalConnections,
  inboxChannelSettingsHref, inboxChannelStatus, inboxThreadChannelIssue, resolveInboxChannelIdentity, takeInboxChannelProviderReturn, type InboxConnectChannel,
} from "../lib/inbox-channel-setup.ts";
import { COMPANY_CHANNELS_PATH, rememberChannelProviderReturn, restoreChannelProviderReturn } from "../lib/channel-provider-return.ts";
import { whatsappDeliveryTestHref } from "../lib/client-readiness-navigation.ts";

const base: InboxConnectChannel = {
  id: "personal",
  type: "whatsapp",
  provider: "evolution",
  status: "active",
  channelScope: "personal",
  ownerUserId: "seller",
  connectionStatus: "disconnected",
};
const personal = { userId: "seller", canManageChannels: false, canManagePersonalChannel: true };
const manager = { ...personal, canManageChannels: true };
const viewer = { ...personal, canManagePersonalChannel: false };

test("reconnection targets are scoped to the assigned WhatsApp and granted capability", () => {
  assert.equal(canPairInboxChannel(base, personal), true);
  assert.equal(canPairInboxChannel(base, viewer), false);
  assert.equal(canPairInboxChannel({ ...base, ownerUserId: "other-seller" }, personal), false);
  assert.equal(canPairInboxChannel({ ...base, channelScope: "shared" }, personal), false);
  assert.equal(canPairInboxChannel({ ...base, channelScope: "shared" }, manager), true);
  assert.equal(canPairInboxChannel({ ...base, provider: "evolution_api" }, manager), true);
  assert.equal(canPairInboxChannel({ ...base, provider: "meta_whatsapp" }, manager), false);
  assert.equal(canPairInboxChannel({ ...base, status: "inactive" }, manager), false);
  assert.equal(canPairInboxChannel({ ...base, connectionStatus: "ready" }, personal), false);
  assert.equal(canManageInboxQrChannel({ ...base, connectionStatus: "ready" }, personal), true);
});

test("the channel summary uses confirmed evidence and distinguishes pairing and repair", () => {
  assert.equal(inboxChannelStatus([]), "empty");
  assert.equal(inboxChannelStatus([{ id: "ads", type: "meta_ads", status: "active", connectionStatus: "ready" }]), "empty");
  assert.equal(inboxChannelStatus([base]), "needs_attention");
  assert.equal(inboxChannelStatus([{ ...base, connectionStatus: "ready", inboundReady: false }]), "needs_attention");
  assert.equal(inboxChannelStatus([{ ...base, connectionStatus: "auth_pending" }]), "waiting");
  assert.equal(inboxChannelStatus([{ ...base, connectionStatus: "webhook_pending" }]), "waiting");
  assert.equal(inboxChannelStatus([{ ...base, connectionStatus: "qr_required" }]), "waiting");
  assert.equal(inboxChannelStatus([{ ...base, status: "inactive", connectionStatus: "auth_pending" }]), "needs_attention");
  assert.equal(inboxChannelStatus([base, { ...base, id: "second", connectionStatus: "ready" }]), "connected");
  assert.equal(inboxChannelNeedsAttention(base), true);
  assert.equal(inboxChannelNeedsAttention({ ...base, connectionStatus: "ready", inboundReady: false }), false);
});

test("external connection issues are independent of the site chat and of working accounts", () => {
  const connections = inboxExternalConnections([
    { ...base, id: "site", type: "site_chat", connectionStatus: "ready" },
    { ...base, id: "ads", type: "meta_ads", connectionStatus: "error" },
    { ...base, id: "inactive", status: "inactive" },
    { ...base, id: "instagram", type: "instagram", connectionStatus: "webhook_pending" },
    { ...base, id: "ready", connectionStatus: "ready" },
    base,
    { ...base, id: "another-broken-whatsapp", connectionStatus: "error" },
  ]);
  assert.deepEqual(connections, { connected: true, pending: ["instagram"], attention: ["whatsapp"] });
  assert.deepEqual(inboxExternalConnections([{ ...base, type: "site_chat", connectionStatus: "ready" }]), {
    connected: false, pending: [], attention: [],
  });
});

test("a thread keeps intake, outgoing availability and unknown readiness distinct", () => {
  const healthy = { ...base, connectionStatus: "ready", inboundReady: true, outboundReady: true };
  assert.equal(inboxThreadChannelIssue(healthy), null);
  assert.equal(inboxThreadChannelIssue({ ...base, connectionStatus: "ready" }), null);
  assert.equal(inboxThreadChannelIssue(null), null);
  assert.equal(inboxThreadChannelIssue({ ...base, type: "site_chat", outboundReady: false }), null);
  assert.deepEqual(inboxThreadChannelIssue({ ...healthy, outboundReady: false }),
    { label: "Envio indisponível", blocksSending: true });
  assert.deepEqual(inboxThreadChannelIssue({ ...healthy, inboundReady: false, connectionStatus: "webhook_pending" }),
    { label: "Recebimento pendente", blocksSending: false });
  assert.deepEqual(inboxThreadChannelIssue({ ...healthy, connectionStatus: "auth_pending" }),
    { label: "Conexão pendente", blocksSending: true });
  for (const connectionStatus of ["offline", "degraded", "revoked"]) {
    assert.deepEqual(inboxThreadChannelIssue({ ...healthy, connectionStatus }),
      { label: "Conexão indisponível", blocksSending: true });
  }
  assert.deepEqual(inboxExternalConnections([{ ...healthy, outboundReady: false }]),
    { connected: true, pending: [], attention: ["whatsapp"] });
});

test("settings and the OAuth landing page return to the exact conversation in the same company", () => {
  const settings = inboxChannelSettingsHref("company", "second-conversation", { channelId: "second-channel" });
  const params = new URL(settings, "https://cyprian.invalid").searchParams;
  assert.equal(params.get("channelId"), "second-channel");
  params.set("integration", "meta");
  params.set("result", "select");
  assert.equal(inboxChannelReturnHref("company", params), "/cliente/painel/inbox?tenantId=company&chatId=second-conversation&resumeQueue=1");
  assert.equal(inboxChannelReturnHref("other-company", params), null);
  params.set("returnChatId", "https://example.invalid/unrelated");
  assert.equal(inboxChannelReturnHref("company", params), null);
});

test("the first conversation can open the exact WhatsApp test and return to the company's unfiltered queue", () => {
  const started = new URL(whatsappDeliveryTestHref("company", "sales", "conversas"), "https://cyprian.invalid");
  assert.equal(started.searchParams.get("channelId"), "sales");
  assert.equal(started.searchParams.get("deliveryCheck"), "1");
  assert.equal(started.hash, "#teste-de-mensagens");
  const back = "/cliente/painel/inbox?tenantId=company&useSavedFilters=0";
  assert.equal(inboxChannelReturnHref("company", started.searchParams), back);
  assert.equal(inboxChannelReturnHref("other-company", started.searchParams), null);
  const repair = new URL(inboxChannelSettingsHref("company", null, { fromQueue: true }), "https://cyprian.invalid");
  assert.equal(inboxChannelReturnHref("company", repair.searchParams), back);
  repair.searchParams.set("from", "implantacao");
  assert.equal(inboxChannelReturnHref("company", repair.searchParams), null);
});

test("an older Inbox authorization still restores its conversation once for the same tenant and user", () => {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) || null,
    setItem: (key: string, value: string) => { records.set(key, value); },
    removeItem: (key: string) => { records.delete(key); },
  };
  const key = JSON.stringify(["cyprian-inbox-channel-return", "company", "owner"]);
  records.set(key, JSON.stringify({ chatId: "exact-conversation", expiresAt: Date.now() + 60_000 }));
  assert.equal(takeInboxChannelProviderReturn("other-company", "owner", storage), null);
  assert.equal(takeInboxChannelProviderReturn("company", "peer", storage), null);
  assert.equal(takeInboxChannelProviderReturn("company", "owner", storage), "exact-conversation");
  assert.equal(takeInboxChannelProviderReturn("company", "owner", storage), null);
  records.set(key, JSON.stringify({ chatId: "old-chat", expiresAt: 1 }));
  assert.equal(takeInboxChannelProviderReturn("company", "owner", storage), null);
});

test("authorization restores only the same user's channel, provider and task within the active company", () => {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) || null,
    setItem: (key: string, value: string) => { records.set(key, value); },
    removeItem: (key: string) => { records.delete(key); },
  };
  const start = new URLSearchParams({
    tenantId: "company", from: "implantacao", readinessItem: "channel_connected", channelId: "instagram-existing",
    returnChatId: "chat1", code: "private-callback-code", next: "https://unrelated.invalid",
  });
  const callback = (query: string) => new URL(`${COMPANY_CHANNELS_PATH}?${query}`, "https://cyprian.invalid");
  rememberChannelProviderReturn("company", "owner", "meta", start, storage);
  const result = callback("tenantId=company&integration=meta&result=success");
  assert.equal(restoreChannelProviderReturn(result, "company", "peer", "meta", storage), false);
  assert.equal(restoreChannelProviderReturn(result, "company", "owner", "google", storage), false);
  assert.equal(restoreChannelProviderReturn(callback("tenantId=other"), "company", "owner", "meta", storage), false);
  assert.equal(restoreChannelProviderReturn(result, "company", "owner", "meta", storage), true);
  assert.equal(result.searchParams.get("from"), "implantacao");
  assert.equal(result.searchParams.get("channelId"), "instagram-existing");
  assert.equal(result.searchParams.get("readinessItem"), "channel_connected");
  assert.equal(result.searchParams.get("returnChatId"), "chat1");
  assert.equal(result.searchParams.get("code"), null);
  assert.equal(result.searchParams.get("next"), null);
  assert.equal(restoreChannelProviderReturn(result, "company", "owner", "meta", storage), false);

  rememberChannelProviderReturn("company", "owner", "meta", start, storage);
  const deliberate = callback("tenantId=company&from=onboarding&connect=messenger");
  assert.equal(restoreChannelProviderReturn(deliberate, "company", "owner", "meta", storage), true);
  assert.equal(deliberate.searchParams.get("from"), "onboarding");
  assert.equal(deliberate.searchParams.get("connect"), "messenger");
  assert.equal(deliberate.searchParams.get("channelId"), null);
  assert.equal(deliberate.searchParams.get("readinessItem"), null);

  const queue = new URL(inboxChannelSettingsHref("company", null, { fromQueue: true }), "https://cyprian.invalid");
  rememberChannelProviderReturn("company", "owner", "meta", queue.searchParams, storage);
  const queueReturn = callback("tenantId=company&integration=meta&result=success");
  assert.equal(restoreChannelProviderReturn(queueReturn, "company", "owner", "meta", storage), true);
  assert.equal(queueReturn.searchParams.get("from"), "conversas");
  assert.equal(inboxChannelReturnHref("company", queueReturn.searchParams), "/cliente/painel/inbox?tenantId=company&useSavedFilters=0");

  rememberChannelProviderReturn("company", "owner", "meta", start, storage);
  const key = [...records.keys()][0];
  records.set(key, JSON.stringify({ context: start.toString(), expiresAt: 1 }));
  assert.equal(restoreChannelProviderReturn(result, "company", "owner", "meta", storage), false);
  assert.equal(records.size, 0);
});

test("thread keeps the connection shown in its row while channel settings load", () => {
  const thread = { id: "chat-a", channelId: "wa-sales", channel: "whatsapp" };
  const row = { ...thread, channelDisplayName: "Vendas", channelPhoneNumber: "+55 11 90000-3142", channelProvider: "meta_whatsapp" };
  assert.deepEqual(resolveInboxChannelIdentity(thread, row, null), {
    channel: "whatsapp", label: "Vendas", phone: "+55 11 90000-3142", provider: "meta_whatsapp", scope: undefined,
  });
  const configured = { id: "wa-sales", type: "whatsapp", displayName: "Equipe comercial", channelScope: "personal" };
  const live = resolveInboxChannelIdentity(thread, row, configured);
  assert.equal(live.label, "Equipe comercial");
  assert.equal(live.scope, "personal");
});

test("thread never borrows the account of another conversation or a previous connection", () => {
  const thread = { id: "chat-a", channelId: "instagram-now", channel: "instagram" };
  const staleRow = { id: "chat-a", channelId: "wa-old", channel: "whatsapp", channelDisplayName: "Antiga" };
  const unrelated = { ...thread, id: "chat-b", channelDisplayName: "Outra" };
  const otherConfig = { id: "wa-old", type: "whatsapp", displayName: "Antiga" };
  assert.equal(resolveInboxChannelIdentity(thread, staleRow, otherConfig).channel, "instagram");
  assert.equal(resolveInboxChannelIdentity(thread, staleRow, otherConfig).label, undefined);
  assert.equal(resolveInboxChannelIdentity(thread, unrelated, null).label, undefined);
  assert.deepEqual(resolveInboxChannelIdentity(null, unrelated, otherConfig), {});
});
