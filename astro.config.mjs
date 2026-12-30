// @ts-check
import cloudflare from '@astrojs/cloudflare';
import mdx from '@astrojs/mdx';
import solid from '@astrojs/solid-js';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

/** Fails the build when anything in the browser bundle reaches server code (and its secrets). */
/** @returns {import('vite').Plugin} */
function keepServerCodeOnServer() {
  return {
    name: 'daico:server-only',
    enforce: /** @type {const} */ ('pre'),
    async resolveId(source, importer, options) {
      if (/** @type {any} */ (this).environment?.name !== 'client' || !importer) return null;
      const resolved = await /** @type {any} */ (this).resolve(source, importer, { ...options, skipSelf: true });
      if (resolved?.id.includes('/src/server/')) {
        this.error(`Browser code must not import server modules: ${importer} -> ${source}`);
      }
      return null;
    },
  };
}

export default defineConfig({
  site: 'https://daico.ro',
  output: 'server',
  adapter: cloudflare({ imageService: 'passthrough' }),
  integrations: [solid(), mdx()],
  // No KV sessions: writes take up to 60s to reach other regions.
  session: false,
  trailingSlash: 'never',
  markdown: { syntaxHighlight: false },
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data: blob: https://img.daico.ro",
        "font-src 'self'",
        "connect-src 'self' https://challenges.cloudflare.com",
        "frame-src https://challenges.cloudflare.com",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self' https://checkout.stripe.com",
        "object-src 'none'",
      ],
      scriptDirective: { resources: ["'self'", 'https://challenges.cloudflare.com'] },
    },
  },
  vite: { plugins: [keepServerCodeOnServer(), tailwindcss()] },
});
