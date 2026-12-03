import { createHash, randomUUID } from "node:crypto";
import { FieldValue, type DocumentSnapshot, type Timestamp, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { readEvolutionSessionTarget, WHATSAPP_SESSION_METADATA_KEYS, type WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { evolutionInstanceName } from "./evolution-provider";

// Longer than the QR route's execution deadline, so a failed worker cannot overlap its replacement.
const PAIRING_LEASE_MS = 5 * 60_000;

export class EvolutionPairingError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function sessionBindingKey(channel: Pick<WhatsAppChannelConfig, "id" | "sessionId" | "gatewayEndpoint">) {
  const endpoint = new URL(channel.gatewayEndpoint || "");
  const gateway = endpoint.toString().replace(/\/+$/, "");
  return createHash("sha256").update(JSON.stringify([gateway, evolutionInstanceName(channel)])).digest("hex");
}

function snapshotUsesSession(snapshot: DocumentSnapshot, bindingKey: string) {
  const target = readEvolutionSessionTarget(snapshot.id, snapshot.data());
  if (!target) return false;
  try { return sessionBindingKey(target) === bindingKey; }
  catch { return false; }
}

export function evolutionSessionBindingRef(channel: WhatsAppChannelConfig) {
  return adminDb.collection("evolution_session_bindings").doc(sessionBindingKey(channel));
}

export async function assertEvolutionHistoryChannelGeneration(tx: Transaction, channel: WhatsAppChannelConfig,
  current: DocumentSnapshot, generation: Timestamp) {
  const bindingRef = evolutionSessionBindingRef(channel);
  const binding = await tx.get(bindingRef);
  if (!current.createTime?.isEqual(generation) || current.get("tenantId") !== channel.tenantId ||
      !snapshotUsesSession(current, bindingRef.id) || (current.get("phoneNumberId") || current.id) !== channel.phoneNumberId ||
      (String(current.get("channelScope") || "").trim().toLowerCase() === "personal" ? "personal" : "shared") !== (channel.channelScope || "shared") ||
      String(current.get("ownerUserId") || "").trim() !== (channel.ownerUserId || "") ||
      (binding.exists && (binding.get("tenantId") !== channel.tenantId || binding.get("channelId") !== channel.id))) {
    throw new Error("Canal alterado durante sincronizacao.");
  }
}

/** Older channels may have no binding record. Require their session alias to be unique as well. */
export async function assertEvolutionHistorySession(channel: WhatsAppChannelConfig) {
  const channels = adminDb.collection("tenant_channels");
  const instance = evolutionInstanceName(channel);
  const bindingRef = evolutionSessionBindingRef(channel);
  const [current, binding, ...candidates] = await Promise.all([
    channels.doc(channel.id).get(), bindingRef.get(),
    ...WHATSAPP_SESSION_METADATA_KEYS.map(key => channels.where(`metadata.${key}`, "==", instance).get()),
  ]);
  const byDocumentId = instance !== channel.id && !instance.includes("/") && await channels.doc(instance).get();
  if (current.get("tenantId") !== channel.tenantId || !current.createTime || !snapshotUsesSession(current, bindingRef.id) ||
      (binding.exists && (binding.get("tenantId") !== channel.tenantId || binding.get("channelId") !== channel.id)) ||
      candidates.some(result => result.docs.some(row => row.id !== channel.id && snapshotUsesSession(row, bindingRef.id))) ||
      (byDocumentId && snapshotUsesSession(byDocumentId, bindingRef.id))) throw new Error("evolution_history_session_scope_conflict");
  return current.createTime;
}

/** Reserves the Evolution session before any operation that can replace its webhook. */
export async function pairEvolutionSession<T>(channel: WhatsAppChannelConfig, run: () => Promise<{
  result: T;
  channelUpdate: Record<string, unknown>;
}>): Promise<T> {
  const channels = adminDb.collection("tenant_channels");
  const channelRef = channels.doc(channel.id);
  const bindingKey = sessionBindingKey(channel);
  const bindingRef = adminDb.collection("evolution_session_bindings").doc(bindingKey);
  const sessionName = evolutionInstanceName(channel);
  const token = randomUUID();
  const changed = () => new EvolutionPairingError("EVOLUTION_SESSION_CHANGED", "A configuração do WhatsApp mudou. Atualize a página e tente de novo.");
  const alreadyBound = () => new EvolutionPairingError("EVOLUTION_INSTANCE_ALREADY_BOUND", "Esta sessão do WhatsApp já está vinculada a outro canal. Abra o canal existente ou escolha outra identificação.");

  const generation = await adminDb.runTransaction(async (transaction) => {
    const [current, binding] = await transaction.getAll(channelRef, bindingRef);
    if (!current.createTime || current.get("tenantId") !== channel.tenantId || !snapshotUsesSession(current, bindingKey)) throw changed();
    if (Number(binding.get("leaseUntilMs")) > Date.now()) {
      throw new EvolutionPairingError("EVOLUTION_PAIRING_IN_PROGRESS", "A configuração desta sessão já está em andamento. Aguarde e tente novamente.");
    }

    // Older channels can identify a session by an alias or by the channel document ID.
    const aliasMatches = await Promise.all(WHATSAPP_SESSION_METADATA_KEYS.map((key) =>
      transaction.get(channels.where(`metadata.${key}`, "==", sessionName))));
    const candidates: DocumentSnapshot[] = aliasMatches.flatMap((snapshot) => snapshot.docs);
    const previousOwner = binding.get("channelId");
    if (typeof previousOwner === "string" && previousOwner !== channel.id) candidates.push(await transaction.get(channels.doc(previousOwner)));
    if (sessionName && !sessionName.includes("/") && sessionName !== channel.id) candidates.push(await transaction.get(channels.doc(sessionName)));
    if (candidates.some((snapshot) => snapshot.id !== channel.id && snapshotUsesSession(snapshot, bindingKey))) throw alreadyBound();

    transaction.set(bindingRef, { tenantId: channel.tenantId, channelId: channel.id, leaseToken: token, leaseUntilMs: Date.now() + PAIRING_LEASE_MS });
    return current.createTime;
  });

  const release = { leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete() };
  try {
    const { result, channelUpdate } = await run();
    await adminDb.runTransaction(async (transaction) => {
      const [current, binding] = await transaction.getAll(channelRef, bindingRef);
      if (binding.get("leaseToken") !== token || !current.createTime?.isEqual(generation) ||
          current.get("tenantId") !== channel.tenantId || !snapshotUsesSession(current, bindingKey)) throw changed();
      transaction.update(channelRef, channelUpdate);
      transaction.update(bindingRef, release);
    });
    return result;
  } catch (error) {
    await adminDb.runTransaction(async (transaction) => {
      const binding = await transaction.get(bindingRef);
      if (binding.get("leaseToken") === token) transaction.update(bindingRef, release);
    }).catch(() => console.warn("[evolution-pairing] Could not release pairing reservation", { channelId: channel.id }));
    throw error;
  }
}
