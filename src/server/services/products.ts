/**
 * Admin writes for products, variants and photos. Products and variants are never deleted
 * (orders point at them and SKUs are never reused): a product is archived, a variant deactivated.
 */
import { and, asc, count, desc, eq, inArray, like, ne, or, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import MarkdownIt from "markdown-it";
import type { DB } from "../db";
import {
	categories, orderItems, priceHistory, productImages, productVariants, products, redirects,
} from "../db/schema";
import { normalizeSearch, slugify } from "../../shared/format";
import type { Gender, ProductStatus } from "../../shared/labels";
import { DomainError } from "./errors";
import type { StoredImage } from "./images";
import type { Actor } from "./orders";
import { priceChange } from "./pricing";
import { logStatement } from "./security";

export type Product = typeof products.$inferSelect;
export type Variant = typeof productVariants.$inferSelect;
export type ProductImage = typeof productImages.$inferSelect;

type Statement = BatchItem<"sqlite">;

/** Atomic D1 batch; an empty list is a no-op. */
export async function runBatch(db: DB, statements: Statement[]): Promise<void> {
	if (statements.length) await db.batch(statements as [Statement, ...Statement[]]);
}

const markdown = new MarkdownIt({ html: false, linkify: true });
/** CSP refuses inline styles, which markdown-it only emits for table column alignment. */
export const renderMarkdown = (source: string) => markdown.render(source).replace(/ style="text-align:\w+"/g, "");

/**
 * Keeps old addresses working: earlier redirects are repointed (no chains), the address now in use
 * stops redirecting, and the old one gets a 301 (null target = 410 Gone).
 */
export function redirectStatements(db: DB, from: string, to: string | null): Statement[] {
	return [
		db.update(redirects).set({ toPath: to }).where(eq(redirects.toPath, from)),
		...(to ? [db.delete(redirects).where(eq(redirects.fromPath, to))] : []),
		db.insert(redirects).values({ fromPath: from, toPath: to }).onConflictDoUpdate({ target: redirects.fromPath, set: { toPath: to } }),
	];
}

/* ------------------------------------------------------------------ Reading */

export const PAGE_SIZE = 50;

export async function listProducts(
	db: DB,
	filter: { q?: string; status?: ProductStatus | ""; categoryId?: number | null; page?: number },
) {
	const where: SQL[] = [];
	const q = normalizeSearch(filter.q ?? "").slice(0, 40).replace(/[%_]/g, "");
	if (q) {
		where.push(
			or(
				like(products.searchText, `%${q}%`),
				sql`exists (select 1 from product_variants v where v.product_id = ${products.id} and lower(v.sku) like ${`%${q}%`})`,
			)!,
		);
	}
	if (filter.status) where.push(eq(products.status, filter.status));
	if (filter.categoryId) {
		where.push(
			sql`${products.categoryId} in (select id from categories where id = ${filter.categoryId} or parent_id = ${filter.categoryId})`,
		);
	}
	const condition = where.length ? and(...where) : undefined;
	const page = Math.max(1, filter.page ?? 1);
	const [rows, total] = await Promise.all([
		db
			.select({
				id: products.id,
				name: products.name,
				brand: products.brand,
				slug: products.slug,
				status: products.status,
				category: categories.name,
			})
			.from(products)
			.innerJoin(categories, eq(categories.id, products.categoryId))
			.where(condition)
			.orderBy(desc(products.updatedAt), desc(products.id))
			.limit(PAGE_SIZE)
			.offset((page - 1) * PAGE_SIZE),
		db.select({ n: count() }).from(products).where(condition).get(),
	]);
	const ids = rows.map((r) => r.id);
	const [variants, images] = ids.length
		? await Promise.all([
				db.select().from(productVariants).where(and(inArray(productVariants.productId, ids), eq(productVariants.active, true))),
				db.select().from(productImages).where(inArray(productImages.productId, ids)).orderBy(asc(productImages.position), asc(productImages.id)),
			])
		: [[], []];
	return {
		page,
		total: total?.n ?? 0,
		rows: rows.map((r) => {
			const own = variants.filter((v) => v.productId === r.id);
			return {
				...r,
				variants: own.length,
				stock: own.reduce((s, v) => s + v.onHand - v.reserved - v.unavailable, 0),
				minPrice: own.length ? Math.min(...own.map((v) => v.price)) : null,
				image: images.find((i) => i.productId === r.id) ?? null,
			};
		}),
	};
}

export async function getProduct(db: DB, id: number) {
	const product = await db.select().from(products).where(eq(products.id, id)).get();
	if (!product) return null;
	const [variants, images] = await Promise.all([
		db.select().from(productVariants).where(eq(productVariants.productId, id)).orderBy(asc(productVariants.position), asc(productVariants.id)),
		db.select().from(productImages).where(eq(productImages.productId, id)).orderBy(asc(productImages.position), asc(productImages.id)),
	]);
	return { product, variants, images };
}

async function requireProduct(db: DB, id: number) {
	const found = await getProduct(db, id);
	if (!found) throw new DomainError("not_found", "Produsul nu există.");
	return found;
}

/** Everything still missing before the product may be on sale; empty when it can be published. */
export function publishProblems(
	product: Pick<Product, "composition" | "producerName" | "producerContact">,
	variants: Pick<Variant, "active" | "price">[],
	images: unknown[],
): string[] {
	const problems: string[] = [];
	if (!variants.some((v) => v.active && v.price > 0)) problems.push("Adaugă cel puțin o variantă activă cu preț.");
	if (!images.length) problems.push("Încarcă cel puțin o fotografie.");
	if (!product.composition.trim()) problems.push("Completează compoziția sau materialele.");
	if (!product.producerName.trim()) problems.push("Completează numele producătorului.");
	if (!product.producerContact.trim()) problems.push("Completează datele de contact ale producătorului.");
	return problems;
}

function refuseIfPublished(status: ProductStatus, problems: string[]) {
	if (status === "active" && problems.length) {
		throw new DomainError("invalid", `Produsul este publicat: ${problems.join(" ")} Trece-l întâi în ciornă.`);
	}
}

/* ------------------------------------------------------------------ Product */

export type ProductInput = {
	name: string;
	/** Empty: derived from the name on creation, unchanged on edit. */
	slug: string;
	brand: string;
	categoryId: number;
	descriptionMd: string;
	composition: string;
	care: string;
	producerName: string;
	producerContact: string;
	returnNote: string;
	noReturnAfterUnsealing: boolean;
	attributes: Record<string, string>;
	gender: Gender;
	ageGroup: "adult" | "copii";
	seoTitle: string;
	seoDescription: string;
};

async function searchText(db: DB, p: { name: string; brand: string; categoryId: number }, colors: string[]) {
	const category = await db.select().from(categories).where(eq(categories.id, p.categoryId)).get();
	if (!category) throw new DomainError("invalid", "Alege o categorie.");
	const parent = category.parentId
		? await db.select({ name: categories.name }).from(categories).where(eq(categories.id, category.parentId)).get()
		: null;
	return normalizeSearch([p.name, p.brand, parent?.name, category.name, ...new Set(colors)].filter(Boolean).join(" "));
}

/** Recomputes `search_text` after colours or category names change. */
export async function refreshSearchText(db: DB, productId: number) {
	const found = await requireProduct(db, productId);
	const text = await searchText(db, found.product, found.variants.filter((v) => v.active).map((v) => v.color));
	await db.update(products).set({ searchText: text, updatedAt: new Date() }).where(eq(products.id, productId));
}

async function freeSlug(db: DB, wanted: string): Promise<string> {
	const base = wanted || "produs";
	for (let n = 1; ; n++) {
		const slug = n === 1 ? base : `${base}-${n}`;
		const taken = await db.select({ id: products.id }).from(products).where(eq(products.slug, slug)).get();
		if (!taken) return slug;
	}
}

function columns(input: ProductInput) {
	const { slug: _slug, seoTitle, seoDescription, ...rest } = input;
	return {
		...rest,
		descriptionHtml: renderMarkdown(input.descriptionMd),
		seoTitle: seoTitle || null,
		seoDescription: seoDescription || null,
	};
}

export async function createProduct(db: DB, input: ProductInput, actor: Actor): Promise<number> {
	const slug = await freeSlug(db, slugify(input.slug || input.name));
	const text = await searchText(db, input, []);
	const [row] = await db.insert(products).values({ ...columns(input), slug, searchText: text }).returning({ id: products.id });
	await runBatch(db, [
		db.delete(redirects).where(eq(redirects.fromPath, `/produs/${slug}`)),
		logStatement(db, actor, "creare", "produs", row.id, { name: input.name }),
	]);
	return row.id;
}

export async function updateProduct(db: DB, id: number, input: ProductInput, actor: Actor): Promise<void> {
	const { product, variants, images } = await requireProduct(db, id);
	const slug = input.slug ? slugify(input.slug) : product.slug;
	if (!slug) throw new DomainError("invalid", "Adresa (slug) trebuie să conțină litere sau cifre.");
	if (slug !== product.slug) {
		const taken = await db.select({ id: products.id }).from(products).where(and(eq(products.slug, slug), ne(products.id, id))).get();
		if (taken) throw new DomainError("conflict", `Adresa „${slug}” este folosită de alt produs.`);
	}
	refuseIfPublished(product.status, publishProblems(input, variants, images));
	const text = await searchText(db, input, variants.filter((v) => v.active).map((v) => v.color));
	const moved =
		slug === product.slug
			? []
			: product.publishedAt
				? redirectStatements(db, `/produs/${product.slug}`, `/produs/${slug}`)
				: [db.delete(redirects).where(eq(redirects.fromPath, `/produs/${slug}`))];
	await runBatch(db, [
		db.update(products).set({ ...columns(input), slug, searchText: text, updatedAt: new Date() }).where(eq(products.id, id)),
		...moved,
	]);
}

export async function setProductStatus(db: DB, id: number, status: ProductStatus, actor: Actor): Promise<void> {
	const { product, variants, images } = await requireProduct(db, id);
	if (product.status === status) return;
	if (status === "active") {
		const problems = publishProblems(product, variants, images);
		if (problems.length) throw new DomainError("invalid", `Nu se poate publica: ${problems.join(" ")}`);
	}
	const now = new Date();
	await runBatch(db, [
		db
			.update(products)
			.set({ status, updatedAt: now, publishedAt: status === "active" ? (product.publishedAt ?? now) : product.publishedAt })
			.where(eq(products.id, id)),
		logStatement(db, actor, "stare", "produs", id, { from: product.status, to: status }),
	]);
}

/** A new SKU from product id, colour and size; existing SKUs (also of inactive variants) are never reused. */
async function freeSku(db: DB, productId: number, color: string, size: string, taken: Set<string>): Promise<string> {
	const part = (value: string, length: number) => slugify(value).replace(/-/g, "").slice(0, length).toUpperCase();
	const base = [`DA${productId}`, part(color, 3), part(size, 4)].filter(Boolean).join("-");
	for (let n = 1; ; n++) {
		const sku = n === 1 ? base : `${base}-${n}`;
		if (taken.has(sku)) continue;
		if (!(await db.select({ id: productVariants.id }).from(productVariants).where(eq(productVariants.sku, sku)).get())) {
			taken.add(sku);
			return sku;
		}
	}
}

/** Inserts a variant together with the price history row every price needs. */
function variantStatements(db: DB, values: typeof productVariants.$inferInsert): Statement[] {
	return [
		db.insert(productVariants).values(values),
		db.insert(priceHistory).values({
			variantId: sql`(select id from product_variants where sku = ${values.sku})`,
			price: values.price,
		}),
	];
}

export async function duplicateProduct(db: DB, id: number, actor: Actor): Promise<number> {
	const { product, variants, images } = await requireProduct(db, id);
	const { id: _id, createdAt: _c, updatedAt: _u, publishedAt: _p, ...copy } = product;
	const slug = await freeSlug(db, `${product.slug}-copie`);
	const [row] = await db
		.insert(products)
		.values({ ...copy, name: `${product.name} (copie)`, slug, status: "draft" })
		.returning({ id: products.id });
	const taken = new Set<string>();
	const statements: Statement[] = [];
	for (const v of variants.filter((v) => v.active)) {
		const { id: _v, ...values } = v;
		statements.push(
			...variantStatements(db, {
				...values,
				productId: row.id,
				sku: await freeSku(db, row.id, v.color, v.size, taken),
				// Identifiers and stock belong to the original physical article.
				gtin: null,
				onHand: 0,
				reserved: 0,
				unavailable: 0,
				compareAtPrice: null,
				version: 1,
			}),
		);
	}
	for (const { id: _i, ...image } of images) statements.push(db.insert(productImages).values({ ...image, productId: row.id }));
	statements.push(logStatement(db, actor, "duplicare", "produs", row.id, { from: id }));
	await runBatch(db, statements);
	return row.id;
}

/* ------------------------------------------------------------------ Variants */

export type GenerateInput = {
	colors: { color: string; hex: string | null }[];
	sizes: string[];
	price: number;
	costPrice: number | null;
	supplierId: number | null;
};

/** Creates the missing colour x size combinations; returns how many were added. */
export async function generateVariants(db: DB, productId: number, input: GenerateInput, actor: Actor): Promise<number> {
	const { variants } = await requireProduct(db, productId);
	if (input.price <= 0) throw new DomainError("invalid", "Prețul trebuie să fie mai mare decât zero.");
	const colors = input.colors.length ? input.colors : [{ color: "", hex: null }];
	const sizes = input.sizes.length ? input.sizes : [""];
	if (colors.length * sizes.length > 100) throw new DomainError("invalid", "Generează cel mult 100 de variante o dată.");
	const key = (color: string, size: string) => `${normalizeSearch(color)}|${normalizeSearch(size)}`;
	const existing = new Set(variants.map((v) => key(v.color, v.size)));
	const taken = new Set<string>();
	const statements: Statement[] = [];
	let added = 0;
	for (const { color, hex } of colors) {
		for (const size of sizes) {
			if (existing.has(key(color, size))) continue;
			existing.add(key(color, size));
			const sku = await freeSku(db, productId, color, size, taken);
			statements.push(
				...variantStatements(db, {
					productId,
					sku,
					color,
					colorHex: hex,
					size,
					price: input.price,
					costPrice: input.costPrice,
					supplierId: input.supplierId,
					position: variants.length + added,
				}),
			);
			added++;
		}
	}
	if (added) statements.push(logStatement(db, actor, "variante", "produs", productId, { added, price: input.price }));
	await runBatch(db, statements);
	await refreshSearchText(db, productId);
	return added;
}

export type VariantInput = {
	price: number;
	costPrice: number | null;
	supplierId: number | null;
	gtin: string;
	mpn: string;
	colorHex: string | null;
	weightG: number | null;
	insoleMm: number | null;
	measurements: string;
	active: boolean;
};

export async function updateVariant(db: DB, variantId: number, input: VariantInput, actor: Actor): Promise<void> {
	const variant = await db.select().from(productVariants).where(eq(productVariants.id, variantId)).get();
	if (!variant) throw new DomainError("not_found", "Varianta nu există.");
	if (input.price <= 0) throw new DomainError("invalid", "Prețul trebuie să fie mai mare decât zero.");
	const { product, variants, images } = await requireProduct(db, variant.productId);
	refuseIfPublished(product.status, publishProblems(product, variants.map((v) => (v.id === variantId ? { ...v, ...input } : v)), images));
	const { price, gtin, mpn, ...rest } = input;
	const statements: Statement[] = await priceChange(db, variantId, price);
	if (statements.length) {
		statements.push(logStatement(db, actor, "pret", "varianta", variantId, { sku: variant.sku, from: variant.price, to: price }));
	}
	statements.push(
		db
			.update(productVariants)
			.set({
				...rest,
				gtin: gtin || null,
				mpn: mpn || null,
				...(input.active !== variant.active && { version: sql`${productVariants.version} + 1` }),
			})
			.where(eq(productVariants.id, variantId)),
	);
	if (input.active !== variant.active) {
		statements.push(logStatement(db, actor, input.active ? "activare" : "dezactivare", "varianta", variantId, { sku: variant.sku }));
	}
	await runBatch(db, statements);
	await refreshSearchText(db, variant.productId);
}

/* ------------------------------------------------------------------ Photos */

export async function addProductImage(db: DB, productId: number, stored: StoredImage, color: string | null): Promise<ProductImage> {
	const { product, images } = await requireProduct(db, productId);
	const [row] = await db
		.insert(productImages)
		.values({
			productId,
			...stored,
			color: color || null,
			alt: [product.name, color].filter(Boolean).join(", "),
			position: images.length ? Math.max(...images.map((i) => i.position)) + 1 : 0,
		})
		.returning();
	await db.update(products).set({ updatedAt: new Date() }).where(eq(products.id, productId));
	return row;
}

export async function updateProductImage(db: DB, imageId: number, input: { alt: string; color: string | null }) {
	await db.update(productImages).set(input).where(eq(productImages.id, imageId));
}

/** `ids` in the wanted order; ids of other products are ignored. */
export async function reorderImages(db: DB, productId: number, ids: number[]) {
	await runBatch(
		db,
		ids.map((imageId, position) =>
			db.update(productImages).set({ position }).where(and(eq(productImages.id, imageId), eq(productImages.productId, productId))),
		),
	);
}

/** Removes the photo; returns it when its files are no longer used and can be erased from storage. */
export async function removeProductImage(db: DB, imageId: number): Promise<ProductImage | null> {
	const image = await db.select().from(productImages).where(eq(productImages.id, imageId)).get();
	if (!image) return null;
	const { product, variants, images } = await requireProduct(db, image.productId);
	refuseIfPublished(product.status, publishProblems(product, variants, images.filter((i) => i.id !== imageId)));
	await db.delete(productImages).where(eq(productImages.id, imageId));
	// Duplicated products and past order lines keep pointing at the same files.
	const [shared, ordered] = await Promise.all([
		db.select({ id: productImages.id }).from(productImages).where(eq(productImages.baseKey, image.baseKey)).get(),
		db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.imageKey, image.baseKey)).get(),
	]);
	return shared || ordered ? null : image;
}
