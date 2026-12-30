import type { APIRoute } from "astro";
import { getDb, mediaBase, siteUrl } from "../../server/env";
import { productFeed } from "../../server/services/feeds";
import { getSettings } from "../../server/services/settings";

export const GET: APIRoute = async () => {
	const db = getDb();
	const { shipping } = await getSettings(db);
	const xml = await productFeed(db, "google", { siteUrl: siteUrl(), mediaBase: mediaBase(), shipping });
	return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
