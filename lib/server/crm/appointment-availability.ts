import type {Firestore, Transaction} from "firebase-admin/firestore";

type Candidate = {
  tenantId: string; appointmentId: string; startAt: string; endAt: string; leadId: string; ownerUserId: string | null;
};

/** Only appointments for the same customer or assigned person can block this slot. */
export async function hasAppointmentConflict(tx: Transaction, db: Firestore, input: Candidate) {
  const appointments = db.collection("appointments").where("tenantId", "==", input.tenantId);
  const scopes = [
    ...(input.leadId ? [appointments.where("leadId", "==", input.leadId)] : []),
    ...(input.ownerUserId ? [appointments.where("ownerUserId", "==", input.ownerUserId)] : []),
  ];
  const start = Date.parse(input.startAt), end = Date.parse(input.endAt);
  const snapshots = await Promise.all(scopes.map(query => tx.get(query)));
  return snapshots.some(snapshot => snapshot.docs.some(row => {
    if (row.id === input.appointmentId) return false;
    const data = row.data();
    if (!["scheduled", "confirmed"].includes(String(data.status || "scheduled"))) return false;
    const otherStart = Date.parse(String(data.startAt || ""));
    const otherEnd = data.endAt ? Date.parse(String(data.endAt)) : otherStart + 3600_000;
    return otherStart < end && start < otherEnd;
  }));
}
