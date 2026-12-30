/**
 * Admin operations: dashboard, order list, returns queue, courier settlements, customers, invoices, notes.
 * State and stock changes stay in orders.ts / returns.ts; nothing here moves an order.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "../db";
import {
	emailOutbox, invoices, orders, payments, productVariants, refunds, user, withdrawals,
} from "../db/schema";
import { parseLei } from "../../shared/format";
import type { OrderStatus, PaymentMethod, PaymentStatus } from "../../shared/labels";
import { DomainError } from "./errors";
import { randomToken, type Actor } from "./orders";
import { logStatement } from "./security";

const DAY = 86_400_000;
/** A withdrawal confirmation still unsent after this is late (same rule as the cron alert). */
export const LATE_CONFIRMATION_MS = 30 * 60_000;

/** LIKE pattern with wildcards escaped; D1 refuses patterns over 50 bytes. */
function likePattern(q: string): string {
	const bytes = new TextEncoder();
	let term = q.trim().toLowerCase();
	let pattern = "";
	do {
		pattern = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
		term = term.slice(0, -1);
	} while (bytes.encode(pattern).length > 50);
	return pattern;
}

const like = (column: SQL | ReturnType<typeof sql.raw>, pattern: string) => sql`lower(${column}) LIKE ${pattern} ESCAPE '\\'`;

/* ---------------------------------------------------------------- Dashboard */

/** Orders that count as sales: not cancelled, refused or still unpaid; exchanges are already counted. */
const SALE = sql`status NOT IN ('anulata', 'refuzata', 'asteapta_plata') AND parent_order_id IS NULL`;

/**
 * Returns that still need work: goods not yet received or checked, or money still to give back.
 * Unshipped orders that were cancelled leave nothing to do.
 */
const OPEN_RETURN = sql`(
	(withdrawals.status IN ('primita', 'receptionata') AND NOT (orders.status = 'anulata'
		AND NOT EXISTS (SELECT 1 FROM withdrawal_items WHERE withdrawal_id = withdrawals.id)))
	OR (withdrawals.status = 'verificata' AND withdrawals.kind <> 'schimb'
		AND EXISTS (SELECT 1 FROM withdrawal_items WHERE withdrawal_id = withdrawals.id)
		AND COALESCE((SELECT SUM(amount) FROM payments WHERE order_id = orders.id), 0)
			> COALESCE((SELECT SUM(amount) FROM refunds WHERE order_id = orders.id AND status = 'efectuata'), 0))
)`;

export async function dashboardStats(db: DB, lowThreshold: number, now = Date.now()) {
	const d7 = now - 7 * DAY;
	const d30 = now - 30 * DAY;
	const row = await db.get<{
		toProcess: number;
		awaitingPayment: number;
		sales7: number;
		orders7: number;
		sales30: number;
		orders30: number;
		lowStock: number;
		openReturns: number;
		pendingRefunds: number;
		pendingRefundAmount: number;
		unsettled: number;
		unsettledAmount: number;
		failedEmails: number;
		lateConfirmations: number;
	}>(sql`SELECT
		(SELECT COUNT(*) FROM orders WHERE status IN ('noua', 'in_pregatire')) AS toProcess,
		(SELECT COUNT(*) FROM orders WHERE status = 'asteapta_plata') AS awaitingPayment,
		(SELECT COALESCE(SUM(total), 0) FROM orders WHERE ${SALE} AND created_at >= ${d7}) AS sales7,
		(SELECT COUNT(*) FROM orders WHERE ${SALE} AND created_at >= ${d7}) AS orders7,
		(SELECT COALESCE(SUM(total), 0) FROM orders WHERE ${SALE} AND created_at >= ${d30}) AS sales30,
		(SELECT COUNT(*) FROM orders WHERE ${SALE} AND created_at >= ${d30}) AS orders30,
		(SELECT COUNT(*) FROM product_variants v JOIN products p ON p.id = v.product_id
			WHERE p.status = 'active' AND v.active = 1 AND v.on_hand - v.reserved - v.unavailable <= ${lowThreshold}) AS lowStock,
		(SELECT COUNT(*) FROM withdrawals JOIN orders ON orders.id = withdrawals.order_id WHERE ${OPEN_RETURN}) AS openReturns,
		(SELECT COUNT(*) FROM refunds WHERE status = 'in_curs') AS pendingRefunds,
		(SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE status = 'in_curs') AS pendingRefundAmount,
		(SELECT COUNT(*) FROM payments WHERE method = 'ramburs' AND courier_settled_at IS NULL) AS unsettled,
		(SELECT COALESCE(SUM(amount), 0) FROM payments WHERE method = 'ramburs' AND courier_settled_at IS NULL) AS unsettledAmount,
		(SELECT COUNT(*) FROM email_outbox WHERE failed_at IS NOT NULL AND sent_at IS NULL) AS failedEmails,
		(SELECT COUNT(*) FROM withdrawals WHERE kind = 'retragere' AND confirmation_sent_at IS NULL
			AND created_at < ${now - LATE_CONFIRMATION_MS}) AS lateConfirmations`);
	return row!;
}

/** Oldest first: what has waited longest goes out first. */
export async function ordersToProcess(db: DB, limit = 10) {
	return db
		.select(orderListColumns)
		.from(orders)
		.where(inArray(orders.status, ["noua", "in_pregatire"]))
		.orderBy(asc(orders.createdAt))
		.limit(limit);
}

/* ---------------------------------------------------------------- Orders */

const orderListColumns = {
	id: orders.id,
	number: orders.number,
	createdAt: orders.createdAt,
	status: orders.status,
	paymentStatus: orders.paymentStatus,
	paymentMethod: orders.paymentMethod,
	total: orders.total,
	email: orders.email,
	awb: orders.awb,
	parentOrderId: orders.parentOrderId,
	shipping: orders.shipping,
};

export type OrderFilters = {
	/** An order status, or "de_procesat" for new + in preparation. */
	status?: OrderStatus | "de_procesat";
	paymentStatus?: PaymentStatus;
	paymentMethod?: PaymentMethod;
	q?: string;
};

export async function listOrders(db: DB, filters: OrderFilters, page: number, pageSize = 30) {
	const where: (SQL | undefined)[] = [];
	if (filters.status === "de_procesat") where.push(inArray(orders.status, ["noua", "in_pregatire"]));
	else if (filters.status) where.push(eq(orders.status, filters.status));
	if (filters.paymentStatus) where.push(eq(orders.paymentStatus, filters.paymentStatus));
	if (filters.paymentMethod) where.push(eq(orders.paymentMethod, filters.paymentMethod));
	const q = filters.q?.trim();
	if (q) {
		const pattern = likePattern(q);
		const number = /^#?(\d{1,12})$/.exec(q)?.[1];
		where.push(
			or(
				number ? eq(orders.number, Number(number)) : undefined,
				like(sql`${orders.email}`, pattern),
				like(sql`${orders.awb}`, pattern),
				like(sql`${orders.phone}`, pattern),
				like(sql`json_extract(${orders.shipping}, '$.name')`, pattern),
			),
		);
	}
	const condition = and(...where);
	const [rows, total] = await Promise.all([
		db
			.select(orderListColumns)
			.from(orders)
			.where(condition)
			.orderBy(desc(orders.createdAt), desc(orders.id))
			.limit(pageSize)
			.offset((page - 1) * pageSize),
		db.select({ n: sql<number>`COUNT(*)` }).from(orders).where(condition).get(),
	]);
	return { rows, total: total?.n ?? 0, pages: Math.max(1, Math.ceil((total?.n ?? 0) / pageSize)) };
}

/** Variants of the products on an order, for size/colour swaps. */
export async function variantsOfProducts(db: DB, productIds: number[]) {
	if (!productIds.length) return [];
	return db
		.select()
		.from(productVariants)
		.where(inArray(productVariants.productId, [...new Set(productIds)]));
}

export async function setInternalNote(db: DB, orderId: number, note: string, actor: Actor): Promise<void> {
	await db.batch([
		db.update(orders).set({ internalNote: note, updatedAt: new Date() }).where(eq(orders.id, orderId)),
		logStatement(db, actor, "order.note", "order", orderId),
	]);
}

/* ---------------------------------------------------------------- Returns */

export async function listReturns(db: DB, onlyOpen: boolean) {
	return db
		.select({
			id: withdrawals.id,
			orderId: withdrawals.orderId,
			orderNumber: orders.number,
			kind: withdrawals.kind,
			status: withdrawals.status,
			name: withdrawals.name,
			createdAt: withdrawals.createdAt,
			refundDueAt: withdrawals.refundDueAt,
			confirmationSentAt: withdrawals.confirmationSentAt,
			open: sql<number>`${OPEN_RETURN}`,
		})
		.from(withdrawals)
		.innerJoin(orders, eq(orders.id, withdrawals.orderId))
		.where(onlyOpen ? OPEN_RETURN : undefined)
		// Open work by legal deadline; history newest first.
		.orderBy(...(onlyOpen ? [sql`${withdrawals.refundDueAt} IS NULL`, asc(withdrawals.refundDueAt), asc(withdrawals.id)] : [desc(withdrawals.id)]))
		.limit(200);
}

/** Money promised but not yet sent: cancellations, changes, returns, late payments. */
export async function pendingRefunds(db: DB) {
	return db
		.select({
			id: refunds.id,
			orderId: refunds.orderId,
			orderNumber: orders.number,
			withdrawalId: refunds.withdrawalId,
			amount: refunds.amount,
			method: refunds.method,
			createdAt: refunds.createdAt,
			dueAt: withdrawals.refundDueAt,
		})
		.from(refunds)
		.innerJoin(orders, eq(orders.id, refunds.orderId))
		.leftJoin(withdrawals, eq(withdrawals.id, refunds.withdrawalId))
		.where(eq(refunds.status, "in_curs"))
		.orderBy(asc(refunds.createdAt));
}

export async function getWithdrawal(db: DB, id: number) {
	const row = await db.select().from(withdrawals).where(eq(withdrawals.id, id)).get();
	if (!row) throw new DomainError("not_found", "Returul nu există.");
	return row;
}

export async function getRefund(db: DB, id: number) {
	const row = await db.select().from(refunds).where(eq(refunds.id, id)).get();
	if (!row) throw new DomainError("not_found", "Rambursarea nu există.");
	return row;
}

/* ---------------------------------------------------------------- Courier settlements */

const settlementColumns = {
	paymentId: payments.id,
	orderId: orders.id,
	number: orders.number,
	awb: orders.awb,
	courier: orders.courier,
	amount: payments.amount,
	receivedAt: payments.receivedAt,
	settledAt: payments.courierSettledAt,
	settledAmount: payments.courierSettledAmount,
};

export async function unsettledPayments(db: DB) {
	return db
		.select(settlementColumns)
		.from(payments)
		.innerJoin(orders, eq(orders.id, payments.orderId))
		.where(and(eq(payments.method, "ramburs"), isNull(payments.courierSettledAt)))
		.orderBy(asc(payments.receivedAt));
}

export async function settledPayments(db: DB, limit = 50) {
	return db
		.select(settlementColumns)
		.from(payments)
		.innerJoin(orders, eq(orders.id, payments.orderId))
		.where(and(eq(payments.method, "ramburs"), isNotNull(payments.courierSettledAt)))
		.orderBy(desc(payments.courierSettledAt), desc(payments.id))
		.limit(limit);
}

export type BorderouRow = { line: number; awb: string; amount: number | null; date: Date | null };

/** "2026-03-05" or "05.03.2026" (noon UTC, so the date reads the same in Romania); null when invalid. */
export function parseDay(value: string): Date | null {
	const s = value.trim();
	const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
	const ro = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
	const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : ro ? [ro[3], ro[2], ro[1]] : ["", "", ""];
	if (!y) return null;
	const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 12));
	return date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d) ? date : null;
}

/** Courier statement as `awb;suma;data` lines (tabs also accepted); a header line is skipped. */
export function parseBorderou(text: string): BorderouRow[] {
	const rows: BorderouRow[] = [];
	text.replace(/^\uFEFF/, "")
		.split(/\r?\n/)
		.forEach((raw, index) => {
			if (!raw.trim()) return;
			const [awb = "", amount = "", date = ""] = raw.split(/[;\t]/).map((v) => v.trim().replace(/^"(.*)"$/, "$1"));
			if (index === 0 && parseLei(amount) === null && /awb/i.test(awb)) return;
			rows.push({ line: index + 1, awb: awb.replace(/\s/g, ""), amount: parseLei(amount), date: parseDay(date) });
		});
	return rows;
}

export type BorderouMatch = BorderouRow & {
	state: "ok" | "diferenta" | "negasit" | "decontat" | "duplicat" | "invalid" | "ambiguu";
	paymentId?: number;
	orderId?: number;
	number?: number;
	expected?: number;
};

/** What applying the statement would do; only "ok" and "diferenta" rows are written. */
export async function matchBorderou(db: DB, rows: BorderouRow[]): Promise<BorderouMatch[]> {
	const awbs = [...new Set(rows.map((r) => r.awb).filter(Boolean))];
	const found: { paymentId: number; orderId: number; number: number; awb: string | null; amount: number; settledAt: Date | null }[] = [];
	// D1 allows 100 bound parameters per query.
	for (let i = 0; i < awbs.length; i += 90) {
		found.push(
			...(await db
				.select(settlementColumns)
				.from(payments)
				.innerJoin(orders, eq(orders.id, payments.orderId))
				.where(and(eq(payments.method, "ramburs"), inArray(orders.awb, awbs.slice(i, i + 90))))),
		);
	}
	const seen = new Set<string>();
	return rows.map((row) => {
		if (!row.awb || row.amount === null || !row.date) return { ...row, state: "invalid" };
		if (seen.has(row.awb)) return { ...row, state: "duplicat" };
		seen.add(row.awb);
		const matches = found.filter((p) => p.awb === row.awb);
		const open = matches.filter((p) => !p.settledAt);
		if (!matches.length) return { ...row, state: "negasit" };
		if (open.length > 1) return { ...row, state: "ambiguu" };
		const p = open[0] ?? matches[0];
		return {
			...row,
			state: !open.length ? "decontat" : p.amount === row.amount ? "ok" : "diferenta",
			paymentId: p.paymentId,
			orderId: p.orderId,
			number: p.number,
			expected: p.amount,
		};
	});
}

/** Marks COD payments as settled by the courier; a payment already settled is left untouched. */
export async function settlePayments(
	db: DB,
	entries: { paymentId: number; amount: number; date: Date }[],
	actor: Actor,
): Promise<number> {
	if (!entries.length) return 0;
	const results = await db.batch(
		entries.flatMap((e) => [
			db
				.update(payments)
				.set({ courierSettledAt: e.date, courierSettledAmount: e.amount })
				.where(and(eq(payments.id, e.paymentId), eq(payments.method, "ramburs"), isNull(payments.courierSettledAt)))
				.returning({ id: payments.id }),
			logStatement(db, actor, "payment.settle", "payment", e.paymentId, { amount: e.amount, date: e.date.toISOString().slice(0, 10) }),
		]) as [ReturnType<typeof logStatement>],
	);
	return results.filter((r, i) => i % 2 === 0 && Array.isArray(r) && r.length > 0).length;
}

/* ---------------------------------------------------------------- Invoices */

export const MAX_INVOICE_BYTES = 10 * 1024 * 1024;

export type InvoiceInput = {
	orderId: number;
	kind: "factura" | "storno";
	series: string;
	number: string;
	issuedAt: Date;
	amount: number;
	relatedInvoiceId: number | null;
};

/** Stores the PDF privately and links it to the order; a storno points at the invoice it reverses. */
export async function addInvoice(db: DB, bucket: R2Bucket, input: InvoiceInput, file: Blob, actor: Actor): Promise<void> {
	if (file.size === 0 || file.size > MAX_INVOICE_BYTES) throw new DomainError("invalid", "PDF-ul trebuie să aibă cel mult 10 MB.");
	const magic = new TextDecoder().decode(await file.slice(0, 5).arrayBuffer());
	if (magic !== "%PDF-") throw new DomainError("invalid", "Fișierul nu este un PDF.");
	if (!input.series || !input.number || input.amount <= 0) throw new DomainError("invalid", "Completează seria, numărul și suma.");

	const order = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, input.orderId)).get();
	if (!order) throw new DomainError("not_found", "Comanda nu există.");
	const existing = await db.select().from(invoices).where(eq(invoices.orderId, input.orderId));
	const duplicate = await db
		.select({ id: invoices.id })
		.from(invoices)
		.where(and(eq(invoices.kind, input.kind), eq(invoices.series, input.series), eq(invoices.number, input.number)))
		.get();
	if (duplicate) throw new DomainError("conflict", "Există deja un document cu această serie și număr.");
	let related: number | null = null;
	if (input.kind === "storno") {
		const original = existing.find((i) => i.id === input.relatedInvoiceId && i.kind === "factura");
		if (!original) throw new DomainError("invalid", "Alege factura pe care o stornează.");
		const reversed = existing.filter((i) => i.relatedInvoiceId === original.id).reduce((s, i) => s + i.amount, 0);
		if (input.amount > original.amount - reversed) throw new DomainError("invalid", "Storno depășește suma facturii.");
		related = original.id;
	}

	const key = `invoices/${input.orderId}/${randomToken(16)}.pdf`;
	await bucket.put(key, file.stream(), { httpMetadata: { contentType: "application/pdf" } });
	try {
		await db.batch([
			db.insert(invoices).values({ ...input, relatedInvoiceId: related, pdfKey: key }),
			logStatement(db, actor, `invoice.${input.kind}`, "order", input.orderId, { series: input.series, number: input.number, amount: input.amount }),
		]);
	} catch (error) {
		await bucket.delete(key);
		throw error;
	}
}

export async function getInvoice(db: DB, id: number) {
	return db.select().from(invoices).where(eq(invoices.id, id)).get();
}

/* ---------------------------------------------------------------- Customers */

export type CustomerRow = {
	email: string;
	userId: string | null;
	name: string | null;
	role: string | null;
	orders: number;
	refused: number;
	spent: number;
	lastOrderId: number | null;
	lastAt: number | null;
};

/** One row per email: guests who ordered and accounts, with or without orders. */
export async function listCustomers(db: DB, q: string, page: number, pageSize = 30) {
	const filter = q.trim() ? likePattern(q) : null;
	const base = sql`
		WITH o AS (
			SELECT lower(email) AS email,
				SUM(parent_order_id IS NULL) AS orders,
				SUM(status = 'refuzata') AS refused,
				SUM(CASE WHEN ${SALE} THEN total ELSE 0 END) AS spent,
				MAX(id) AS last_id
			FROM orders GROUP BY lower(email)
		),
		c AS (
			SELECT o.email, u.id AS user_id, COALESCE(u.name, json_extract(l.shipping, '$.name')) AS name, u.role,
				o.orders, o.refused, o.spent, o.last_id, l.created_at AS last_at, l.phone, COALESCE(l.created_at, u.created_at) AS sort_at
			FROM o JOIN orders l ON l.id = o.last_id LEFT JOIN user u ON lower(u.email) = o.email
			UNION ALL
			SELECT lower(u.email), u.id, u.name, u.role, 0, 0, 0, NULL, NULL, u.phone, u.created_at
			FROM user u WHERE NOT EXISTS (SELECT 1 FROM orders WHERE lower(orders.email) = lower(u.email))
		)`;
	const where = filter
		? sql`WHERE ${like(sql`email`, filter)} OR ${like(sql`name`, filter)} OR ${like(sql`phone`, filter)}`
		: sql``;
	const [rows, total] = await Promise.all([
		db.all<CustomerRow>(sql`${base}
			SELECT email, user_id AS userId, name, role, orders, refused, spent, last_id AS lastOrderId, last_at AS lastAt
			FROM c ${where} ORDER BY sort_at DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
		db.get<{ n: number }>(sql`${base} SELECT COUNT(*) AS n FROM c ${where}`),
	]);
	return { rows, total: total?.n ?? 0, pages: Math.max(1, Math.ceil((total?.n ?? 0) / pageSize)) };
}

/** Keys avoid emails in URLs: `u-<user id>` for accounts, `o-<order id>` for guests. */
export const customerKey = (c: Pick<CustomerRow, "userId" | "lastOrderId">) => (c.userId ? `u-${c.userId}` : `o-${c.lastOrderId}`);

export async function customerDetail(db: DB, key: string) {
	const id = key.slice(2);
	let email: string | undefined;
	if (key.startsWith("u-")) email = (await db.select({ email: user.email }).from(user).where(eq(user.id, id)).get())?.email;
	else if (key.startsWith("o-")) email = (await db.select({ email: orders.email }).from(orders).where(eq(orders.id, Number(id) || 0)).get())?.email;
	if (!email) return null;
	const account = await db
		.select({ id: user.id, name: user.name, email: user.email, phone: user.phone, emailVerified: user.emailVerified, role: user.role, banned: user.banned, createdAt: user.createdAt })
		.from(user)
		.where(sql`lower(${user.email}) = ${email.toLowerCase()}`)
		.get();
	const owned = or(sql`lower(${orders.email}) = ${email.toLowerCase()}`, account ? eq(orders.userId, account.id) : undefined);
	const [list, returns, mails] = await Promise.all([
		db.select(orderListColumns).from(orders).where(owned).orderBy(desc(orders.createdAt)),
		db
			.select({ id: withdrawals.id, kind: withdrawals.kind, status: withdrawals.status, createdAt: withdrawals.createdAt, number: orders.number })
			.from(withdrawals)
			.innerJoin(orders, eq(orders.id, withdrawals.orderId))
			.where(owned)
			.orderBy(desc(withdrawals.id)),
		db
			.select({ n: sql<number>`COUNT(*)` })
			.from(emailOutbox)
			.where(and(eq(emailOutbox.recipient, email.toLowerCase()), isNotNull(emailOutbox.failedAt), isNull(emailOutbox.sentAt)))
			.get(),
	]);
	return { email, account: account ?? null, orders: list, returns, failedEmails: mails?.n ?? 0 };
}

/* ---------------------------------------------------------------- Emails */

/** Unsent messages, the ones that gave up first; a late withdrawal confirmation tops the list. */
export async function unsentEmails(db: DB, now = Date.now()) {
	return db
		.select({
			id: emailOutbox.id,
			recipient: emailOutbox.recipient,
			type: emailOutbox.type,
			subject: emailOutbox.subject,
			attempts: emailOutbox.attempts,
			lastError: emailOutbox.lastError,
			createdAt: emailOutbox.createdAt,
			nextAttemptAt: emailOutbox.nextAttemptAt,
			failedAt: emailOutbox.failedAt,
			orderId: emailOutbox.orderId,
			late: sql<number>`${and(eq(emailOutbox.type, "withdrawal_confirmation"), lt(emailOutbox.createdAt, new Date(now - LATE_CONFIRMATION_MS)))}`,
		})
		.from(emailOutbox)
		.where(isNull(emailOutbox.sentAt))
		.orderBy(desc(emailOutbox.priority), sql`${emailOutbox.failedAt} IS NULL`, desc(emailOutbox.createdAt))
		.limit(200);
}
