import { env } from "cloudflare:workers";
import * as mail from "../emails/templates";
import { flush, getDb, siteUrl } from "../env";
import { emailStatement } from "../services/email";
import { getSettings } from "../services/settings";
import { createAuth, type Auth } from "./create";

async function queue(to: string, type: string, url: string, template: typeof mail.verifyEmail) {
	const db = getDb();
	// The token in the URL makes each request its own event.
	await emailStatement(db, { event: `${type}:${url}`, to, type, mail: template(await getSettings(db), url) });
	await flush(db);
}

/** One instance per request: the D1 binding must not be shared across requests. */
export function getAuth(): Auth {
	return createAuth({
		db: getDb(),
		secret: env.BETTER_AUTH_SECRET,
		baseURL: siteUrl(),
		sendVerification: (email, url) => queue(email, "verify_email", url, mail.verifyEmail),
		sendReset: (email, url) => queue(email, "reset_password", url, mail.resetPassword),
		turnstileSecret: env.TURNSTILE_SECRET_KEY,
	});
}

export type SessionUser = Auth["$Infer"]["Session"]["user"] & {
	banned?: boolean | null;
	role?: string | null;
	twoFactorEnabled?: boolean | null;
	phone?: string | null;
};
export type SessionData = Auth["$Infer"]["Session"]["session"];
