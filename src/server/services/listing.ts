/** Listing, filter and search queries; cards come from `productCards`. */
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { DB } from "../db";
import { collectionProducts, collections, products } from "../db/schema";
import { compareSizes, normalizeSearch, parseLei } from "../../shared/format";
import { GENDERS, type Gender } from "../../shared/labels";
import { productCards } from "./catalog";

export const PAGE_SIZE = 24;
/** Products published within this window are listed under "Noutăți". */
export const NEW_ARRIVALS_DAYS = 60;

export const SORTS = {
	recomandate: "Recomandate",
	noutati: "Cele mai noi",
	"pret-crescator": "Preț crescător",
	"pret-descrescator": "Preț descrescător",
} as const;
export type Sort = keyof typeof SORTS;

export type Filters = {
	sizes: string[];
	colors: string[];
	brands: string[];
	genders: Gender[];
	/** Bani; applies to the price shown on the card. */
	min: number | null;
	max: number | null;
};

export const NO_FILTERS: Filters = { sizes: [], colors: [], brands: [], genders: [], min: null, max: null };

export type Scope = {
	categoryIds?: number[];
	collectionId?: number;
	/** At least one reduced variant in stock. */
	sale?: boolean;
	publishedSince?: number;
	/** Every word must appear in `search_text`. */
	words?: string[];
};

/* ---------------------------------------------------------------- URL */

const KNOWN = ["marime", "culoare", "brand", "gen", "pret-min", "pret-max", "sortare", "pagina"] as const;

export type ListingParams = {
	filters: Filters;
	sort: Sort;
	/** Null when `pagina` is not a positive whole number. */
	page: number | null;
	/** Any filter or a non-default sort: such pages are not indexed. */
	filtered: boolean;
	/** Where to send a URL with empty form fields, `pagina=1` or the default sort; campaign parameters stay. */
	cleanQuery: string | null;
};

export function parseListing(search: URLSearchParams, defaultSort: Sort): ListingParams {
	const list = (name: string) => [...new Set(search.getAll(name).map((v) => v.trim()).filter(Boolean))].slice(0, 30);
	const price = (name: string) => {
		const raw = search.get(name);
		return raw ? parseLei(raw) : null;
	};
	const rawSort = search.get("sortare");
	const sort = rawSort && Object.hasOwn(SORTS, rawSort) && (rawSort !== "recomandate" || defaultSort === "recomandate")
		? (rawSort as Sort)
		: defaultSort;
	const rawPage = search.get("pagina");
	const page = rawPage === null || rawPage === "" ? 1 : /^[1-9]\d{0,3}$/.test(rawPage) ? Number(rawPage) : null;
	const filters: Filters = {
		sizes: list("marime"),
		colors: list("culoare"),
		brands: list("brand"),
		genders: list("gen").filter((g): g is Gender => (GENDERS as readonly string[]).includes(g)),
		min: price("pret-min"),
		max: price("pret-max"),
	};
	const clean = new URLSearchParams();
	let dirty = false;
	for (const [key, value] of search) {
		const drop =
			((KNOWN as readonly string[]).includes(key) && value.trim() === "") ||
			(key === "sortare" && (value !== sort || value === defaultSort)) ||
			(key === "pagina" && value === "1") ||
			((key === "pret-min" || key === "pret-max") && parseLei(value) === null);
		if (drop) dirty = true;
		else clean.append(key, value);
	}
	const filtered =
		sort !== defaultSort ||
		filters.min !== null ||
		filters.max !== null ||
		filters.sizes.length + filters.colors.length + filters.brands.length + filters.genders.length > 0;
	return { filters, sort, page, filtered, cleanQuery: dirty ? clean.toString() : null };
}

/** An internal link to the same listing with the given parameters changed; campaign parameters are dropped. */
export function listingHref(
	path: string,
	search: URLSearchParams,
	change: { page?: number; without?: { key: string; value?: string } } = {},
): string {
	const next = new URLSearchParams();
	for (const [key, value] of search) {
		if (!(key === "q" || (KNOWN as readonly string[]).includes(key)) || key === "pagina" || value === "") continue;
		if (change.without?.key === key && (change.without.value === undefined || change.without.value === value)) continue;
		next.append(key, value);
	}
	if (change.page && change.page > 1) next.set("pagina", String(change.page));
	const query = next.toString();
	return query ? `${path}?${query}` : path;
}

/* ---------------------------------------------------------------- Search */

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

/** D1 refuses LIKE patterns over 50 bytes, so the query and every pattern are capped. */
export function searchWords(query: string): string[] {
	const chars = Array.from(normalizeSearch(query));
	while (bytes(chars.join("")) > 48) chars.pop();
	return chars.join("").split(" ").filter(Boolean).slice(0, 6);
}

function likePattern(word: string): string {
	const chars = Array.from(word);
	const pattern = () => `%${chars.join("").replace(/[\\%_]/g, "\\$&")}%`;
	while (bytes(pattern()) > 50) chars.pop();
	return pattern();
}

/* ---------------------------------------------------------------- Queries */

const AVAILABLE = sql.raw("v.on_hand - v.reserved - v.unavailable > 0");
const SHOWN_PRICE = sql`COALESCE(MIN(CASE WHEN ${AVAILABLE} THEN v.price END), MIN(v.price))`;

const inList = (values: (string | number)[]) =>
	sql`(${sql.join(values.map((v) => sql`${v}`), sql`, `)})`;

/** FROM + WHERE shared by the result page and the filter options. */
function scoped(scope: Scope, extra: SQL[] = []): SQL {
	const join = scope.collectionId
		? sql` JOIN collection_products cp ON cp.product_id = p.id AND cp.collection_id = ${scope.collectionId}`
		: sql``;
	const where = [sql`p.status = 'active'`, ...extra];
	if (scope.categoryIds) where.push(sql`p.category_id IN ${inList(scope.categoryIds)}`);
	if (scope.publishedSince) where.push(sql`p.published_at >= ${scope.publishedSince}`);
	if (scope.sale) {
		where.push(sql`EXISTS (SELECT 1 FROM product_variants s WHERE s.product_id = p.id AND s.active = 1
			AND s.compare_at_price > s.price AND s.on_hand - s.reserved - s.unavailable > 0)`);
	}
	for (const word of scope.words ?? []) where.push(sql`p.search_text LIKE ${likePattern(word)} ESCAPE '\\'`);
	return sql`FROM products p JOIN product_variants v ON v.product_id = p.id AND v.active = 1${join}
		WHERE ${sql.join(where, sql` AND `)}`;
}

export async function listProducts(
	db: DB,
	mediaBase: string,
	scope: Scope,
	{ filters = NO_FILTERS, sort = "noutati" as Sort, page = 1, limit = PAGE_SIZE } = {},
) {
	const extra: SQL[] = [];
	if (filters.brands.length) extra.push(sql`p.brand IN ${inList(filters.brands)}`);
	if (filters.genders.length) {
		// Unisex pieces are what someone shopping for women or men also wants.
		const genders = filters.genders.some((g) => g !== "unisex") ? [...filters.genders, "unisex"] : filters.genders;
		extra.push(sql`p.gender IN ${inList(genders)}`);
	}
	const having: SQL[] = [];
	if (filters.sizes.length || filters.colors.length) {
		const match = [sql`${AVAILABLE}`];
		if (filters.sizes.length) match.push(sql`v.size IN ${inList(filters.sizes)}`);
		if (filters.colors.length) match.push(sql`v.color IN ${inList(filters.colors)}`);
		having.push(sql`MAX(${sql.join(match, sql` AND `)}) = 1`);
	}
	if (filters.min !== null) having.push(sql`${SHOWN_PRICE} >= ${filters.min}`);
	if (filters.max !== null) having.push(sql`${SHOWN_PRICE} <= ${filters.max}`);
	const order = {
		recomandate: scope.collectionId ? sql`cp.position, p.id` : sql`p.published_at DESC, p.id DESC`,
		noutati: sql`p.published_at DESC, p.id DESC`,
		"pret-crescator": sql`price, p.id DESC`,
		"pret-descrescator": sql`price DESC, p.id DESC`,
	}[sort];
	const rows = await db.all<{ id: number; total: number }>(sql`
		SELECT p.id AS id, ${SHOWN_PRICE} AS price, COUNT(*) OVER () AS total ${scoped(scope, extra)}
		GROUP BY p.id
		${having.length ? sql`HAVING ${sql.join(having, sql` AND `)}` : sql``}
		ORDER BY MAX(${AVAILABLE}) DESC, ${order}
		LIMIT ${limit} OFFSET ${(page - 1) * limit}`);
	return {
		cards: await productCards(db, mediaBase, rows.map((r) => r.id)),
		total: rows[0]?.total ?? 0,
	};
}

export type Facets = {
	sizes: string[];
	colors: { color: string; hex: string | null }[];
	brands: string[];
	genders: Gender[];
};

/** Filter options from what is in stock within the scope; selected values stay listed so they can be unticked. */
export async function listingFacets(db: DB, scope: Scope, selected: Filters): Promise<Facets> {
	const from = scoped(scope, [sql`${AVAILABLE}`]);
	const [sizes, colors, owners] = await Promise.all([
		db.all<{ size: string }>(sql`SELECT DISTINCT v.size AS size ${from} AND v.size <> ''`),
		db.all<{ color: string; hex: string | null }>(
			sql`SELECT v.color AS color, MAX(v.color_hex) AS hex ${from} AND v.color <> '' GROUP BY v.color`,
		),
		db.all<{ brand: string; gender: Gender }>(sql`SELECT DISTINCT p.brand AS brand, p.gender AS gender ${from}`),
	]);
	const union = <T extends string>(found: T[], chosen: T[]) => [...new Set([...found, ...chosen])];
	const hex = new Map(colors.map((c) => [c.color, c.hex]));
	return {
		sizes: union(sizes.map((s) => s.size), selected.sizes).sort(compareSizes),
		colors: union([...hex.keys()], selected.colors)
			.sort((a, b) => a.localeCompare(b, "ro"))
			.map((color) => ({ color, hex: hex.get(color) ?? null })),
		brands: union(owners.map((o) => o.brand).filter(Boolean), selected.brands).sort((a, b) => a.localeCompare(b, "ro")),
		genders: GENDERS.filter((g) => selected.genders.includes(g) || owners.some((o) => o.gender === g)),
	};
}

/** In-stock products near this one: same subcategory first, then the rest of the category. */
export async function similarIds(db: DB, productId: number, categoryId: number, categoryIds: number[], limit = 4) {
	const rows = await db.all<{ id: number }>(sql`
		SELECT p.id AS id ${scoped({ categoryIds }, [sql`p.id <> ${productId}`])}
		GROUP BY p.id HAVING MAX(${AVAILABLE}) = 1
		ORDER BY p.category_id = ${categoryId} DESC, p.published_at DESC, p.id DESC
		LIMIT ${limit}`);
	return rows.map((r) => r.id);
}

export const collectionBySlug = (db: DB, slug: string) =>
	db.select().from(collections).where(eq(collections.slug, slug)).get();

/** Featured collections that have something published to show, with their first products. */
export async function featuredCollections(db: DB, mediaBase: string, perCollection = 4) {
	const featured = await db
		.select()
		.from(collections)
		.where(eq(collections.featured, true))
		.orderBy(asc(collections.position), asc(collections.id));
	const sections = await Promise.all(
		featured.map(async (collection) => {
			const rows = await db
				.select({ id: collectionProducts.productId })
				.from(collectionProducts)
				.innerJoin(products, and(eq(products.id, collectionProducts.productId), eq(products.status, "active")))
				.where(eq(collectionProducts.collectionId, collection.id))
				.orderBy(asc(collectionProducts.position), asc(collectionProducts.productId))
				.limit(perCollection);
			return { collection, cards: await productCards(db, mediaBase, rows.map((r) => r.id)) };
		}),
	);
	return sections.filter((s) => s.cards.length > 0);
}
