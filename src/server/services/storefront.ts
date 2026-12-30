/** Product page reads and moved/removed addresses. */
import { and, asc, eq, or } from "drizzle-orm";
import type { DB } from "../db";
import { categories, favorites, productImages, productVariants, products, redirects } from "../db/schema";

/** A redirect row for this path: `toPath` null means the resource is gone for good. */
export const movedTo = (db: DB, path: string) => db.select().from(redirects).where(eq(redirects.fromPath, path)).get();

export async function productBySlug(db: DB, slug: string) {
	const product = await db.select().from(products).where(eq(products.slug, slug)).get();
	if (!product || product.status !== "active") return { product, detail: null };
	const [variants, images, category] = await Promise.all([
		db
			.select()
			.from(productVariants)
			.where(and(eq(productVariants.productId, product.id), eq(productVariants.active, true)))
			.orderBy(asc(productVariants.position), asc(productVariants.id)),
		db
			.select()
			.from(productImages)
			.where(eq(productImages.productId, product.id))
			.orderBy(asc(productImages.position), asc(productImages.id)),
		db.select().from(categories).where(eq(categories.id, product.categoryId)).get(),
	]);
	// A published product without a sellable variant has no page yet.
	if (!category || variants.length === 0) return { product, detail: null };
	const rootId = category.parentId ?? category.id;
	const family = await db.select().from(categories).where(or(eq(categories.id, rootId), eq(categories.parentId, rootId)));
	const parent = category.parentId ? (family.find((c) => c.id === category.parentId) ?? null) : null;
	return { product, detail: { variants, images, category, parent, familyIds: family.map((c) => c.id) } };
}

export async function isFavorite(db: DB, userId: string, productId: number): Promise<boolean> {
	const row = await db
		.select({ id: favorites.productId })
		.from(favorites)
		.where(and(eq(favorites.userId, userId), eq(favorites.productId, productId)))
		.get();
	return Boolean(row);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'", nbsp: " " };

/** Description HTML as one line of text, for meta tags, JSON-LD and feeds. */
export function plainText(html: string): string {
	return html
		.replace(/<\/(p|li|h[1-6]|tr|blockquote)>|<br\s*\/?>/g, " ")
		.replace(/<[^>]+>/g, "")
		.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, name: string) => ENTITIES[name])
		.replace(/\s+/g, " ")
		.trim();
}

/** Cuts at a word boundary. */
export function excerpt(text: string, max: number): string {
	if (text.length <= max) return text;
	const cut = text.slice(0, max - 1);
	return `${cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : cut.length).replace(/[,;:.]$/, "")}…`;
}
