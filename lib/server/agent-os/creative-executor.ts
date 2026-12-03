import { decryptSecret } from "@/app/lib/server/secret-crypto";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { signedStorageReadUrl } from "@/lib/server/firebase-storage";
import { routeCreativeModel } from "@/lib/server/agent-os/creative-model-router";
import { creativePollDestination } from "@/lib/server/agent-os/creative-poll-destination";
import { CreativeSubmissionDenied } from "@/lib/server/agent-os/creative-mission-admission";
import { acknowledgeCreativeSubmission, beginCreativeSubmission, rejectCreativeSubmission } from "./creative-submission-receipt";

export type CreativeJob = {
  id: string;
  capability: string;
  format: string;
  prompt: string;
  tenantId: string;
  projectId: string;
  outputId: string;
  creativeModel?: unknown;
  identityReferenceId?: unknown;
  sourceImageStoragePath?: unknown;
};

export type MediaConnection = {
  providerId?: unknown;
  displayName?: unknown;
  baseUrl?: unknown;
  credential?: unknown;
  creativeModel?: unknown;
  connectionType?: unknown;
};

export type CreativeExecutionResult = {
  providerJobId: string | null;
  providerStatusUrl: string | null;
  assetUrl: string | null;
  status: "submitted" | "completed";
};

export type CreativeExecutionAttempt = {
  connectionId: string;
  providerId: string;
  tenantId?: string;
  status: "started" | "failed" | "submitted" | "completed";
  reason?: string;
};

export type RoutedCreativeExecutionResult = CreativeExecutionResult & {
  connectionId: string;
  providerId: string;
  attempts: CreativeExecutionAttempt[];
  submissionToken?: string;
  pollable?: boolean;
};

export function creativeExecutorEndpoint(value: unknown) {
  if (typeof value !== "string" || !value.trim()) {
    throw new RouteAuthError(409, "media_endpoint_missing", "A conexão de mídia precisa de uma URL de executor para rodar este job.");
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new RouteAuthError(400, "media_endpoint_invalid", "A URL do executor de mídia é inválida."); }
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHost)) {
    throw new RouteAuthError(400, "media_endpoint_unsafe", "O executor de mídia deve usar HTTPS, exceto um serviço local em localhost.");
  }
  return url.toString();
}

function optionalUrl(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.toString() : null;
  } catch { return null; }
}

function providerId(connection: MediaConnection) {
  return typeof connection.providerId === "string" ? connection.providerId.trim().toLowerCase() : "";
}

function configuredModel(connection: MediaConnection, fallback: string) {
  return typeof connection.creativeModel === "string" && /^[a-z0-9][a-z0-9_./-]{2,180}$/i.test(connection.creativeModel)
    ? connection.creativeModel : fallback;
}

export function outputUrl(value: unknown): string | null {
  const direct = optionalUrl(value);
  if (direct) return direct;
  if (Array.isArray(value)) return value.map(outputUrl).find((item): item is string => Boolean(item)) || null;
  if (value && typeof value === "object") {
    for (const key of ["url", "video", "video_url", "output_url", "download_url", "image", "image_url", "audio", "audio_url", "output", "data", "images"]) {
      const found = outputUrl((value as Record<string, unknown>)[key]);
      if (found) return found;
    }
  }
  return null;
}

function providerEndpoint(connection: MediaConnection, fallback: string) {
  const configured = typeof connection.baseUrl === "string" && connection.baseUrl.trim() ? connection.baseUrl.trim() : fallback;
  // The legacy LTX hostname was copied from its web presence, not from the
  // documented REST API. Preserve old saved connections while sending jobs to
  // the actual API host.
  return creativeExecutorEndpoint(configured.replace("https://api.ltx.video", "https://api.ltx.io")).replace(/\/$/, "");
}

export function alibabaApiRoot(value: unknown) {
  const baseUrl = creativeExecutorEndpoint(value);
  const url = new URL(baseUrl);
  return `${url.origin}/api/v1`;
}

function providerError(payload: Record<string, unknown>, fallback: string) {
  const value = payload.detail || payload.error || payload.message;
  return typeof value === "string" && value.trim() ? value.slice(0, 500) : fallback;
}

async function executeFal(job: CreativeJob, connection: MediaConnection, credential: string, submit: typeof fetch): Promise<CreativeExecutionResult> {
  const baseUrl = creativeExecutorEndpoint(connection.baseUrl).replace(/\/$/, "");
  const model = configuredModel({ ...connection, creativeModel: job.creativeModel || connection.creativeModel }, job.format === "video" ? "bytedance/seedance-2.0/text-to-video" : "fal-ai/flux-2/klein/9b");
  const body: Record<string, unknown> = { prompt: job.prompt };
  if (model === "higgsfield-ai/soul/v2/standard" && typeof job.identityReferenceId === "string" && /^[A-Za-z0-9-]{20,80}$/.test(job.identityReferenceId)) {
    body.custom_reference_id = job.identityReferenceId;
    body.custom_reference_strength = 1;
  }
  const response = await submit(`${baseUrl}/${model}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Key ${credential}` },
    // Keep the first provider call to the common prompt-only contract. The
    // provider-specific adapter can add inspected schema fields later without
    // guessing duration, ratio, or image-size parameter names.
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(90_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(502, "fal_generation_failed", providerError(payload, "A fal não aceitou a geração."));
  const assetUrl = outputUrl(payload);
  return {
    providerJobId: typeof payload.request_id === "string" ? payload.request_id : null,
    providerStatusUrl: optionalUrl(payload.status_url) || optionalUrl(payload.response_url),
    assetUrl,
    status: assetUrl ? "completed" : "submitted",
  };
}

async function executeReplicate(job: CreativeJob, connection: MediaConnection, credential: string, submit: typeof fetch): Promise<CreativeExecutionResult> {
  const baseUrl = creativeExecutorEndpoint(connection.baseUrl).replace(/\/$/, "");
  const model = configuredModel({ ...connection, creativeModel: job.creativeModel || connection.creativeModel }, job.format === "video" ? "bytedance/seedance-1-pro" : "black-forest-labs/flux-schnell").split("/");
  if (model.length !== 2) throw new RouteAuthError(400, "replicate_model_invalid", "O modelo padrão da conexão Replicate é inválido.");
  const response = await submit(`${baseUrl}/models/${model[0]}/${model[1]}/predictions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}`, Prefer: "wait=10" },
    body: JSON.stringify({ input: { prompt: job.prompt } }),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(502, "replicate_generation_failed", providerError(payload, "A Replicate não aceitou a geração."));
  const status = String(payload.status || "").toLowerCase();
  const assetUrl = outputUrl(payload.output);
  if (!assetUrl && ["succeeded", "successful", "completed", "failed", "canceled", "cancelled"].includes(status)) {
    throw new RouteAuthError(502, "replicate_output_missing", "A Replicate encerrou a geração sem retornar um arquivo utilizável.");
  }
  const urls = payload.urls && typeof payload.urls === "object" ? payload.urls as Record<string, unknown> : {};
  return {
    providerJobId: typeof payload.id === "string" ? payload.id : null,
    providerStatusUrl: optionalUrl(urls.get),
    assetUrl,
    // A completed provider task without a usable asset must not be delivered
    // as a successful render. Keep polling only while truly in progress.
    status: assetUrl ? "completed" : "submitted",
  };
}

/** Higgsfield uses the same asynchronous request shape as fal, but authenticates
 * with `Authorization: Key <complete key>` and has its own API hostname. */
async function executeHiggsfield(job: CreativeJob, connection: MediaConnection, credential: string, submit: typeof fetch): Promise<CreativeExecutionResult> {
  const baseUrl = creativeExecutorEndpoint(connection.baseUrl).replace(/\/$/, "");
  const model = configuredModel({ ...connection, creativeModel: job.creativeModel || connection.creativeModel }, job.format === "video" ? "bytedance/seedance-2.0/text-to-video" : "higgsfield-ai/soul/standard");
  const body: Record<string, unknown> = { prompt: job.prompt };
  // This is an intentionally narrow adapter for the documented Seedance image
  // to video endpoint. The source is kept private in Altum; the provider gets a
  // short-lived signed read URL only while executing this already-approved job.
  if (model === "bytedance/seedance-2.5/image-to-video") {
    const storagePath = typeof job.sourceImageStoragePath === "string" ? job.sourceImageStoragePath : "";
    const expectedPrefix = `agent-media/${job.tenantId}/`;
    if (!storagePath.startsWith(expectedPrefix) || storagePath.includes("..")) {
      throw new RouteAuthError(409, "video_source_missing", "A imagem-base privada necessária para animar este vídeo não está disponível.");
    }
    const imageUrl = await signedStorageReadUrl(storagePath);
    if (!imageUrl) throw new RouteAuthError(409, "video_source_unavailable", "Não foi possível liberar a imagem-base para a geração do vídeo.");
    body.image_url = imageUrl;
    body.duration = 5;
    body.resolution = "720p";
    body.output_format = "mp4";
    body.generate_audio = true;
  }
  if (model === "higgsfield-ai/soul/v2/standard" && typeof job.identityReferenceId === "string" && /^[A-Za-z0-9-]{20,80}$/.test(job.identityReferenceId)) {
    body.custom_reference_id = job.identityReferenceId;
    body.custom_reference_strength = 1;
  }
  const response = await submit(`${baseUrl}/${model}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Key ${credential}` },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(90_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(502, "higgsfield_generation_failed", providerError(payload, "O Higgsfield não aceitou a geração."));
  const assetUrl = outputUrl(payload);
  return {
    providerJobId: typeof payload.request_id === "string" ? payload.request_id : null,
    providerStatusUrl: optionalUrl(payload.status_url) || (typeof payload.request_id === "string" ? `${baseUrl}/requests/${encodeURIComponent(payload.request_id)}/status` : null),
    assetUrl,
    status: assetUrl ? "completed" : "submitted",
  };
}

/**
 * Qwen Image implements the OpenAI Images contract at Model Studio's
 * compatible-mode base URL. This is intentionally a dedicated adapter rather
 * than treating every OpenAI-compatible text API as a media provider.
 */
async function executeAlibabaImage(job: CreativeJob, connection: MediaConnection, credential: string, submit: typeof fetch): Promise<CreativeExecutionResult> {
  const baseUrl = creativeExecutorEndpoint(connection.baseUrl).replace(/\/$/, "");
  const model = configuredModel({ ...connection, creativeModel: job.creativeModel || connection.creativeModel }, "qwen-image-3.0");
  const response = await submit(`${baseUrl}/images/generations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
    body: JSON.stringify({ model, prompt: job.prompt, n: 1, prompt_extend: true, ...(model.startsWith("qwen-image-3.0") ? { enable_thinking: true } : {}) }),
    cache: "no-store",
    // The documented synchronous image endpoint may legitimately take longer
    // than an ordinary chat completion.
    signal: AbortSignal.timeout(120_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(502, "alibaba_image_generation_failed", providerError(payload, "O Alibaba Model Studio não aceitou a geração de imagem."));
  const assetUrl = outputUrl(payload.data) || outputUrl(payload.output) || outputUrl(payload);
  if (!assetUrl) throw new RouteAuthError(502, "alibaba_image_missing", "O Alibaba Model Studio concluiu a solicitação sem retornar uma imagem utilizável.");
  return {
    providerJobId: response.headers.get("x-request-id") || null,
    providerStatusUrl: null,
    assetUrl,
    status: "completed",
  };
}

/** Wan's video endpoint is intentionally separate from OpenAI-compatible
 * chat/images: it creates an asynchronous task, which the media worker polls
 * through the documented /api/v1/tasks/{taskId} endpoint. */
async function executeAlibabaVideo(job: CreativeJob, connection: MediaConnection, credential: string, submit: typeof fetch): Promise<CreativeExecutionResult> {
  const apiRoot = alibabaApiRoot(connection.baseUrl);
  const model = configuredModel({ ...connection, creativeModel: job.creativeModel || connection.creativeModel }, "wan2.7-t2v");
  const response = await submit(`${apiRoot}/services/aigc/video-generation/video-synthesis`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}`, "X-DashScope-Async": "enable" },
    body: JSON.stringify({
      model,
      input: { prompt: job.prompt.slice(0, 5_000) },
      // Cost-bearing values remain deliberately conservative. The person has
      // already approved the job, and can ask for a premium variant after
      // reviewing this first delivery.
      parameters: { resolution: "720P", ratio: "9:16", duration: 5, prompt_extend: true, watermark: false },
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(502, "alibaba_video_generation_failed", providerError(payload, "O Alibaba Model Studio não aceitou a geração de vídeo."));
  const output = payload.output && typeof payload.output === "object" ? payload.output as Record<string, unknown> : {};
  const taskId = typeof output.task_id === "string" ? output.task_id : "";
  if (!taskId || !/^[A-Za-z0-9_-]{8,200}$/.test(taskId)) {
    throw new RouteAuthError(502, "alibaba_video_task_missing", "O Alibaba Model Studio aceitou a solicitação sem retornar um identificador de tarefa utilizável.");
  }
  return {
    providerJobId: taskId,
    providerStatusUrl: `${apiRoot}/tasks/${encodeURIComponent(taskId)}`,
    assetUrl: outputUrl(output),
    status: outputUrl(output) ? "completed" : "submitted",
  };
}

/** LTX Cloud is not a generic bridge endpoint. Its official API creates an
 * asynchronous text-to-video job at /v2/text-to-video and the returned id is
 * later polled at that same resource. */
async function executeLtxCloud(job: CreativeJob, connection: MediaConnection, credential: string, submit: typeof fetch): Promise<CreativeExecutionResult> {
  if (job.format !== "video") throw new RouteAuthError(409, "ltx_video_only", "A conexão LTX Cloud está configurada apenas para vídeo.");
  const baseUrl = providerEndpoint(connection, "https://api.ltx.io");
  const model = configuredModel({ ...connection, creativeModel: job.creativeModel || connection.creativeModel }, "ltx-2-5-pro");
  const response = await submit(`${baseUrl}/v2/text-to-video`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
    body: JSON.stringify({ prompt: job.prompt.slice(0, 5_000), model, duration: 8, resolution: "1920x1080" }),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(502, "ltx_generation_failed", providerError(payload, "A LTX Cloud não aceitou a geração."));
  const jobId = typeof payload.id === "string" ? payload.id : typeof payload.job_id === "string" ? payload.job_id : "";
  if (!jobId) throw new RouteAuthError(502, "ltx_job_missing", "A LTX Cloud aceitou a solicitação sem devolver o identificador da tarefa.");
  const assetUrl = outputUrl(payload);
  return { providerJobId: jobId, providerStatusUrl: `${baseUrl}/v2/text-to-video/${encodeURIComponent(jobId)}`, assetUrl, status: assetUrl ? "completed" : "submitted" };
}

export async function executeCreativeJob(job: CreativeJob, connection: MediaConnection, submit: typeof fetch = fetch): Promise<CreativeExecutionResult> {
  const credential = decryptSecret(connection.credential);
  if (!credential) throw new RouteAuthError(409, "media_credential_missing", "A conexão de mídia não tem uma chave salva.");
  if (providerId(connection) === "fal") return executeFal(job, connection, credential, submit);
  if (providerId(connection) === "replicate") return executeReplicate(job, connection, credential, submit);
  if (providerId(connection) === "higgsfield") return executeHiggsfield(job, connection, credential, submit);
  if (providerId(connection) === "ltx-cloud") return executeLtxCloud(job, connection, credential, submit);
  if (providerId(connection) === "alibaba-model-studio") return job.format === "video"
    ? executeAlibabaVideo(job, connection, credential, submit)
    : executeAlibabaImage(job, connection, credential, submit);
  const url = creativeExecutorEndpoint(connection.baseUrl);
  const response = await submit(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Altum-Creative-Version": "1",
      ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
    },
    body: JSON.stringify({
      jobId: job.id,
      providerId: String(connection.providerId || ""),
      capability: job.capability,
      format: job.format,
      prompt: job.prompt,
      context: { tenantId: job.tenantId, projectId: job.projectId, outputId: job.outputId },
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(90_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const detail = typeof payload.error === "string" ? payload.error.slice(0, 500) : "O executor não aceitou o job.";
    throw new RouteAuthError(502, "media_executor_failed", detail);
  }
  const assetUrl = optionalUrl(payload.assetUrl);
  return {
    providerJobId: typeof payload.jobId === "string" ? payload.jobId.slice(0, 200) : null,
    providerStatusUrl: optionalUrl(payload.statusUrl),
    assetUrl,
    status: assetUrl ? "completed" : "submitted",
  };
}

/**
 * Runs an already-approved request through its persisted compatible providers.
 * A provider is an executor, not a user-facing choice.  We try the next
 * compatible provider only after a failure before dispatch or an explicit
 * rejection. A lost acknowledgment may still represent a paid render.
 *
 * Identity image-to-video chains deliberately arrive with just one candidate,
 * because silently moving an anchored identity to a different provider would
 * break visual continuity and consent expectations.
 */
export async function executeCreativeJobWithFallback(input: {
  job: CreativeJob;
  authorizeSubmission?: (write: (tx: FirebaseFirestore.Transaction) => void) => Promise<void>;
  jobRef?: FirebaseFirestore.DocumentReference;
  candidates: Array<{ id: string; connection: MediaConnection; refreshConnection?: () => Promise<MediaConnection> }>;
}): Promise<RoutedCreativeExecutionResult> {
  const attempts: CreativeExecutionAttempt[] = [];
  let lastError: unknown = null;
  for (let index = 0; index < input.candidates.length; index += 1) {
    const candidate = input.candidates[index];
    const candidateProvider = providerId(candidate.connection);
    if (!candidateProvider) continue;
    attempts.push({ connectionId: candidate.id, providerId: candidateProvider, status: "started" });
    let pendingReceipt = false;
    let submissionToken: string | undefined;
    try {
      const connection = candidate.refreshConnection ? await candidate.refreshConnection() : candidate.connection;
      const creativeModel = index === 0
        ? input.job.creativeModel
        : routeCreativeModel({ providerId: candidateProvider, format: input.job.format, prompt: input.job.prompt, fallbackModel: connection.creativeModel }).model;
      const result = await executeCreativeJob({ ...input.job, creativeModel }, connection, async (url, init) => {
        if (input.jobRef) submissionToken = await beginCreativeSubmission(input.jobRef, candidate.id, candidateProvider, input.authorizeSubmission);
        pendingReceipt = true;
        const response = await fetch(url, { ...init, redirect: "error" });
        if ([400, 401, 403, 404, 405, 413, 415, 422, 429].includes(response.status)) {
          const body = await response.clone().json().catch(() => null);
          if (body && (body.error || body.message || body.detail) && !outputUrl(body)
            && ![body.id, body.jobId, body.job_id, body.request_id, body.output?.task_id, body.status_url, body.statusUrl, body.response_url, body.assetUrl, body.urls?.get].some(Boolean)) {
            if (input.jobRef && submissionToken) await rejectCreativeSubmission(input.jobRef, submissionToken);
            pendingReceipt = false;
          }
        }
        return response;
      });
      attempts[attempts.length - 1] = { connectionId: candidate.id, providerId: candidateProvider, tenantId: input.job.tenantId, status: result.status };
      const routed = { ...result, connectionId: candidate.id, providerId: candidateProvider, attempts, submissionToken };
      if (!input.jobRef || !submissionToken) return routed;
      let pollable = false;
      try {
        creativePollDestination({ provider: candidateProvider, baseUrl: connection.baseUrl, jobId: result.providerJobId, value: result.providerStatusUrl });
        pollable = true;
      } catch (error) {
        if (!(error instanceof RouteAuthError)) throw error;
      }
      await acknowledgeCreativeSubmission(input.jobRef, submissionToken, routed, pollable);
      if (!pollable && !result.assetUrl) throw new RouteAuthError(502, "creative_submission_requires_reconciliation", "O provedor aceitou a geração sem devolver um resultado consultável.");
      return { ...routed, pollable };
    } catch (error) {
      if (error instanceof CreativeSubmissionDenied) throw error;
      if (pendingReceipt) throw new RouteAuthError(502, "creative_submission_requires_reconciliation", "Não foi possível confirmar localmente a geração. Consulte o provedor antes de reenviar.");
      lastError = error;
      attempts[attempts.length - 1] = {
        connectionId: candidate.id,
        providerId: candidateProvider,
        ...(submissionToken ? { tenantId: input.job.tenantId } : {}),
        status: "failed",
        reason: error instanceof Error ? error.message.slice(0, 500) : "provider_unavailable",
      };
    }
  }
  const details = attempts.map((item) => `${item.providerId}: ${item.reason || "indisponível"}`).join(" | ");
  const failure = new RouteAuthError(502, "media_all_routes_failed", details || (lastError instanceof Error ? lastError.message : "Nenhum executor compatível conseguiu concluir esta geração.")) as RouteAuthError & { attempts?: CreativeExecutionAttempt[] };
  failure.attempts = attempts;
  throw failure;
}

export async function refreshCreativeJob(
  connection: MediaConnection,
  job: { providerStatusUrl?: unknown; providerJobId?: unknown },
  assertCurrent: () => Promise<void>,
): Promise<CreativeExecutionResult> {
  const provider = providerId(connection);
  const destination = { provider, baseUrl: connection.baseUrl, jobId: job.providerJobId };
  const statusUrl = creativePollDestination({ ...destination, value: job.providerStatusUrl });
  await assertCurrent();
  const credential = decryptSecret(connection.credential);
  if (!credential) throw new RouteAuthError(409, "media_credential_missing", "A conexão de mídia não tem uma chave salva.");
  const authorization = ["fal", "higgsfield"].includes(provider) ? `Key ${credential}` : `Bearer ${credential}`;
  const request = (url: URL) => fetch(url, { headers: { Authorization: authorization }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30_000) });
  const response = await request(statusUrl);
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(502, "media_status_failed", "Não foi possível consultar o resultado da geração.");
  const output = payload.output && typeof payload.output === "object" ? payload.output as Record<string, unknown> : {};
  const receivedId = provider === "alibaba-model-studio" ? output.task_id : payload.request_id || payload.id;
  if (receivedId && receivedId !== job.providerJobId) {
    throw new RouteAuthError(409, "media_poll_identity_changed", "O provedor devolveu outro identificador de geração.");
  }
  let source = payload;
  if (!outputUrl(source) && payload.response_url) {
    const responseUrl = creativePollDestination({ ...destination, value: payload.response_url, resultFor: statusUrl });
    if (String(payload.status).toLowerCase() === "completed" && responseUrl.href !== statusUrl.href) {
      await assertCurrent();
      const resultResponse = await request(responseUrl);
      if (resultResponse.ok) source = await resultResponse.json().catch(() => payload) as Record<string, unknown>;
      const resultId = source.request_id;
      if (resultId && resultId !== job.providerJobId) throw new RouteAuthError(409, "media_poll_identity_changed", "O resultado não corresponde à geração consultada.");
    }
  }
  await assertCurrent();
  const assetUrl = outputUrl(source.output) || outputUrl(source);
  const state = String(payload.status || source.status || output.task_status || "").toLowerCase();
  if (["failed", "canceled", "cancelled", "error"].includes(state)) throw new RouteAuthError(502, "media_generation_failed", "A geração foi encerrada pelo provider.");
  if (!assetUrl && ["succeeded", "successful", "completed", "success"].includes(state)) {
    throw new RouteAuthError(502, "media_output_missing", "O provedor concluiu a geração, mas não retornou um arquivo utilizável.");
  }
  return {
    providerJobId: job.providerJobId as string,
    providerStatusUrl: statusUrl.href,
    assetUrl,
    status: assetUrl ? "completed" : "submitted",
  };
}

/** A read-only credential check. It never starts a prediction or spends media credits. */
export async function probeReplicate(connection: MediaConnection) {
  const baseUrl = creativeExecutorEndpoint(connection.baseUrl).replace(/\/$/, "");
  const credential = decryptSecret(connection.credential);
  if (!credential) throw new RouteAuthError(409, "media_credential_missing", "A conexão Replicate não tem uma chave salva.");
  const response = await fetch(`${baseUrl}/account`, {
    headers: { Authorization: `Bearer ${credential}` }, cache: "no-store", signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new RouteAuthError(422, "replicate_connection_unavailable", providerError(payload, "A Replicate não aceitou esta chave."));
  return { provider: "Replicate", account: typeof payload.name === "string" ? payload.name.slice(0, 120) : typeof payload.username === "string" ? payload.username.slice(0, 120) : "Conta conectada" };
}

export async function probeCreativeExecutor(connection: MediaConnection) {
  const url = creativeExecutorEndpoint(connection.baseUrl);
  const credential = decryptSecret(connection.credential);
  const response = await fetch(url, {
    method: "GET",
    headers: { "X-Altum-Creative-Version": "1", ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || payload.ok !== true) throw new Error("creative_executor_unavailable");
  return { provider: typeof payload.provider === "string" ? payload.provider.slice(0, 120) : String(connection.providerId || "creative"), capabilities: Array.isArray(payload.capabilities) ? payload.capabilities.map(String).slice(0, 12) : [] };
}
