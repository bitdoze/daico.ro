/**
 * The only place (with returns.ts) that changes order state. Every change is one atomic D1 batch that:
 *  - writes `order_events` with seq = last + 1, so concurrent changes of the same order cannot both pass;
 *  - moves stock with the matching movement rows, where the CHECKs refuse overselling;
 *  - queues the emails it causes.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { DB } from "../db";
import {
	cartItems, discountCodes, discountRedemptions, invoices, orderEvents, orderItems, orders, payments, productImages,
	products, productVariants, refunds, settings, withdrawalItems, withdrawals, type Address, type Billing,
} from "../db/schema";
import * as mail from "../emails/templates";
import type { OrderStatus, PaymentMethod } from "../../shared/labels";
import { formatDate } from "../../shared/format";
import { emailStatement } from "./email";
import { dbErrorText, DomainError } from "./errors";
import { allocate, computeTotals, discountProblem, includedVat } from "./pricing";
import { getSettings, type ShopSettings } from "./settings";
import { available, stockStatements } from "./stock";

export type Actor = { id: string | null; name: string };
export const SYSTEM_ACTOR: Actor = { id: null, name: "sistem" };

export type OrderRow = typeof orders.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;

/** What the emails need; built once per request by the caller. */
export type MailContext = {
	shop: ShopSettings;
	siteUrl: string;
	adminEmail: string | null;
	terms: { version: string; text: string };
};

export const orderViewUrl = (siteUrl: string, token: string) => `${siteUrl}/comanda/confirmare/${token}`;
export const withdrawUrl = (siteUrl: string, number: number) => `${siteUrl}/retragere?comanda=${number}`;

export const toMailOrder = (o: OrderRow): mail.MailOrder => ({
	number: o.number,
	total: o.total,
	itemsTotal: o.itemsTotal,
	discountTotal: o.discountTotal,
	shippingTotal: o.shippingTotal,
	paymentMethod: o.paymentMethod,
	shipping: o.shipping,
});

export type Statements = BatchItem<"sqlite">[];

/** Runs one atomic batch and turns constraint failures into readable errors. */
export async function commit(db: DB, statements: Statements): Promise<void> {
	try {
		await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
	} catch (error) {
		const text = dbErrorText(error);
		if (text.includes("order_events.order_id, order_events.seq")) {
			throw new DomainError("conflict", "Comanda a fost modificată între timp. Reîncarcă pagina.");
		}
		if (/CHECK constraint failed: variant_/.test(text)) {
			throw new DomainError("stock", "Stoc insuficient pentru una dintre mărimi.");
		}
		throw error;
	}
}

/** Order plus its last event number, read in one statement so both belong to the same state. */
export async function readOrder(db: DB, orderId: number): Promise<{ order: OrderRow; seq: number; items: OrderItemRow[] }> {
	const row = await db
		.select({
			order: orders,
			seq: sql<number>`(SELECT COALESCE(MAX(seq), 0) FROM order_events WHERE order_id = ${orderId})`,
		})
		.from(orders)
		.where(eq(orders.id, orderId))
		.get();
	if (!row) throw new DomainError("not_found", "Comanda nu există.");
	const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id));
	return { ...row, items };
}

export function eventStatement(
	db: DB,
	orderId: number,
	seq: number,
	type: string,
	actor: Actor,
	data: Record<string, unknown> = {},
) {
	return db.insert(orderEvents).values({ orderId, seq, type, data, actorId: actor.id, actorName: actor.name });
}

/** Everything shown on an order page (admin, account, confirmation). Filter by owner before showing it. */
export async function orderDetails(db: DB, orderId: number) {
	const { order, items } = await readOrder(db, orderId);
	const [events, paid, refunded, docs, returns] = await Promise.all([
		db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId)).orderBy(asc(orderEvents.seq)),
		db.select().from(payments).where(eq(payments.orderId, orderId)).orderBy(asc(payments.id)),
		db.select().from(refunds).where(eq(refunds.orderId, orderId)).orderBy(asc(refunds.id)),
		db.select().from(invoices).where(eq(invoices.orderId, orderId)).orderBy(asc(invoices.id)),
		db.select().from(withdrawals).where(eq(withdrawals.orderId, orderId)).orderBy(desc(withdrawals.id)),
	]);
	const returnItems = returns.length
		? await db.select().from(withdrawalItems).where(inArray(withdrawalItems.withdrawalId, returns.map((r) => r.id)))
		: [];
	return {
		order,
		items,
		events,
		payments: paid,
		refunds: refunded,
		invoices: docs,
		withdrawals: returns.map((w) => ({ ...w, items: returnItems.filter((i) => i.withdrawalId === w.id) })),
	};
}

/** Quantity per variant, so two lines of the same variant are checked together. */
export function byVariant(lines: { variantId: number; qty: number }[]): Map<number, number> {
	const map = new Map<number, number>();
	for (const line of lines) map.set(line.variantId, (map.get(line.variantId) ?? 0) + line.qty);
	return map;
}

export function randomToken(bytes = 32): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

const nextNumber = async (db: DB) =>
	(await db.select({ n: sql<number>`COALESCE(MAX(${orders.number}), 100000) + 1` }).from(orders).get())!.n;

/* ---------------------------------------------------------------- Placement */

export const MAX_LINES = 30;
export const MAX_QTY = 10;

export type PlaceOrderInput = {
	idempotencyKey: string;
	userId: string | null;
	email: string;
	phone: string;
	customerType: "pf" | "pj";
	billing: Billing;
	shipping: Address;
	lines: { variantId: number; qty: number }[];
	paymentMethod: PaymentMethod;
	/** Whether card payment is configured. */
	cardEnabled: boolean;
	discountCode: string | null;
	/** Total the customer confirmed on screen; a different result asks for reconfirmation. */
	expectedTotal: number;
	customerNote: string;
	cartId: string | null;
};

export type Placed = { orderId: number; number: number; accessToken: string; total: number };

async function placedByKey(db: DB, key: string): Promise<Placed | null> {
	const row = await db
		.select({ orderId: orders.id, number: orders.number, accessToken: orders.accessToken, total: orders.total })
		.from(orders)
		.where(eq(orders.idempotencyKey, key))
		.get();
	return row ?? null;
}

export async function placeOrder(db: DB, input: PlaceOrderInput, ctx: MailContext): Promise<Placed> {
	const existing = await placedByKey(db, input.idempotencyKey);
	if (existing) return existing;

	for (let attempt = 0; ; attempt++) {
		try {
			return await tryPlace(db, input, ctx);
		} catch (error) {
			const text = dbErrorText(error);
			if (text.includes("orders.idempotency_key")) {
				const placed = await placedByKey(db, input.idempotencyKey);
				if (placed) return placed;
			}
			// Another order took the same number between read and insert.
			if (text.includes("orders.number") && attempt < 5) continue;
			if (text.includes("variant_no_oversell")) {
				throw new DomainError("stock", "Ultima bucată tocmai a fost cumpărată. Verifică coșul.");
			}
			if (text.includes("discount_uses") || text.includes("discount_redemptions.amount")) {
				throw new DomainError("discount", "Codul de reducere nu mai este disponibil.");
			}
			if (text.includes("order_items.unit_price") || text.includes("orders.shipping_total")) {
				throw new DomainError("price_changed", "Prețurile s-au schimbat. Verifică noul total și confirmă.");
			}
			throw error;
		}
	}
}

async function tryPlace(db: DB, input: PlaceOrderInput, ctx: MailContext): Promise<Placed> {
	const shop = await getSettings(db);
	if (shop.checkout.paused) {
		throw new DomainError("paused", shop.checkout.pauseMessage || "Comenzile sunt suspendate temporar.");
	}
	if (
		(input.paymentMethod === "transfer" && !shop.checkout.bankTransfer) ||
		(input.paymentMethod === "card" && !input.cardEnabled)
	) {
		throw new DomainError("invalid", "Metoda de plată nu este disponibilă.");
	}

	const qty = byVariant(input.lines);
	if (qty.size === 0) throw new DomainError("invalid", "Coșul este gol.");
	if (qty.size > MAX_LINES) throw new DomainError("invalid", `O comandă poate avea cel mult ${MAX_LINES} produse diferite.`);
	for (const q of qty.values()) {
		if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) {
			throw new DomainError("invalid", `Cantitatea trebuie să fie între 1 și ${MAX_QTY}.`);
		}
	}

	const rows = await db
		.select({ v: productVariants, p: products })
		.from(productVariants)
		.innerJoin(products, eq(products.id, productVariants.productId))
		.where(inArray(productVariants.id, [...qty.keys()]));
	const images = await db
		.select({ productId: productImages.productId, baseKey: productImages.baseKey, color: productImages.color })
		.from(productImages)
		.where(inArray(productImages.productId, rows.map((r) => r.p.id)))
		.orderBy(asc(productImages.position), asc(productImages.id));
	const lines = [...qty].map(([variantId, q]) => {
		const row = rows.find((r) => r.v.id === variantId);
		if (!row || !row.v.active || row.p.status !== "active") {
			throw new DomainError("stock", "Un produs din coș nu mai este disponibil. Scoate-l din coș.");
		}
		if (q > available(row.v)) {
			const left = available(row.v);
			throw new DomainError(
				"stock",
				left > 0
					? `Din „${row.p.name}” (${row.v.size}) mai avem doar ${left} buc.`
					: `„${row.p.name}” (${row.v.size}) nu mai este în stoc.`,
				{ variantId, available: left },
			);
		}
		const own = images.filter((i) => i.productId === row.p.id);
		const image = own.find((i) => i.color === row.v.color) ?? own[0];
		return { ...row, qty: q, imageKey: image?.baseKey ?? null };
	});

	const itemsTotal = lines.reduce((s, l) => s + l.v.price * l.qty, 0);
	let code: typeof discountCodes.$inferSelect | null = null;
	if (input.discountCode) {
		code =
			(await db.select().from(discountCodes).where(eq(discountCodes.code, input.discountCode.trim().toUpperCase())).get()) ??
			null;
		if (!code) throw new DomainError("discount", "Codul de reducere nu există.");
		const problem = discountProblem(code, itemsTotal, Date.now());
		if (problem) throw new DomainError("discount", problem);
	}

	const totals = computeTotals(
		lines.map((l) => ({ unitPrice: l.v.price, qty: l.qty })),
		shop,
		code,
	);
	if (totals.total !== input.expectedTotal) {
		throw new DomainError("price_changed", "Totalul s-a schimbat. Verifică noul total și confirmă din nou.", {
			total: totals.total,
		});
	}
	const shares = allocate(totals.discountTotal, lines.map((l) => l.v.price * l.qty));

	const number = await nextNumber(db);
	const now = Date.now();
	const accessToken = randomToken();
	const orderIdSql = sql<number>`(SELECT id FROM orders WHERE idempotency_key = ${input.idempotencyKey})`;
	const status: OrderStatus = input.paymentMethod === "ramburs" ? "noua" : "asteapta_plata";
	const expires =
		input.paymentMethod === "transfer"
			? new Date(now + shop.checkout.transferDays * 86_400_000)
			: input.paymentMethod === "card"
				? new Date(now + 40 * 60_000)
				: null;

	// Guarded values: NULL (and a NOT NULL failure that rolls everything back) if the row changed since read.
	const shippingGuard: SQL<number> =
		shop.version === 0
			? sql`(SELECT ${totals.shippingTotal} WHERE NOT EXISTS (SELECT 1 FROM ${settings} WHERE ${settings.key} = 'shop'))`
			: sql`(SELECT ${totals.shippingTotal} FROM ${settings} WHERE ${settings.key} = 'shop' AND ${settings.version} = ${shop.version})`;

	const statements: Statements = [
		db.insert(orders).values({
			number,
			idempotencyKey: input.idempotencyKey,
			accessToken,
			accessTokenExpiresAt: new Date(now + 90 * 86_400_000),
			userId: input.userId,
			email: input.email.trim().toLowerCase(),
			phone: input.phone,
			customerType: input.customerType,
			billing: input.billing,
			shipping: input.shipping,
			itemsTotal: totals.itemsTotal,
			discountTotal: totals.discountTotal,
			shippingTotal: shippingGuard,
			total: totals.total,
			vatRate: totals.vatRate,
			vatTotal: totals.vatTotal,
			status,
			paymentMethod: input.paymentMethod,
			discountCode: code?.code ?? null,
			termsVersion: ctx.terms.version,
			termsAcceptedAt: new Date(now),
			reservationExpiresAt: expires,
			customerNote: input.customerNote,
			createdAt: new Date(now),
		}),
	];
	lines.forEach((l, i) => {
		statements.push(
			db.insert(orderItems).values({
				orderId: orderIdSql,
				variantId: l.v.id,
				productId: l.p.id,
				sku: l.v.sku,
				name: l.p.name,
				brand: l.p.brand,
				size: l.v.size,
				color: l.v.color,
				imageKey: l.imageKey,
				qty: l.qty,
				unitPrice: sql`(SELECT v.price FROM product_variants v JOIN products p ON p.id = v.product_id
					WHERE v.id = ${l.v.id} AND v.version = ${l.v.version} AND v.active = 1 AND p.status = 'active')`,
				discountAllocated: shares[i],
				vatRate: totals.vatRate,
				unitCost: l.v.costPrice,
				noReturnAfterUnsealing: l.p.noReturnAfterUnsealing,
			}),
			...stockStatements(db, l.v.id, { reserved: l.qty }, { reason: "rezervare", orderId: orderIdSql }),
		);
	});
	if (code) {
		statements.push(
			db.insert(discountRedemptions).values({
				codeId: code.id,
				orderId: orderIdSql,
				amount: sql`(SELECT ${totals.discountTotal} FROM discount_codes WHERE id = ${code.id} AND version = ${code.version} AND active = 1)`,
			}),
			db.update(discountCodes).set({ usedCount: sql`${discountCodes.usedCount} + 1` }).where(eq(discountCodes.id, code.id)),
		);
	}
	statements.push(
		db.insert(orderEvents).values({
			orderId: orderIdSql,
			seq: 1,
			type: "plasata",
			data: { total: totals.total, paymentMethod: input.paymentMethod },
			actorId: input.userId,
			actorName: input.shipping.name,
		}),
	);
	if (input.cartId) statements.push(db.delete(cartItems).where(eq(cartItems.cartId, input.cartId)));

	// Card orders are confirmed by email only after payment.
	if (input.paymentMethod !== "card") {
		const mailOrder: mail.MailOrder = {
			number,
			...totals,
			paymentMethod: input.paymentMethod,
			shipping: input.shipping,
		};
		const mailItems = lines.map((l) => ({ name: l.p.name, size: l.v.size, color: l.v.color, qty: l.qty, unitPrice: l.v.price }));
		statements.push(
			emailStatement(db, {
				event: `order_placed:${number}`,
				to: input.email,
				type: "order_confirmation",
				mail: mail.orderConfirmation(
					shop,
					mailOrder,
					mailItems,
					{ view: orderViewUrl(ctx.siteUrl, accessToken), withdraw: withdrawUrl(ctx.siteUrl, number) },
					ctx.terms,
				),
				orderId: orderIdSql,
			}),
		);
		if (ctx.adminEmail) {
			statements.push(
				emailStatement(db, {
					event: `admin_order:${number}`,
					to: ctx.adminEmail,
					type: "admin_new_order",
					mail: mail.adminNewOrder(shop, mailOrder, mailItems, `${ctx.siteUrl}/admin/comenzi`),
					orderId: orderIdSql,
				}),
			);
		}
	}

	await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
	const placed = await placedByKey(db, input.idempotencyKey);
	return placed!;
}

/* ---------------------------------------------------------------- Fulfilment */

function requireStatus(order: OrderRow, allowed: OrderStatus[]) {
	if (!allowed.includes(order.status)) {
		throw new DomainError("state", "Operația nu mai este posibilă în starea actuală a comenzii.");
	}
}

function setOrder(db: DB, orderId: number, values: Partial<typeof orders.$inferInsert>) {
	return db.update(orders).set({ ...values, updatedAt: new Date() }).where(eq(orders.id, orderId));
}

/** Money received minus refunds that are done or in progress. */
export async function refundableAmount(db: DB, orderId: number): Promise<number> {
	const row = await db.get<{ n: number }>(sql`SELECT
		COALESCE((SELECT SUM(amount) FROM payments WHERE order_id = ${orderId}), 0)
		- COALESCE((SELECT SUM(amount) FROM refunds WHERE order_id = ${orderId} AND status <> 'esuata'), 0) AS n`);
	return row?.n ?? 0;
}

export async function cancelOrder(
	db: DB,
	orderId: number,
	actor: Actor,
	reason: string,
	ctx: MailContext,
	options: { onlyStatuses?: OrderStatus[] } = {},
): Promise<void> {
	const { order, seq, items } = await readOrder(db, orderId);
	requireStatus(order, options.onlyStatuses ?? ["asteapta_plata", "noua", "in_pregatire"]);

	const statements: Statements = [
		eventStatement(db, orderId, seq + 1, "anulata", actor, { reason }),
		setOrder(db, orderId, { status: "anulata", reservationExpiresAt: null }),
	];
	for (const [variantId, q] of byVariant(items)) {
		statements.push(...stockStatements(db, variantId, { reserved: -q }, { reason: "anulare", orderId, actorId: actor.id }));
	}
	if (order.discountCode) {
		statements.push(
			db
				.update(discountCodes)
				.set({
					usedCount: sql`${discountCodes.usedCount} - (SELECT COUNT(*) FROM discount_redemptions WHERE order_id = ${orderId})`,
				})
				.where(eq(discountCodes.code, order.discountCode)),
			db.delete(discountRedemptions).where(eq(discountRedemptions.orderId, orderId)),
		);
	}
	const paid = await refundableAmount(db, orderId);
	if (paid > 0) {
		const shipping = Math.min(order.shippingTotal, paid);
		statements.push(
			db.insert(refunds).values({
				orderId,
				operationKey: `cancel:${orderId}`,
				productsAmount: paid - shipping,
				shippingAmount: shipping,
				amount: paid,
				method: order.paymentMethod === "card" ? "card" : "transfer",
				createdBy: actor.id,
			}),
		);
	}
	if (order.parentOrderId) {
		statements.push(
			db.update(withdrawals).set({ status: "anulata" }).where(eq(withdrawals.exchangeOrderId, orderId)),
		);
	}
	statements.push(
		emailStatement(db, {
			event: `order_cancelled:${order.number}`,
			to: order.email,
			type: "order_cancelled",
			mail: mail.orderCancelled(ctx.shop, toMailOrder(order), reason),
			orderId,
		}),
	);
	await commit(db, statements);
}

export async function startPreparing(db: DB, orderId: number, actor: Actor): Promise<void> {
	const { order, seq } = await readOrder(db, orderId);
	requireStatus(order, ["noua"]);
	await commit(db, [eventStatement(db, orderId, seq + 1, "in_pregatire", actor), setOrder(db, orderId, { status: "in_pregatire" })]);
}

export async function shipOrder(
	db: DB,
	orderId: number,
	shipment: { courier: string; awb: string },
	actor: Actor,
	ctx: MailContext,
): Promise<void> {
	const courier = shipment.courier.trim();
	const awb = shipment.awb.trim();
	if (!courier || !awb) throw new DomainError("invalid", "Completează curierul și AWB-ul.");
	const { order, seq, items } = await readOrder(db, orderId);
	requireStatus(order, ["noua", "in_pregatire"]);
	const statements: Statements = [
		eventStatement(db, orderId, seq + 1, "expediata", actor, { courier, awb }),
		setOrder(db, orderId, { status: "expediata", courier, awb, shippedAt: new Date(), reservationExpiresAt: null }),
	];
	for (const [variantId, q] of byVariant(items)) {
		statements.push(
			...stockStatements(db, variantId, { onHand: -q, reserved: -q }, { reason: "expediere", orderId, actorId: actor.id }),
		);
	}
	statements.push(
		emailStatement(db, {
			event: `order_shipped:${order.number}`,
			to: order.email,
			type: "order_shipped",
			mail: mail.orderShipped(ctx.shop, toMailOrder(order), courier, awb, orderViewUrl(ctx.siteUrl, order.accessToken)),
			orderId,
		}),
	);
	await commit(db, statements);
}

/** Delivery of a cash-on-delivery parcel means the customer paid the courier; our settlement is tracked apart. */
export async function markDelivered(db: DB, orderId: number, actor: Actor, at = new Date()): Promise<void> {
	const { order, seq } = await readOrder(db, orderId);
	requireStatus(order, ["expediata"]);
	const statements: Statements = [eventStatement(db, orderId, seq + 1, "livrata", actor)];
	const collect = order.paymentMethod === "ramburs" && order.paymentStatus === "neplatita" && order.total > 0;
	statements.push(setOrder(db, orderId, { status: "livrata", deliveredAt: at, ...(collect && { paymentStatus: "platita" }) }));
	if (collect) {
		statements.push(db.insert(payments).values({ orderId, method: "ramburs", amount: order.total, receivedAt: at }));
	}
	await commit(db, statements);
}

/** Parcel refused at the door: the goods come back through the return flow before they can be sold again. */
export async function markRefused(db: DB, orderId: number, actor: Actor): Promise<void> {
	const { order, seq, items } = await readOrder(db, orderId);
	requireStatus(order, ["expediata"]);
	const statements: Statements = [
		eventStatement(db, orderId, seq + 1, "refuzata", actor),
		setOrder(db, orderId, { status: "refuzata" }),
		db.insert(withdrawals).values({ orderId, kind: "refuz", name: order.shipping.name, email: order.email }),
	];
	const withdrawalId = sql<number>`(SELECT MAX(id) FROM withdrawals WHERE order_id = ${orderId})`;
	for (const item of items) {
		statements.push(db.insert(withdrawalItems).values({ withdrawalId, orderItemId: item.id, qty: item.qty }));
	}
	await commit(db, statements);
}

/**
 * Money arrived for a transfer or card order. Safe to repeat. A payment that lands after the order was
 * cancelled is recorded, queued for refund and reported to the admin (`late`).
 */
export async function markPaid(
	db: DB,
	orderId: number,
	payment: { amount: number; reference: string },
	actor: Actor,
	ctx: MailContext,
): Promise<{ late: boolean; refundId?: number }> {
	const { order, seq, items } = await readOrder(db, orderId);
	const view = orderViewUrl(ctx.siteUrl, order.accessToken);
	if (order.paymentStatus !== "neplatita") return { late: false };
	const insertPayment = db
		.insert(payments)
		.values({ orderId, method: order.paymentMethod, amount: payment.amount, reference: payment.reference });

	if (order.status === "anulata") {
		const operationKey = `late:${orderId}`;
		const statements: Statements = [
			eventStatement(db, orderId, seq + 1, "plata_tarzie", actor, { amount: payment.amount }),
			setOrder(db, orderId, { paymentStatus: "platita" }),
			insertPayment,
			db
				.insert(refunds)
				.values({
					orderId,
					operationKey,
					productsAmount: payment.amount,
					amount: payment.amount,
					method: order.paymentMethod === "card" ? "card" : "transfer",
				})
				.onConflictDoNothing(),
		];
		if (ctx.adminEmail) {
			statements.push(
				emailStatement(db, {
					event: `late_payment:${order.number}`,
					to: ctx.adminEmail,
					type: "admin_alert",
					priority: 1,
					mail: mail.adminNotice(
						ctx.shop,
						`Plată pentru comanda anulată ${order.number}`,
						["A intrat o plată pentru o comandă anulată. Verifică rambursarea."],
						`${ctx.siteUrl}/admin/comenzi/${orderId}`,
					),
					orderId,
				}),
			);
		}
		await commit(db, statements);
		const refund = await db.select({ id: refunds.id }).from(refunds).where(eq(refunds.operationKey, operationKey)).get();
		return { late: true, refundId: refund?.id };
	}

	requireStatus(order, ["asteapta_plata"]);
	if (payment.amount !== order.total) {
		throw new DomainError("invalid", "Suma primită nu corespunde totalului comenzii.");
	}
	const statements: Statements = [
		eventStatement(db, orderId, seq + 1, "platita", actor, { amount: payment.amount, reference: payment.reference }),
		setOrder(db, orderId, { status: "noua", paymentStatus: "platita", reservationExpiresAt: null }),
		insertPayment,
	];
	const mailItems = items.map((i) => ({ name: i.name, size: i.size, color: i.color, qty: i.qty, unitPrice: i.unitPrice }));
	if (order.paymentMethod === "card") {
		statements.push(
			emailStatement(db, {
				event: `order_placed:${order.number}`,
				to: order.email,
				type: "order_confirmation",
				mail: mail.orderConfirmation(
					ctx.shop,
					toMailOrder(order),
					mailItems,
					{ view, withdraw: withdrawUrl(ctx.siteUrl, order.number) },
					ctx.terms,
				),
				orderId,
			}),
		);
		if (ctx.adminEmail) {
			statements.push(
				emailStatement(db, {
					event: `admin_order:${order.number}`,
					to: ctx.adminEmail,
					type: "admin_new_order",
					mail: mail.adminNewOrder(ctx.shop, toMailOrder(order), mailItems, `${ctx.siteUrl}/admin/comenzi/${orderId}`),
					orderId,
				}),
			);
		}
	} else {
		statements.push(
			emailStatement(db, {
				event: `order_paid:${order.number}`,
				to: order.email,
				type: "payment_received",
				mail: mail.paymentReceived(ctx.shop, toMailOrder(order), view),
				orderId,
			}),
		);
	}
	await commit(db, statements);
	return { late: false };
}

/* ---------------------------------------------------------------- Changes before shipping */

export type ModifyLine = { itemId: number; variantId: number; qty: number };

/**
 * Change sizes/colours (same product), quantities, removed lines or the address before shipping.
 * `lines` lists every line that stays. A paid order may only get cheaper (the difference is refunded).
 * Shipping cost is never raised.
 */
export async function modifyOrder(
	db: DB,
	orderId: number,
	change: { lines: ModifyLine[]; shipping: Address },
	actor: Actor,
	ctx: MailContext,
): Promise<void> {
	const { order, seq, items } = await readOrder(db, orderId);
	requireStatus(order, ["noua", "in_pregatire"]);
	if (change.lines.length === 0) throw new DomainError("invalid", "Pentru a scoate toate produsele, anulează comanda.");

	const variants = await db
		.select({ v: productVariants, p: products })
		.from(productVariants)
		.innerJoin(products, eq(products.id, productVariants.productId))
		.where(inArray(productVariants.id, change.lines.map((l) => l.variantId)));
	const next = change.lines.map((line) => {
		const item = items.find((i) => i.id === line.itemId);
		const row = variants.find((r) => r.v.id === line.variantId);
		if (!item || !row || row.p.id !== item.productId) {
			throw new DomainError("invalid", "Poți schimba doar mărimea sau culoarea aceluiași produs.");
		}
		if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_QTY) {
			throw new DomainError("invalid", `Cantitatea trebuie să fie între 1 și ${MAX_QTY}.`);
		}
		return { item, v: row.v, qty: line.qty };
	});

	const itemsTotal = next.reduce((s, l) => s + l.item.unitPrice * l.qty, 0);
	const discountTotal =
		order.discountTotal > 0
			? Math.min(order.discountTotal, Math.round((order.discountTotal * itemsTotal) / order.itemsTotal), itemsTotal)
			: 0;
	const total = itemsTotal - discountTotal + order.shippingTotal;
	const paid = order.paymentStatus !== "neplatita";
	if (paid && total > order.total) {
		throw new DomainError(
			"invalid",
			"Comanda este plătită: totalul nu poate crește. Cere acordul clientului și fă o comandă separată.",
		);
	}
	const shares = allocate(discountTotal, next.map((l) => l.item.unitPrice * l.qty));

	const before = byVariant(items);
	const after = byVariant(next.map((l) => ({ variantId: l.v.id, qty: l.qty })));
	const statements: Statements = [
		eventStatement(db, orderId, seq + 1, "modificata", actor, {
			before: items.map((i) => ({ sku: i.sku, qty: i.qty })),
			after: next.map((l) => ({ sku: l.v.sku, qty: l.qty })),
			total,
		}),
		setOrder(db, orderId, {
			shipping: change.shipping,
			phone: change.shipping.phone,
			itemsTotal,
			discountTotal,
			total,
			vatTotal: includedVat(total, order.vatRate),
		}),
	];
	// Release first, then reserve, so swapping sizes never trips the check on an intermediate state.
	const deltas = [...new Set([...before.keys(), ...after.keys()])]
		.map((variantId) => ({ variantId, delta: (after.get(variantId) ?? 0) - (before.get(variantId) ?? 0) }))
		.filter((d) => d.delta !== 0)
		.sort((a, b) => a.delta - b.delta);
	for (const d of deltas) {
		statements.push(
			...stockStatements(db, d.variantId, { reserved: d.delta }, { reason: "modificare", orderId, actorId: actor.id }),
		);
	}
	const kept = new Set(next.map((l) => l.item.id));
	for (const item of items) {
		if (!kept.has(item.id)) statements.push(db.delete(orderItems).where(eq(orderItems.id, item.id)));
	}
	next.forEach((l, i) => {
		statements.push(
			db
				.update(orderItems)
				.set({
					variantId: l.v.id,
					sku: l.v.sku,
					size: l.v.size,
					color: l.v.color,
					unitCost: l.v.costPrice,
					qty: l.qty,
					discountAllocated: shares[i],
				})
				.where(eq(orderItems.id, l.item.id)),
		);
	});
	if (order.discountCode) {
		statements.push(
			db.update(discountRedemptions).set({ amount: discountTotal }).where(eq(discountRedemptions.orderId, orderId)),
		);
	}
	if (paid && total < order.total) {
		const difference = order.total - total;
		statements.push(
			db.insert(refunds).values({
				orderId,
				operationKey: `modify:${orderId}:${seq + 1}`,
				productsAmount: difference,
				amount: difference,
				method: order.paymentMethod === "card" ? "card" : "transfer",
				createdBy: actor.id,
			}),
		);
	}
	statements.push(
		emailStatement(db, {
			event: `order_modified:${order.number}:${seq + 1}`,
			to: order.email,
			type: "order_modified",
			mail: mail.orderModified(
				ctx.shop,
				{ ...toMailOrder(order), shipping: change.shipping, itemsTotal, discountTotal, total },
				next.map((l) => ({ name: l.item.name, size: l.v.size, color: l.v.color, qty: l.qty, unitPrice: l.item.unitPrice })),
				orderViewUrl(ctx.siteUrl, order.accessToken),
			),
			orderId,
		}),
	);
	await commit(db, statements);
}

/* ---------------------------------------------------------------- Size exchange */

/**
 * New order (total 0, already covered by the original) that reserves the new size until the old one
 * comes back; the old item goes through the return flow.
 */
export async function createExchange(
	db: DB,
	orderId: number,
	input: { orderItemId: number; variantId: number; qty: number },
	actor: Actor,
	ctx: MailContext,
): Promise<{ orderId: number; number: number }> {
	const { order, seq, items } = await readOrder(db, orderId);
	requireStatus(order, ["expediata", "livrata"]);
	const item = items.find((i) => i.id === input.orderItemId);
	const row = await db
		.select({ v: productVariants })
		.from(productVariants)
		.where(eq(productVariants.id, input.variantId))
		.get();
	if (!item || !row || row.v.productId !== item.productId || row.v.id === item.variantId) {
		throw new DomainError("invalid", "Alege altă mărime sau culoare a aceluiași produs.");
	}
	if (!Number.isInteger(input.qty) || input.qty < 1 || input.qty > item.qty) {
		throw new DomainError("invalid", "Cantitate invalidă.");
	}

	const number = await nextNumber(db);
	const key = `exchange:${orderId}:${item.id}:${seq + 1}`;
	const newOrderId = sql<number>`(SELECT id FROM orders WHERE idempotency_key = ${key})`;
	const expires = new Date(Date.now() + ctx.shop.returns.exchangeDays * 86_400_000);
	const itemsTotal = item.unitPrice * input.qty;
	const withdrawalId = sql<number>`(SELECT id FROM withdrawals WHERE exchange_order_id = ${newOrderId})`;
	await commit(db, [
		eventStatement(db, orderId, seq + 1, "schimb", actor, { newNumber: number, sku: row.v.sku }),
		db.insert(orders).values({
			number,
			idempotencyKey: key,
			accessToken: randomToken(),
			accessTokenExpiresAt: new Date(Date.now() + 90 * 86_400_000),
			userId: order.userId,
			email: order.email,
			phone: order.phone,
			customerType: order.customerType,
			billing: order.billing,
			shipping: order.shipping,
			itemsTotal,
			discountTotal: itemsTotal,
			shippingTotal: 0,
			total: 0,
			vatRate: order.vatRate,
			vatTotal: 0,
			status: "noua",
			paymentMethod: order.paymentMethod,
			paymentStatus: "platita",
			termsVersion: order.termsVersion,
			termsAcceptedAt: order.termsAcceptedAt,
			parentOrderId: orderId,
			reservationExpiresAt: expires,
		}),
		db.insert(orderItems).values({
			orderId: newOrderId,
			variantId: row.v.id,
			productId: item.productId,
			sku: row.v.sku,
			name: item.name,
			brand: item.brand,
			size: row.v.size,
			color: row.v.color,
			imageKey: item.imageKey,
			qty: input.qty,
			unitPrice: item.unitPrice,
			discountAllocated: itemsTotal,
			vatRate: item.vatRate,
			unitCost: row.v.costPrice,
			noReturnAfterUnsealing: item.noReturnAfterUnsealing,
		}),
		...stockStatements(db, row.v.id, { reserved: input.qty }, { reason: "schimb", orderId: newOrderId, actorId: actor.id }),
		db.insert(orderEvents).values({
			orderId: newOrderId,
			seq: 1,
			type: "plasata",
			data: { exchangeFor: order.number },
			actorId: actor.id,
			actorName: actor.name,
		}),
		db.insert(withdrawals).values({
			orderId,
			kind: "schimb",
			name: order.shipping.name,
			email: order.email,
			exchangeOrderId: newOrderId,
		}),
		// Fails (NULL) if more units would be returned than were bought.
		db.insert(withdrawalItems).values({
			withdrawalId,
			orderItemId: item.id,
			qty: returnableGuard(item.id, input.qty),
		}),
		emailStatement(db, {
			event: `exchange:${number}`,
			to: order.email,
			type: "exchange",
			mail: mail.exchangeCreated(
				ctx.shop,
				order.number,
				number,
				{ name: item.name, size: row.v.size, color: row.v.color, qty: input.qty, unitPrice: 0 },
				formatDate(expires),
			),
			orderId,
		}),
	]);
	const created = await db.select({ orderId: orders.id, number: orders.number }).from(orders).where(eq(orders.idempotencyKey, key)).get();
	return created!;
}

/** `qty`, or NULL when it exceeds what is left to return on the order line. */
export function returnableGuard(orderItemId: number, qty: number): SQL<number> {
	return sql<number>`(SELECT ${qty} FROM order_items oi WHERE oi.id = ${orderItemId} AND ${qty} <= oi.qty - COALESCE(
		(SELECT SUM(wi.qty) FROM withdrawal_items wi JOIN withdrawals w ON w.id = wi.withdrawal_id
		 WHERE wi.order_item_id = oi.id AND w.status NOT IN ('respinsa', 'anulata')), 0))`;
}

/* ---------------------------------------------------------------- Cron */

/**
 * Releases reservations past their term (unpaid transfers, abandoned exchanges, card orders without a
 * payment session). Card orders with a session are settled by the Stripe check instead.
 */
export async function expireReservations(db: DB, ctx: MailContext): Promise<number> {
	const due = await db
		.select({ id: orders.id, parent: orders.parentOrderId })
		.from(orders)
		.where(
			and(
				isNotNull(orders.reservationExpiresAt),
				lt(orders.reservationExpiresAt, new Date()),
				inArray(orders.status, ["asteapta_plata", "noua", "in_pregatire"]),
				or(ne(orders.paymentMethod, "card"), isNull(orders.stripeSessionId), isNotNull(orders.parentOrderId)),
			),
		)
		.limit(50);
	let done = 0;
	for (const { id, parent } of due) {
		try {
			await cancelOrder(
				db,
				id,
				SYSTEM_ACTOR,
				parent ? "Produsul vechi nu a ajuns în termen, rezervarea schimbului a expirat." : "Termenul de plată a expirat.",
				ctx,
			);
			done++;
		} catch (error) {
			if (!(error instanceof DomainError)) throw error;
		}
	}
	return done;
}
