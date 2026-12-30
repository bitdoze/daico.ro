/** Scheduled work. Every step can safely run again. */
import { env } from "cloudflare:workers";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { productVariants, products, withdrawals } from "./db/schema";
import { adminNotice } from "./emails/templates";
import { adminEmail, cardEnabled, flush, getDb, mailContext, siteUrl } from "./env";
import { copyNewFiles, exportDatabase } from "./services/backup";
import { deleteOldGuestCarts } from "./services/cart";
import { emailStatement } from "./services/email";
import { expireReservations } from "./services/orders";
import { getSettings } from "./services/settings";
import { stripeClient, sweepStripeSessions } from "./services/stripe";

export const DAILY = "20 1 * * *";
export const WEEKLY = "40 1 * * SUN";

async function step(name: string, work: () => Promise<unknown>) {
	try {
		await work();
	} catch (error) {
		console.error(`cron_failed step=${name}`, error);
	}
}

async function lowStockDigest(day: string) {
	const db = getDb();
	const shop = await getSettings(db);
	const to = adminEmail();
	if (!to) return;
	const low = await db
		.select({ name: products.name, size: productVariants.size, color: productVariants.color, sku: productVariants.sku, left: sql<number>`on_hand - reserved - unavailable` })
		.from(productVariants)
		.innerJoin(products, eq(products.id, productVariants.productId))
		.where(and(eq(products.status, "active"), eq(productVariants.active, true), sql`on_hand - reserved - unavailable <= ${shop.stock.lowThreshold}`))
		.limit(100);
	if (!low.length) return;
	await emailStatement(db, {
		event: `low_stock:${day}`,
		to,
		type: "admin_low_stock",
		mail: adminNotice(
			shop,
			`Stoc mic: ${low.length} variante`,
			low.map((v) => `${v.name} ${v.color} ${v.size} (${v.sku}): ${v.left} buc.`),
			`${siteUrl()}/admin/stoc`,
		),
	});
}

export async function runCron(cron: string): Promise<void> {
	const day = new Date().toISOString().slice(0, 10);
	if (cron === DAILY) {
		await step("carts", () => deleteOldGuestCarts(getDb()));
		await step("low_stock", () => lowStockDigest(day));
		await step("files_backup", () => copyNewFiles(env.PRIVATE, env.BACKUPS));
		return;
	}
	if (cron === WEEKLY) {
		await step("db_backup", async () => {
			const rows = await exportDatabase(env.DB, env.BACKUPS, day);
			console.info(`backup_ok rows=${rows}`);
		});
		return;
	}
	const db = getDb();
	const ctx = await mailContext(db);
	await step("reservations", () => expireReservations(db, ctx));
	if (cardEnabled()) await step("stripe", () => sweepStripeSessions(db, stripeClient(env.STRIPE_SECRET_KEY!), ctx));
	await step("emails", () => flush(db));
	await step("late_withdrawal_confirmations", async () => {
		const late = await db
			.select({ id: withdrawals.id })
			.from(withdrawals)
			.where(and(eq(withdrawals.kind, "retragere"), isNull(withdrawals.confirmationSentAt), lt(withdrawals.createdAt, new Date(Date.now() - 30 * 60_000))));
		// Logged as an error so Workers alerting can notify outside the shop's own email.
		if (late.length) console.error(`withdrawal_confirmation_late ids=${late.map((w) => w.id).join(",")}`);
	});
}
