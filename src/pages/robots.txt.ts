import type { APIRoute } from "astro";
import { siteUrl } from "../server/env";

/** Private pages stay crawlable so their `noindex` can be read; only endpoints are blocked. */
export const GET: APIRoute = () =>
	new Response(`User-agent: *\nDisallow: /api/\nDisallow: /_actions/\n\nSitemap: ${new URL("/sitemap.xml", siteUrl()).href}\n`, {
		headers: { "Content-Type": "text/plain; charset=utf-8" },
	});
