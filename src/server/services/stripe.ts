/**
 * Card payments through Stripe Checkout (hosted page; card data never reaches us).
 * Only the signed webhook (or a server-side session check) marks an order paid.
 */
import { and, eq, isNotNull, lt } from "drizzle-orm";
import Stripe from "stripe";
import type { DB } from "../db";
import { orders, refunds, stripeEvents } from "../db/schema";
import { DomainError } from "./errors";
import { cancelOrder, markPaid, orderViewUrl, SYSTEM_ACTOR, type MailContext } from "./orders";
import { completeRefund, failRefund } from "./returns";

export function stripeClient(secretKey: string): Stripe {
	return new Stripe(secretKey, { httpClient: Stripe.createFetchHttpClient() });
}

/** Stripe's minimum lifetime is 30 minutes. */
const SESSION_MINUTES = 35;

/** Payment page for an order awaiting card payment; reuses the open session. */
export async function checkoutUrl(db: DB, stripe: Stripe, orderId: number, ctx: MailContext): Promise<string> {
	const order = await db.select().from(orders).where(eq(orders.id, orderId)).get();
	if (!order || order.paymentMethod !== "card" || order.status !== "asteapta_plata") {
		throw new DomainError("state", "Comanda nu mai așteaptă plata.");
	}
	if (order.stripeSessionId) {
		const open = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
		if (open.status === "open" && open.url) return open.url;
		throw new DomainError("expired", "Sesiunea de plată a expirat. Plasează comanda din nou.");
	}
	const view = orderViewUrl(ctx.siteUrl, order.accessToken);
	const expiresAt = Math.floor(Date.now() / 1000) + SESSION_MINUTES * 60;
	const session = await stripe.checkout.sessions.create(
		{
			mode: "payment",
			locale: "ro",
			customer_email: order.email,
			client_reference_id: String(order.id),
			metadata: { orderId: String(order.id) },
			line_items: [
				{ quantity: 1, price_data: { currency: "ron", unit_amount: order.total, product_data: { name: `Comanda daico ${order.number}` } } },
			],
			expires_at: expiresAt,
			success_url: `${view}?plata=ok`,
			cancel_url: `${view}?plata=anulata`,
		},
		{ idempotencyKey: `order:${order.id}` },
	);
	await db
		.update(orders)
		.set({ stripeSessionId: session.id, reservationExpiresAt: new Date((expiresAt + 300) * 1000) })
		.where(eq(orders.id, order.id));
	if (!session.url) throw new DomainError("state", "Stripe nu a întors pagina de plată.");
	return session.url;
}

/** Refunds a card payment queued in `refunds`; repeating the call cannot pay twice. */
export async function executeCardRefund(db: DB, stripe: Stripe, refundId: number, ctx: MailContext): Promise<void> {
	const row = await db
		.select({ refund: refunds, sessionId: orders.stripeSessionId })
		.from(refunds)
		.innerJoin(orders, eq(orders.id, refunds.orderId))
		.where(eq(refunds.id, refundId))
		.get();
	if (!row || row.refund.method !== "card" || row.refund.status !== "in_curs") return;
	if (!row.sessionId) throw new DomainError("state", "Comanda nu are o plată cu cardul.");
	const session = await stripe.checkout.sessions.retrieve(row.sessionId);
	const intent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
	if (!intent) throw new DomainError("state", "Plata nu a fost găsită la Stripe.");
	try {
		const result = await stripe.refunds.create(
			{ payment_intent: intent, amount: row.refund.amount },
			{ idempotencyKey: `refund:${refundId}` },
		);
		if (result.status === "failed") throw new Error("Stripe a refuzat rambursarea.");
		await completeRefund(db, refundId, result.id, SYSTEM_ACTOR, ctx);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await failRefund(db, refundId, message, SYSTEM_ACTOR);
		throw new DomainError("state", `Rambursarea cu cardul a eșuat: ${message}`);
	}
}

async function settleSession(db: DB, stripe: Stripe, session: Stripe.Checkout.Session, ctx: MailContext): Promise<void> {
	const orderId = Number(session.metadata?.orderId);
	if (!orderId) return;
	if (session.payment_status === "paid") {
		const intent = typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? session.id);
		const { late, refundId } = await markPaid(db, orderId, { amount: session.amount_total ?? 0, reference: intent }, SYSTEM_ACTOR, ctx);
		if (late && refundId) await executeCardRefund(db, stripe, refundId, ctx);
		return;
	}
	if (session.status === "expired") {
		const order = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId)).get();
		if (order?.status === "asteapta_plata") {
			await cancelOrder(db, orderId, SYSTEM_ACTOR, "Plata cu cardul nu a fost finalizată.", ctx);
		}
	}
}

/** Verifies the signature, then applies each event once (the order changes are idempotent themselves). */
export async function handleStripeWebhook(
	db: DB,
	stripe: Stripe,
	webhookSecret: string,
	payload: string,
	signature: string,
	ctx: MailContext,
): Promise<void> {
	const event = await stripe.webhooks.constructEventAsync(
		payload,
		signature,
		webhookSecret,
		undefined,
		Stripe.createSubtleCryptoProvider(),
	);
	if (await db.select().from(stripeEvents).where(eq(stripeEvents.id, event.id)).get()) return;
	switch (event.type) {
		case "checkout.session.completed":
		case "checkout.session.async_payment_succeeded":
		case "checkout.session.expired":
			await settleSession(db, stripe, event.data.object, ctx);
			break;
	}
	await db.insert(stripeEvents).values({ id: event.id, type: event.type }).onConflictDoNothing();
}

/** Orders whose webhook never arrived: ask Stripe what happened before releasing stock. */
export async function sweepStripeSessions(db: DB, stripe: Stripe, ctx: MailContext): Promise<void> {
	const due = await db
		.select({ sessionId: orders.stripeSessionId })
		.from(orders)
		.where(
			and(
				eq(orders.status, "asteapta_plata"),
				eq(orders.paymentMethod, "card"),
				isNotNull(orders.stripeSessionId),
				lt(orders.reservationExpiresAt, new Date()),
			),
		)
		.limit(20);
	for (const { sessionId } of due) {
		try {
			let session = await stripe.checkout.sessions.retrieve(sessionId!);
			if (session.status === "open") session = await stripe.checkout.sessions.expire(session.id);
			await settleSession(db, stripe, session, ctx);
		} catch (error) {
			console.error(`stripe_sweep_failed session=${sessionId}`, error);
		}
	}
}
