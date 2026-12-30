import { ActionError, defineAction } from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";
import { flushSoon, getDb, mailContext } from "../server/env";
import { normalizeIban } from "../server/services/checkout";
import { createWithdrawal, findOrderForWithdrawal } from "../server/services/returns";
import { clientIp, rateLimited, verifyTurnstile } from "../server/services/security";
import { run } from "./util";

const email = z
	.string({ error: "Scrie adresa de email folosită la comandă." })
	.trim()
	.toLowerCase()
	.pipe(z.email("Scrie adresa de email folosită la comandă."));
const token = z.string().optional();

async function human(context: Parameters<Parameters<typeof defineAction>[0]["handler"]>[1], value: string | undefined) {
	const ip = clientIp(context.request.headers);
	const db = getDb();
	if (await rateLimited(db, `withdrawal:${ip}`, 10, 600)) {
		throw new ActionError({ code: "TOO_MANY_REQUESTS", message: "Prea multe încercări. Așteaptă câteva minute și încearcă din nou." });
	}
	if (!(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, value ?? null, ip))) {
		throw new ActionError({ code: "FORBIDDEN", message: "Verificarea anti-robot nu a trecut. Încearcă din nou." });
	}
}

export const withdrawal = {
	/** Step 1: the order and what can still be returned. */
	lookup: defineAction({
		accept: "form",
		input: z.object({
			number: z.coerce.number({ error: "Scrie numărul comenzii." }).int().positive("Scrie numărul comenzii."),
			email,
			"cf-turnstile-response": token,
		}),
		handler: async (input, context) =>
			run(async () => {
				await human(context, input["cf-turnstile-response"]);
				const found = await findOrderForWithdrawal(getDb(), input.number, input.email);
				return {
					number: found.order.number,
					email: found.order.email,
					problem: found.problem,
					items: found.items.map((i) => ({
						id: i.id,
						name: i.name,
						color: i.color,
						size: i.size,
						qty: i.qty,
						returnable: i.returnable,
						noReturnAfterUnsealing: i.noReturnAfterUnsealing,
					})),
				};
			}),
	}),

	/** Step 2: record the declaration and send the confirmation. */
	submit: defineAction({
		accept: "form",
		input: z
			.object({
				number: z.coerce.number().int().positive(),
				email,
				name: z.string({ error: "Scrie numele tău." }).trim().min(3, "Scrie numele și prenumele.").max(120),
				reason: z.string().trim().max(500, "Cel mult 500 de caractere.").optional(),
				iban: z.string().trim().max(40, "IBAN prea lung.").optional(),
				items: z.array(z.string()).optional(),
				"cf-turnstile-response": token,
			})
			.loose(),
		handler: async (input, context) =>
			run(async () => {
				await human(context, input["cf-turnstile-response"]);
				const ibanRaw = input.iban ?? "";
				const iban = ibanRaw ? normalizeIban(ibanRaw) : null;
				if (ibanRaw && !iban) throw new ActionError({ code: "BAD_REQUEST", message: "IBAN-ul nu este valid." });
				const ids = (input.items ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
				if (ids.length === 0) throw new ActionError({ code: "BAD_REQUEST", message: "Alege cel puțin un produs." });
				const db = getDb();
				const found = await findOrderForWithdrawal(db, input.number, input.email);
				const lines = ids.map((id) => {
					const item = found.items.find((i) => i.id === id);
					if (!item) throw new ActionError({ code: "BAD_REQUEST", message: "Produsul ales nu face parte din comandă." });
					const raw = Number((input as Record<string, unknown>)[`qty_${id}`] ?? item.returnable);
					const qty = Number.isInteger(raw) && raw >= 1 && raw <= item.returnable ? raw : item.returnable;
					return { orderItemId: id, qty };
				});
				const result = await createWithdrawal(
					db,
					{
						orderNumber: input.number,
						email: input.email,
						name: input.name,
						reason: input.reason ?? "",
						iban,
						lines,
					},
					await mailContext(db),
				);
				flushSoon(context.locals);
				const chosen = lines.map((l) => {
					const item = found.items.find((i) => i.id === l.orderItemId)!;
					return `${l.qty} × ${item.name}${item.color ? `, ${item.color}` : ""}${item.size ? `, mărimea ${item.size}` : ""}`;
				});
				return { ...result, name: input.name, email: input.email, reason: input.reason ?? "", lines: chosen };
			}),
	}),
};
