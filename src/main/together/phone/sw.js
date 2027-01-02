// Minimal service worker for installability when served over HTTPS (e.g. via Tailscale Serve).
// Plain HTTP on a LAN does not register service workers; the page degrades cleanly without it.
// Security: never cache /api/* responses (which hold private session data).

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/")) return;
  // Pass through to the network so live sessions and updates are always fresh.
  event.respondWith(fetch(event.request));
});
