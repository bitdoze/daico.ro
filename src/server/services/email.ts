/**
 * Outbox: emails are rows written in the same batch as the change that caused them,
 * sent right after the request and retried by cron.
 */
import { and, asc, desc, eq, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "../db";
import { emailOutbox, withdrawals } from "../db/schema";
import type { Mail } from "../emails/templates";

export const MAX_ATTEMPTS = 8;

export type Outgoing = { to: string; subject: string; html: string; text: string };
export type Sender = (mail: Outgoing) => Promise<void>;

export function emailStatement(
	db: DB,
	msg: { event: string; to: string; type: string; mail: Mail; priority?: 0 | 1; orderId?: number | SQL },
) {
	const to = msg.to.trim().toLowerCase();
	return db
		.insert(emailOutbox)
		.values({
			eventKey: `${msg.event}:${to}`,
			recipient: to,
			type: msg.type,
			subject: msg.mail.subject,
			html: msg.mail.html,
			body: msg.mail.text,
			priority: msg.priority ?? 0,
			orderId: msg.orderId,
		})
		.onConflictDoNothing({ target: emailOutbox.eventKey });
}

/** Staging only delivers to the allow-list: full addresses or "@domain" entries, comma separated. */
export function isAllowed(recipient: string, allowlist: string): boolean {
	return allowlist
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean)
		.some((entry) => (entry.startsWith("@") ? recipient.endsWith(entry) : recipient === entry));
}

export async function flushOutbox(
	db: DB,
	send: Sender,
	options: { limit?: number; allowlist?: string | null } = {},
): Promise<{ sent: number; failed: number }> {
	const now = new Date();
	const due = await db
		.select({ id: emailOutbox.id })
		.from(emailOutbox)
		.where(
			and(
				isNull(emailOutbox.sentAt),
				isNull(emailOutbox.failedAt),
				lte(emailOutbox.nextAttemptAt, now),
				or(isNull(emailOutbox.lockedUntil), lt(emailOutbox.lockedUntil, now)),
			),
		)
		.orderBy(desc(emailOutbox.priority), asc(emailOutbox.createdAt))
		.limit(options.limit ?? 20);

	let sent = 0;
	let failed = 0;
	for (const { id } of due) {
		// Exclusive claim: a concurrent flush gets no row back.
		const [row] = await db
			.update(emailOutbox)
			.set({ lockedUntil: new Date(Date.now() + 120_000), attempts: sql`${emailOutbox.attempts} + 1` })
			.where(
				and(
					eq(emailOutbox.id, id),
					isNull(emailOutbox.sentAt),
					or(isNull(emailOutbox.lockedUntil), lt(emailOutbox.lockedUntil, now)),
				),
			)
			.returning();
		if (!row) continue;
		const skipped = options.allowlist != null && !isAllowed(row.recipient, options.allowlist);
		try {
			if (!skipped) await send({ to: row.recipient, subject: row.subject, html: row.html, text: row.body });
			await db
				.update(emailOutbox)
				.set({ sentAt: new Date(), lockedUntil: null, lastError: skipped ? "Neexpediat: adresă în afara listei de test" : null })
				.where(eq(emailOutbox.id, id));
			if (row.type === "withdrawal_confirmation") {
				const withdrawalId = Number(row.eventKey.split(":")[1]);
				await db.update(withdrawals).set({ confirmationSentAt: new Date() }).where(eq(withdrawals.id, withdrawalId));
			}
			sent++;
		} catch (error) {
			failed++;
			const exhausted = row.attempts >= MAX_ATTEMPTS;
			console.error(`email_failed id=${id} type=${row.type} attempts=${row.attempts}`, error);
			await db
				.update(emailOutbox)
				.set({
					lockedUntil: null,
					lastError: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
					failedAt: exhausted ? new Date() : null,
					// 1 min, 2, 4, ... capped at 6 hours.
					nextAttemptAt: new Date(Date.now() + Math.min(60_000 * 2 ** (row.attempts - 1), 21_600_000)),
				})
				.where(eq(emailOutbox.id, id));
		}
	}
	return { sent, failed };
}

/** Manual resend from the admin after attempts were exhausted. */
export async function retryEmail(db: DB, id: number): Promise<void> {
	await db
		.update(emailOutbox)
		.set({ failedAt: null, attempts: 0, lockedUntil: null, nextAttemptAt: new Date() })
		.where(and(eq(emailOutbox.id, id), isNull(emailOutbox.sentAt)));
}
