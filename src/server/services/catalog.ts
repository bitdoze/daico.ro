/** Read helpers shared by the header, listings, blog, favourites and home page. */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DB } from "../db";
import { categories, productImages, productVariants, products } from "../db/schema";
import { picture, type Picture } from "../../shared/media";

export type Category = typeof categories.$inferSelect;
export type CategoryNode = Category & { children: Category[]; path: string };

/** Top-level categories with their subcategories, in menu order. */
export async function categoryTree(db: DB): Promise<CategoryNode[]> {
	const all = await db.select().from(categories).orderBy(asc(categories.position), asc(categories.name));
	return all
		.filter((c) => c.parentId === null)
		.map((root) => ({ ...root, path: `/${root.slug}`, children: all.filter((c) => c.parentId === root.id) }));
}

export const categoryPath = (category: Category, parent: Category | null) =>
	parent ? `/${parent.slug}/${category.slug}` : `/${category.slug}`;

export type ProductCardData = {
	id: number;
	slug: string;
	href: string;
	name: string;
	brand: string;
	/** Cheapest sellable variant. */
	price: number;
	compareAt: number | null;
	priceVaries: boolean;
	image: Picture | null;
	hoverImage: Picture | null;
	colors: { color: string; hex: string | null }[];
	soldOut: boolean;
	isNew: boolean;
};

const NEW_FOR = 30 * 86_400_000;

/** Cards for active products, in the order of `ids`; unknown or unpublished ids are skipped. */
export async function productCards(db: DB, mediaBase: string, ids: number[]): Promise<ProductCardData[]> {
	if (ids.length === 0) return [];
	// D1 allows 100 bound parameters per query.
	const chunks = Array.from({ length: Math.ceil(ids.length / 90) }, (_, i) => ids.slice(i * 90, i * 90 + 90));
	const cards = new Map<number, ProductCardData>();
	for (const chunk of chunks) {
		const [rows, variants, images] = await Promise.all([
			db.select().from(products).where(and(inArray(products.id, chunk), eq(products.status, "active"))),
			db
				.select()
				.from(productVariants)
				.where(and(inArray(productVariants.productId, chunk), eq(productVariants.active, true)))
				.orderBy(asc(productVariants.position), asc(productVariants.id)),
			db
				.select()
				.from(productImages)
				.where(inArray(productImages.productId, chunk))
				.orderBy(asc(productImages.position), asc(productImages.id)),
		]);
		for (const p of rows) {
			const own = variants.filter((v) => v.productId === p.id);
			if (own.length === 0) continue;
			const inStock = own.filter((v) => v.onHand - v.reserved - v.unavailable > 0);
			const pool = inStock.length ? inStock : own;
			const cheapest = pool.reduce((a, b) => (b.price < a.price ? b : a));
			const pics = images.filter((i) => i.productId === p.id);
			const first = pics.find((i) => i.color === cheapest.color) ?? pics[0];
			const second = pics.find((i) => i !== first && (i.color === first?.color || i.color === null));
			const colors = new Map<string, string | null>();
			for (const v of own) if (v.color) colors.set(v.color, v.colorHex);
			cards.set(p.id, {
				id: p.id,
				slug: p.slug,
				href: `/produs/${p.slug}`,
				name: p.name,
				brand: p.brand,
				price: cheapest.price,
				compareAt: cheapest.compareAtPrice && cheapest.compareAtPrice > cheapest.price ? cheapest.compareAtPrice : null,
				priceVaries: own.some((v) => v.price !== cheapest.price),
				image: first ? picture(mediaBase, first, p.name) : null,
				hoverImage: second ? picture(mediaBase, second, p.name) : null,
				colors: [...colors].map(([color, hex]) => ({ color, hex })),
				soldOut: inStock.length === 0,
				isNew: p.publishedAt !== null && Date.now() - p.publishedAt.getTime() < NEW_FOR,
			});
		}
	}
	return ids.map((id) => cards.get(id)).filter((c): c is ProductCardData => c !== undefined);
}
