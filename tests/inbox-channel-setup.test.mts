import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageInboxQrChannel, canPairInboxChannel, inboxChannelNeedsAttention, inboxChannelReturnHref,
  inboxChannelSettingsHref, inboxChannelStatus, rememberInboxChannelProviderReturn, takeInboxChannelProviderReturn, type InboxConnectChannel,
} from "../lib/inbox-channel-setup.ts";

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
  assert.equal(inboxChannelStatus([{ ...base, status: "inactive", connectionStatus: "auth_pending" }]), "needs_attention");
  assert.equal(inboxChannelStatus([base, { ...base, id: "second", connectionStatus: "ready" }]), "connected");
  assert.equal(inboxChannelNeedsAttention(base), true);
  assert.equal(inboxChannelNeedsAttention({ ...base, connectionStatus: "ready", inboundReady: false }), false);
});

test("settings and the OAuth landing page return to the exact conversation in the same company", () => {
  const settings = inboxChannelSettingsHref("company", "second-conversation", { channelId: "second-channel" });
  const params = new URL(settings, "https://cyprian.invalid").searchParams;
  assert.equal(params.get("channelId"), "second-channel");
  params.set("integration", "meta");
  params.set("result", "select");
  assert.equal(inboxChannelReturnHref("company", params), "/cliente/painel/inbox?tenantId=company&chatId=second-conversation");
  assert.equal(inboxChannelReturnHref("other-company", params), null);
  params.set("returnChatId", "https://example.invalid/unrelated");
  assert.equal(inboxChannelReturnHref("company", params), null);
});

test("an external authorization restores its conversation once for the same tenant and user", () => {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) || null,
    setItem: (key: string, value: string) => { records.set(key, value); },
    removeItem: (key: string) => { records.delete(key); },
  };
  rememberInboxChannelProviderReturn("company", "owner", "exact-conversation", storage);
  assert.equal(takeInboxChannelProviderReturn("other-company", "owner", storage), null);
  assert.equal(takeInboxChannelProviderReturn("company", "peer", storage), null);
  assert.equal(takeInboxChannelProviderReturn("company", "owner", storage), "exact-conversation");
  assert.equal(takeInboxChannelProviderReturn("company", "owner", storage), null);
  rememberInboxChannelProviderReturn("company", "owner", "expired", storage);
  const key = [...records.keys()][0];
  records.set(key, JSON.stringify({ chatId: "old-chat", expiresAt: 1 }));
  assert.equal(takeInboxChannelProviderReturn("company", "owner", storage), null);
});
