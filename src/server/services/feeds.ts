/** Sitemap and product catalogue feeds, built from the live catalogue. */
import { and, asc, eq, sql } from "drizzle-orm";
import type { DB } from "../db";
import { categories, collectionProducts, collections, productImages, productVariants, products } from "../db/schema";
import { imageUrl } from "../../shared/media";
import { NEW_ARRIVALS_DAYS } from "./listing";
import type { ShopSettings } from "./settings";
import { available } from "./stock";
import { plainText, excerpt } from "./storefront";

// eslint-disable-next-line no-control-regex
const INVALID_XML = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
const XML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export const escapeXml = (value: string) => value.replace(INVALID_XML, "").replace(/[&<>"']/g, (c) => XML_ENTITIES[c]);

/* ---------------------------------------------------------------- Sitemap */

/** Active products that have at least one sellable variant (those have a page). */
const published = and(
	eq(products.status, "active"),
	sql`EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = ${products.id} AND v.active = 1)`,
);

export type SitemapEntry = { path: string; lastmod?: Date };

/** Every canonical, indexable catalogue address: empty listings are left out. */
export async function catalogEntries(db: DB, now = Date.now()): Promise<SitemapEntry[]> {
	const [items, cats, cols, links, sale] = await Promise.all([
		db
			.select({
				id: products.id,
				slug: products.slug,
				categoryId: products.categoryId,
				updatedAt: products.updatedAt,
				publishedAt: products.publishedAt,
			})
			.from(products)
			.where(published),
		db.select().from(categories),
		db.select({ id: collections.id, slug: collections.slug }).from(collections),
		db.select().from(collectionProducts),
		db
			.selectDistinct({ id: productVariants.productId })
			.from(productVariants)
			.where(
				and(
					eq(productVariants.active, true),
					sql`${productVariants.compareAtPrice} > ${productVariants.price}`,
					sql`${productVariants.onHand} - ${productVariants.reserved} - ${productVariants.unavailable} > 0`,
				),
			),
	]);
	const newest = (list: typeof items) =>
		list.length ? new Date(Math.max(...list.map((p) => p.updatedAt.getTime()))) : undefined;
	const listing = (path: string, list: typeof items): SitemapEntry[] =>
		list.length ? [{ path, lastmod: newest(list) }] : [];
	const reduced = new Set(sale.map((s) => s.id));
	const since = now - NEW_ARRIVALS_DAYS * 86_400_000;

	return [
		{ path: "/", lastmod: newest(items) },
		...listing("/noutati", items.filter((p) => p.publishedAt && p.publishedAt.getTime() >= since)),
		...listing("/reduceri", items.filter((p) => reduced.has(p.id))),
		...cats.flatMap((c) => {
			const parent = c.parentId === null ? null : cats.find((x) => x.id === c.parentId);
			if (parent === undefined) return [];
			const ids = new Set([c.id, ...(parent ? [] : cats.filter((x) => x.parentId === c.id).map((x) => x.id))]);
			return listing(parent ? `/${parent.slug}/${c.slug}` : `/${c.slug}`, items.filter((p) => ids.has(p.categoryId)));
		}),
		...cols.flatMap((c) => {
			const ids = new Set(links.filter((l) => l.collectionId === c.id).map((l) => l.productId));
			return listing(`/colectii/${c.slug}`, items.filter((p) => ids.has(p.id)));
		}),
		...items.map((p) => ({ path: `/produs/${p.slug}`, lastmod: p.updatedAt })),
	];
}

export function sitemapXml(siteUrl: string, entries: SitemapEntry[]): string {
	const urls = entries.map(
		({ path, lastmod }) =>
			`<url><loc>${escapeXml(new URL(path, siteUrl).href)}</loc>${lastmod ? `<lastmod>${lastmod.toISOString()}</lastmod>` : ""}</url>`,
	);
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

/* ---------------------------------------------------------------- Merchant feeds */

export type FeedPlatform = "google" | "meta";

const GOOGLE_CATEGORY = { haine: "1604", pantofi: "187", genti: "3032", altele: "" } as const;
const GENDER = { femei: "female", barbati: "male", unisex: "unisex" } as const;
const ron = (bani: number) => `${(bani / 100).toFixed(2)} RON`;

/**
 * One item per variant of a published product that has a photo. Costs, suppliers and stock counts
 * are never read into the output.
 */
export async function productFeed(
	db: DB,
	platform: FeedPlatform,
	{ siteUrl, mediaBase, shipping }: { siteUrl: string; mediaBase: string; shipping: ShopSettings["shipping"] },
): Promise<string> {
	const active = eq(products.status, "active");
	const [items, variants, images, cats] = await Promise.all([
		db.select().from(products).where(active).orderBy(asc(products.id)),
		db
			.select({ v: productVariants })
			.from(productVariants)
			.innerJoin(products, and(eq(products.id, productVariants.productId), active))
			.where(eq(productVariants.active, true))
			.orderBy(asc(productVariants.position), asc(productVariants.id)),
		db
			.select({ i: productImages })
			.from(productImages)
			.innerJoin(products, and(eq(products.id, productImages.productId), active))
			.orderBy(asc(productImages.position), asc(productImages.id)),
		db.select().from(categories),
	]);
	const variantsOf = Map.groupBy(variants, (row) => row.v.productId);
	const imagesOf = Map.groupBy(images, (row) => row.i.productId);
	const categoryOf = new Map(cats.map((c) => [c.id, c]));
	const absolute = (image: typeof productImages.$inferSelect) =>
		new URL(imageUrl(mediaBase, image.baseKey, Math.max(...image.widths)), siteUrl).href;

	const entries: string[] = [];
	for (const p of items) {
		const category = categoryOf.get(p.categoryId);
		const parent = category?.parentId ? categoryOf.get(category.parentId) : undefined;
		const pictures = (imagesOf.get(p.id) ?? []).map((row) => row.i);
		const description = excerpt(plainText(p.descriptionHtml) || [p.name, p.brand, p.composition].filter(Boolean).join(". "), 5000);
		for (const { v } of variantsOf.get(p.id) ?? []) {
			const own = pictures.filter((i) => i.color === v.color || i.color === null);
			const [main, ...more] = own.length ? own : pictures;
			if (!main) continue;
			const inStock = available(v) > 0;
			const sale = v.compareAtPrice !== null && v.compareAtPrice > v.price;
			const free = shipping.freeThreshold !== null && v.price >= shipping.freeThreshold;
			const title = [p.name, v.color, v.size].filter(Boolean).join(", ").slice(0, 150);
			const fields: [string, string | null | undefined][] = [
				["g:id", v.sku],
				["g:item_group_id", `daico-${p.id}`],
				["g:title", title],
				["g:description", description],
				["g:link", new URL(`/produs/${p.slug}?varianta=${encodeURIComponent(v.sku)}`, siteUrl).href],
				["g:image_link", absolute(main)],
				...more.slice(0, 10).map((i): [string, string] => ["g:additional_image_link", absolute(i)]),
				["g:availability", platform === "google" ? (inStock ? "in_stock" : "out_of_stock") : inStock ? "in stock" : "out of stock"],
				["g:price", ron(sale ? v.compareAtPrice! : v.price)],
				["g:sale_price", sale ? ron(v.price) : null],
				["g:condition", "new"],
				["g:brand", p.brand],
				["g:gtin", v.gtin],
				["g:mpn", v.mpn],
				["g:identifier_exists", v.gtin || (v.mpn && p.brand) ? null : "no"],
				["g:size", v.size],
				["g:color", v.color],
				["g:gender", GENDER[p.gender]],
				["g:age_group", p.ageGroup === "copii" ? "kids" : "adult"],
				["g:google_product_category", category && GOOGLE_CATEGORY[category.kind]],
				["g:product_type", [parent?.name, category?.name].filter(Boolean).join(" > ")],
			];
			const body = fields
				.filter((f): f is [string, string] => Boolean(f[1]))
				.map(([tag, value]) => `<${tag}>${escapeXml(value)}</${tag}>`)
				.join("");
			entries.push(
				`<item>${body}<g:shipping><g:country>RO</g:country><g:price>${ron(free ? 0 : shipping.fee)}</g:price></g:shipping></item>`,
			);
		}
	}
	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
<title>daico</title>
<link>${escapeXml(siteUrl)}</link>
<description>Catalog daico</description>
${entries.join("\n")}
</channel>
</rss>
`;
}
