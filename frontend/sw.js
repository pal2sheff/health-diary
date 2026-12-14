// Service worker: только показ напоминаний. Страницы не кэшируются и не перехватываются.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { /* пустое уведомление */ }
  event.waitUntil(self.registration.showNotification(d.title || "Дневник исследования", {
    body: d.body || "Пора отметить самочувствие за сегодня.",
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
    tag: "daily-reminder",
    data: { url: d.url || "./index.html" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "./index.html", self.registration.scope).href;
  // только вкладки самого дневника (не «Анкеты первичного приёма» в папке priem/)
  const isDiary = (u) => { const b = u.split("#")[0].split("?")[0]; return b === self.registration.scope || b === self.registration.scope + "index.html"; };
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of list) {
      if (isDiary(c.url) && "focus" in c) {
        try { await c.navigate(url); } catch { /* вкладка не под управлением sw */ }
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
