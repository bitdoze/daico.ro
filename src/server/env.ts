/** Request-time access to bindings. Services stay free of this module so they can be tested in Node. */
import { env } from "cloudflare:workers";
import termsSource from "../content/pagini/termeni.mdx?raw";
import { createDb, type DB } from "./db";
import { flushOutbox, type Sender } from "./services/email";
import type { MailContext } from "./services/orders";
import { getSettings } from "./services/settings";

export const getDb = (): DB => createDb(env.DB);

export const appEnv = () => env.APP_ENV;
export const siteUrl = () => env.SITE_URL;
export const mediaBase = () => env.MEDIA_BASE_URL;
export const adminEmail = () => env.ADMIN_EMAIL || null;
export const turnstileSiteKey = () => (env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY : "");
export const cardEnabled = () => Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);

const [, frontmatter = "", body = termsSource] = termsSource.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];

/** The terms in force, snapshotted into every order confirmation. */
export const terms = {
	version: frontmatter.match(/^version:\s*"?([\w.-]+)"?/m)?.[1] ?? "1",
	text: body.replace(/^#+\s*/gm, "").replace(/\*\*/g, "").trim(),
};

export async function mailContext(db: DB = getDb()): Promise<MailContext> {
	return { shop: await getSettings(db), siteUrl: siteUrl(), adminEmail: adminEmail(), terms };
}

export const sender: Sender = async (mail) => {
	if (env.APP_ENV === "development") {
		// Local sends are simulated; print links (verification, reset, order) for testing.
		console.info(`[email] to=${mail.to} subject=${mail.subject}\n${mail.text.match(/https?:\/\/\S+/g)?.join("\n") ?? ""}`);
	}
	await env.EMAIL.send({ from: { email: env.EMAIL_FROM, name: "daico" }, to: mail.to, subject: mail.subject, html: mail.html, text: mail.text });
};

export const flush = (db: DB = getDb()) =>
	flushOutbox(db, sender, { allowlist: env.APP_ENV === "staging" ? env.EMAIL_ALLOWLIST : null });

/** Send queued emails after the response; cron retries whatever fails. */
export function flushSoon(locals: App.Locals): void {
	locals.cfContext.waitUntil(flush().catch((error) => console.error("outbox_flush_failed", error)));
}
