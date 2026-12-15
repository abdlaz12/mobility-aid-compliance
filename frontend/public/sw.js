// Service worker: receives Web Push messages and shows them as notifications. It caches nothing.
// The message holds only what the care team already gets from Pushover: room, aid status, time, initials and code.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = {}; }
  const url = typeof d.url === "string" && d.url.startsWith("/") ? d.url : "/";
  // A notification must always be shown (iOS requires it), so a message that cannot be read still says something.
  event.waitUntil(
    self.registration.showNotification(d.title || "Mobility Aid Compliance", {
      body: d.body || "Open the app to see what changed.",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: url, // a reminder for the same alert replaces the earlier one instead of piling up
      renotify: true,
      requireInteraction: d.urgent === true,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if ("focus" in w) return w.focus().then((c) => ("navigate" in c ? c.navigate(url) : c));
      }
      return self.clients.openWindow(url);
    }),
  );
});
