import { ActionError, defineAction, type ActionAPIContext } from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";
import { COUNTIES, PAYMENT_METHODS } from "../shared/labels";
import type { Quote } from "../shared/checkout";
import type { DB } from "../server/db";
import type { Address, Billing } from "../server/db/schema";
import { cardEnabled, flushSoon, getDb, mailContext, mediaBase } from "../server/env";
import { cartView } from "../server/services/cart";
import { checkoutQuote, normalizePhone, orderByToken } from "../server/services/checkout";
import { DomainError } from "../server/services/errors";
import { placeOrder, type Placed } from "../server/services/orders";
import { clientIp, rateLimited, verifyTurnstile } from "../server/services/security";
import { getSettings } from "../server/services/settings";
import { checkoutUrl, stripeClient } from "../server/services/stripe";
import { cartFor } from "./cart";
import { run } from "./util";

export async function limit(db: DB, key: string, max: number, windowSeconds: number): Promise<void> {
	if (await rateLimited(db, key, max, windowSeconds)) {
		throw new ActionError({ code: "TOO_MANY_REQUESTS", message: "Prea multe încercări. Așteaptă câteva minute și încearcă din nou." });
	}
}

export async function human(context: ActionAPIContext, token: string | undefined): Promise<void> {
	if (!(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, token ?? null, clientIp(context.request.headers)))) {
		throw new ActionError({ code: "FORBIDDEN", message: "Verificarea anti-robot nu a trecut. Încearcă din nou." });
	}
}

const required = (message: string, min = 2, max = 120) =>
	z.string({ error: message }).trim().min(min, message).max(max, `Cel mult ${max} de caractere.`);
const optional = (max = 120) => z.string().trim().max(max, `Cel mult ${max} de caractere.`).optional();

const placeInput = z
	.object({
		idempotencyKey: z.uuid(),
		expectedTotal: z.number().int().min(0),
		discountCode: optional(40),
		customerType: z.enum(["pf", "pj"]),
		name: required("Completează numele și prenumele.", 3),
		email: z.email({ error: "Scrie o adresă de email validă." }).max(200),
		phone: z
			.string({ error: "Completează numărul de telefon." })
			.refine((v) => normalizePhone(v) !== null, "Scrie un număr de telefon din România, de exemplu 0712 345 678.")
			.transform((v) => normalizePhone(v)!),
		county: z.enum(COUNTIES, { error: "Alege județul." }),
		city: required("Completează localitatea.", 2, 80),
		street: required("Completează strada și numărul.", 4, 200),
		postalCode: z.string().trim().regex(/^\d{6}$/, "Codul poștal are 6 cifre.").optional(),
		company: optional(),
		cui: optional(20),
		regCom: optional(40),
		separateBilling: z.boolean(),
		billingName: optional(),
		billingCounty: optional(40),
		billingCity: optional(80),
		billingStreet: optional(200),
		billingPostalCode: z.string().trim().regex(/^\d{6}$/, "Codul poștal are 6 cifre.").optional(),
		paymentMethod: z.enum(PAYMENT_METHODS, { error: "Alege metoda de plată." }),
		customerNote: optional(500),
		terms: z.boolean().refine((v) => v, "Trebuie să accepți termenii și condițiile."),
		"cf-turnstile-response": z.string().optional(),
	})
	.superRefine((v, ctx) => {
		const need = (path: keyof typeof v, ok: boolean, message: string) => {
			if (!ok) ctx.addIssue({ code: "custom", path: [path], message });
		};
		if (v.customerType === "pj") {
			need("company", Boolean(v.company), "Completează denumirea firmei.");
			need("cui", /^(RO)?\s?\d{2,10}$/i.test(v.cui ?? ""), "Scrie un CUI valid, de exemplu RO12345678.");
			need("regCom", Boolean(v.regCom), "Completează numărul de la Registrul Comerțului.");
		}
		if (v.separateBilling) {
			need("billingName", Boolean(v.billingName), "Completează numele de pe factură.");
			need("billingCounty", COUNTIES.includes(v.billingCounty as (typeof COUNTIES)[number]), "Alege județul.");
			need("billingCity", Boolean(v.billingCity), "Completează localitatea.");
			need("billingStreet", Boolean(v.billingStreet), "Completează strada și numărul.");
		}
	});

export type PlaceResult = { status: "placed"; redirect: string } | { status: "changed"; message: string; quote: Quote };

export const checkout = {
	/** Totals for the stored cart, with a discount code applied when it can be. */
	quote: defineAction({
		input: z.object({ discountCode: z.string().max(40).nullable() }),
		handler: async (input, context) =>
			run(async () => {
				const { db, cartId } = await cartFor(context, false);
				if (input.discountCode) await limit(db, `discount:${clientIp(context.request.headers)}`, 20, 600);
				return checkoutQuote(db, cartId, input.discountCode, mediaBase());
			}),
	}),

	place: defineAction({
		accept: "form",
		input: placeInput,
		handler: async (input, context): Promise<PlaceResult> =>
			run(async () => {
				const db = getDb();
				await limit(db, `checkout:ip:${clientIp(context.request.headers)}`, 15, 600);
				await limit(db, `checkout:phone:${input.phone}`, 8, 3600);
				await human(context, input["cf-turnstile-response"]);

				const { cartId } = await cartFor(context, false);
				const [cart, ctx] = await Promise.all([
					getSettings(db).then((shop) => cartView(db, cartId, shop, mediaBase())),
					mailContext(db),
				]);
				const shipping: Address = {
					name: input.name,
					phone: input.phone,
					county: input.county,
					city: input.city,
					street: input.street,
					postalCode: input.postalCode ?? "",
				};
				let billing: Billing = input.separateBilling
					? {
							name: input.billingName!,
							phone: input.phone,
							county: input.billingCounty!,
							city: input.billingCity!,
							street: input.billingStreet!,
							postalCode: input.billingPostalCode ?? "",
						}
					: shipping;
				if (input.customerType === "pj") {
					billing = { ...billing, company: input.company, cui: input.cui!.replace(/\s/g, "").toUpperCase(), regCom: input.regCom };
				}

				let placed: Placed;
				try {
					placed = await placeOrder(
						db,
						{
							idempotencyKey: input.idempotencyKey,
							userId: context.locals.user?.id ?? null,
							email: input.email,
							phone: input.phone,
							customerType: input.customerType,
							billing,
							shipping,
							lines: cart.lines.map((l) => ({ variantId: l.variantId, qty: l.qty })),
							paymentMethod: input.paymentMethod,
							cardEnabled: cardEnabled(),
							discountCode: input.discountCode ?? null,
							expectedTotal: input.expectedTotal,
							customerNote: input.customerNote ?? "",
							cartId,
						},
						ctx,
					);
				} catch (error) {
					// Something the customer saw is no longer true: show the new figures and ask again.
					if (error instanceof DomainError && ["price_changed", "discount", "stock"].includes(error.code)) {
						return {
							status: "changed",
							message: error.message,
							quote: await checkoutQuote(db, cartId, input.discountCode ?? null, mediaBase()),
						};
					}
					throw error;
				}
				flushSoon(context.locals);

				const view = `/comanda/confirmare/${placed.accessToken}`;
				if (input.paymentMethod !== "card") return { status: "placed", redirect: `${view}?nou=1` };
				try {
					const url = await checkoutUrl(db, stripeClient(env.STRIPE_SECRET_KEY!), placed.orderId, ctx);
					return { status: "placed", redirect: url };
				} catch (error) {
					// The order exists; the confirmation page offers the payment again.
					console.error(`checkout_session_failed order=${placed.number}`, error);
					return { status: "placed", redirect: `${view}?plata=anulata` };
				}
			}),
	}),

	/** Resumes card payment from the private order link. */
	pay: defineAction({
		accept: "form",
		input: z.object({ token: z.string().min(1).max(128) }),
		handler: async (input) =>
			run(async () => {
				const db = getDb();
				const found = await orderByToken(db, input.token);
				if (!found?.valid || !cardEnabled()) throw new ActionError({ code: "NOT_FOUND", message: "Plata nu este disponibilă." });
				return { url: await checkoutUrl(db, stripeClient(env.STRIPE_SECRET_KEY!), found.order.id, await mailContext(db)) };
			}),
	}),
};
