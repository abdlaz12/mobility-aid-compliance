// Web Push: the installed website on a phone receives the notification (no app, no extra account).
// Needs VAPID keys (npm run vapid) and HTTPS in front of the website. Nothing but the minimal message is sent.
import webpush from "web-push";
import { prisma } from "@/lib/prisma";
import type { Channel, Delivery } from "./channels";
import type { Message } from "./message";

export type Vapid = { publicKey: string; privateKey: string; subject: string };
type Env = Record<string, string | undefined>;

/** The keys come from the environment only. The subject must be a mailto: or https: contact for the push services. */
export function vapidFromEnv(env: Env = process.env): Vapid | null {
  const publicKey = env.VAPID_PUBLIC_KEY, privateKey = env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: env.VAPID_SUBJECT || "mailto:noreply@example.org" };
}

export type StoredSub = { endpoint: string; p256dh: string; auth: string };
export type PushDeps = {
  list(userId: number): Promise<StoredSub[]>;
  remove(endpoint: string): Promise<void>;
  send(sub: StoredSub, payload: string, urgent: boolean, vapid: Vapid): Promise<void>;
};

export const defaultPushDeps = (): PushDeps => ({
  list: (userId) => prisma.pushSubscription.findMany({ where: { userId }, select: { endpoint: true, p256dh: true, auth: true } }),
  remove: async (endpoint) => { await prisma.pushSubscription.deleteMany({ where: { endpoint } }); },
  async send(sub, payload, urgent, vapid) {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      TTL: 60 * 60, // an alert that is an hour old is no longer news
      urgency: urgent ? "high" : "normal",
      timeout: 8000,
    });
  },
});

/** The service worker opens a path inside the website, so only the path of the link is sent. */
const pathOf = (url?: string) => { try { return url ? new URL(url).pathname : "/"; } catch { return "/"; } };

export function webPushChannel(vapid: Vapid, deps: PushDeps): Channel {
  return {
    name: "web_push",
    async send(to, msg: Message): Promise<Delivery> {
      const subs = await deps.list(to.id);
      if (!subs.length) return { ok: false, retry: false, error: "This person has no device with notifications turned on." };
      const payload = JSON.stringify({ title: msg.title, body: msg.body, url: pathOf(msg.url), urgent: msg.priority > 0 });
      let delivered = 0, transient = false, refused = false;
      for (const s of subs) {
        try { await deps.send(s, payload, msg.priority > 0, vapid); delivered++; }
        catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) await deps.remove(s.endpoint); // the phone removed the permission: forget it
          else if (status === undefined || status === 429 || status >= 500) transient = true;
          else refused = true;
        }
      }
      if (delivered > 0) return { ok: true };
      // Messages never contain the endpoint or keys, so they are safe to show to the care team.
      if (transient) return { ok: false, retry: true, error: "The push service is not accepting messages right now." };
      if (refused) return { ok: false, retry: false, error: "The push service refused the message. Check the VAPID keys on the server." };
      return { ok: false, retry: false, error: "This person's device no longer accepts notifications. Ask them to turn them on again." };
    },
  };
}
