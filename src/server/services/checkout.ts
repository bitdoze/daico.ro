/** Read side of checkout and of the order link sent by email, plus the input rules they share. */
import { and, desc, eq, inArray } from "drizzle-orm";
import type { DB } from "../db";
import { addresses, discountCodes, invoices, orders, products } from "../db/schema";
import type { CheckoutPrefill, Quote } from "../../shared/checkout";
import { cartView } from "./cart";
import type { OrderRow } from "./orders";
import { computeTotals, discountProblem } from "./pricing";
import { getSettings } from "./settings";

export async function checkoutQuote(db: DB, cartId: string | null, discountCode: string | null, mediaBase: string): Promise<Quote> {
	const shop = await getSettings(db);
	const cart = await cartView(db, cartId, shop, mediaBase);
	const sellable = cart.lines.filter((l) => l.available > 0).map((l) => ({ unitPrice: l.unitPrice, qty: Math.min(l.qty, l.available) }));

	const entered = discountCode?.trim().toUpperCase() || null;
	let code: typeof discountCodes.$inferSelect | null = null;
	let discountError: string | null = null;
	if (entered) {
		const row = await db.select().from(discountCodes).where(eq(discountCodes.code, entered)).get();
		discountError = row ? discountProblem(row, cart.itemsTotal, Date.now()) : "Codul de reducere nu există.";
		if (row && !discountError) code = row;
	}

	const flagged = cart.lines.length
		? await db
				.select({ id: products.id })
				.from(products)
				.where(and(inArray(products.id, cart.lines.map((l) => l.productId)), eq(products.noReturnAfterUnsealing, true)))
		: [];
	const noReturn = new Set(flagged.map((p) => p.id));

	return {
		...computeTotals(sellable, shop, code),
		lines: cart.lines.map((l) => ({
			variantId: l.variantId,
			name: l.name,
			detail: [l.brand, l.color, l.size && `Mărimea ${l.size}`].filter(Boolean).join(" · "),
			qty: l.qty,
			lineTotal: l.unitPrice * l.qty,
			image: l.image?.src ?? null,
			noReturnAfterUnsealing: noReturn.has(l.productId),
		})),
		discountCode: code?.code ?? null,
		discountError,
		problem: !cart.lines.length
			? "Coșul este gol."
			: cart.lines.some((l) => l.available < l.qty)
				? "Un produs din coș nu mai este disponibil în cantitatea aleasă. Modifică coșul ca să continui."
				: null,
	};
}

/** Contact and default delivery address of a signed-in customer. */
export async function checkoutPrefill(
	db: DB,
	user: { id: string; name: string; email: string; phone?: string | null } | null,
): Promise<CheckoutPrefill> {
	const saved = user
		? await db.select().from(addresses).where(eq(addresses.userId, user.id)).orderBy(desc(addresses.isDefault), desc(addresses.id)).get()
		: undefined;
	return {
		name: saved?.name ?? user?.name ?? "",
		email: user?.email ?? "",
		phone: saved?.phone ?? user?.phone ?? "",
		county: saved?.county ?? "",
		city: saved?.city ?? "",
		street: saved?.street ?? "",
		postalCode: saved?.postalCode ?? "",
	};
}

/**
 * The order behind a private link. `valid` is false once the link expired or was revoked;
 * the order must then not be shown.
 */
export async function orderByToken(db: DB, token: string): Promise<{ order: OrderRow; valid: boolean } | null> {
	const order = await db.select().from(orders).where(eq(orders.accessToken, token)).get();
	if (!order) return null;
	return { order, valid: !order.accessTokenRevokedAt && order.accessTokenExpiresAt.getTime() > Date.now() };
}

export async function orderInvoice(db: DB, orderId: number, invoiceId: number) {
	return db.select().from(invoices).where(and(eq(invoices.id, invoiceId), eq(invoices.orderId, orderId))).get();
}

/** Romanian phone number as 07xxxxxxxx; null when it is not one. */
export function normalizePhone(input: string): string | null {
	const digits = input.replace(/[\s.\-()/]/g, "").replace(/^(\+40|0040)/, "0");
	return /^0[237]\d{8}$/.test(digits) ? digits : null;
}

/** IBAN without spaces, checked with mod 97; null when invalid. */
export function normalizeIban(input: string): string | null {
	const iban = input.replace(/\s/g, "").toUpperCase();
	if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) || (iban.startsWith("RO") && iban.length !== 24)) return null;
	let rest = 0;
	for (const char of iban.slice(4) + iban.slice(0, 4)) {
		const value = parseInt(char, 36);
		rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
	}
	return rest === 1 ? iban : null;
}
