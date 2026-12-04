"use client";

import { useEffect, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";

type TeamMember = {
  userId?: string;
  name?: string;
  email?: string;
  status?: string;
  capabilities?: string[];
};

type AppointmentOwners = {
  status: "loading" | "ready" | "error";
  options: Array<{ id: string; name: string }>;
  unavailable: Set<string>;
  partial: boolean;
};

const emptyDirectory: AppointmentOwners = { status: "loading", options: [], unavailable: new Set(), partial: false };

export function useAppointmentOwners(tenantId: string | undefined, enabled: boolean) {
  const [directory, setDirectory] = useState(emptyDirectory);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!tenantId || !enabled) return;
    const controller = new AbortController();
    const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/users`;
    setDirectory((current) => ({ ...current, status: "loading" }));
    async function load() {
      try {
        const { response, payload } = await fetchInboxJson<{ items?: TeamMember[] }>((signal) =>
          authedFetch(endpoint, {
            signal: AbortSignal.any([signal, controller.signal]),
          }), 12_000);
        if (!response.ok || !Array.isArray(payload?.items)) throw new Error("Equipe indisponível");
        const options = new Map<string, string>();
        const unavailable = new Set<string>();
        for (const member of payload.items) {
          if (!member.userId) continue;
          if (member.status !== "active" || !member.capabilities?.includes("edit_leads")) {
            unavailable.add(member.userId);
          } else {
            options.set(member.userId, member.name?.trim() || member.email?.trim() || "Pessoa da equipe");
          }
        }
        if (!controller.signal.aborted) {
          setDirectory({
            status: "ready",
            options: Array.from(options, ([id, name]) => ({ id, name }))
              .filter(({ id }) => !unavailable.has(id))
              .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
            unavailable,
            partial: payload.items.length >= 80,
          });
        }
      } catch {
        if (!controller.signal.aborted) setDirectory((current) => ({ ...current, status: "error" }));
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, enabled, tenantId]);

  return { ...directory, retry: () => setAttempt((value) => value + 1) };
}
