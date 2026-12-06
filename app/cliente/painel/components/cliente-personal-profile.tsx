"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { personalInitials, type ClientPersonalProfile } from "@/lib/client-personal-profile";

type PersonalProfileContext = {
  profile: ClientPersonalProfile | null;
  error: boolean;
  retry: () => void;
  setProfile: (profile: ClientPersonalProfile) => void;
  endpoint: string;
};

const ProfileContext = createContext<PersonalProfileContext | null>(null);

function ProfileScope({ endpoint, userId, children }: { endpoint: string; userId: string; children: ReactNode }) {
  const [profile, setCurrentProfile] = useState<ClientPersonalProfile | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const updates = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    void authedFetch(endpoint, { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Perfil indisponível");
        return await response.json() as ClientPersonalProfile;
      })
      .then((current) => {
        if (signal.aborted) return;
        setCurrentProfile(previous => previous && previous.revision >= current.revision ? previous : current);
        setError(false);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [attempt, endpoint]);

  useEffect(() => {
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`cyprian:personal-profile:${userId}`) : null;
    updates.current = channel;
    function refresh() { setAttempt(value => value + 1); }
    function refreshFromTab(event: MessageEvent) {
      if (event.data === "updated") refresh();
    }
    function refreshWhenVisible() {
      if (document.visibilityState === "visible") refresh();
    }
    channel?.addEventListener("message", refreshFromTab);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      channel?.close();
      updates.current = null;
    };
  }, [userId]);

  function setProfile(current: ClientPersonalProfile) {
    setCurrentProfile(previous => previous && previous.revision > current.revision ? previous : current);
    setError(false);
    updates.current?.postMessage("updated");
  }

  function retry() {
    setError(false);
    setAttempt((value) => value + 1);
  }

  return <ProfileContext.Provider value={{ profile, error, retry, setProfile, endpoint }}>{children}</ProfileContext.Provider>;
}

export function ClientePersonalProfileProvider({ children }: { children: ReactNode }) {
  const { tenant } = useClienteTenant();
  if (!tenant) return children;
  const endpoint = `/api/client-portal/profile?tenantId=${encodeURIComponent(tenant.tenantId)}`;
  return <ProfileScope endpoint={endpoint} userId={tenant.userId} key={`${tenant.tenantId}:${tenant.userId}`}>{children}</ProfileScope>;
}

export function useClientePersonalProfile() {
  const profile = useContext(ProfileContext);
  if (!profile) throw new Error("Perfil pessoal indisponível fora do painel");
  return profile;
}

export function ClientePersonalAvatar({ name, image, size = "small" }: { name: string; image: string | null; size?: "small" | "large" }) {
  const sizeClass = size === "large" ? "size-12 text-base" : "size-7 text-[10px]";
  return <span aria-hidden="true" className={`relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--cliente-primary-soft)] font-semibold text-[var(--cliente-primary)] ${sizeClass}`}>
    {personalInitials(name)}
    {image && (
      // eslint-disable-next-line @next/next/no-img-element -- Returned as a small, normalized local thumbnail.
      <img alt="" src={image} className="absolute inset-0 size-full rounded-full object-cover" />
    )}
  </span>;
}
