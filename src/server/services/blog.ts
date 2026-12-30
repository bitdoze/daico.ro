import { inArray } from "drizzle-orm";
import type { DB } from "../db";
import { productVariants } from "../db/schema";
import { productCards, type ProductCardData } from "./catalog";

/** Cards for the products behind the SKUs, each once, in article order; inactive or unknown ones are skipped. */
export async function productsBySkus(db: DB, mediaBase: string, skus: string[]): Promise<ProductCardData[]> {
	if (skus.length === 0) return [];
	const rows = await db
		.select({ sku: productVariants.sku, productId: productVariants.productId })
		.from(productVariants)
		.where(inArray(productVariants.sku, skus));
	const bySku = new Map(rows.map((r) => [r.sku, r.productId]));
	const ids = new Set(skus.flatMap((sku) => bySku.get(sku) ?? []));
	return productCards(db, mediaBase, [...ids]);
}
