import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { defineConfig, loadEnv, type Plugin, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { OG_IMAGE, SEO_PAGES, SITE_NAME, SITE_ORIGIN, type SeoPage } from './seo.config';

const ROOT = dirname(fileURLToPath(import.meta.url));

/**
 * Compiles src/sw.ts to dist/sw.js once the app bundle exists, injecting the
 * hashed asset names as the precache list.
 *
 * Hand-rolled rather than vite-plugin-pwa: the worker is about a hundred lines
 * with two routing rules, esbuild already ships inside Vite, and a generated
 * Workbox worker would be harder to reason about than the thing it replaces.
 */
function serviceWorker(): Plugin {
  return {
    name: 'qb-service-worker',
    apply: 'build',
    enforce: 'post',
    async writeBundle(options, bundle) {
      const outDir = options.dir ?? 'dist';
      const assets = Object.keys(bundle)
        .filter((f) => /\.(js|css)$/.test(f))
        .map((f) => `/${f}`);
      const precache = [
        '/',
        '/index.html',
        '/manifest.webmanifest',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
        '/icons/icon-maskable-512.png',
        '/icons/apple-touch-icon-180.png',
        ...assets,
      ];
      const version = createHash('sha256')
        .update(precache.join('\n'))
        .digest('hex')
        .slice(0, 12);

      const out = await esbuild({
        entryPoints: [join(ROOT, 'src/sw.ts')],
        bundle: true,
        format: 'iife',
        target: 'es2020',
        minify: true,
        write: false,
        define: {
          PRECACHE: JSON.stringify(precache),
          CACHE_VERSION: JSON.stringify(version),
          // Paths of the static SEO pages (seo.config.ts), so the worker lets
          // those navigations reach the server instead of answering with the
          // app shell.
          STATIC_PAGES: JSON.stringify(SEO_PAGES.map((p) => `/${p.slug}`)),
        },
      });
      const code = out.outputFiles[0]?.text;
      if (!code) throw new Error('service worker produced no output');
      writeFileSync(join(outDir, 'sw.js'), code);
    },
  };
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Renders one static page: seo/layout.html with seo/pages/<slug>.html as its
 * body. `{{name}}` placeholders in the layout are filled from seo.config.ts;
 * an unknown one fails the build rather than shipping literal braces.
 */
function renderSeoPage(page: SeoPage, cssHref: string): string {
  const layout = readFileSync(join(ROOT, 'seo/layout.html'), 'utf8');
  const content = readFileSync(join(ROOT, 'seo/pages', `${page.slug}.html`), 'utf8');
  if (page.description.length > 160) {
    throw new Error(`seo: description for /${page.slug} is over 160 characters`);
  }
  const h1s = content.match(/<h1[\s>]/g)?.length ?? 0;
  if (h1s !== 1) throw new Error(`seo: /${page.slug} needs exactly one <h1>, has ${h1s}`);
  const footerLinks = SEO_PAGES.map((p) => {
    const current = p.slug === page.slug ? ' aria-current="page"' : '';
    return `<li><a href="/${p.slug}"${current}>${escapeHtml(p.label)}</a></li>`;
  }).join('\n            ');
  const vars: Record<string, string> = {
    title: escapeHtml(page.title),
    description: escapeHtml(page.description),
    canonical: `${SITE_ORIGIN}/${page.slug}`,
    siteName: escapeHtml(SITE_NAME),
    ogImage: `${SITE_ORIGIN}${OG_IMAGE.path}`,
    ogImageWidth: String(OG_IMAGE.width),
    ogImageHeight: String(OG_IMAGE.height),
    ogImageAlt: escapeHtml(OG_IMAGE.alt),
    css: cssHref,
    footerLinks,
    content: content.trim(),
  };
  return layout.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    const v = vars[key];
    if (v === undefined) throw new Error(`seo: unknown placeholder {{${key}}} in seo/layout.html`);
    return v;
  });
}

/**
 * Crawlable pages around the app, all driven by seo.config.ts:
 *
 * - fills `%SITE_ORIGIN%` in index.html (dev and build);
 * - build: emits dist/<slug>.html per page (Cloudflare Pages serves it at the
 *   clean URL /<slug>), the shared stylesheet under a content hash, and
 *   dist/sitemap.xml + dist/robots.txt;
 * - dev: serves the same pages at /<slug> so they can be previewed.
 */
function seoPages(): Plugin {
  const pageFor = (url: string | undefined): SeoPage | undefined => {
    const path = (url ?? '').split('?')[0]?.replace(/\.html$/, '').replace(/\/+$/, '');
    return SEO_PAGES.find((p) => `/${p.slug}` === path);
  };
  return {
    name: 'qb-seo-pages',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        const links = SEO_PAGES.map(
          (p) => `<li><a href="/${p.slug}">${escapeHtml(p.label)}</a></li>`,
        ).join('\n          ');
        return html
          .replace(/%SITE_ORIGIN%/g, SITE_ORIGIN)
          .replace('%SEO_PAGE_LINKS%', links);
      },
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const page = req.method === 'GET' ? pageFor(req.url) : undefined;
        if (!page) return next();
        res.setHeader('content-type', 'text/html; charset=utf-8');
        // Vite serves files under the project root as-is in dev.
        res.end(renderSeoPage(page, '/seo/site.css'));
      });
    },
    generateBundle() {
      const css = readFileSync(join(ROOT, 'seo/site.css'));
      const hash = createHash('sha256').update(css).digest('hex').slice(0, 8);
      const cssFile = `assets/seo-${hash}.css`;
      this.emitFile({ type: 'asset', fileName: cssFile, source: css });

      for (const page of SEO_PAGES) {
        this.emitFile({
          type: 'asset',
          fileName: `${page.slug}.html`,
          source: renderSeoPage(page, `/${cssFile}`),
        });
      }

      const lastmod = new Date().toISOString().slice(0, 10);
      const urls = ['/', ...SEO_PAGES.map((p) => `/${p.slug}`)]
        .map(
          (path) =>
            `  <url>\n    <loc>${SITE_ORIGIN}${path}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`,
        )
        .join('\n');
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source:
          '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
          `${urls}\n</urlset>\n`,
      });
      this.emitFile({
        type: 'asset',
        fileName: 'robots.txt',
        source: `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`,
      });
    },
  };
}

/**
 * Cloudflare Web Analytics beacon, injected into index.html ONLY when the
 * build-time env var VITE_CF_BEACON_TOKEN is set (see NOTES.md, "Analytics").
 * No token, no script: local dev and token-less builds load no tracker.
 */
export function cfBeacon(token: string | undefined): Plugin {
  return {
    name: 'qb-cf-beacon',
    // Written as a raw string: Vite's tag serializer would JSON-escape the
    // quotes inside data-cf-beacon. The token is restricted to [A-Za-z0-9_-],
    // so it can't break out of the single-quoted attribute.
    transformIndexHtml(html) {
      const t = (token ?? '').trim();
      if (!/^[A-Za-z0-9_-]+$/.test(t)) return html;
      const tag = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${t}"}'></script>`;
      return html.replace('</body>', `    ${tag}\n  </body>`);
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    seoPages(),
    serviceWorker(),
    cfBeacon(loadEnv(mode, ROOT, 'VITE_').VITE_CF_BEACON_TOKEN),
  ],
  server: {
    port: 5180,
    proxy: {
      // `npx wrangler dev` serves the room Worker on 8787. QB_API_TARGET points
      // it at a deployed Worker instead (e.g. dev-quizbowl-rooms), for things
      // local wrangler can't run, like the Workers AI voice.
      '/api': {
        target: process.env.QB_API_TARGET ?? 'http://127.0.0.1:8787',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['{src,workers}/**/__tests__/**/*.test.ts'],
  },
}) as UserConfig);
