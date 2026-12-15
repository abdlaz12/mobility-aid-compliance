// Turning notifications on or off for the signed-in user's own device (Web Push).
import { prisma } from "@/lib/prisma";
import { HttpError, type SessionUser } from "@/lib/dal";
import { defaultChannels } from "@/lib/notify/channels";
import { vapidFromEnv } from "@/lib/notify/webpush";

export const MAX_DEVICES = 5;

export type PushSubscriptionInput = { endpoint: string; p256dh: string; auth: string };

/** Accepts what `PushManager.subscribe().toJSON()` gives: {endpoint, keys: {p256dh, auth}}. */
export function parseSubscription(body: unknown): { ok: true; value: PushSubscriptionInput } | { ok: false; error: string } {
  const b = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const endpoint = b?.endpoint, p256dh = b?.keys?.p256dh, auth = b?.keys?.auth;
  if (typeof endpoint !== "string" || endpoint.length > 2048) return { ok: false, error: "Missing push endpoint." };
  let url: URL;
  try { url = new URL(endpoint); } catch { return { ok: false, error: "The push endpoint is not a valid address." }; }
  if (url.protocol !== "https:") return { ok: false, error: "The push endpoint must use https." };
  if (typeof p256dh !== "string" || typeof auth !== "string" || !p256dh || !auth || p256dh.length > 256 || auth.length > 64) return { ok: false, error: "Missing push keys." };
  return { ok: true, value: { endpoint, p256dh, auth } };
}

export const publicKey = () => vapidFromEnv()?.publicKey ?? null;

export async function pushStatus(user: SessionUser) {
  return { available: publicKey() !== null, devices: await prisma.pushSubscription.count({ where: { userId: user.id } }) };
}

/** A device belongs to one user: if the same phone signs in as someone else, the subscription moves to them. */
export async function saveSubscription(user: SessionUser, input: PushSubscriptionInput) {
  if (!publicKey()) throw new HttpError(503, "Web Push is not set up on the server (VAPID keys are missing).");
  const existing = await prisma.pushSubscription.findUnique({ where: { endpoint: input.endpoint } });
  if (!existing && (await prisma.pushSubscription.count({ where: { userId: user.id } })) >= MAX_DEVICES) {
    throw new HttpError(409, `You can have notifications on at most ${MAX_DEVICES} devices. Turn one off first.`);
  }
  await prisma.pushSubscription.upsert({
    where: { endpoint: input.endpoint },
    create: { ...input, userId: user.id },
    update: { userId: user.id, p256dh: input.p256dh, auth: input.auth },
  });
}

export async function removeSubscription(user: SessionUser, endpoint: string) {
  await prisma.pushSubscription.deleteMany({ where: { endpoint, userId: user.id } });
}

/** Sends a harmless test to the user's own devices, so they can see that it works before an alert depends on it. */
export async function sendTest(user: SessionUser, channels = defaultChannels()) {
  const channel = channels.web_push;
  if (!channel) throw new HttpError(503, "Web Push is not set up on the server (VAPID keys are missing).");
  const r = await channel.send({ id: user.id, pushoverUserKey: null, hasPush: true }, { title: "Test notification", body: "Notifications work on this device. No patient data is in a test.", priority: 0 });
  if (!r.ok) throw new HttpError(502, r.error);
}
