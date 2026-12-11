import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const upstreamUrl = "https://cyprian-hml-review-savio.vercel.app/api/webhooks/whatsapp";
const maxBodyBytes = 4 * 1024 * 1024;
const signaturePattern = /^sha256=[a-f0-9]{64}$/i;
const responseHeaders = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

function reply(status, body = null, headers = {}) {
  return new Response(body, { status, headers: { ...responseHeaders, ...headers } });
}

function matchesToken(actual, expected) {
  if (!actual || actual.length > 512) return false;
  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

async function readBody(request) {
  if (Number(request.headers.get("content-length")) > maxBodyBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);

  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > maxBodyBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function isMetaEnvelope(body) {
  try {
    const data = JSON.parse(body.toString("utf8"));
    return data?.object === "whatsapp_business_account" && Array.isArray(data.entry) &&
      !Object.hasOwn(data, "channelId");
  } catch {
    return false;
  }
}

export async function forwardWhatsAppWebhook(request, { env = process.env, fetchUpstream = fetch } = {}) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/whatsapp") return reply(404);
  if (request.method !== "GET" && request.method !== "POST") return reply(405, null, { allow: "GET, POST" });

  const { CYPRIAN_PILOT_PORTAL_ACCESS: portalAccess, CYPRIAN_PILOT_META_VERIFY_TOKEN: verifyToken,
    CYPRIAN_PILOT_META_APP_SECRET: appSecret } = env;
  if (!portalAccess || !verifyToken || !appSecret) return reply(503);

  if (request.method === "GET") {
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (url.searchParams.get("hub.mode") !== "subscribe" || !challenge || challenge.length > 256 ||
        !matchesToken(token, verifyToken)) return reply(403);
    return reply(200, challenge, { "content-type": "text/plain; charset=utf-8" });
  }

  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return reply(415);
  const signature = request.headers.get("x-hub-signature-256") || "";
  if (!signaturePattern.test(signature)) return reply(401);

  let body;
  try {
    body = await readBody(request);
  } catch {
    return reply(400);
  }
  if (!body) return reply(413);
  const expected = createHmac("sha256", appSecret).update(body).digest();
  if (!timingSafeEqual(Buffer.from(signature.slice(7), "hex"), expected)) return reply(401);
  if (!isMetaEnvelope(body)) return reply(400);

  try {
    const response = await fetchUpstream(new URL(upstreamUrl), {
      method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(25_000),
      headers: new Headers({ "x-vercel-protection-bypass": portalAccess,
        "content-type": "application/json", "x-hub-signature-256": signature }),
    });
    await response.body?.cancel();
    if (response.ok) return reply(200);
    return reply(response.status >= 400 ? response.status : 502);
  } catch {
    return reply(502);
  }
}
