# Phone notifications with Web Push (installed website)

The website is installed on the phone's home screen (a PWA). Alerts arrive as phone notifications from the website
itself: no app store, no extra account. Pushover stays as a second channel and is tried after this works.

**Status (2026-12-15):** built and tested with fakes and a real service worker. **Not yet tried on a real phone with a
real push service.** That needs HTTPS (below).

## How it works

1. The server has a VAPID key pair (`npm run vapid` in `web/`). The public key is given to the browser, the private key stays on the server.
2. A user opens **Account**, taps **Turn on notifications** and allows them. The browser creates a subscription at its push service (Google, Apple or Mozilla) and the website stores it for that user (`push_subscriptions`).
3. When an alert is created, escalated or reminded, the existing queue picks the channel per recipient: **Web Push if the person has a device on, else Pushover if they have a key, else `none`** (fails openly, with the reason stored). With neither configured (development) everything goes to the log, as before.
4. The server sends an encrypted message to the push service, which wakes the phone. `public/sw.js` shows it. Tapping it opens `/alerts/{id}` (nurses, admins) or `/home` (family).
5. Retries, back-off, "skipped because someone acknowledged first" and the NFR1.1 latency figure work as for Pushover. A device the phone removed (HTTP 404 or 410) is deleted; other failures are retried up to 5 times.

The message holds only room, aid status, time, and patient initials and code (NFR3.3). A test checks that error texts contain no endpoint or key.

## Set up on the server

```bash
cd web
npm run vapid                      # prints three lines
```

Put the three lines in the server environment (never in git):

```
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:a-team-address@your-domain.example   # a contact for the push services; use a team address
PUBLIC_BASE_URL=https://...                               # where alerts open (as for Pushover)
```

Do not change the keys later: every phone would have to turn notifications on again.

## Try it on a phone

Browsers only allow notifications on **HTTPS** (or on `localhost`, which a phone cannot reach). Options:

- **Quick trial:** run the website (`web/` backend plus `frontend/` in live mode, see `scripts/demo-replay.*`) and put an HTTPS tunnel in front of it. Easiest is the one-server build (`node scripts/build-single.mjs`, then `npm run dev` in `web/`): the backend serves the website itself, so the tunnel points at port 3000, for example `cloudflared tunnel --url http://127.0.0.1:3000` or `ngrok http 3000`. With the two-process setup the tunnel points at the Vite port 5173 instead. Open the https address on the phone. The tunnel address changes each time, so the phone has to turn notifications on again.
- **Carleton server:** the same, behind the server's own HTTPS. Ask the supervisor which address to use.

On the phone:

- **Android (Chrome):** open the address, sign in, menu → *Install app* (or *Add to Home screen*), open it from the icon, go to **Account** → **Turn on notifications** → **Send a test**.
- **iPhone (iOS 16.4 or later, Safari):** open the address, Share → **Add to Home Screen**, open it **from the new icon** (Web Push does not work from a normal Safari tab), sign in, **Account** → **Turn on notifications** → **Send a test**.

Then create an alert (`scripts/demo-replay.*`) and check that the nurse's phone shows it. Use *Send a test* first: it sends no patient data.

## Limits to know

- iPhones need iOS 16.4 or later and the home-screen install. Android works in the browser too.
- A phone in Do Not Disturb, or with the browser's notifications switched off, receives nothing. The sender cannot see that: Web Push reports "accepted by the push service", not "seen". Pushover has the same limit unless priority 2 acknowledgements are used (not built).
- Urgent messages (escalated, emergency) stay on screen until tapped (`requireInteraction`); not every phone honours that.
- At most 5 devices per person.
- Pushover and Web Push for the same person: Web Push wins while a device is on. Turning it off returns to Pushover.
- Not tried on a real phone yet. What is tested: the channel with injected failures, the request building with real VAPID keys (the message is encrypted), the channel choice, device clean-up, role access, and in a real browser the manifest, the service worker and a pushed message turning into a notification with the right link.
