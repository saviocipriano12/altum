function decodePublicKey(key: string) {
  const padding = "=".repeat((4 - (key.length % 4)) % 4);
  const base64 = (key + padding).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), byte => byte.charCodeAt(0));
}

export async function currentBrowserPushSubscriptionId(tenantId: string) {
  if (!("serviceWorker" in navigator)) return "";
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  if (!subscription?.endpoint) return "";
  // Match the tenant-scoped identifier on the server without sending a raw endpoint in the URL.
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${tenantId}:${subscription.endpoint}`));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function getOrCreateBrowserPushSubscription(registration: ServiceWorkerRegistration, publicKey: string, signal?: AbortSignal) {
  const manager = registration.pushManager;
  if (!manager) return null;

  const current = await manager.getSubscription();
  signal?.throwIfAborted();
  return current ?? manager.subscribe({ userVisibleOnly: true, applicationServerKey: decodePublicKey(publicKey) });
}

export function browserPushSubscriptionRequest(subscription: PushSubscription, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON() }),
    signal,
  };
}
