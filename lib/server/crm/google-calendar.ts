import "server-only";
import {createHash, randomBytes} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {getAppBaseUrl} from "@/app/lib/server/integration-oauth";
import {canEncryptSecrets, decryptSecret, encryptSecret} from "@/app/lib/server/secret-crypto";
import {assertTransactionalTenantAuthority} from "@/lib/server/tenant-operation-authority";

const collection = "tenant_google_calendar_connections";
const tokenUrl = "https://oauth2.googleapis.com/token";
export const calendarApi = "https://www.googleapis.com/calendar/v3";
const scopes = ["calendar.calendarlist.readonly", "calendar.events.freebusy"].map(scope => "https://www.googleapis.com/auth/" + scope);
const eventScope = "https://www.googleapis.com/auth/calendar.events";
export const calendarSettingsPath = "/cliente/painel/configuracoes/integracoes/agenda";
export const calendarCallbackPath = "/api/integrations/google-calendar/callback";
export const calendarOAuthCookie = "cyprian_calendar_oauth";
export const calendarOAuthLifetime = 600;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const hash = (value: string) => createHash("sha256").update(value).digest("base64url");

type CalendarChoice = {id: string; name: string; writable?: true};
type Connection = {
  revision?: string;
  refreshToken?: string;
  calendar?: CalendarChoice;
  eventWriteAuthorized?: true;
  autoSyncKey?: string;
  autoPublishKey?: string;
  aiBookingKey?: string;
  pending?: {userId: string; challenge: string; expiresAt: number; publishEvents?: boolean};
};
type OAuthBrowser = {tenantId: string; state: string; verifier: string};

export class GoogleCalendarError extends Error {
  constructor(public code: string, public status: number, message: string) { super(message); }
}

function env(req?: Request) {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim();
  const baseUrl = getAppBaseUrl(req);
  return clientId && clientSecret && baseUrl && canEncryptSecrets()
    ? {clientId, clientSecret, redirectUri: new URL(calendarCallbackPath, baseUrl).toString()} : null;
}

function config(req?: Request) {
  const value = env(req);
  if (!value) throw new GoogleCalendarError("unavailable", 503, "A conexão com o Google Calendar está indisponível neste ambiente.");
  return value;
}

export function providerUnavailable() {
  return new GoogleCalendarError("provider_unavailable", 502, "Não deu para acessar o Google Calendar agora. Tente novamente.");
}

export function reconnectRequired() {
  return new GoogleCalendarError("reconnect_required", 409, "O acesso ao Google Calendar expirou. Peça a um administrador para reconectar.");
}

export function connectionChanged() {
  return new GoogleCalendarError("connection_changed", 409, "A conexão mudou. Atualize a página e tente novamente.");
}

const manage = (tx: FirebaseFirestore.Transaction, tenantId: string, userId: string) =>
  assertTransactionalTenantAuthority(tx, {tenantId, userId, capability: "manage_channels", module: "crm"});

export const googleCalendarConnectionRef = (tenantId: string) => adminDb.collection(collection).doc(tenantId);

export async function readGoogleCalendarConnection(req: Request, tenantId: string) {
  const snap = await googleCalendarConnectionRef(tenantId).get();
  const data = snap.data() as Connection | undefined;
  return {configured: Boolean(env(req)), authorized: Boolean(data?.refreshToken), calendar: data?.calendar?.name || null, ...(data?.aiBookingKey ? {aiBooking: true} : {}),
    ...(data?.eventWriteAuthorized ? {eventWriteAuthorized: true, calendarWritable: data.calendar?.writable === true, ...(data.autoSyncKey ? {autoSync: true} : {}), ...(data.autoPublishKey ? {autoPublish: true} : {})} : {})};
}

export async function startGoogleCalendar(req: Request, tenantId: string, userId: string, publishEvents = false) {
  const {clientId, redirectUri} = config(req);
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const challenge = hash(verifier);
  await adminDb.runTransaction(async tx => {
    await manage(tx, tenantId, userId);
    tx.set(googleCalendarConnectionRef(tenantId), {pending: {userId, challenge: hash(state + challenge), expiresAt: Date.now() + calendarOAuthLifetime * 1000, publishEvents}}, {merge: true});
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({client_id: clientId, redirect_uri: redirectUri,
    response_type: "code", access_type: "offline", prompt: "consent select_account", scope: (publishEvents ? [...scopes, eventScope] : scopes).join(" "),
    state, code_challenge: challenge, code_challenge_method: "S256"}).toString();
  const browser: OAuthBrowser = {tenantId, state, verifier};
  return {url: url.toString(), cookie: JSON.stringify(browser)};
}

export function readCalendarOAuthBrowser(cookie: string | undefined, state: string | null): OAuthBrowser | null {
  if (!cookie || !state || !tokenPattern.test(state)) return null;
  try {
    const value = JSON.parse(cookie) as Partial<OAuthBrowser> | null;
    if (value?.state === state && typeof value.verifier === "string" && tokenPattern.test(value.verifier)
        && typeof value.tenantId === "string" && /^[^/\s]{1,180}$/.test(value.tenantId)) {
      return {state, verifier: value.verifier, tenantId: value.tenantId};
    }
  } catch { /* Invalid cookie. */ }
  return null;
}

async function googleToken(input: URLSearchParams) {
  try {
    const response = await fetch(tokenUrl, {method: "POST", body: input, cache: "no-store", signal: AbortSignal.timeout(8000)});
    const data = await response.json() as {access_token?: string; refresh_token?: string; error?: string; scope?: string};
    if (!response.ok && data?.error === "invalid_grant") throw reconnectRequired();
    if (response.ok && data?.access_token) return data;
  } catch (error) {
    if (error instanceof GoogleCalendarError) throw error;
  }
  throw providerUnavailable();
}

export async function finishGoogleCalendar(req: Request, browser: OAuthBrowser, code: string) {
  const {clientId, clientSecret, redirectUri} = config(req);
  const ref = googleCalendarConnectionRef(browser.tenantId);
  const challenge = hash(browser.state + hash(browser.verifier));
  const snap = await ref.get();
  const pending = (snap.data() as Connection | undefined)?.pending;
  if (pending?.challenge !== challenge || pending.expiresAt <= Date.now()) throw connectionChanged();
  const revision = randomBytes(24).toString("base64url");
  await adminDb.runTransaction(async tx => {
    await manage(tx, browser.tenantId, pending.userId);
    const current = (await tx.get(ref)).data() as Connection | undefined;
    if (current?.pending?.challenge !== challenge || current.pending.expiresAt <= Date.now()
        || current.pending.userId !== pending.userId) throw connectionChanged();
    // Consuming the browser attempt also serializes concurrent callbacks.
    tx.update(ref, {pending: FieldValue.delete(), completing: revision});
  });

  try {
    const data = await googleToken(new URLSearchParams({client_id: clientId, client_secret: clientSecret,
      redirect_uri: redirectUri, code, code_verifier: browser.verifier, grant_type: "authorization_code"}));
    if (!data.refresh_token || !(pending.publishEvents ? [...scopes, eventScope] : scopes).every(scope => data.scope?.split(/\s+/).includes(scope))) {
      throw new GoogleCalendarError("permissions_required", 409, "Confira as permissões de agenda solicitadas pelo Google para continuar.");
    }
    const encrypted = encryptSecret(data.refresh_token);
    await adminDb.runTransaction(async tx => {
      await manage(tx, browser.tenantId, pending.userId);
      const current = await tx.get(ref);
      if (current.get("completing") !== revision || current.get("pending")) throw connectionChanged();
      tx.set(ref, {revision, refreshToken: encrypted, ...(pending.publishEvents ? {eventWriteAuthorized: true} : {}), updatedAt: FieldValue.serverTimestamp()});
    });
  } finally {
    await adminDb.runTransaction(async tx => {
      if ((await tx.get(ref)).get("completing") === revision) tx.update(ref, {completing: FieldValue.delete()});
    }).catch(() => { /* A subsequent connection attempt can supersede this one. */ });
  }
}

async function googleRequest<T>(path: string, token: string, body?: object): Promise<T> {
  try {
    const response = await fetch(calendarApi + path, {method: body ? "POST" : "GET",
      headers: {Authorization: "Bearer " + token, ...(body ? {"Content-Type": "application/json"} : {})},
      ...(body ? {body: JSON.stringify(body)} : {}), cache: "no-store", signal: AbortSignal.timeout(8000)});
    if (response.status === 401) throw reconnectRequired();
    if (response.ok) return await response.json() as T;
  } catch (error) {
    if (error instanceof GoogleCalendarError) throw error;
  }
  throw providerUnavailable();
}

export async function withGoogleCalendarAccess(req: Request | undefined, tenantId: string) {
  const {clientId, clientSecret} = config(req);
  const current = (await googleCalendarConnectionRef(tenantId).get()).data() as Connection | undefined;
  if (!current?.refreshToken || !current.revision) throw reconnectRequired();
  const data = await googleToken(new URLSearchParams({client_id: clientId, client_secret: clientSecret,
    refresh_token: decryptSecret(current.refreshToken), grant_type: "refresh_token"}));
  return {current, accessToken: data.access_token!};
}

export type ProviderCalendar = {id?: string; summary?: string; summaryOverride?: string; accessRole?: string; deleted?: boolean};
function toChoice(value: ProviderCalendar, showWritable = false): CalendarChoice | null {
  if (!value.id || value.deleted || !["freeBusyReader", "reader", "writerWithoutPrivateAccess", "writer", "owner"].includes(value.accessRole || "")) return null;
  return {id: value.id, name: (value.summaryOverride || value.summary || value.id).slice(0, 180),
    ...(showWritable && canWriteGoogleCalendar(value) ? {writable: true} : {})};
}

export function canWriteGoogleCalendar(value: ProviderCalendar) {
  return ["writer", "writerWithoutPrivateAccess", "owner"].includes(value.accessRole || "") && !value.deleted;
}

export async function listGoogleCalendars(req: Request, tenantId: string, page?: string) {
  const {current, accessToken} = await withGoogleCalendarAccess(req, tenantId);
  const query = new URLSearchParams({maxResults: "100", ...(page ? {pageToken: page} : {})});
  const data = await googleRequest<{items?: ProviderCalendar[]; nextPageToken?: string}>("/users/me/calendarList?" + query, accessToken);
  if ((await googleCalendarConnectionRef(tenantId).get()).get("revision") !== current.revision) throw connectionChanged();
  return {calendars: (data.items || []).flatMap(item => { const choice = toChoice(item, current.eventWriteAuthorized); return choice ? [choice] : []; }),
    nextPage: data.nextPageToken || null};
}

export async function selectGoogleCalendar(req: Request, tenantId: string, userId: string, id: string) {
  const {current, accessToken} = await withGoogleCalendarAccess(req, tenantId);
  const choice = toChoice(await googleRequest<ProviderCalendar>("/users/me/calendarList/" + encodeURIComponent(id), accessToken), current.eventWriteAuthorized);
  if (!choice || choice.id !== id) throw new GoogleCalendarError("calendar_unavailable", 409, "Escolha um calendário com acesso a horários livres e ocupados.");
  const now = Date.now();
  await queryGoogleCalendarAvailability(accessToken, choice.id, new Date(now).toISOString(), new Date(now + 60_000).toISOString());
  await adminDb.runTransaction(async tx => {
    await manage(tx, tenantId, userId);
    const ref = googleCalendarConnectionRef(tenantId);
    if ((await tx.get(ref)).get("revision") !== current.revision) throw connectionChanged();
    tx.update(ref, {calendar: choice, revision: randomBytes(24).toString("base64url"), updatedAt: FieldValue.serverTimestamp()});
  });
}

export async function queryGoogleCalendarAvailability(accessToken: string, id: string, startAt: string, endAt: string) {
  const data = await googleRequest<{calendars?: Record<string, {errors?: {reason?: string}[]; busy?: unknown[]}>}>("/freeBusy", accessToken,
    {timeMin: startAt, timeMax: endAt, items: [{id}]});
  const selected = data.calendars && Object.hasOwn(data.calendars, id) ? data.calendars[id] : null;
  if (selected?.errors?.some(error => error.reason === "notFound" || error.reason === "forbidden")) throw reconnectRequired();
  if (!Array.isArray(selected?.busy) || selected.errors?.length) throw providerUnavailable();
  const from = Date.parse(startAt), to = Date.parse(endAt);
  let busy = false;
  for (const range of selected.busy) {
    if (!range || typeof range !== "object" || !("start" in range) || !("end" in range)
        || typeof range.start !== "string" || typeof range.end !== "string") throw providerUnavailable();
    const start = Date.parse(range.start), end = Date.parse(range.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw providerUnavailable();
    if (start < to && end > from) busy = true;
  }
  return busy ? "busy" as const : "free" as const;
}

export async function checkGoogleCalendar(req: Request, tenantId: string, startAt: string, endAt: string) {
  const {current, accessToken} = await withGoogleCalendarAccess(req, tenantId);
  if (!current.calendar) throw new GoogleCalendarError("choose_calendar", 409, "Escolha um calendário da empresa antes de consultar horários.");
  const availability = await queryGoogleCalendarAvailability(accessToken, current.calendar.id, startAt, endAt);
  if ((await googleCalendarConnectionRef(tenantId).get()).get("revision") !== current.revision) throw connectionChanged();
  return {availability, calendar: current.calendar.name};
}

export async function setGoogleCalendarAutomation(tenantId: string, userId: string, enabled: boolean, kind: "update" | "publish" | "ai_booking") {
  const key = kind === "publish" ? "autoPublishKey" : kind === "ai_booking" ? "aiBookingKey" : "autoSyncKey";
  await adminDb.runTransaction(async tx => {
    await manage(tx, tenantId, userId);
    const ref = googleCalendarConnectionRef(tenantId);
    const current = (await tx.get(ref)).data() as Connection | undefined;
    if (!enabled && !current?.[key]) return;
    if (enabled && kind === "ai_booking" && (!current?.refreshToken || !current.calendar)) {
      throw new GoogleCalendarError("calendar_required", 409, "Escolha um calendário para a IA consultar antes de confirmar reuniões.");
    }
    if (enabled && kind !== "ai_booking" && (!current?.eventWriteAuthorized || !current.refreshToken || !current.calendar?.writable)) {
      throw new GoogleCalendarError("calendar_write_unavailable", 409, "Autorize a publicação e escolha um calendário editável antes de ativar a sincronização.");
    }
    if (enabled && current?.[key]) return;
    tx.update(ref, {[key]: enabled ? randomBytes(24).toString("base64url") : FieldValue.delete(), updatedAt: FieldValue.serverTimestamp()});
  });
}

export async function disconnectGoogleCalendar(tenantId: string, userId: string) {
  await adminDb.runTransaction(async tx => {
    await manage(tx, tenantId, userId);
    tx.delete(googleCalendarConnectionRef(tenantId));
  });
}
