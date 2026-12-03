import "server-only";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizeChannelDoc, type WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { encryptSecret, decryptSecret } from "@/app/lib/server/secret-crypto";

const STORE = "evolution_webhook_bindings_internal";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
type Row = FirebaseFirestore.DocumentData;
function endpoint(value: string) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("EVOLUTION_ENDPOINT_INVALID");
  return url.href.replace(/\/+$/, "");
}
function callbackUrl(value: string) {
  const url = new URL(value);
  if (url.pathname !== "/api/webhooks/whatsapp" || url.search || url.hash || url.username || url.password ||
    url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("EVOLUTION_CALLBACK_URL_INVALID");
  return url.href;
}
function scope(channel: WhatsAppChannelConfig) {
  if (channel.source !== "tenant_channel" || channel.provider !== "evolution" || !channel.gatewayEndpoint || !channel.accessToken) throw new Error("EVOLUTION_CHANNEL_INVALID");
  return { channelId: channel.id, tenantId: channel.tenantId, instance: (channel.sessionId || channel.id).trim().slice(0, 180),
    endpoint: endpoint(channel.gatewayEndpoint), credentialHash: hash(channel.accessToken) };
}
function legacyOrigin(id: string, data: Row) {
  if (!["evolution", "evolution_api"].includes(String(data.provider || "").trim().toLowerCase())) return null;
  try {
    // Uniqueness needs origin metadata, never another channel's credentials.
    // The placeholder is local to this lookup and is not admission authority.
    const channel = normalizeChannelDoc(id, { ...data, type: "whatsapp", status: "active",
      tenantId: String(data.tenantId || "").trim() || "__unclassified__", accessToken: "identity_lookup_only", appSecret: "" });
    return channel ? scope(channel) : null;
  } catch { return null; }
}
const digest = (value: unknown) => hash(JSON.stringify(value));
const channelRef = (id: string, db = adminDb) => db.collection(STORE).doc("channel_" + hash(id));
const resourceRef = (origin: ReturnType<typeof scope>, db = adminDb) => db.collection(STORE).doc("instance_" + digest([origin.endpoint, origin.instance]));
function createdKey(snapshot: FirebaseFirestore.DocumentSnapshot) {
  if (!snapshot.createTime) throw new Error("EVOLUTION_CHANNEL_CREATION_UNKNOWN");
  return snapshot.createTime.seconds + ":" + snapshot.createTime.nanoseconds;
}
async function current(tx: FirebaseFirestore.Transaction, id: string) {
  const snapshot = await tx.get(adminDb.collection("tenant_channels").doc(id));
  const channel = snapshot.exists ? normalizeChannelDoc(id, snapshot.data()!) : null;
  if (!channel) throw new Error("EVOLUTION_CHANNEL_UNAVAILABLE");
  return { snapshot, channel, origin: scope(channel) };
}
function identity(origin: ReturnType<typeof scope>, creation: string, url: string) { return digest([origin, creation, url]); }
function equalSecret(value: string, digestValue: unknown) {
  if (typeof digestValue !== "string" || !/^[a-f0-9]{64}$/.test(digestValue)) return false;
  return timingSafeEqual(Buffer.from(hash(value), "hex"), Buffer.from(digestValue, "hex"));
}
export type EvolutionProvisionBinding = { channelId: string; tenantId: string; instance: string; url: string;
  fingerprint: string; generation: string; token: string; nonce: string; resourceId: string };

/** Server-only preparation. API credentials remain provider transport authority;
 * the callback receives a different, encrypted-at-rest registration credential. */
export async function prepareEvolutionWebhookBinding(expected: WhatsAppChannelConfig, inputUrl: string): Promise<EvolutionProvisionBinding> {
  const url = callbackUrl(inputUrl), nonce = randomUUID();
  return adminDb.runTransaction(async tx => {
    const live = await current(tx, expected.id);
    if (digest(live.origin) !== digest(scope(expected))) throw new Error("EVOLUTION_CHANNEL_CHANGED");
    const origin = live.origin, ref = channelRef(expected.id), resource = resourceRef(origin);
    const [known, owned] = await Promise.all([tx.get(ref), tx.get(resource)]);
    const old = known.data(), owner = owned.data(), fingerprint = identity(origin, createdKey(live.snapshot), url);
    for (const data of [old, owner]) if (data && data.protocolVersion !== 1) throw new Error("EVOLUTION_BINDING_REQUIRES_REVIEW");
    if (owner?.provisionNonce) throw new Error(Number(owner.provisionLockUntil) > Date.now() ? "EVOLUTION_PROVISION_BUSY" : "EVOLUTION_PROVISION_RECONCILIATION_REQUIRED");
    // Legacy documents do not all have a canonical instance index. Do not pick
    // the first matching store or silently admit an incomplete uniqueness scan.
    // Stable verified registrations use their server-only ownership index.
    const verifiedSame = old?.status === "active" && owner?.status === "active" && old.fingerprint === fingerprint && owner.fingerprint === fingerprint && old.generation === owner.generation;
    let cursor: string | null = null;
    while (!verifiedSame) {
      let query = adminDb.collection("tenant_channels").orderBy(FieldPath.documentId()).select("tenantId", "type", "provider", "metadata").limit(200);
      if (cursor) query = query.startAfter(cursor);
      const channels = await tx.get(query);
      for (const row of channels.docs) {
      if (row.id === expected.id) continue;
      const other = legacyOrigin(row.id, row.data());
      if (!other) continue;
      if (other.endpoint === origin.endpoint && other.instance === origin.instance) throw new Error("EVOLUTION_INSTANCE_ALREADY_BOUND");
      }
      if (channels.size < 200) break;
      cursor = channels.docs[channels.docs.length - 1].id;
    }
    if (owner?.requiresReconciliation && owner.fingerprint !== fingerprint) throw new Error("EVOLUTION_PROVISION_RECONCILIATION_REQUIRED");
    if (owner && owner.channelId !== expected.id) {
      const [previousOwner] = await tx.getAll(adminDb.collection("tenant_channels").doc(String(owner.channelId)), { fieldMask: ["tenantId", "type", "provider", "metadata"] });
      if (previousOwner.exists) {
        const priorScope = legacyOrigin(previousOwner.id, previousOwner.data() || {});
        if (priorScope) {
          if (priorScope.endpoint === origin.endpoint && priorScope.instance === origin.instance) throw new Error("EVOLUTION_INSTANCE_ALREADY_BOUND");
        }
      }
    }
    const reuse = old?.fingerprint === fingerprint && typeof old.generation === "string";
    const token = reuse ? decryptSecret(old.encryptedToken) : "evo_" + randomBytes(32).toString("base64url");
    if (!/^evo_[a-zA-Z0-9_-]{43}$/.test(token) || reuse && !equalSecret(token, old.tokenDigest)) throw new Error("EVOLUTION_BINDING_REQUIRES_REVIEW");
    const generation = reuse ? old.generation : randomUUID();
    const prepared: EvolutionProvisionBinding = { channelId: expected.id, tenantId: origin.tenantId, instance: origin.instance,
      url, fingerprint, generation, token, nonce, resourceId: resource.id };
    const binding = { protocolVersion: 1, kind: "evolution_channel", channelId: expected.id, tenantId: origin.tenantId, instance: origin.instance,
      endpoint: origin.endpoint, channelCreatedKey: createdKey(live.snapshot), fingerprint, generation,
      encryptedToken: reuse ? old.encryptedToken : encryptSecret(token), tokenDigest: hash(token), webhookUrl: url, status: "pending",
      provisionNonce: nonce, provisionLockUntil: Date.now() + 120_000, requiresReconciliation: false,
      ...(old?.generation && !reuse ? { previousGeneration: old.generation } : {}),
      createdAt: old?.createdAt || FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    tx.set(ref, binding);
    tx.set(resource, { protocolVersion: 1, kind: "evolution_instance", channelId: expected.id, tenantId: origin.tenantId,
      endpoint: origin.endpoint, instance: origin.instance, fingerprint, generation, status: "pending",
      provisionNonce: nonce, provisionLockUntil: binding.provisionLockUntil, requiresReconciliation: false, updatedAt: FieldValue.serverTimestamp() });
    return prepared;
  });
}

export function verifyEvolutionWebhookConfiguration(binding: EvolutionProvisionBinding, value: Row) {
  const headers = value.headers as Record<string, unknown> | undefined;
  if (value.enabled !== true || value.url !== binding.url || !headers || headers.Authorization !== "Bearer " + binding.token ||
    headers["x-altum-whatsapp-channel-id"] !== binding.channelId || (value.webhookByEvents ?? value.byEvents) !== false || (value.webhookBase64 ?? value.base64) !== false ||
    !Array.isArray(value.events) || ["MESSAGES_UPSERT", "MESSAGES_UPDATE", "SEND_MESSAGE", "SEND_MESSAGE_UPDATE", "CONNECTION_UPDATE", "QRCODE_UPDATED"].some(event => !value.events.includes(event))) throw new Error("EVOLUTION_CALLBACK_NOT_VERIFIED");
}

export async function completeEvolutionWebhookBinding(binding: EvolutionProvisionBinding) {
  await adminDb.runTransaction(async tx => {
    const live = await current(tx, binding.channelId), ref = channelRef(binding.channelId), resource = adminDb.collection(STORE).doc(binding.resourceId);
    const [channel, owner] = await Promise.all([tx.get(ref), tx.get(resource)]);
    if (identity(live.origin, createdKey(live.snapshot), binding.url) !== binding.fingerprint ||
      [channel.data(), owner.data()].some(data => !data || data.fingerprint !== binding.fingerprint || data.generation !== binding.generation || data.provisionNonce !== binding.nonce || Number(data.provisionLockUntil) <= Date.now())) throw new Error("EVOLUTION_PROVISION_SUPERSEDED");
    for (const target of [ref, resource]) tx.update(target, { status: "active", provisionNonce: FieldValue.delete(), provisionLockUntil: FieldValue.delete(),
      requiresReconciliation: false, verifiedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  });
}

export async function failEvolutionWebhookBinding(binding: EvolutionProvisionBinding, writeStarted: boolean) {
  await adminDb.runTransaction(async tx => {
    const refs = [channelRef(binding.channelId), adminDb.collection(STORE).doc(binding.resourceId)];
    const snapshots = await tx.getAll(...refs);
    for (const snapshot of snapshots) if (snapshot.data()?.provisionNonce === binding.nonce && snapshot.data()?.generation === binding.generation) {
      tx.update(snapshot.ref, { status: "failed", provisionNonce: FieldValue.delete(), provisionLockUntil: FieldValue.delete(),
        requiresReconciliation: writeStarted, lastErrorCode: "provider_configuration_unconfirmed", updatedAt: FieldValue.serverTimestamp() });
    }
  });
}

function matchesActiveEvolutionBinding(binding: Row, owner: Row, origin: ReturnType<typeof scope>,
  snapshot: FirebaseFirestore.DocumentSnapshot) {
  return binding.protocolVersion === 1 && owner.protocolVersion === 1 &&
    binding.channelId === origin.channelId && binding.tenantId === origin.tenantId &&
    typeof binding.webhookUrl === "string" && typeof binding.generation === "string" &&
    binding.fingerprint === identity(origin, createdKey(snapshot), binding.webhookUrl) &&
    owner.channelId === origin.channelId && owner.tenantId === origin.tenantId &&
    owner.generation === binding.generation && owner.fingerprint === binding.fingerprint &&
    binding.status === "active" && owner.status === "active" && !binding.provisionNonce && !owner.provisionNonce;
}

export async function hasActiveEvolutionWebhookBinding(snapshot: FirebaseFirestore.DocumentSnapshot,
  tx: FirebaseFirestore.Transaction) {
  try {
    const row = snapshot.data();
    const channel = row ? normalizeChannelDoc(snapshot.id, row) : null;
    if (!channel) return false;
    const origin = scope(channel), db = snapshot.ref.firestore;
    const [channelBinding, instanceBinding] = await tx.getAll(channelRef(channel.id, db), resourceRef(origin, db));
    const binding = channelBinding.data(), owner = instanceBinding.data();
    return Boolean(binding && owner && matchesActiveEvolutionBinding(binding, owner, origin, snapshot));
  } catch { return false; }
}

/** No business writes here. A shared API key is never callback authority. */
export async function admitEvolutionWebhook(channel: WhatsAppChannelConfig, body: Record<string, unknown>, authorization: string): Promise<{ok:true}|{ok:false;status:number;code:string}> {
  try {
    return await adminDb.runTransaction(async tx => {
      const live = await current(tx, channel.id), origin = live.origin;
      const [saved, resource] = await Promise.all([tx.get(channelRef(channel.id)), tx.get(resourceRef(origin))]);
      const binding = saved.data(), owner = resource.data();
      if (!binding || !owner || binding.protocolVersion !== 1 || owner.protocolVersion !== 1) return {ok:false,status:503,code:"evolution_callback_binding_required"} as const;
      if (!authorization.startsWith("Bearer ") || !equalSecret(authorization.slice(7), binding.tokenDigest)) return {ok:false,status:401,code:"evolution_callback_credential_invalid"} as const;
      if (digest(scope(channel)) !== digest(origin) || !matchesActiveEvolutionBinding(binding, owner, origin, live.snapshot)) {
        return {ok:false,status:503,code:"evolution_callback_binding_unavailable"} as const;
      }
      if (body.instance !== origin.instance || body.channelId !== undefined && body.channelId !== channel.id || body.tenantId !== undefined && body.tenantId !== origin.tenantId) return {ok:false,status:403,code:"evolution_callback_origin_mismatch"} as const;
      return {ok:true} as const;
    });
  } catch { return {ok:false,status:503,code:"evolution_callback_binding_unavailable"}; }
}
