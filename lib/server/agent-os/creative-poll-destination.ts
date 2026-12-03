import "server-only";

import { RouteAuthError } from "@/app/lib/server/route-auth";

function invalid(): never {
  throw new RouteAuthError(409, "media_poll_destination_invalid", "O destino de consulta não corresponde ao recurso do provedor aprovado.");
}

function providerUrl(value: unknown) {
  if (typeof value !== "string" || !value.trim() || /[\\\u0000-\u0020]/.test(value.trim())) return invalid();
  let url: URL;
  try { url = new URL(value); } catch { return invalid(); }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return invalid();
  return url;
}

export function creativePollDestination(input: {
  provider: string;
  baseUrl: unknown;
  jobId: unknown;
  value: unknown;
  resultFor?: URL;
}) {
  const url = providerUrl(input.value);
  const jobId = input.jobId;
  if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(jobId)) return invalid();
  const base = providerUrl(input.baseUrl);
  if (base.search) return invalid();

  if (input.provider === "fal") {
    if (base.hostname !== "queue.fal.run" || url.origin !== base.origin) return invalid();
    const match = /^\/([a-z0-9_-]+)\/([a-z0-9_-]+)\/requests\/([a-z0-9_-]+)(\/status)?$/i.exec(url.pathname);
    if (!match || match[3] !== jobId) return invalid();
    if (input.resultFor && (match[4] || url.pathname !== input.resultFor.pathname.replace(/\/status$/, ""))) return invalid();
    if (url.search && (!match[4] || !/^\?logs=[01]$/.test(url.search))) return invalid();
    return url;
  }

  if (url.search) return invalid();
  if (input.provider === "higgsfield") {
    if (!["api.higgsfield.ai", "platform.higgsfield.ai"].includes(base.hostname)
      || url.hostname !== "api.higgsfield.ai" || input.resultFor || url.pathname !== `/requests/${jobId}/status`) return invalid();
    return url;
  }

  if (input.resultFor) return invalid();
  if (input.provider === "replicate" && base.hostname === "api.replicate.com" && url.origin === base.origin
    && url.pathname === `/v1/predictions/${jobId}`) return url;
  if (input.provider === "ltx-cloud" && ["api.ltx.io", "api.ltx.video"].includes(base.hostname) && url.hostname === "api.ltx.io"
    && url.pathname === `/v2/text-to-video/${jobId}`) return url;
  if (input.provider === "alibaba-model-studio" && /^(?:dashscope(?:-[a-z0-9-]+)?|[a-z0-9-]+\.[a-z0-9-]+\.maas)\.aliyuncs\.com$/.test(base.hostname)
    && url.origin === base.origin && url.pathname === `/api/v1/tasks/${jobId}`) return url;
  return invalid();
}
