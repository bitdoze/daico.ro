/**
 * Withdrawals (OUG 34/2014 + OUG 18/2026 online function), returns, inspection and refunds.
 * Returned goods come back as unavailable and are sold again only after inspection.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "../db";
import { orders, refunds, withdrawalItems, withdrawals } from "../db/schema";
import * as mail from "../emails/templates";
import { formatLei } from "../../shared/format";
import { emailStatement } from "./email";
import { dbErrorText, DomainError } from "./errors";
import {
	byVariant, cancelOrder, commit, eventStatement, modifyOrder, readOrder, refundableAmount, returnableGuard,
	type Actor, type MailContext, type OrderItemRow, type OrderRow, type Statements,
} from "./orders";
import { stockStatements } from "./stock";

export const WITHDRAWAL_DAYS = 14;

/** Units of each order line already covered by a live return. */
export async function returnedQty(db: DB, orderId: number): Promise<Map<number, number>> {
	const rows = await db
		.select({ itemId: withdrawalItems.orderItemId, qty: sql<number>`SUM(${withdrawalItems.qty})` })
		.from(withdrawalItems)
		.innerJoin(withdrawals, eq(withdrawals.id, withdrawalItems.withdrawalId))
		.where(and(eq(withdrawals.orderId, orderId), sql`${withdrawals.status} NOT IN ('respinsa', 'anulata')`))
		.groupBy(withdrawalItems.orderItemId);
	return new Map(rows.map((r) => [r.itemId, r.qty]));
}

/** Guest lookup by order number + email; the same answer whether either is wrong. */
export async function findOrderForWithdrawal(db: DB, number: number, email: string) {
	const order = await db
		.select()
		.from(orders)
		.where(and(eq(orders.number, number), eq(orders.email, email.trim().toLowerCase())))
		.get();
	if (!order) throw new DomainError("not_found", "Nu am găsit o comandă cu acest număr și email.");
	const { items } = await readOrder(db, order.id);
	const returned = await returnedQty(db, order.id);
	return {
		order,
		items: items.map((i) => ({ ...i, returnable: i.qty - (returned.get(i.id) ?? 0) })),
		problem: withdrawalProblem(order),
	};
}

/** Why the online withdrawal cannot be used for this order; null when it can. */
export function withdrawalProblem(order: OrderRow, now = Date.now()): string | null {
	if (order.status === "anulata") return "Comanda este deja anulată.";
	if (order.status === "returnata") return "Comanda a fost deja returnată.";
	if (order.status === "refuzata") return "Coletul a fost refuzat; returul se procesează automat.";
	if (order.deliveredAt && now > order.deliveredAt.getTime() + WITHDRAWAL_DAYS * 86_400_000) {
		return "Termenul de 14 zile de la primire a trecut. Pentru un produs neconform, scrie-ne prin pagina de contact.";
	}
	return null;
}

export type WithdrawalRequest = {
	orderNumber: number;
	email: string;
	name: string;
	reason: string;
	iban: string | null;
	/** Order line id and quantity; empty means the whole order. */
	lines: { orderItemId: number; qty: number }[];
};

export async function createWithdrawal(
	db: DB,
	request: WithdrawalRequest,
	ctx: MailContext,
): Promise<{ id: number; at: number; orderNumber: number }> {
	const { order, items, problem } = await findOrderForWithdrawal(db, request.orderNumber, request.email);
	if (problem) throw new DomainError("state", problem);
	const lines = request.lines.length
		? request.lines.filter((l) => l.qty > 0)
		: items.filter((i) => i.returnable > 0).map((i) => ({ orderItemId: i.id, qty: i.returnable }));
	if (lines.length === 0) throw new DomainError("invalid", "Alege cel puțin un produs.");
	for (const line of lines) {
		const item = items.find((i) => i.id === line.orderItemId);
		if (!item || !Number.isInteger(line.qty) || line.qty > item.returnable) {
			throw new DomainError("invalid", "Cantitatea cerută depășește ce se mai poate returna.");
		}
	}

	const shipped = order.status === "expediata" || order.status === "livrata";
	const at = Date.now();
	const names = lines.map((l) => {
		const item = items.find((i) => i.id === l.orderItemId)!;
		return `${l.qty} × ${item.name}${item.size ? `, mărimea ${item.size}` : ""}${item.color ? `, ${item.color}` : ""}`;
	});

	let id = 0;
	for (let attempt = 0; ; attempt++) {
		id = (await db.select({ n: sql<number>`COALESCE(MAX(${withdrawals.id}), 0) + 1` }).from(withdrawals).get())!.n;
		const statements: Statements = [
			db.insert(withdrawals).values({
				id,
				orderId: order.id,
				name: request.name,
				email: request.email.trim().toLowerCase(),
				reason: request.reason,
				iban: request.iban,
				refundDueAt: new Date(at + WITHDRAWAL_DAYS * 86_400_000),
				note: shipped ? "" : names.join("; "),
				createdAt: new Date(at),
			}),
		];
		// Before shipping nothing comes back, so no return lines: the order itself is changed below.
		if (shipped) {
			for (const line of lines) {
				statements.push(
					db.insert(withdrawalItems).values({
						withdrawalId: id,
						orderItemId: line.orderItemId,
						qty: returnableGuard(line.orderItemId, line.qty),
					}),
				);
			}
		}
		statements.push(
			emailStatement(db, {
				event: `withdrawal:${id}`,
				to: request.email,
				type: "withdrawal_confirmation",
				priority: 1,
				mail: mail.withdrawalConfirmation(ctx.shop, {
					orderNumber: order.number,
					name: request.name,
					email: request.email,
					reason: request.reason,
					items: names,
					at,
				}),
				orderId: order.id,
			}),
		);
		if (ctx.adminEmail) {
			statements.push(
				emailStatement(db, {
					event: `admin_withdrawal:${id}`,
					to: ctx.adminEmail,
					type: "admin_alert",
					priority: 1,
					mail: mail.adminNotice(
						ctx.shop,
						`Retragere pentru comanda ${order.number}`,
						names,
						`${ctx.siteUrl}/admin/retururi`,
					),
					orderId: order.id,
				}),
			);
		}
		try {
			await db.batch(statements as [Statements[number], ...Statements]);
			break;
		} catch (error) {
			const text = dbErrorText(error);
			if (text.includes("withdrawals.id") && attempt < 5) continue;
			if (text.includes("withdrawal_items.qty")) {
				throw new DomainError("conflict", "Produsele au fost deja incluse într-o cerere de retur.");
			}
			throw error;
		}
	}

	// The declaration is recorded; applying it to an unshipped order may still need the admin.
	if (!shipped) await applyBeforeShipping(db, id, order, items, lines, ctx);
	return { id, at, orderNumber: order.number };
}

async function applyBeforeShipping(
	db: DB,
	withdrawalId: number,
	order: OrderRow,
	items: OrderItemRow[],
	lines: { orderItemId: number; qty: number }[],
	ctx: MailContext,
): Promise<void> {
	const actor = { id: null, name: "retragere client" };
	const left = items
		.map((i) => ({ itemId: i.id, variantId: i.variantId, qty: i.qty - (lines.find((l) => l.orderItemId === i.id)?.qty ?? 0) }))
		.filter((l) => l.qty > 0);
	try {
		if (left.length === 0) {
			await cancelOrder(db, order.id, actor, "Retragere din contract.", ctx);
		} else if (order.status !== "asteapta_plata") {
			await modifyOrder(db, order.id, { lines: left, shipping: order.shipping }, actor, ctx);
		} else {
			return;
		}
		await db.update(withdrawals).set({ status: "verificata" }).where(eq(withdrawals.id, withdrawalId));
	} catch (error) {
		if (!(error instanceof DomainError)) throw error;
		console.error(`withdrawal_apply_failed id=${withdrawalId}`, error.message);
	}
}

async function readReturn(db: DB, withdrawalId: number) {
	const row = await db.select().from(withdrawals).where(eq(withdrawals.id, withdrawalId)).get();
	if (!row) throw new DomainError("not_found", "Returul nu există.");
	const { order, seq, items } = await readOrder(db, row.orderId);
	const lines = await db.select().from(withdrawalItems).where(eq(withdrawalItems.withdrawalId, withdrawalId));
	return { withdrawal: row, order, seq, items, lines };
}

/** `received` is the new total per return line; only the difference enters stock, as unavailable. */
export async function receiveReturn(
	db: DB,
	withdrawalId: number,
	received: { id: number; received: number }[],
	actor: Actor,
): Promise<void> {
	const { withdrawal, order, seq, items, lines } = await readReturn(db, withdrawalId);
	if (withdrawal.status === "respinsa" || withdrawal.status === "anulata") {
		throw new DomainError("state", "Returul este închis.");
	}
	const statements: Statements = [];
	const restock: { variantId: number; qty: number }[] = [];
	for (const input of received) {
		const line = lines.find((l) => l.id === input.id);
		if (!line || !Number.isInteger(input.received) || input.received > line.qty || input.received < line.received) {
			throw new DomainError("invalid", "Cantitate recepționată invalidă.");
		}
		const delta = input.received - line.received;
		if (!delta) continue;
		restock.push({ variantId: items.find((i) => i.id === line.orderItemId)!.variantId, qty: delta });
		statements.push(db.update(withdrawalItems).set({ received: input.received }).where(eq(withdrawalItems.id, line.id)));
	}
	if (!restock.length) return;
	for (const [variantId, qty] of byVariant(restock)) {
		statements.push(
			...stockStatements(db, variantId, { onHand: qty, unavailable: qty }, {
				reason: "receptie_retur",
				orderId: order.id,
				actorId: actor.id,
			}),
		);
	}
	statements.push(
		eventStatement(db, order.id, seq + 1, "retur_receptionat", actor, { withdrawalId }),
		db.update(withdrawals).set({ status: "receptionata" }).where(eq(withdrawals.id, withdrawalId)),
	);
	await commit(db, statements);
}

/** `accepted`/`rejected` are new totals per line; accepted units go back on sale. */
export async function inspectReturn(
	db: DB,
	withdrawalId: number,
	checked: { id: number; accepted: number; rejected: number }[],
	actor: Actor,
): Promise<void> {
	const { withdrawal, order, seq, items, lines } = await readReturn(db, withdrawalId);
	if (withdrawal.status !== "receptionata") throw new DomainError("state", "Recepționează coletul înainte de verificare.");
	const next = new Map(lines.map((l) => [l.id, { ...l }]));
	const release: { variantId: number; qty: number }[] = [];
	const statements: Statements = [];
	for (const input of checked) {
		const line = next.get(input.id);
		if (
			!line ||
			![input.accepted, input.rejected].every(Number.isInteger) ||
			input.accepted < line.accepted ||
			input.rejected < line.rejected ||
			input.accepted + input.rejected > line.received
		) {
			throw new DomainError("invalid", "Cantitate verificată invalidă.");
		}
		const delta = input.accepted - line.accepted;
		if (delta) release.push({ variantId: items.find((i) => i.id === line.orderItemId)!.variantId, qty: delta });
		line.accepted = input.accepted;
		line.rejected = input.rejected;
		statements.push(
			db.update(withdrawalItems).set({ accepted: input.accepted, rejected: input.rejected }).where(eq(withdrawalItems.id, line.id)),
		);
	}
	for (const [variantId, qty] of byVariant(release)) {
		statements.push(
			...stockStatements(db, variantId, { unavailable: -qty }, { reason: "retur_vandabil", orderId: order.id, actorId: actor.id }),
		);
	}
	const done = [...next.values()].every((l) => l.received === l.qty && l.accepted + l.rejected === l.qty);
	statements.push(eventStatement(db, order.id, seq + 1, "retur_verificat", actor, { withdrawalId }));
	if (done) {
		statements.push(db.update(withdrawals).set({ status: "verificata" }).where(eq(withdrawals.id, withdrawalId)));
		// The order is "returned" once every bought unit has come back through customer returns.
		const returned = await returnedQty(db, order.id);
		if (order.status === "livrata" && withdrawal.kind === "retragere" && items.every((i) => returned.get(i.id) === i.qty)) {
			statements.push(db.update(orders).set({ status: "returnata", updatedAt: new Date() }).where(eq(orders.id, order.id)));
		}
	}
	await commit(db, statements);
}

export async function rejectWithdrawal(db: DB, withdrawalId: number, note: string, actor: Actor): Promise<void> {
	const { withdrawal, order, seq, lines } = await readReturn(db, withdrawalId);
	if (withdrawal.status !== "primita" || lines.some((l) => l.received > 0)) {
		throw new DomainError("state", "Returul are deja produse recepționate.");
	}
	await commit(db, [
		eventStatement(db, order.id, seq + 1, "retur_respins", actor, { withdrawalId, note }),
		db.update(withdrawals).set({ status: "respinsa", note }).where(eq(withdrawals.id, withdrawalId)),
	]);
}

/** Paid price of the returned units, plus standard shipping when the whole order comes back. */
export function suggestedRefund(
	order: Pick<OrderRow, "shippingTotal">,
	items: OrderItemRow[],
	returned: { orderItemId: number; qty: number }[],
): { products: number; shipping: number } {
	let products = 0;
	for (const line of returned) {
		const item = items.find((i) => i.id === line.orderItemId);
		if (item) products += item.unitPrice * line.qty - Math.round((item.discountAllocated * line.qty) / item.qty);
	}
	const whole = items.every((i) => returned.filter((r) => r.orderItemId === i.id).reduce((s, r) => s + r.qty, 0) >= i.qty);
	return { products, shipping: whole ? order.shippingTotal : 0 };
}

export type RefundInput = {
	orderId: number;
	withdrawalId: number | null;
	productsAmount: number;
	shippingAmount: number;
	method: "transfer" | "card" | "numerar";
	/** Repeating the same key creates nothing new. */
	operationKey: string;
};

export async function createRefund(db: DB, input: RefundInput, actor: Actor): Promise<number> {
	const amount = input.productsAmount + input.shippingAmount;
	if (![input.productsAmount, input.shippingAmount].every((n) => Number.isInteger(n) && n >= 0) || amount <= 0) {
		throw new DomainError("invalid", "Suma de rambursat este invalidă.");
	}
	const existing = await db.select({ id: refunds.id }).from(refunds).where(eq(refunds.operationKey, input.operationKey)).get();
	if (existing) return existing.id;
	const { order, seq } = await readOrder(db, input.orderId);
	if (amount > (await refundableAmount(db, input.orderId))) {
		throw new DomainError("invalid", "Suma depășește banii încasați și nerambursați.");
	}
	await commit(db, [
		eventStatement(db, order.id, seq + 1, "rambursare_initiata", actor, { amount, method: input.method }),
		db.insert(refunds).values({
			orderId: input.orderId,
			withdrawalId: input.withdrawalId,
			operationKey: input.operationKey,
			productsAmount: input.productsAmount,
			shippingAmount: input.shippingAmount,
			// NULL when a concurrent refund already used up the money.
			amount: sql`(SELECT ${amount} WHERE ${amount} <=
				COALESCE((SELECT SUM(amount) FROM payments WHERE order_id = ${input.orderId}), 0)
				- COALESCE((SELECT SUM(amount) FROM refunds WHERE order_id = ${input.orderId} AND status <> 'esuata'), 0))`,
			method: input.method,
			createdBy: actor.id,
		}),
	]);
	const created = await db.select({ id: refunds.id }).from(refunds).where(eq(refunds.operationKey, input.operationKey)).get();
	return created!.id;
}

const METHOD_LABEL = { transfer: "transfer bancar", card: "card", numerar: "numerar" } as const;

/** Call only after the money left (bank transfer reference or payment provider confirmation). */
export async function completeRefund(db: DB, refundId: number, reference: string, actor: Actor, ctx: MailContext): Promise<void> {
	const refund = await db.select().from(refunds).where(eq(refunds.id, refundId)).get();
	if (!refund) throw new DomainError("not_found", "Rambursarea nu există.");
	if (refund.status === "efectuata") return;
	if (refund.method === "transfer" && !reference.trim()) {
		throw new DomainError("invalid", "Introdu referința transferului bancar.");
	}
	const { order, seq } = await readOrder(db, refund.orderId);
	const totals = await db.get<{ paid: number; refunded: number }>(sql`SELECT
		COALESCE((SELECT SUM(amount) FROM payments WHERE order_id = ${order.id}), 0) AS paid,
		COALESCE((SELECT SUM(amount) FROM refunds WHERE order_id = ${order.id} AND status = 'efectuata'), 0) AS refunded`);
	const statements: Statements = [
		eventStatement(db, order.id, seq + 1, "rambursare_efectuata", actor, { amount: refund.amount, reference }),
		db
			.update(refunds)
			.set({ status: "efectuata", reference: reference.trim(), completedAt: new Date() })
			.where(eq(refunds.id, refundId)),
		db
			.update(orders)
			.set({
				paymentStatus: (totals?.refunded ?? 0) + refund.amount >= (totals?.paid ?? 0) ? "rambursata" : "partial_rambursata",
				updatedAt: new Date(),
			})
			.where(eq(orders.id, order.id)),
		emailStatement(db, {
			event: `refund:${refundId}`,
			to: order.email,
			type: "refund_done",
			mail: mail.refundDone(ctx.shop, order.number, refund.amount, METHOD_LABEL[refund.method]),
			orderId: order.id,
		}),
	];
	if (refund.withdrawalId) {
		statements.push(db.update(withdrawals).set({ status: "rambursata" }).where(eq(withdrawals.id, refund.withdrawalId)));
	}
	await commit(db, statements);
}

export async function failRefund(db: DB, refundId: number, reason: string, actor: Actor): Promise<void> {
	const refund = await db.select().from(refunds).where(eq(refunds.id, refundId)).get();
	if (!refund || refund.status !== "in_curs") throw new DomainError("state", "Rambursarea nu este în curs.");
	const { seq } = await readOrder(db, refund.orderId);
	await commit(db, [
		eventStatement(db, refund.orderId, seq + 1, "rambursare_esuata", actor, {
			reason,
			amount: formatLei(refund.amount),
		}),
		db.update(refunds).set({ status: "esuata" }).where(eq(refunds.id, refundId)),
	]);
}
