import type { Message } from "./message";
import { defaultPushDeps, vapidFromEnv, webPushChannel } from "./webpush";

export type Delivery = { ok: true } | { ok: false; retry: boolean; error: string };
type Env = Record<string, string | undefined>;
export type Recipient = { id: number; pushoverUserKey: string | null; /** Has at least one phone or browser with Web Push turned on. */ hasPush?: boolean };
export type Channel = { name: string; send(to: Recipient, msg: Message): Promise<Delivery> };

/** Development channel: writes to the server log. Logs the user id, never a name. */
export const logChannel: Channel = {
  name: "log",
  async send(to, msg) {
    console.log(`[notify:log] user ${to.id}: ${msg.title} | ${msg.body}`);
    return { ok: true };
  },
};

/**
 * Used when Pushover is configured but this person has no key. Nothing can reach them, and that must show as a
 * failure: reporting "sent" for a message nobody received would hide the problem exactly when it matters.
 */
export const unreachableChannel: Channel = {
  name: "none",
  async send() {
    return { ok: false, retry: false, error: "This person has no notification set up (Web Push on a device, or a Pushover key), so they could not be notified." };
  },
};

/** Pushover answers `{status: 1}` on success and `{status: 0, errors: [...]}` on a refusal. */
type PushoverBody = { status?: number; errors?: string[]; user?: string };

/** Pushover needs no app development (docs/decisions.md). Only the minimal message content is sent. */
export function pushoverChannel(appToken: string, fetchImpl: typeof fetch = fetch): Channel {
  return {
    name: "pushover",
    async send(to, msg) {
      if (!to.pushoverUserKey) return { ok: false, retry: false, error: "This person has no Pushover key, so they could not be notified." };
      try {
        const form = new URLSearchParams({ token: appToken, user: to.pushoverUserKey, title: msg.title, message: msg.body, priority: String(msg.priority) });
        if (msg.url) { form.set("url", msg.url); form.set("url_title", msg.urlTitle ?? "Open"); }
        const res = await fetchImpl("https://api.pushover.net/1/messages.json", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form,
          signal: AbortSignal.timeout(8000),
        });
        const body = (await res.json().catch(() => ({}))) as PushoverBody;
        if (res.ok && body.status !== 0) return { ok: true };
        // Messages below never repeat the key or the app token, so they are safe to show to the care team.
        if (res.status >= 500 || res.status === 429) return { ok: false, retry: true, error: `Pushover is not accepting messages right now (HTTP ${res.status}).` };
        if (body.user === "invalid" || body.errors?.some((e) => /user (identifier|key)/i.test(e))) {
          return { ok: false, retry: false, error: "Pushover does not recognise this person's key. Ask them to check it in their account." };
        }
        if (body.errors?.some((e) => /application token/i.test(e))) return { ok: false, retry: false, error: "Pushover refused the application token. Check PUSHOVER_APP_TOKEN on the server." };
        return { ok: false, retry: false, error: `Pushover refused the message (HTTP ${res.status}).` };
      } catch {
        return { ok: false, retry: true, error: "Could not reach Pushover (network error or timeout)." };
      }
    },
  };
}

/** Which channel a recipient gets. Web Push (the installed website) comes first, then Pushover. If a real channel is
 *  configured but this person has nothing set up, they get the "none" channel, which fails openly. With no real
 *  channel configured (development) everybody gets the log. */
export function channelNameFor(user: Recipient, env: Env = process.env): string {
  const push = vapidFromEnv(env) !== null;
  const pushover = Boolean(env.PUSHOVER_APP_TOKEN);
  if (!push && !pushover) return "log";
  if (push && user.hasPush) return "web_push";
  if (pushover && user.pushoverUserKey) return "pushover";
  return "none";
}

export function defaultChannels(env: Env = process.env): Record<string, Channel> {
  const channels: Record<string, Channel> = { log: logChannel, none: unreachableChannel };
  if (env.PUSHOVER_APP_TOKEN) channels.pushover = pushoverChannel(env.PUSHOVER_APP_TOKEN);
  const vapid = vapidFromEnv(env);
  if (vapid) channels.web_push = webPushChannel(vapid, defaultPushDeps());
  return channels;
}
