/* Minimal service worker for installability, Web Push, notification clicks,
 * and offline app-shell caching.
 *
 * The fetch handler covers same-origin GET requests only. Cross-origin traffic
 * (Supabase, web fonts), non-GET requests and sw.js itself pass straight
 * through without respondWith. Push, notificationclick and
 * pushsubscriptionchange handlers are unchanged from the original worker.
 *
 * The build id and precache-list placeholder tokens below are replaced with
 * the real values by an inline Vite plugin at build time. The SW is not
 * registered in dev, so the raw placeholders there are harmless.
 */

const BUILD_ID = '__OMNICAL_BUILD_ID__';
const PRECACHE_URLS = __OMNICAL_PRECACHE_URLS__;
const CACHE_PREFIX = 'omnical-precache-';
const CACHE_NAME = `${CACHE_PREFIX}${BUILD_ID}`;
const INDEX_HTML_URL = '/index.html';
const NAVIGATION_TIMEOUT_MS = 4000;

const APP_ICON_URL = '/icons/icon-192.png';
const DEFAULT_TITLE = 'OmniCal Reminder';
const DEFAULT_BODY = 'You have an upcoming calendar event.';
const DEFAULT_TAG = 'omnical-reminder';
const DEFAULT_URL = '/';

function parsePushPayload(pushData) {
  if (!pushData) {
    return {};
  }

  try {
    const parsed = pushData.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
    return {};
  } catch {
    try {
      const rawText = pushData.text();
      if (!rawText) {
        return {};
      }
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
      return {};
    } catch {
      return {};
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      if (Array.isArray(PRECACHE_URLS) && PRECACHE_URLS.length > 0) {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(PRECACHE_URLS);
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event.data);

  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : DEFAULT_TITLE;
  const body =
    typeof payload.body === 'string' && payload.body.trim()
      ? payload.body.trim()
      : DEFAULT_BODY;

  const fallbackTag =
    typeof payload.eventId === 'string' &&
    payload.eventId.trim() &&
    typeof payload.occurrenceStart === 'string' &&
    payload.occurrenceStart.trim()
      ? `${payload.eventId.trim()}|${payload.occurrenceStart.trim()}`
      : DEFAULT_TAG;

  const tag =
    typeof payload.tag === 'string' && payload.tag.trim()
      ? payload.tag.trim()
      : fallbackTag;

  const url =
    typeof payload.url === 'string' && payload.url.trim()
      ? payload.url.trim()
      : DEFAULT_URL;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: APP_ICON_URL,
      badge: APP_ICON_URL,
      data: { url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawTargetUrl =
    (event.notification &&
      event.notification.data &&
      typeof event.notification.data.url === 'string' &&
      event.notification.data.url.trim()) ||
    DEFAULT_URL;

  let resolvedUrl = rawTargetUrl;
  try {
    resolvedUrl = new URL(rawTargetUrl, self.location.origin).href;
  } catch {
    resolvedUrl = DEFAULT_URL;
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (client.url === resolvedUrl && 'focus' in client) {
            return client.focus();
          }
        }

        for (const client of clientList) {
          if ('focus' in client) {
            if (
              rawTargetUrl !== DEFAULT_URL &&
              'navigate' in client &&
              client.url !== resolvedUrl
            ) {
              try {
                const navigated = await client.navigate(resolvedUrl);
                if (navigated && 'focus' in navigated) {
                  return navigated.focus();
                }
              } catch {
                // Fall back to focusing existing window
              }
            }
            return client.focus();
          }
        }

        if (self.clients.openWindow) {
          return self.clients.openWindow(resolvedUrl);
        }
        return undefined;
      })
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        let subscription = event.newSubscription || null;

        if (!subscription && self.registration && self.registration.pushManager) {
          const existing = await self.registration.pushManager.getSubscription();
          if (existing) {
            subscription = existing;
          } else {
            const appServerKey =
              event.oldSubscription &&
              event.oldSubscription.options &&
              event.oldSubscription.options.applicationServerKey;

            const subscribeOptions = appServerKey
              ? { userVisibleOnly: true, applicationServerKey: appServerKey }
              : { userVisibleOnly: true };

            subscription =
              await self.registration.pushManager.subscribe(subscribeOptions);
          }
        }

        const clientList = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        for (const client of clientList) {
          client.postMessage({
            type: 'OMNICAL_PUSH_SUBSCRIPTION_CHANGED',
            subscription: subscription ? subscription.toJSON() : null,
          });
        }
      } catch {
        // App load will re-subscribe and refresh the row when opened
      }
    })()
  );
});

/* ----------------------------------------------------------------------------
 * Offline fetch strategy (same-origin GET requests only).
 *
 * - Navigation requests: network-first with a short timeout, falling back to
 *   the precached /index.html when offline or slow. Navigation responses are
 *   deliberately never written to the cache (sign-in redirects carry codes in
 *   the query string).
 * - Hashed build assets and other static files: cache-first, falling back to
 *   the network (and warming the cache with successful responses).
 * - Everything else (Supabase and other cross-origin requests, non-GET
 *   requests, sw.js itself) is not handled here and passes straight through.
 * ---------------------------------------------------------------------------- */

async function handleNavigation(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    return await fetch(request, { signal: controller.signal });
  } catch {
    const cache = await caches.open(CACHE_NAME);
    const cachedIndex = await cache.match(INDEX_HTML_URL);
    if (cachedIndex) {
      return cachedIndex;
    }
    return new Response('Offline', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain' },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirstSameOrigin(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response && response.ok && response.type === 'basic') {
    try {
      await cache.put(request, response.clone());
    } catch {
      // Quota or cache errors must never break the response.
    }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname === '/sw.js') {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  event.respondWith(cacheFirstSameOrigin(request));
});
