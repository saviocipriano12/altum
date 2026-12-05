import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function source(path: string) {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("inbox audio uses the resolved media URL without a stale MIME declaration", async () => {
  const inbox = await source("app/cliente/painel/inbox/page.tsx");
  const player = await source("app/cliente/painel/inbox/voice-message-player.tsx");
  assert.match(inbox, /<VoiceMessagePlayer\s+src=\{mediaUrl\}/);
  assert.match(player, /<audio\s+ref=\{audio\}\s+src=\{src\}/);
  assert.doesNotMatch(player, /<source\b[^>]*\btype=/);
  assert.match(inbox, /contentType: blob\.type/);
});

test("remote WhatsApp audio is converted and persisted for mobile playback", async () => {
  const mediaRoute = await source("app/api/tenant/[tenantId]/chats/[chatId]/messages/[messageId]/media/route.ts");
  const playback = await source("lib/server/chat-media-playback.ts");
  assert.match(mediaRoute, /getMessageAudioPlayback\(/);
  assert.match(mediaRoute, /contentType: "audio\/mpeg"/);
  assert.match(playback, /createMobileAudioRenditions\(/);
  assert.match(playback, /saveChatMediaBuffer\([\s\S]*?variant: `playback-/);
  assert.match(playback, /writeMessageMediaReference\([\s\S]*?mediaPlaybackUrl: path/);
});

test("open chat polling requests only newer messages and merges them by id", async () => {
  const messagesRoute = await source("app/api/tenant/[tenantId]/chats/[chatId]/messages/route.ts");
  const queries = await source("lib/server/conversation-queries.ts");
  const inbox = await source("app/cliente/painel/inbox/page.tsx");
  assert.match(messagesRoute, /rawDirection === "newer"/);
  assert.match(messagesRoute, /listChatMessages\(\{ tenantId, chatId, direction, cursor, legacySinceMs, limit: pageLimit \}\)/);
  assert.match(queries, /const ascending = input\.direction === "newer"/);
  assert.match(queries, /startAfter\(\s*await cursorTimestamp\(input\.cursor, \{ collection: "messages", field: "createdAt",[\s\S]*?\}\),\s*input\.cursor\.documentId\s*\)/);
  assert.match(inbox, /incrementalMessages: true/);
  assert.match(inbox, /const visible = nextMessages\.filter[\s\S]*?mergeChatMessages\(current, visible\)/);
  assert.match(inbox, /while \(hasMoreNewer && continuationCursor && drainedPages < 50\)/);
});

test("protected chat media uses authenticated Blob URLs and releases them", async () => {
  const inbox = await source("app/cliente/painel/inbox/page.tsx");
  assert.match(inbox, /readInboxMedia\(\(signal\) => authedFetch\(protectedUrl, \{ signal \}\)/);
  assert.match(inbox, /URL\.createObjectURL\(blob\)/);
  assert.match(inbox, /URL\.revokeObjectURL\(blobUrl\)/);
});

test("Inbox defers secondary channel and AI settings so the first conversation can open sooner", async () => {
  const inbox = await source("app/cliente/painel/inbox/page.tsx");
  assert.match(inbox, /const openingInbox = loadingChats \|\| Boolean\(selectedChatId && loadingMessages\)/);
  assert.match(inbox, /if \(!openingInbox\) \{\s+loadSecondary\(\);\s+return;\s+\}/);
  assert.match(inbox, /window\.setTimeout\(loadSecondary, 4_000\)/);
});

test("Inbox uses a compact first load instead of enriching hundreds of conversations", async () => {
  const inbox = await source("app/cliente/painel/inbox/page.tsx");
  const chatsRoute = await source("app/api/tenant/[tenantId]/chats/route.ts");
  assert.match(inbox, /new URLSearchParams\(\{ limit: "50", view: "compact" \}\)/);
  assert.match(chatsRoute, /const compact = url\.searchParams\.get\("view"\) === "compact"/);
  assert.match(chatsRoute, /compact && !filteredRequest[\s\S]*getChatEnrichmentForPage\(tenantId, scannedDocs\)/);
});

test("CRM opens its lead list before loading cross-chat signals and metrics", async () => {
  const crm = await source("app/cliente/painel/crm/page.tsx");
  const leadsRoute = await source("app/api/tenant/[tenantId]/leads/route.ts");
  assert.match(crm, /leads\?limit=\$\{CRM_PAGE_SIZE\}&view=compact&signals=deferred/);
  assert.match(crm, /setLeads\(nextLeads\)[\s\S]*?void loadSignals\(tenantId, nextLeads[\s\S]*?void readCrmPage<MetricsSummaryPayload>\(tenantId, "metrics-summary"/);
  assert.match(crm, /readCrmPage<CrmPipelinePage>\(tenantId, "pipeline\?view=stages"/);
  assert.match(leadsRoute, /const chatRows = deferSignals \? null : await readLeadPageChatSummary/);
});

test("Reports and campaigns render their operational core before secondary datasets", async () => {
  const reports = await source("app/cliente/painel/relatorios/page.tsx");
  const campaigns = await source("app/cliente/painel/campanhas/page.tsx");
  assert.match(reports, /\/metrics-summary\?rangeDays=\$\{range\}[\s\S]*?setReport\(payload\)[\s\S]*?\.finally\([\s\S]*?setLoading\(false\)/);
  assert.match(reports, /useEffect\(\(\) => \{\s*if \(!tenantId\) return;\s*const controller = new AbortController\(\);\s*setPortfolioError[\s\S]*?\/leads\?view=compact&signals=deferred[\s\S]*?setPortfolio\(\{ items: payload\.items/);
  assert.match(campaigns, /const outbound = read<[^>]+>\("\/outbound-campaigns"[\s\S]*?setOutboundAvailable\(true\)[\s\S]*?\.finally\([\s\S]*?setLoading\(false\)/);
  assert.match(campaigns, /await Promise\.all\(\[outbound,\s*read<CaptureFormsPayload>[\s\S]*?read<ConversionHealthResponse>/);
});

test("Assistente Cyprian libera as configurações antes dos indicadores secundários", async () => {
  const ai = await source("app/cliente/painel/ia/page.tsx");
  assert.match(ai, /void Promise\.allSettled\(\[[\s\S]*?"\/kb-docs"[\s\S]*?setKbDocs\(items \|\| \[\]\)[\s\S]*?"\/ai-logs"[\s\S]*?setLogs\(items \|\| \[\]\)/);
  assert.match(ai, /await get<[^\n]*\{[\s\S]*?>\("\/settings\/ai"\)[\s\S]*?setSettingsReady\(true\)[\s\S]*?finally \{\s*if \(!controller\.signal\.aborted\) setLoading\(false\)/);
});

test("stored chat audio streams authenticated bytes without requiring a signed URL", async () => {
  const mediaRoute = await source("app/api/tenant/[tenantId]/chats/[chatId]/messages/[messageId]/media/route.ts");
  assert.match(mediaRoute, /storedFile\.download\(\)/);
  assert.match(mediaRoute, /if \(resolveUrl && storedFile\) \{[\s\S]*?getSignedUrl\(/);
  assert.match(mediaRoute, /await assertMessageMediaSource\(mediaSource\);\s+return new NextResponse\(new Uint8Array\(media\.buffer\)/);
  assert.match(mediaRoute, /Conversão de áudio indisponível; preservando arquivo original/);
});

test("Inbox loads protected audio as an authenticated Blob instead of a fragile signed URL", async () => {
  const inbox = await source("app/cliente/painel/inbox/page.tsx");
  const media = await source("lib/inbox-media-read.ts");
  assert.match(inbox, /function AudioAttachment[\s\S]*?useProtectedMessageMedia\(message\)/);
  assert.match(inbox, /readInboxMedia\(\(signal\) => authedFetch\(protectedUrl, \{ signal \}\)/);
  assert.match(media, /const blob = await response\.blob\(\)/);
});

test("Meta webhook rejects invalid signatures before processing events", async () => {
  const webhook = await source("app/api/webhooks/meta/route.ts");
  assert.match(webhook, /Webhook Meta bloqueado por assinatura divergente/);
  assert.match(webhook, /Assinatura do webhook invalida/);
  assert.match(webhook, /status: 401/);
  assert.doesNotMatch(webhook, /modo tolerante/);
});

test("ecommerce webhooks never accept an unsigned legacy connection", async () => {
  const ecommerce = await source("lib/server/ecommerce.ts");
  assert.match(ecommerce, /const configured = clean\(process\.env\.ECOMMERCE_WEBHOOK_TOKEN[\s\S]*if \(!configured\) return false;/);
  assert.doesNotMatch(ecommerce, /if \(!configured\) return true;/);
});

test("public lead entry points have a shared server-side rate limit", async () => {
  const paths = [
    "app/api/public/contact/submit/route.ts",
    "app/api/public/diagnostic/submit/route.ts",
    "app/api/public/forms/[formId]/submit/route.ts",
    "app/api/public/forms/[formId]/chat/start/route.ts",
    "app/api/public/chats/[chatId]/messages/route.ts",
  ];

  for (const path of paths) {
    const route = await source(path);
    assert.match(route, /assertPublicRateLimit/);
    assert.match(route, /PublicRateLimitError/);
    assert.match(route, /status: 429/);
  }
});

test("Firestore rules isolate commercial records by assignment for client agents", async () => {
  const rules = await source("firestore.rules");
  assert.match(rules, /function canReadCommercialRecord/);
  assert.match(rules, /function recordAssignedToMe/);
  assert.match(rules, /match \/leads\/\{leadId\}[\s\S]*allow read: if canReadCommercialRecord/);
  assert.match(rules, /match \/chats\/\{chatId\}\s*\{\s*allow read: if canReadChatRecord\(resource\.data\.tenantId, resource\.data\)/);
  assert.match(rules, /match \/messages\/\{messageId\}\s*\{\s*allow read: if messageMatchesChat\(resource\.data\) && canReadChat\(resource\.data\.chatId\)/);
  assert.doesNotMatch(rules, /match \/leads\/\{leadId\}\s*\{\s*allow read: if isAdmin\(\) \|\| isOwner\(resource\.data\.ownerId\) \|\| hasTenantMembership/);
});

test("admin detail screens use authenticated server reads instead of browser Firestore listeners", async () => {
  const portal = await source("app/admin/clientes/[id]/portal/page.tsx");
  const leadDetail = await source("app/admin/prospeccao/[id]/page.tsx");
  const chat = await source("app/admin/chat/page.tsx");

  assert.match(portal, /\/api\/admin\/clientes\/\$\{encodeURIComponent\(clientId\)\}\/summary/);
  assert.match(leadDetail, /\/api\/admin\/leads\/\$\{encodeURIComponent\(leadId\)\}/);
  assert.match(chat, /\/api\/admin\/chats\/\$\{encodeURIComponent\(selectedChatId\)\}\/actions/);
  assert.doesNotMatch(leadDetail, /onSnapshot\(doc\(db, "leads"/);
});

test("administrative chat mutations validate chat ownership on the server", async () => {
  const actions = await source("app/api/admin/chats/[chatId]/actions/route.ts");
  assert.match(actions, /chatSnap\.get\("ownerId"\) !== actor\.uid/);
  assert.match(actions, /messageSnap\.get\("chatId"\) !== cleanChatId/);
  assert.match(actions, /FieldValue\.serverTimestamp\(\)/);
});
