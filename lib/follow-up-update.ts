"use client";

import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";

export type EditableFollowUp = {
  id: string;
  leadId: string;
  status: "pending" | "done";
  title?: string;
  dueAt?: unknown;
  version?: number;
  expectedRevision?: string;
  lead?: { nome?: string } | null;
};

export class FollowUpUpdateError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) {
    super(message);
  }
}

function followUpRevision(task: EditableFollowUp) {
  const expectedVersion = typeof task.version === "number" && Number.isInteger(task.version) && task.version >= 0
    ? task.version : undefined;
  const expectedRevision = typeof task.expectedRevision === "string" && /^\d+:\d{1,9}$/.test(task.expectedRevision)
    ? task.expectedRevision : undefined;
  return expectedVersion === undefined && expectedRevision === undefined ? null : { expectedVersion, expectedRevision };
}

export function hasFollowUpVersion(task: EditableFollowUp) {
  return Boolean(followUpRevision(task));
}

export async function updateFollowUp(tenantId: string, task: EditableFollowUp, patch: { status: EditableFollowUp["status"] } | { dueAt: string }) {
  const revision = followUpRevision(task);
  if (!revision) {
    throw new FollowUpUpdateError(409, "task_version_conflict", "Consulte a versão atual do retorno antes de salvar.");
  }
  const { response, payload } = await fetchInboxJson<{
    ok?: boolean; taskId?: string; error?: string; code?: string; status?: string;
  }>((signal) => authedFetch(
    `/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(task.leadId)}/tasks/${encodeURIComponent(task.id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...patch, ...revision }),
      signal,
    }
  ), 20_000);
  if (!response.ok || payload?.ok !== true || payload.taskId !== task.id || typeof payload.status !== "string") {
    throw new FollowUpUpdateError(response.status, payload?.code, payload?.error || "Não foi possível confirmar a alteração do retorno.");
  }
  return { ...payload, status: payload.status };
}

export async function readCurrentFollowUp(tenantId: string, task: EditableFollowUp) {
  const query = new URLSearchParams({ view: "agenda", leadId: task.leadId });
  const { response, payload } = await fetchInboxJson<{ items?: EditableFollowUp[]; error?: string }>((signal) =>
    authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/follow-ups?${query}`, { signal }), 15_000);
  if (!response.ok || !Array.isArray(payload?.items)) {
    throw new FollowUpUpdateError(response.status, undefined, payload?.error || "Não foi possível consultar a versão atual do retorno.");
  }
  return payload.items.find((item) => item.id === task.id && item.leadId === task.leadId) || null;
}
