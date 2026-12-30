import { readdirSync, readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { createDb, type DB } from "../src/server/db";
import { categories, priceHistory, productVariants, products } from "../src/server/db/schema";
import type { MailContext, PlaceOrderInput } from "../src/server/services/orders";
import { DEFAULT_SETTINGS } from "../src/server/services/settings";

export const ctx: MailContext = {
	shop: DEFAULT_SETTINGS,
	siteUrl: "http://shop.test",
	adminEmail: "admin@daico.test",
	terms: { version: "test", text: "Termeni de test" },
};

export const actor = { id: "admin", name: "Admin" };

export async function testDb(): Promise<{ db: DB; d1: D1Database; dispose: () => Promise<void> }> {
	const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: { DB: "test" }, compatibilityDate: "2026-12-01" }));
	const d1 = (await mf.getD1Database("DB")) as unknown as D1Database;
	for (const file of readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort()) {
		for (const statement of readFileSync(`migrations/${file}`, "utf8").split("--> statement-breakpoint")) {
			await d1.prepare(statement).run();
		}
	}
	return { db: createDb(d1), d1, dispose: () => mf.dispose() };
}

let sku = 0;

/** A published product with one variant per entry of `stock` (size, on hand, price). */
export async function makeProduct(db: DB, stock: { size: string; onHand: number; price?: number }[]) {
	const slug = `p${++sku}`;
	const [category] = await db.insert(categories).values({ name: slug, slug: `c-${slug}` }).returning();
	const [product] = await db
		.insert(products)
		.values({ name: `Produs ${slug}`, slug, categoryId: category.id, status: "active", publishedAt: new Date() })
		.returning();
	const variants = [];
	for (const s of stock) {
		const price = s.price ?? 10_000;
		const [v] = await db
			.insert(productVariants)
			.values({ productId: product.id, sku: `${slug}-${s.size}`, size: s.size, price, onHand: s.onHand })
			.returning();
		await db.insert(priceHistory).values({ variantId: v.id, price });
		variants.push(v);
	}
	return { product, variants };
}

export function order(
	lines: { variantId: number; qty: number }[],
	expectedTotal: number,
	extra: Partial<PlaceOrderInput> = {},
): PlaceOrderInput {
	const address = { name: "Ana Pop", phone: "0700000000", county: "Cluj", city: "Cluj-Napoca", street: "Str. Test 1", postalCode: "" };
	return {
		idempotencyKey: crypto.randomUUID(),
		userId: null,
		email: "ana@daico.test",
		phone: address.phone,
		customerType: "pf",
		billing: address,
		shipping: address,
		lines,
		paymentMethod: "ramburs",
		cardEnabled: false,
		discountCode: null,
		expectedTotal,
		customerNote: "",
		cartId: null,
		...extra,
	};
}
