/**
 * The service worker. Bundled to `dist/sw.js` by the `serviceWorker` plugin in
 * vite.config.ts, which injects PRECACHE with the hashed asset names.
 *
 * Two routing rules, and they are deliberately opposite:
 *
 * - The app shell is cache-first. It is versioned by content hash, so a cached
 *   copy is never stale: a new build means new filenames and a new cache.
 * - QB Reader API calls are network-first and NEVER fall back to the shell. A
 *   failed call has to surface as a rejected fetch, because `TossupQueue`
 *   catches that and drains the bundled offline pack instead. Answering an API
 *   request with an HTML error page would break that fallback.
 *
 * Navigations get the app shell, except the static SEO pages listed in
 * seo.config.ts (and direct file navigations such as /sitemap.xml), which are
 * network-first with the real document; see `isServerDocument`.
 *
 * The bundled question pack itself needs no rule: it is a TypeScript module
 * compiled into the main JS chunk, so precaching the shell precaches it.
 */

/// <reference lib="webworker" />

declare const self: ServiceWorkerGlobalScope;

/** Replaced at build time with the list of files to precache. */
declare const PRECACHE: readonly string[];
/** Replaced at build time with a hash of the precache list. */
declare const CACHE_VERSION: string;
/**
 * Replaced at build time with the static SEO page paths from seo.config.ts
 * (e.g. '/how-quizbowl-works'). These are real documents on the server, not
 * app routes, so the shell must never stand in for them.
 */
declare const STATIC_PAGES: readonly string[];

const SHELL_CACHE = `shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `runtime-${CACHE_VERSION}`;

const API_HOST = 'www.qbreader.org';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // One miss (a renamed asset, a flaky CDN) should not fail the whole
      // install and leave the app with no worker at all.
      await Promise.all(
        PRECACHE.map(async (url) => {
          try {
            await cache.add(new Request(url, { cache: 'reload' }));
          } catch {
            /* precache miss: the runtime handler will pick it up */
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, RUNTIME_CACHE]);
      const names = await caches.keys();
      await Promise.all(names.map((n) => (keep.has(n) ? null : caches.delete(n))));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  if (url.hostname === API_HOST) {
    event.respondWith(networkFirst(req));
    return;
  }

  // Never touch the room Worker or the live websocket. Checked after the QB
  // Reader rule on purpose: QB Reader's own paths also start with /api, and
  // this guard is only about the same-origin proxy.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api')) {
    return;
  }

  // Cross-origin anything else is left to the browser.
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(isServerDocument(url.pathname) ? serverDocument(req) : shellDocument());
    return;
  }

  event.respondWith(cacheFirst(req));
});

/**
 * Network-first, with a cached copy as the consolation prize. If both fail the
 * rejection propagates, which is what makes the bundled-pack fallback work.
 */
async function networkFirst(req: Request): Promise<Response> {
  try {
    const res = await fetch(req);
    if (res.ok) {
      const cache = await caches.open(RUNTIME_CACHE);
      await cache.put(req, res.clone());
    }
    return res;
  } catch (err) {
    const hit = await caches.match(req);
    if (hit) return hit;
    throw err;
  }
}

/** Cache-first for hashed assets, icons and audio clips. */
async function cacheFirst(req: Request): Promise<Response> {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') {
    const cache = await caches.open(RUNTIME_CACHE);
    await cache.put(req, res.clone());
  }
  return res;
}

/**
 * Navigations that must reach the server rather than get the app shell:
 *
 * - the static SEO pages, in any of the spellings Cloudflare Pages accepts
 *   (`/slug`, `/slug/`, `/slug.html`);
 * - a navigation straight to a file such as /robots.txt, /sitemap.xml or
 *   /og-image.png, which wants that file, not the app. `.html` is excluded so
 *   /index.html still gets the shell.
 */
function isServerDocument(pathname: string): boolean {
  const bare = pathname.replace(/\/+$/, '').replace(/\.html$/i, '');
  if (bare !== '' && STATIC_PAGES.includes(bare)) return true;
  const last = pathname.split('/').pop() ?? '';
  return /\.[a-z0-9]+$/i.test(last) && !/\.html?$/i.test(last);
}

/**
 * Network-first for a real server document, so a returning user sees the
 * current page. Whatever the server answers (including a redirect or a 404)
 * is passed through. Offline, a previously cached copy is next, and the app
 * shell is the last resort so the user still lands somewhere useful.
 */
async function serverDocument(req: Request): Promise<Response> {
  try {
    const res = await fetch(req);
    if (res.ok && !res.redirected) {
      const cache = await caches.open(RUNTIME_CACHE);
      await cache.put(req, res.clone());
    }
    return res;
  } catch {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    return shellDocument();
  }
}

/**
 * Every other navigation resolves to the one HTML document. Network-first so a new
 * build is picked up on next page load without the user having to clear cache;
 * hashed asset URLs change per build and are still cache-first below, so the
 * fresh HTML immediately pulls in the new chunks.
 */
async function shellDocument(): Promise<Response> {
  try {
    // Fetch the canonical shell URL. NOT '/index.html' — Cloudflare Pages
    // 308-redirects /index.html to /, and a Response with redirected:true
    // handed to respondWith for a navigation makes Chrome fail the whole
    // navigation with ERR_FAILED. Fetching '/' avoids the redirect entirely.
    const res = await fetch('/', { cache: 'no-store' });
    if (res.ok && !res.redirected) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put('/index.html', res.clone());
      return res;
    }
  } catch {
    /* fall through to cache */
  }
  const cached = await caches.match('/index.html');
  if (cached) return cached;
  const shell = await caches.match('/');
  if (shell) return shell;
  throw new Error('offline and no cached shell');
}

export {};
