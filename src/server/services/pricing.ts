import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { DB } from "../db";
import { discountCodes, priceHistory, productVariants } from "../db/schema";
import type { Totals } from "../../shared/cart";
import type { ShopSettings } from "./settings";

export type DiscountCode = typeof discountCodes.$inferSelect;

/**
 * Splits `total` over `weights` in whole bani; remainders go to the largest fractions, ties to the earlier line,
 * so the split is deterministic and always adds up.
 */
export function allocate(total: number, weights: number[]): number[] {
	const sum = weights.reduce((a, b) => a + b, 0);
	if (total <= 0 || sum <= 0) return weights.map(() => 0);
	const raw = weights.map((w) => (total * w) / sum);
	const out = raw.map(Math.floor);
	let left = total - out.reduce((a, b) => a + b, 0);
	const order = raw.map((r, i) => [r - out[i], i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
	for (let k = 0; left > 0; k++, left--) out[order[k % order.length][1]]++;
	return out;
}

/** Why a code cannot be used right now; null when it can. */
export function discountProblem(code: DiscountCode, subtotal: number, at: number): string | null {
	if (!code.active) return "Codul nu mai este activ.";
	if (code.startsAt && at < code.startsAt.getTime()) return "Codul nu este încă valabil.";
	if (code.endsAt && at >= code.endsAt.getTime()) return "Codul a expirat.";
	if (code.maxUses !== null && code.usedCount >= code.maxUses) return "Codul a fost deja folosit de numărul maxim de ori.";
	if (subtotal < code.minSubtotal) return `Codul se aplică la comenzi de minimum ${(code.minSubtotal / 100).toFixed(2).replace(".", ",")} lei.`;
	return null;
}

export function discountAmount(code: Pick<DiscountCode, "type" | "value">, subtotal: number): number {
	const value = code.type === "percent" ? Math.round((subtotal * code.value) / 100) : code.value;
	return Math.min(value, subtotal);
}

/** The one calculation used by cart, checkout and order placement. Prices include VAT. */
export function computeTotals(
	lines: { unitPrice: number; qty: number }[],
	shop: Pick<ShopSettings, "shipping" | "vat">,
	discount: Pick<DiscountCode, "type" | "value"> | null = null,
): Totals {
	const itemsTotal = lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
	const discountTotal = discount ? discountAmount(discount, itemsTotal) : 0;
	const afterDiscount = itemsTotal - discountTotal;
	const threshold = shop.shipping.freeThreshold;
	const free = threshold !== null && afterDiscount >= threshold;
	const shippingTotal = lines.length === 0 || free ? 0 : shop.shipping.fee;
	const total = afterDiscount + shippingTotal;
	const vatRate = shop.vat.payer ? shop.vat.rate : 0;
	return {
		itemsTotal,
		discountTotal,
		shippingTotal,
		total,
		vatRate,
		vatTotal: includedVat(total, vatRate),
		freeShippingMissing: threshold !== null && !free && lines.length > 0 ? threshold - afterDiscount : null,
	};
}

export function includedVat(gross: number, rate: number): number {
	return rate > 0 ? Math.round((gross * rate) / (100 + rate)) : 0;
}

const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

/**
 * Lowest price in effect during the 30 days before `at` (the reference shown struck through, OG 58/2000 art. 25^1).
 * `history` is ordered oldest first and holds only changes before `at`.
 */
export function lowestPriceBefore(history: { price: number; at: number }[], at: number): number | null {
	const from = at - THIRTY_DAYS;
	let lowest: number | null = null;
	for (let i = 0; i < history.length; i++) {
		const start = history[i].at;
		const end = i + 1 < history.length ? history[i + 1].at : at;
		if (end <= from || start >= at) continue;
		lowest = lowest === null ? history[i].price : Math.min(lowest, history[i].price);
	}
	return lowest;
}

/**
 * Statements that change a variant price: history row, new reference price and version bump.
 * Returns an empty list when the price does not change. Run them in one `db.batch`.
 */
export async function priceChange(db: DB, variantId: number, newPrice: number, at = Date.now()) {
	const variant = await db
		.select({ price: productVariants.price })
		.from(productVariants)
		.where(eq(productVariants.id, variantId))
		.get();
	if (!variant || variant.price === newPrice) return [];
	let compareAt: number | null = null;
	if (newPrice < variant.price) {
		const rows = await db
			.select({ price: priceHistory.price, at: priceHistory.at })
			.from(priceHistory)
			.where(and(eq(priceHistory.variantId, variantId), lt(priceHistory.at, new Date(at))))
			.orderBy(desc(priceHistory.at), desc(priceHistory.id))
			.limit(200);
		const history = rows.reverse().map((r) => ({ price: r.price, at: r.at.getTime() }));
		const reference = lowestPriceBefore(history, at) ?? variant.price;
		compareAt = reference > newPrice ? reference : null;
	}
	return [
		db.insert(priceHistory).values({ variantId, price: newPrice, at: new Date(at) }),
		db
			.update(productVariants)
			.set({ price: newPrice, compareAtPrice: compareAt, version: sql`${productVariants.version} + 1` })
			.where(eq(productVariants.id, variantId)),
	];
}
