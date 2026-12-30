import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { getDb, siteUrl } from "../server/env";
import { catalogEntries, sitemapXml, type SitemapEntry } from "../server/services/feeds";

const PAGES = ["/blog", "/livrare", "/retur", "/ghid-marimi", "/despre", "/contact", "/termeni", "/confidentialitate", "/cookies"];

export const GET: APIRoute = async () => {
	const [catalog, posts] = await Promise.all([catalogEntries(getDb()), getCollection("blog", (p) => !p.data.draft)]);
	const entries: SitemapEntry[] = [
		...catalog,
		...PAGES.map((path) => ({ path })),
		...posts.map((post) => ({ path: `/blog/${post.id}`, lastmod: post.data.updatedAt ?? post.data.publishedAt })),
	];
	return new Response(sitemapXml(siteUrl(), entries), { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
