import { ActionError, defineAction } from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";
import { contactMessage } from "../server/emails/templates";
import { flushSoon, getDb } from "../server/env";
import { emailStatement } from "../server/services/email";
import { clientIp, rateLimited, verifyTurnstile } from "../server/services/security";
import { getSettings } from "../server/services/settings";

export const contact = {
	send: defineAction({
		accept: "form",
		input: z.object({
			name: z.string({ error: "Scrie numele." }).trim().min(2, "Scrie numele.").max(100, "Cel mult 100 de caractere."),
			email: z.string({ error: "Scrie adresa de email." }).trim().pipe(z.email("Adresa de email nu este validă.")),
			message: z
				.string({ error: "Scrie mesajul." })
				.trim()
				.min(10, "Scrie cel puțin 10 caractere.")
				.max(4000, "Cel mult 4000 de caractere."),
			"cf-turnstile-response": z.string().optional(),
		}),
		handler: async ({ name, email, message, "cf-turnstile-response": token }, context) => {
			const db = getDb();
			const ip = clientIp(context.request.headers);
			if (await rateLimited(db, `contact:${ip}`, 5, 3600)) {
				throw new ActionError({ code: "TOO_MANY_REQUESTS", message: "Ai trimis prea multe mesaje. Încearcă din nou peste o oră." });
			}
			if (!(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, token ?? null, ip))) {
				throw new ActionError({ code: "FORBIDDEN", message: "Verificarea antibot nu a reușit. Încearcă din nou." });
			}
			const shop = await getSettings(db);
			await emailStatement(db, {
				event: `contact:${crypto.randomUUID()}`,
				to: shop.company.email,
				type: "contact",
				mail: contactMessage(shop, { name: name.replace(/\s+/g, " "), email, message }),
			});
			flushSoon(context.locals);
			return { sent: true };
		},
	}),
};
