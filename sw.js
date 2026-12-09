/* Opens fast: the app page comes from the network when it answers within 2.5 seconds, otherwise the copy kept on the phone
   (the network answer still refreshes that copy for next time). Files that never change (Firebase, 3D emoji, icons) come
   straight from the phone. Fonts are kept too. Also shows notifications. */
const CACHE = "ourdays-v160";
const FB = "./vendor/firebase-10.12.2/";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png",
  FB + "firebase-app-compat.js", FB + "firebase-auth-compat.js", FB + "firebase-firestore-compat.js"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); });
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
const keep = (req, r) => { if (r && (r.ok || r.type === "opaque")) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)); } return r; };
self.addEventListener("fetch", e => {
  const req = e.request, u = new URL(req.url);
  if (req.method !== "GET") return;
  /* Google Fonts: keep a copy, refresh it quietly */
  if (u.hostname === "fonts.googleapis.com" || u.hostname === "fonts.gstatic.com") {
    e.respondWith(caches.match(req).then(hit => { const net = fetch(req).then(r => keep(req, r)).catch(() => hit); return hit || net; }));
    return;
  }
  if (u.origin !== location.origin) return;
  /* never-changing files: phone copy first */
  if (/\/(vendor|emoji3d|icons)\//.test(u.pathname)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => keep(req, r))));
    return;
  }
  /* everything else (the app page, version.txt): network first, but don't wait forever */
  const net = fetch(req, { cache: "no-cache" }).then(r => keep(req, r));
  e.waitUntil(net.catch(() => {}));
  if (/version\.txt$/.test(u.pathname)) { e.respondWith(net.catch(() => caches.match(req))); return; }
  e.respondWith(new Promise(resolve => {
    let done = false;
    const fallback = () => caches.match(req).then(r => r || caches.match("./index.html"));
    const t = setTimeout(() => fallback().then(r => { if (r && !done) { done = true; resolve(r); } }), 2500);
    net.then(r => { if (!done) { done = true; clearTimeout(t); resolve(r); } })
       .catch(() => { clearTimeout(t); fallback().then(r => { if (!done) { done = true; resolve(r || Response.error()); } }); });
  }));
});
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: "Our Days", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Our Days", {
    body: d.body || "", tag: d.tag || undefined, icon: "icons/icon-192.png", badge: "icons/icon-192.png", data: { url: d.url || "./" }
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) return c.focus(); }
    return self.clients.openWindow(e.notification.data && e.notification.data.url || "./");
  })());
});
