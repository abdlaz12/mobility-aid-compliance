// Web Push in the browser: turn notifications on or off for this device, through the backend.
import { api } from "../api/client";

export type PushState =
  | { kind: "unsupported"; reason: "insecure" | "ios-install" | "browser" }
  | { kind: "server-off" }
  | { kind: "blocked" }
  | { kind: "off" }
  | { kind: "on" };

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

/** The Web Push key the server gives is URL-safe base64; the browser wants bytes. */
const toBytes = (b64: string) => {
  const raw = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

async function registration() {
  return (await navigator.serviceWorker.getRegistration("/")) ?? navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready);
}

export async function pushState(): Promise<PushState> {
  if (!window.isSecureContext) return { kind: "unsupported", reason: "insecure" };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    // iPhones only offer Web Push to a website that was added to the home screen.
    return { kind: "unsupported", reason: isIos() && !isStandalone() ? "ios-install" : "browser" };
  }
  const status = await api<{ available: boolean }>("/api/push/subscription");
  if (!status.available) return { kind: "server-off" };
  if (Notification.permission === "denied") return { kind: "blocked" };
  const sub = await (await registration()).pushManager.getSubscription();
  return { kind: sub ? "on" : "off" };
}

/** Must be called from a click: browsers only show the permission question after a user action. */
export async function turnOn(): Promise<"on" | "blocked"> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "blocked";
  const { publicKey } = await api<{ publicKey: string | null }>("/api/push/subscription");
  if (!publicKey) throw new Error("Notifications are not set up on the server.");
  const reg = await registration();
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) }));
  await api("/api/push/subscription", { method: "POST", body: sub.toJSON() });
  return "on";
}

export async function turnOff(): Promise<void> {
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return;
  await api("/api/push/subscription", { method: "DELETE", body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}

export const sendTest = () => api("/api/push/test", { method: "POST" });
