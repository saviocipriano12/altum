import { adminDb } from '@/app/lib/server/firebase-admin';

type RecordData = Record<string, unknown>;
type CurrentChatChannel = RecordData & {
  status?: unknown;
  connectionStatus?: unknown;
  documentCreatedAt?: FirebaseFirestore.Timestamp;
};
const text = (value: unknown, max = 180) => typeof value === 'string' ? value.trim().slice(0, max) : '';

// Read only operational fields. Private channel credentials are not needed for
// authorization, list enrichment, or command-center projections.
export async function loadCurrentChatChannels(tenantId: string, records: RecordData[], transaction?: FirebaseFirestore.Transaction) {
  const ids = [...new Set(records.map(row => text(row.channelId)).filter(id => id && !id.includes('/')))];
  const channels = new Map<string, CurrentChatChannel>();
  for (let i = 0; i < ids.length; i += 200) {
    const refs = ids.slice(i, i + 200).map(id => adminDb.collection('tenant_channels').doc(id));
    const options = { fieldMask: ['tenantId', 'type', 'channelScope', 'ownerUserId', 'ownerUserName', 'displayName', 'phoneNumber', 'provider', 'status', 'connectionStatus'] };
    const docs = transaction ? await transaction.getAll(...refs, options) : await adminDb.getAll(...refs, options);
    for (const doc of docs) {
      const channel = doc.data();
      if (doc.exists && channel && channel.tenantId === tenantId) channels.set(doc.id, { ...channel, documentCreatedAt: doc.createTime });
    }
  }
  return channels;
}

export function currentChatAuthority<T extends RecordData>(tenantId: string, record: T, channels: Map<string, RecordData>): T | null {
  if (record.tenantId !== tenantId) return null;
  const rawId = record.channelId;
  if (rawId != null && typeof rawId !== 'string') return null;
  const id = text(rawId);
  if (typeof rawId === 'string' && rawId !== id) return null;
  // Preserve the established legacy contract only when there is no channel ID.
  if (!id) return record;
  const channel = channels.get(id);
  if (id.includes('/') || !channel || channel.tenantId !== tenantId) return null;
  return {
    ...record,
    channelScope: text(channel.channelScope, 20).toLowerCase() === 'personal' ? 'personal' : 'shared',
    channelOwnerUserId: text(channel.ownerUserId, 140),
    channelOwnerUserName: text(channel.ownerUserName, 140),
  };
}

export async function resolveCurrentChatRecords<T extends RecordData>(tenantId: string, records: T[], transaction?: FirebaseFirestore.Transaction): Promise<T[]> {
  const channels = await loadCurrentChatChannels(tenantId, records, transaction);
  return records.map(row => currentChatAuthority(tenantId, row, channels)).filter((row): row is T => row !== null);
}
