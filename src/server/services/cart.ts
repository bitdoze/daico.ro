/** Carts live in D1, keyed by account or by a random cookie. Adding to the cart reserves nothing. */
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { DB } from "../db";
import { cartItems, carts, productImages, productVariants, products } from "../db/schema";
import type { CartLine, CartView } from "../../shared/cart";
import { picture } from "../../shared/media";
import { DomainError } from "./errors";
import { MAX_LINES, MAX_QTY, randomToken } from "./orders";
import { computeTotals } from "./pricing";
import type { ShopSettings } from "./settings";
import { available } from "./stock";

export const CART_COOKIE = "cart";
export const CART_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/**
 * The cart for this visitor. A signed-in user has one cart; a guest cart is merged into it on the first
 * request after sign-in. With `create`, a missing cart is made (returns the id to store in the cookie).
 */
export async function resolveCart(
	db: DB,
	who: { cookieId: string | null; userId: string | null },
	create = false,
): Promise<{ cartId: string | null; dropCookie: boolean; newCookie: string | null }> {
	const guest = who.cookieId
		? await db.select().from(carts).where(and(eq(carts.id, who.cookieId), isNull(carts.userId))).get()
		: undefined;
	if (who.userId) {
		let own = await db.select().from(carts).where(eq(carts.userId, who.userId)).get();
		if (guest) {
			if (!own) {
				await db.update(carts).set({ userId: who.userId, updatedAt: new Date() }).where(eq(carts.id, guest.id));
				return { cartId: guest.id, dropCookie: true, newCookie: null };
			}
			await db.batch([
				db.run(sql`INSERT INTO cart_items (cart_id, variant_id, qty)
					SELECT ${own.id}, variant_id, qty FROM cart_items WHERE cart_id = ${guest.id}
					ON CONFLICT(cart_id, variant_id) DO UPDATE SET qty = MIN(${MAX_QTY}, qty + excluded.qty)`),
				db.delete(carts).where(eq(carts.id, guest.id)),
			]);
			return { cartId: own.id, dropCookie: true, newCookie: null };
		}
		if (!own && create) {
			own = { id: randomToken(16), userId: who.userId, createdAt: new Date(), updatedAt: new Date() };
			await db.insert(carts).values(own).onConflictDoNothing();
			own = await db.select().from(carts).where(eq(carts.userId, who.userId)).get();
		}
		return { cartId: own?.id ?? null, dropCookie: Boolean(who.cookieId), newCookie: null };
	}
	if (guest) return { cartId: guest.id, dropCookie: false, newCookie: null };
	if (!create) return { cartId: null, dropCookie: false, newCookie: null };
	const id = randomToken(16);
	await db.insert(carts).values({ id });
	return { cartId: id, dropCookie: false, newCookie: id };
}

export async function cartCount(db: DB, cartId: string | null): Promise<number> {
	if (!cartId) return 0;
	const row = await db.select({ n: sql<number>`COALESCE(SUM(${cartItems.qty}), 0)` }).from(cartItems).where(eq(cartItems.cartId, cartId)).get();
	return row?.n ?? 0;
}

export async function cartView(db: DB, cartId: string | null, shop: ShopSettings, mediaBase: string): Promise<CartView> {
	const rows = cartId
		? await db
				.select({ item: cartItems, v: productVariants, p: products })
				.from(cartItems)
				.innerJoin(productVariants, eq(productVariants.id, cartItems.variantId))
				.innerJoin(products, eq(products.id, productVariants.productId))
				.where(eq(cartItems.cartId, cartId))
				.orderBy(asc(cartItems.addedAt))
		: [];
	const images = rows.length
		? await db
				.select()
				.from(productImages)
				.where(inArray(productImages.productId, rows.map((r) => r.p.id)))
				.orderBy(asc(productImages.position), asc(productImages.id))
		: [];
	const lines = rows.map(({ item, v, p }): CartLine => {
		const own = images.filter((i) => i.productId === p.id);
		const image = own.find((i) => i.color === v.color) ?? own[0];
		return {
			variantId: v.id,
			productId: p.id,
			sku: v.sku,
			href: `/produs/${p.slug}?varianta=${encodeURIComponent(v.sku)}`,
			name: p.name,
			brand: p.brand,
			size: v.size,
			color: v.color,
			qty: item.qty,
			unitPrice: v.price,
			compareAt: v.compareAtPrice && v.compareAtPrice > v.price ? v.compareAtPrice : null,
			image: image ? picture(mediaBase, image, p.name) : null,
			available: p.status === "active" && v.active ? Math.max(0, available(v)) : 0,
		};
	});
	// Totals cover what can actually be ordered.
	const sellable = lines.filter((l) => l.available > 0).map((l) => ({ unitPrice: l.unitPrice, qty: Math.min(l.qty, l.available) }));
	return { lines, count: lines.reduce((s, l) => s + l.qty, 0), ...computeTotals(sellable, shop) };
}

async function sellableQty(db: DB, variantId: number): Promise<number> {
	const row = await db
		.select({ v: productVariants, status: products.status })
		.from(productVariants)
		.innerJoin(products, eq(products.id, productVariants.productId))
		.where(eq(productVariants.id, variantId))
		.get();
	if (!row || row.status !== "active" || !row.v.active) return 0;
	return Math.max(0, available(row.v));
}

/** Sets the quantity of a variant (0 removes), capped by stock. */
export async function setCartQty(db: DB, cartId: string, variantId: number, qty: number): Promise<void> {
	const where = and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, variantId));
	if (qty <= 0) {
		await db.delete(cartItems).where(where);
		return;
	}
	const capped = Math.min(qty, MAX_QTY, await sellableQty(db, variantId));
	if (capped <= 0) throw new DomainError("stock", "Mărimea aleasă nu mai este în stoc.");
	const count = await db.select({ n: sql<number>`COUNT(*)` }).from(cartItems).where(eq(cartItems.cartId, cartId)).get();
	const present = await db.select().from(cartItems).where(where).get();
	if (!present && (count?.n ?? 0) >= MAX_LINES) throw new DomainError("invalid", "Coșul este plin.");
	await db
		.insert(cartItems)
		.values({ cartId, variantId, qty: capped })
		.onConflictDoUpdate({ target: [cartItems.cartId, cartItems.variantId], set: { qty: capped } });
	await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cartId));
}

export async function addToCart(db: DB, cartId: string, variantId: number, qty: number): Promise<void> {
	const current = await db
		.select({ qty: cartItems.qty })
		.from(cartItems)
		.where(and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, variantId)))
		.get();
	const stock = await sellableQty(db, variantId);
	if (current && current.qty >= Math.min(stock, MAX_QTY)) {
		throw new DomainError("stock", stock > 0 ? "Ai deja în coș toate bucățile disponibile." : "Mărimea aleasă nu mai este în stoc.");
	}
	await setCartQty(db, cartId, variantId, (current?.qty ?? 0) + qty);
}

export async function deleteOldGuestCarts(db: DB): Promise<void> {
	await db.delete(carts).where(and(isNull(carts.userId), lt(carts.updatedAt, new Date(Date.now() - 30 * 86_400_000))));
}
