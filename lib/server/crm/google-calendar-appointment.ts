import "server-only";
import {createHash, randomUUID} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {assertAssignedCommercialRecordAccess} from "@/lib/server/commercial-access";
import {assertTransactionalTenantAuthority} from "@/lib/server/tenant-operation-authority";
import {type TenantMembership} from "@/lib/server/tenant";
import {appointmentDateIso} from "./appointment-mutation";
import {calendarApi, canWriteGoogleCalendar, connectionChanged, googleCalendarConnectionRef, GoogleCalendarError,
  providerUnavailable, reconnectRequired, type ProviderCalendar, withGoogleCalendarAccess} from "./google-calendar";

type Subject = {tenantId: string; appointmentId: string; userId: string};
type Calendar = {id: string; name: string; writable?: true};
type RecordData = {calendar: Calendar; applied?: string; lease?: {id: string; until: number}};
type GoogleEvent = {id?: string; etag?: string; status?: string; summary?: string; attendees?: unknown[]; attendeesOmitted?: boolean;
  start?: {dateTime?: string}; end?: {dateTime?: string}; extendedProperties?: {private?: Record<string, string>}};

const hash = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const appointmentChanged = () => new GoogleCalendarError("appointment_changed", 409, "A reunião mudou. Confira o horário atual antes de atualizar o Google Calendar.");
const readAppointment = (input: Subject, tx?: FirebaseFirestore.Transaction) => {
  const ref = adminDb.collection("appointments").doc(input.appointmentId);
  return tx ? tx.get(ref) : ref.get();
};

async function context(input: Subject, membership: TenantMembership, tx?: FirebaseFirestore.Transaction) {
  const appointment = await readAppointment(input, tx);
  const data = appointment.data();
  if (!data || data.tenantId !== input.tenantId || !appointment.createTime) {
    throw new GoogleCalendarError("appointment_unavailable", 404, "A reunião não está disponível.");
  }
  assertAssignedCommercialRecordAccess(membership, input.userId, data);
  const eventId = hash([input.tenantId, appointment.id, appointment.createTime.seconds, appointment.createTime.nanoseconds]);
  const ref = adminDb.collection("appointment_google_calendar_events").doc(eventId);
  const connectionRef = googleCalendarConnectionRef(input.tenantId);
  const [recordDoc, connection] = await (tx ? tx.getAll(ref, connectionRef) : adminDb.getAll(ref, connectionRef));
  const record = recordDoc.data() as RecordData | undefined;
  const calendar = record?.calendar ?? connection.get("calendar") as Calendar | undefined;
  const startAt = appointmentDateIso(data.startAt);
  const endAt = appointmentDateIso(data.endAt) ?? (startAt && !data.endAt ? new Date(Date.parse(startAt) + 3600000).toISOString() : null);
  const title = typeof data.title === "string" && data.title.trim() ? data.title.trim().slice(0, 180) : "Reunião comercial";
  const remove = data.status === "canceled" && Boolean(record);
  const details = ["scheduled", "confirmed"].includes(String(data.status || "scheduled")) && startAt && endAt && endAt > startAt
    ? {summary: title, start: {dateTime: startAt}, end: {dateTime: endAt}} : null;
  const intended = remove ? hash(["remove"]) : details ? hash(["publish", details]) : null;
  const authorized = connection.get("eventWriteAuthorized") === true && Boolean(connection.get("refreshToken"));
  const revision = connection.get("revision");
  const ready = authorized && Boolean(calendar && revision && (record || calendar.writable));
  const proof = intended && calendar && ready ? hash([eventId, intended, revision, calendar.id, input.userId]) : null;
  const working = Boolean(record?.lease && record.lease.until > Date.now());
  return {ref, record, eventId, working, remove, details, calendar, intended, ready, proof, title, startAt, endAt, revision, status: data.status,
    applied: intended !== null && record?.applied === intended};
}

type Context = Awaited<ReturnType<typeof context>>;
function display(current: Context) {
  let status: "working" | "synced" | "removed" | "unpublished" | "inactive" | "remove" | "update" | "publish";
  if (current.working) status = "working";
  else if (current.applied) status = current.remove ? "removed" : "synced";
  else if (!current.intended) status = current.status === "canceled" ? "unpublished" : "inactive";
  else if (current.remove) status = "remove";
  else status = current.record?.applied ? "update" : "publish";
  return {
    title: current.title, startAt: current.startAt, endAt: current.endAt,
    calendar: current.calendar?.name || null, status, ready: current.ready,
    proof: current.applied || current.working ? null : current.proof,
  };
}

export async function readAppointmentGoogleCalendar(input: Subject, membership: TenantMembership) {
  return display(await context(input, membership));
}

async function mutate<T>(input: Subject, fn: (current: Context, tx: FirebaseFirestore.Transaction) => T) {
  return adminDb.runTransaction(async tx => {
    const membership = await assertTransactionalTenantAuthority(tx, {...input, capability: "edit_leads", module: "crm"});
    const current = await context(input, membership, tx);
    return fn(current, tx);
  });
}

async function eventRequest(token: string, path: string, method = "GET", body?: object, etag?: string) {
  let result: Response;
  try {
    result = await fetch(calendarApi + path, {method, cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: {Authorization: "Bearer " + token, ...(body ? {"Content-Type": "application/json"} : {}),
        ...(etag ? {"If-Match": etag} : {})}, ...(body ? {body: JSON.stringify(body)} : {})});
  } catch { throw providerUnavailable(); }
  if (result.status === 401) throw reconnectRequired();
  return result;
}

function providerChanged() {
  return new GoogleCalendarError("google_event_changed", 409, "O evento mudou no Google Calendar. Confira no Google e tente novamente.");
}

function assertOwned(event: GoogleEvent, expectedId: string) {
  if (event.id !== expectedId || event.extendedProperties?.private?.cyprianMeeting !== expectedId || !event.etag) throw providerChanged();
  if (event.attendees?.length || event.attendeesOmitted) {
    throw new GoogleCalendarError("google_event_has_guests", 409, "O evento tem convidados. Faça a alteração no Google Calendar para controlar o aviso a eles.");
  }
  return event.etag;
}

async function syncEvent(token: string, current: Context, beforeWrite: () => Promise<unknown>) {
  const calendarId = encodeURIComponent(current.calendar!.id);
  const calendar = await eventRequest(token, "/users/me/calendarList/" + calendarId);
  if ([403, 404, 410].includes(calendar.status)) {
    throw new GoogleCalendarError("calendar_write_unavailable", 409, "A conta conectada perdeu o acesso ao calendário original. Peça a um administrador para revisar a conexão.");
  }
  if (!calendar.ok) throw providerUnavailable();
  const metadata = await calendar.json() as ProviderCalendar;
  if (metadata.id !== current.calendar!.id || !canWriteGoogleCalendar(metadata)) {
    throw new GoogleCalendarError("calendar_write_unavailable", 409, "A conta conectada precisa de permissão para editar este calendário.");
  }

  const collection = "/calendars/" + calendarId + "/events";
  const eventPath = collection + "/" + current.eventId;
  const read = await eventRequest(token, eventPath);
  const missing = [404, 410].includes(read.status);
  if (!missing && !read.ok) throw providerUnavailable();
  const event = missing ? null : await read.json() as GoogleEvent;
  if (current.remove && (!event || event.status === "cancelled")) return;
  const etag = event ? assertOwned(event, current.eventId) : undefined;
  const details = current.details;
  if (!current.remove && event && event.status !== "cancelled" && event.summary === details?.summary
      && Date.parse(event.start?.dateTime || "") === Date.parse(details!.start.dateTime)
      && Date.parse(event.end?.dateTime || "") === Date.parse(details!.end.dateTime)) return;

  await beforeWrite();
  if (current.remove) {
    const deleted = await eventRequest(token, eventPath + "?sendUpdates=none", "DELETE", undefined, etag);
    if (deleted.ok || [404, 410].includes(deleted.status)) return;
    if (deleted.status === 412) throw providerChanged();
    throw providerUnavailable();
  }

  const payload = event ? {...details, ...(event.status === "cancelled" ? {status: "confirmed"} : {})}
    : {...details, id: current.eventId, extendedProperties: {private: {cyprianMeeting: current.eventId}}};
  const written = await eventRequest(token, (event ? eventPath : collection) + "?sendUpdates=none", event ? "PATCH" : "POST", payload, etag);
  if ([409, 412].includes(written.status)) throw providerChanged();
  if (!written.ok) throw providerUnavailable();
  if ((await written.json() as GoogleEvent).id !== current.eventId) throw providerUnavailable();
}

export async function syncAppointmentGoogleCalendar(req: Request, input: Subject, membership: TenantMembership, proof: string) {
  const leaseId = randomUUID();
  const reserved = await mutate(input, (current, tx) => {
    if (current.record?.lease && current.record.lease.until > Date.now()) {
      throw new GoogleCalendarError("google_event_busy", 409, "A reunião já está sendo sincronizada. Aguarde alguns segundos e tente novamente.");
    }
    if (current.applied) return null;
    if (!current.intended || !current.proof || current.proof !== proof) throw appointmentChanged();
    tx.set(current.ref, {calendar: current.calendar!, lease: {id: leaseId, until: Date.now() + 90_000}}, {merge: true});
    return current;
  });
  if (!reserved) return readAppointmentGoogleCalendar(input, membership);

  const verifyLease = (current: Context) => {
    if (current.record?.lease?.id !== leaseId || current.record.lease.until <= Date.now()
        || current.eventId !== reserved.eventId || current.proof !== reserved.proof) throw appointmentChanged();
  };
  let committed = false;
  try {
    const {current, accessToken} = await withGoogleCalendarAccess(req, input.tenantId);
    if (current.revision !== reserved.revision || !current.eventWriteAuthorized) throw connectionChanged();
    await syncEvent(accessToken, reserved, () => mutate(input, verifyLease));
    // Record the operation we actually performed, even if the local meeting changed during the provider call.
    await adminDb.runTransaction(async tx => {
      const record = await tx.get(reserved.ref);
      if (record.get("lease.id") !== leaseId) throw appointmentChanged();
      tx.update(reserved.ref, {applied: reserved.intended, lease: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp()});
    });
    committed = true;
    return await mutate(input, current => display(current));
  } finally {
    if (!committed) await adminDb.runTransaction(async tx => {
      if ((await tx.get(reserved.ref)).get("lease.id") === leaseId) tx.update(reserved.ref, {lease: FieldValue.delete()});
    }).catch(() => { /* A later operation can take over after the lease expires. */ });
  }
}
