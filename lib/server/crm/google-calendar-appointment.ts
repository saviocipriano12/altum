import "server-only";
import {createHash, randomUUID} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {assertAssignedCommercialRecordAccess} from "@/lib/server/commercial-access";
import {assertTransactionalTenantAuthority} from "@/lib/server/tenant-operation-authority";
import {TenantAccessError, type TenantMembership} from "@/lib/server/tenant";
import {appointmentDateIso} from "@/lib/appointment-clock";
import {calendarApi, canWriteGoogleCalendar, connectionChanged, googleCalendarConnectionRef, GoogleCalendarError,
  providerUnavailable, reconnectRequired, queryGoogleCalendarAvailability, type ProviderCalendar, withGoogleCalendarAccess} from "./google-calendar";

type Subject = {tenantId: string; appointmentId: string; userId: string};
type Calendar = {id: string; name: string; writable?: true};
type AutomaticUpdate = Subject & {id: string; digest: string; policy: string; attempts: number; state: "queued" | "attention"; kind?: "first_publish" | "publication_cleanup"; reason?: string};
type RecordData = {calendar: Calendar; applied?: string; lease?: {id: string; until: number}; autoSync?: AutomaticUpdate; autoSyncAtMs?: number; publicationStarted?: true};
type GoogleEvent = {id?: string; etag?: string; status?: string; summary?: string; attendees?: unknown[]; attendeesOmitted?: boolean;
  start?: {dateTime?: string}; end?: {dateTime?: string}; extendedProperties?: {private?: Record<string, string>}};

const hash = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const removedDigest = hash(["remove"]);

function eventIdentity(appointment: FirebaseFirestore.DocumentSnapshot, tenantId: string) {
  const reservedId = appointment.get("googleCalendarEventId");
  if (typeof reservedId === "string" && /^[a-f0-9]{64}$/.test(reservedId)) return reservedId;
  const created = appointment.createTime!;
  return hash([tenantId, appointment.id, created.seconds, created.nanoseconds]);
}

function desiredEvent(data: Record<string, unknown>, linked: boolean) {
  const startAt = appointmentDateIso(data.startAt);
  const endAt = appointmentDateIso(data.endAt) ?? (startAt && !data.endAt ? new Date(Date.parse(startAt) + 3600000).toISOString() : null);
  const title = typeof data.title === "string" && data.title.trim() ? data.title.trim().slice(0, 180) : "Reunião comercial";
  const remove = data.status === "canceled" && linked;
  const status = String(data.status || "scheduled");
  const canPublish = ["scheduled", "confirmed"].includes(status) || linked && ["completed", "no_show"].includes(status);
  const details = canPublish && startAt && endAt && endAt > startAt ? {summary: title, start: {dateTime: startAt}, end: {dateTime: endAt}} : null;
  const intended = remove ? removedDigest : details ? hash(["publish", details]) : null;
  return {title, startAt, endAt, remove, details, intended};
}

function firstPublicationConnection(connection: FirebaseFirestore.DocumentSnapshot) {
  const calendar = connection.get("calendar") as Calendar | undefined;
  const policy = connection.get("autoPublishKey");
  return connection.get("eventWriteAuthorized") === true && calendar?.writable && typeof policy === "string" && policy
    ? {calendar, policy} : null;
}

function queuedUpdate(input: Subject, digest: string, policy: string, kind?: AutomaticUpdate["kind"]) {
  const job: AutomaticUpdate = {...input, digest, policy, ...(kind ? {kind} : {}), id: randomUUID(), attempts: 0, state: "queued"};
  return {autoSync: job, autoSyncAtMs: Date.now()};
}

/** New records have no Firestore creation timestamp until commit. Reserve a durable ID with the first publication. */
export async function prepareGoogleCalendarPublicationOnCreate(tx: FirebaseFirestore.Transaction, input: Subject, appointment: Record<string, unknown>) {
  if (appointment.status !== "confirmed") return null;
  const {intended} = desiredEvent(appointment, false);
  const connection = firstPublicationConnection(await tx.get(googleCalendarConnectionRef(input.tenantId)));
  if (!intended || !connection) return null;
  const eventId = hash([randomUUID()]);
  const ref = adminDb.collection("appointment_google_calendar_events").doc(eventId);
  return {eventId, enqueue: () => tx.create(ref, {
    calendar: connection.calendar, ...queuedUpdate(input, intended, connection.policy, "first_publish"),
  })};
}

/** Persist the desired change with the appointment, leaving provider I/O to the worker. */
export async function prepareAutomaticGoogleCalendarUpdate(tx: FirebaseFirestore.Transaction,
  appointment: FirebaseFirestore.DocumentSnapshot, next: Record<string, unknown>, userId: string): Promise<() => void | "first_publish"> {
  const previous = appointment.data();
  const tenantId = previous?.tenantId;
  if (!previous || typeof tenantId !== "string" || !appointment.createTime) return () => {};
  const {intended} = desiredEvent(next, true);
  const confirmedNow = next.status === "confirmed" && previous.status !== "confirmed";
  if (!intended || (!confirmedNow && desiredEvent(previous, true).intended === intended)) return () => {};
  const connection = await tx.get(googleCalendarConnectionRef(tenantId));
  const syncPolicy = connection.get("autoSyncKey");
  const first = firstPublicationConnection(connection);
  const publishPolicy = connection.get("autoPublishKey");
  if (!(syncPolicy || publishPolicy || next.status === "canceled")) return () => {};

  const input = {tenantId, appointmentId: appointment.id, userId};
  const ref = adminDb.collection("appointment_google_calendar_events").doc(eventIdentity(appointment, tenantId));
  const event = (await tx.get(ref)).data() as RecordData | undefined;
  const pending = event?.autoSync;
  if (event?.applied) {
    if (event.applied === removedDigest || typeof syncPolicy !== "string" || !syncPolicy
        || connection.get("eventWriteAuthorized") !== true) return () => {};
    if (event.applied === intended && !event.lease) {
      return () => { if (pending) tx.update(ref, {autoSync: FieldValue.delete(), autoSyncAtMs: FieldValue.delete()}); };
    }
    return () => { tx.update(ref, queuedUpdate(input, intended, syncPolicy)); };
  }

  if (pending?.kind === "first_publish" && next.status === "canceled") {
    if (!event?.publicationStarted) return () => { tx.delete(ref); };
    if (publishPolicy !== pending.policy) return () => {};
    // If the earlier HTTP write might have succeeded, reconcile cancellation at the same destination.
    return () => { tx.update(ref, queuedUpdate(input, removedDigest, pending.policy, "publication_cleanup")); };
  }

  if (next.status !== "confirmed") return () => {};
  if (pending?.kind === "first_publish") {
    if (pending.policy !== publishPolicy) return () => {};
    return () => { tx.update(ref, queuedUpdate(input, intended, pending.policy, "first_publish")); };
  }
  if (!confirmedNow || !first || pending?.kind === "publication_cleanup") return () => {};
  return () => {
    tx.set(ref, {calendar: event?.calendar || first.calendar,
      ...(event ? {publicationStarted: true} : {}),
      ...queuedUpdate(input, intended, first.policy, "first_publish")}, {merge: true});
    return "first_publish" as const;
  };
}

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
  const eventId = eventIdentity(appointment, input.tenantId);
  const ref = adminDb.collection("appointment_google_calendar_events").doc(eventId);
  const connectionRef = googleCalendarConnectionRef(input.tenantId);
  const [recordDoc, connection] = await (tx ? tx.getAll(ref, connectionRef) : adminDb.getAll(ref, connectionRef));
  const record = recordDoc.data() as RecordData | undefined;
  const calendar = record?.calendar ?? connection.get("calendar") as Calendar | undefined;
  const {startAt, endAt, title, remove, details, intended} = desiredEvent(data, Boolean(record));
  const authorized = connection.get("eventWriteAuthorized") === true && Boolean(connection.get("refreshToken"));
  const revision = connection.get("revision");
  const ready = authorized && Boolean(calendar && revision && (record || calendar.writable));
  const proof = intended && calendar && ready ? hash([eventId, intended, revision, calendar.id, input.userId]) : null;
  const working = Boolean(record?.lease && record.lease.until > Date.now());
  return {ref, record, eventId, working, remove, details, calendar, intended, ready, proof, title, startAt, endAt, revision, status: data.status, autoSyncKey: connection.get("autoSyncKey"), autoPublishKey: connection.get("autoPublishKey"),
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
  const job = current.record?.autoSync;
  const automatic = job && job.digest === current.intended && !current.applied ? {
    state: job.policy !== automationPolicy(current, job) ? "paused" : job.state, reason: job.reason ?? null, kind: job.kind ?? "update",
  } : null;
  return {
    title: current.title, startAt: current.startAt, endAt: current.endAt,
    calendar: current.calendar?.name || null, status, ready: current.ready, automatic,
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

async function syncEvent(token: string, current: Context, beforeWrite: () => Promise<unknown>, requireFreeSlot = false) {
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

  if (requireFreeSlot && !event && details) {
    const availability = await queryGoogleCalendarAvailability(token, current.calendar!.id, details.start.dateTime, details.end.dateTime);
    if (availability === "busy") throw new GoogleCalendarError("calendar_slot_occupied", 409, "O horário está ocupado no Google Calendar. Confira a disponibilidade ou escolha outro horário.");
  }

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

export async function syncAppointmentGoogleCalendar(req: Request, input: Subject, membership: TenantMembership | null,
  authorization: string | {job: AutomaticUpdate; eventId: string; dueAt: number}) {
  const leaseId = randomUUID();
  const automatic = typeof authorization === "string" ? null : authorization;
  const reserved = await mutate(input, (current, tx) => {
    if (current.record?.lease && current.record.lease.until > Date.now()) {
      throw new GoogleCalendarError("google_event_busy", 409, "A reunião já está sendo sincronizada. Aguarde alguns segundos e tente novamente.");
    }
    if (automatic) {
      if (current.eventId !== automatic.eventId) throw appointmentChanged();
      if (current.record?.autoSyncAtMs !== automatic.dueAt || automatic.dueAt > Date.now()) {
        throw new GoogleCalendarError("google_event_deferred", 409, "A próxima tentativa de sincronização já está programada.");
      }
      validateAutomaticUpdate(current, automatic.job);
    }
    if (current.applied) return null;
    if (!current.intended || !current.proof || (!automatic && current.proof !== authorization)) throw appointmentChanged();
    tx.set(current.ref, {calendar: current.calendar!, lease: {id: leaseId, until: Date.now() + 90_000}, ...(automatic ? {autoSyncAtMs: Date.now() + 90_000} : {})}, {merge: true});
    return current;
  });
  if (!reserved) return membership ? readAppointmentGoogleCalendar(input, membership) : mutate(input, current => display(current));

  const verifyLease = (current: Context) => {
    if (automatic) validateAutomaticUpdate(current, automatic.job);
    if (current.record?.lease?.id !== leaseId || current.record.lease.until <= Date.now()
        || current.eventId !== reserved.eventId || current.proof !== reserved.proof) throw appointmentChanged();
  };
  let committed = false;
  try {
    const {current, accessToken} = await withGoogleCalendarAccess(req, input.tenantId);
    if (current.revision !== reserved.revision || !current.eventWriteAuthorized) throw connectionChanged();
    const firstPublication = (automatic?.job ?? reserved.record?.autoSync)?.kind === "first_publish";
    await syncEvent(accessToken, reserved, () => mutate(input, (current, tx) => {
      verifyLease(current);
      if (!current.record?.applied && !current.remove && !current.record?.publicationStarted) {
        tx.update(current.ref, {publicationStarted: true});
      }
    }), firstPublication);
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

function automationPolicy(current: Context, job: AutomaticUpdate) {
  return job.kind ? current.autoPublishKey : current.autoSyncKey;
}

function validateAutomaticUpdate(current: Context, job: AutomaticUpdate) {
  if (current.record?.autoSync?.id !== job.id || current.record.autoSync.state !== "queued"
      || current.intended !== job.digest) throw appointmentChanged();
  if (job.kind === "first_publish" && current.status !== "confirmed") throw appointmentChanged();
  if (job.kind === "first_publish" && (!current.endAt || Date.parse(current.endAt) <= Date.now())) {
    throw new GoogleCalendarError("appointment_past", 409, "O horário da reunião já passou.");
  }
  if (automationPolicy(current, job) !== job.policy) {
    throw new GoogleCalendarError("automatic_sync_paused", 409, "A sincronização automática foi desativada. Você pode atualizar o evento pela Agenda.");
  }
}

function retryable(code: string) {
  return ["provider_unavailable", "connection_changed", "google_event_changed", "unexpected_error"].includes(code);
}

export async function runAutomaticGoogleCalendarPass(req: Request, limit: number) {
  const rows = await adminDb.collection("appointment_google_calendar_events")
    .where("autoSyncAtMs", "<=", Date.now()).orderBy("autoSyncAtMs").limit(limit).get();
  const results = await Promise.all(rows.docs.map(async row => {
    const job = row.get("autoSync") as AutomaticUpdate | undefined;
    if (!job || job.state !== "queued" || !job.tenantId || !job.appointmentId || !job.userId) {
      // Valid producers always write a job and due time together.
      await adminDb.runTransaction(async tx => {
        const fresh = await tx.get(row.ref);
        if (fresh.updateTime?.isEqual(row.updateTime)) tx.update(row.ref, {autoSyncAtMs: FieldValue.delete()});
      });
      return "skipped";
    }
    const input = {tenantId: job.tenantId, appointmentId: job.appointmentId, userId: job.userId};
    let reason: string | null = null;
    try {
      await syncAppointmentGoogleCalendar(req, input, null, {job, eventId: row.id, dueAt: row.get("autoSyncAtMs")});
    } catch (error) {
      reason = error instanceof GoogleCalendarError ? error.code
        : error instanceof TenantAccessError ? "appointment_access_changed" : "unexpected_error";
      if (reason === "google_event_busy" || reason === "google_event_deferred") return "skipped";
    }
    return adminDb.runTransaction(async tx => {
      const fresh = await tx.get(row.ref);
      const current = fresh.get("autoSync") as AutomaticUpdate | undefined;
      if (current?.id !== job.id || current.state !== "queued" || Number(fresh.get("lease.until")) > Date.now()) return "skipped";
      if (!reason) {
        tx.update(row.ref, {autoSyncAtMs: FieldValue.delete(), autoSync: FieldValue.delete()});
        return "synced";
      }
      const attempts = current.attempts + 1;
      if (retryable(reason) && attempts < 5) {
        tx.update(row.ref, {autoSyncAtMs: Date.now() + 60_000 * 2 ** (attempts - 1), "autoSync.attempts": attempts});
        return "retry";
      }
      tx.update(row.ref, {autoSyncAtMs: FieldValue.delete(), "autoSync.state": "attention",
        "autoSync.attempts": attempts, "autoSync.reason": reason});
      return "attention";
    });
  }));
  return {checked: rows.size, synced: results.filter(result => result === "synced").length,
    retry: results.filter(result => result === "retry").length, attention: results.filter(result => result === "attention").length};
}
