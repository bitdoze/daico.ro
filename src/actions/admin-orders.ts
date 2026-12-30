import { ActionError, defineAction } from "astro:actions";
import { z } from "astro/zod";
import { eq } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { requireAdmin } from "../server/auth/guards";
import { getDb, mailContext, flushSoon, mediaBase } from "../server/env";
import { orders } from "../server/db/schema";
import * as ops from "../server/services/admin-ops";
import { DomainError } from "../server/services/errors";
import { storeImage } from "../server/services/images";
import {
	cancelOrder,
	createExchange,
	markDelivered,
	markPaid,
	markRefused,
	modifyOrder,
	shipOrder,
	startPreparing,
} from "../server/services/orders";
import { parseLei } from "../shared/format";
import { COUNTIES, PAYMENT_METHODS, type OrderStatus } from "../shared/labels";
import { retryEmail } from "../server/services/email";
import { getSettings, saveSettings } from "../server/services/settings";
import { logStatement } from "../server/services/security";
import {
	completeRefund,
	createRefund,
	failRefund,
	inspectReturn,
	receiveReturn,
	rejectWithdrawal,
} from "../server/services/returns";
import { executeCardRefund, stripeClient } from "../server/services/stripe";
import { IMAGE_WIDTHS, imageUrl } from "../shared/media";
import { run } from "./util";

const id = z.coerce.number().int().positive();
const text = (max = 200) => z.string().nullish().transform((v) => v?.trim() ?? "").pipe(z.string().max(max, `Cel mult ${max} de caractere.`));
const money = (message: string) =>
	z
		.string({ error: message })
		.trim()
		.transform((v, ctx) => {
			const bani = parseLei(v);
			if (bani === null || bani < 0) {
				ctx.addIssue({ code: "custom", message });
				return z.NEVER;
			}
			return bani;
		});
const optionalMoney = (message: string) =>
	z
		.string()
		.nullish()
		.transform((v, ctx) => {
			if (!v?.trim()) return null;
			const bani = parseLei(v);
			if (bani === null || bani < 0) {
				ctx.addIssue({ code: "custom", message });
				return z.NEVER;
			}
			return bani;
		});
const actor = (locals: App.Locals) => requireAdmin(locals);

export const adminOrders = {
	prepare: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async ({ id }, context) => {
			const who = actor(context.locals);
			await run(() => startPreparing(getDb(), id, who));
		},
	}),
	ship: defineAction({
		accept: "form",
		input: z.object({ id, courier: text(60).pipe(z.string().min(1, "Completează curierul.")), awb: text(60).pipe(z.string().min(1, "Completează AWB-ul.")), confirm: z.boolean() }),
		handler: async ({ id, courier, awb, confirm }, context) => {
			const who = actor(context.locals);
			const db = getDb();
			await run(async () => {
				const order = await db.select({ total: orders.total }).from(orders).where(eq(orders.id, id)).get();
				const shop = await mailContext(db);
				const threshold = shop.shop.checkout.phoneConfirmAbove;
				if (order && threshold !== null && order.total > threshold && !confirm) {
					throw new DomainError("invalid", "Comanda depășește pragul la care trebuie confirmată telefonic. Bifează confirmarea înainte de expediere.");
				}
				await shipOrder(db, id, { courier, awb }, who, shop);
			});
			flushSoon(context.locals);
		},
	}),
	deliver: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async ({ id }, context) => {
			const who = actor(context.locals);
			await run(() => markDelivered(getDb(), id, who));
		},
	}),
	refuse: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async ({ id }, context) => {
			const who = actor(context.locals);
			await run(() => markRefused(getDb(), id, who));
		},
	}),
	markPaid: defineAction({
		accept: "form",
		input: z.object({ id, amount: money("Scrie suma încasată, de exemplu 249,99."), reference: text(120).pipe(z.string().min(1, "Scrie referința plății.")) }),
		handler: async ({ id, amount, reference }, context) => {
			const who = actor(context.locals);
			const db = getDb();
			await run(async () => markPaid(db, id, { amount, reference }, who, await mailContext(db)));
			flushSoon(context.locals);
		},
	}),
	cancel: defineAction({
		accept: "form",
		input: z.object({ id, reason: text(300).pipe(z.string().min(3, "Scrie motivul anulării.")) }),
		handler: async ({ id, reason }, context) => {
			const who = actor(context.locals);
			const db = getDb();
			await run(async () => cancelOrder(db, id, who, reason, await mailContext(db)));
			flushSoon(context.locals);
		},
	}),
	note: defineAction({
		accept: "form",
		input: z.object({ id, note: text(2000) }),
		handler: async ({ id, note }, context) => {
			const who = actor(context.locals);
			await run(() => ops.setInternalNote(getDb(), id, note, who));
		},
	}),
	modify: defineAction({
		accept: "form",
		input: z
			.object({
				id,
				name: text(120).pipe(z.string().min(3, "Completează numele.")),
				phone: text(20).pipe(z.string().min(6, "Completează telefonul.")),
				county: z.enum(COUNTIES, { error: "Alege județul." }),
				city: text(80).pipe(z.string().min(2, "Completează localitatea.")),
				street: text(200).pipe(z.string().min(4, "Completează strada și numărul.")),
				postalCode: text(10),
			})
			.loose(),
		handler: async (input, context) => {
			const who = actor(context.locals);
			const db = getDb();
			const lines: { itemId: number; variantId: number; qty: number }[] = [];
			for (const [key, value] of Object.entries(input)) {
				const m = /^variant_(\d+)$/.exec(key);
				if (!m) continue;
				const itemId = Number(m[1]);
				if (Number(input[`keep_${itemId}`]) !== 1) continue;
				const variantId = Number(value);
				const qty = Number(input[`qty_${itemId}`] ?? 1);
				if (Number.isInteger(variantId) && variantId > 0 && Number.isInteger(qty) && qty > 0 && qty <= 10) lines.push({ itemId, variantId, qty });
			}
			await run(async () => {
				if (lines.length === 0) throw new DomainError("invalid", "Păstrează cel puțin o poziție sau anulează comanda.");
				await modifyOrder(
					db,
					input.id,
					{ lines, shipping: { name: input.name, phone: input.phone, county: input.county, city: input.city, street: input.street, postalCode: input.postalCode } },
					who,
					await mailContext(db),
				);
			});
			flushSoon(context.locals);
		},
	}),
	exchange: defineAction({
		accept: "form",
		input: z.object({ id, orderItemId: id, variantId: id, qty: z.coerce.number().int().min(1).max(10) }),
		handler: async (input, context) => {
			const who = actor(context.locals);
			const db = getDb();
			const created = await run(async () =>
				createExchange(db, input.id, { orderItemId: input.orderItemId, variantId: input.variantId, qty: input.qty }, who, await mailContext(db)),
			);
			flushSoon(context.locals);
			return created;
		},
	}),
	uploadInvoice: defineAction({
		accept: "form",
		input: z.object({
			id,
			kind: z.enum(["factura", "storno"]),
			series: text(20).pipe(z.string().min(1, "Completează seria.")),
			number: text(30).pipe(z.string().min(1, "Completează numărul.")),
			issuedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Alege data emiterii."),
			amount: money("Scrie suma de pe document."),
			relatedInvoiceId: z.string().nullish().transform((v) => (v ? Number(v) : null)),
			file: z.instanceof(File, { message: "Alege fișierul PDF." }),
		}),
		handler: async (input, context) => {
			const who = actor(context.locals);
			await run(async () => {
				const issuedAt = ops.parseDay(input.issuedAt);
				if (!issuedAt) throw new DomainError("invalid", "Data emiterii nu este validă.");
				await ops.addInvoice(
					getDb(),
					env.PRIVATE,
					{ orderId: input.id, kind: input.kind, series: input.series, number: input.number, issuedAt, amount: input.amount, relatedInvoiceId: input.relatedInvoiceId },
					input.file,
					who,
				);
			});
		},
	}),
	receive: defineAction({
		accept: "form",
		input: z.object({ id }).loose(),
		handler: async (input, context) => {
			const who = actor(context.locals);
			const received: { id: number; received: number }[] = [];
			for (const [key, value] of Object.entries(input)) {
				const m = /^received_(\d+)$/.exec(key);
				if (m) {
					const n = Number(value);
					if (Number.isInteger(n) && n >= 0) received.push({ id: Number(m[1]), received: n });
				}
			}
			await run(() => receiveReturn(getDb(), input.id, received, who));
		},
	}),
	inspect: defineAction({
		accept: "form",
		input: z.object({ id }).loose(),
		handler: async (input, context) => {
			const who = actor(context.locals);
			const checked: { id: number; accepted: number; rejected: number }[] = [];
			for (const [key, value] of Object.entries(input)) {
				const m = /^accepted_(\d+)$/.exec(key);
				if (m) {
					const lineId = Number(m[1]);
					const accepted = Number(value);
					const rejected = Number(input[`rejected_${lineId}`] ?? 0);
					if (Number.isInteger(accepted) && Number.isInteger(rejected)) checked.push({ id: lineId, accepted, rejected });
				}
			}
			await run(() => inspectReturn(getDb(), input.id, checked, who));
		},
	}),
	reject: defineAction({
		accept: "form",
		input: z.object({ id, note: text(500).pipe(z.string().min(3, "Scrie motivul respingerii.")) }),
		handler: async ({ id, note }, context) => {
			const who = actor(context.locals);
			await run(() => rejectWithdrawal(getDb(), id, note, who));
		},
	}),
	refund: defineAction({
		accept: "form",
		input: z.object({
			orderId: id,
			withdrawalId: z.string().nullish().transform((v) => (v ? Number(v) : null)),
			products: money("Scrie suma pentru produse."),
			shipping: optionalMoney("Scrie suma pentru livrare."),
			method: z.enum(["transfer", "card", "numerar"]),
			operationKey: z.string().min(8).max(80),
		}),
		handler: async (input, context) => {
			const who = actor(context.locals);
			const db = getDb();
			const refundId = await run(() =>
				createRefund(
					db,
					{ orderId: input.orderId, withdrawalId: input.withdrawalId, productsAmount: input.products, shippingAmount: input.shipping ?? 0, method: input.method, operationKey: input.operationKey },
					who,
				),
			);
			if (input.method === "card" && env.STRIPE_SECRET_KEY) {
				try {
					await executeCardRefund(db, stripeClient(env.STRIPE_SECRET_KEY), refundId, await mailContext(db));
				} catch (error) {
					throw new ActionError({ code: "INTERNAL_SERVER_ERROR", message: error instanceof Error ? error.message : "Rambursarea cu cardul a eșuat." });
				}
			}
			flushSoon(context.locals);
			return { refundId };
		},
	}),
	completeRefund: defineAction({
		accept: "form",
		input: z.object({ id, reference: text(120).pipe(z.string().min(1, "Scrie referința plății (ordin de plată, numerar etc.).")) }),
		handler: async ({ id, reference }, context) => {
			const who = actor(context.locals);
			const db = getDb();
			await run(async () => completeRefund(db, id, reference, who, await mailContext(db)));
			flushSoon(context.locals);
		},
	}),
	failRefund: defineAction({
		accept: "form",
		input: z.object({ id, reason: text(300).pipe(z.string().min(2, "Scrie motivul.")) }),
		handler: async ({ id, reason }, context) => {
			const who = actor(context.locals);
			await run(() => failRefund(getDb(), id, reason, who));
		},
	}),
	settle: defineAction({
		accept: "form",
		input: z.object({ paymentId: id, amount: money("Scrie suma decontată."), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Alege data.") }),
		handler: async ({ paymentId, amount, date }, context) => {
			const who = actor(context.locals);
			const day = ops.parseDay(date);
			if (!day) throw new ActionError({ code: "BAD_REQUEST", message: "Data nu este validă." });
			const changed = await run(() => ops.settlePayments(getDb(), [{ paymentId, amount, date: day }], who));
			if (!changed) throw new ActionError({ code: "CONFLICT", message: "Plata a fost deja decontată." });
		},
	}),
	borderouPreview: defineAction({
		accept: "form",
		input: z.object({ file: z.instanceof(File, { message: "Alege fișierul CSV de la curier." }) }),
		handler: async ({ file }, context) => {
			actor(context.locals);
			return run(async () => {
				if (file.size > 900_000) throw new DomainError("invalid", "Fișierul trebuie să aibă sub 900 KB.");
				const rows = ops.parseBorderou(await file.text());
				const matches = await ops.matchBorderou(getDb(), rows);
				return matches.map((m) => ({ ...m, date: m.date ? m.date.toISOString() : null }));
			});
		},
	}),
	borderouApply: defineAction({
		accept: "form",
		input: z.object({ rows: z.string().max(900_000) }),
		handler: async ({ rows }, context) => {
			const who = actor(context.locals);
			const parsed = z
				.array(z.object({ awb: z.string(), amount: z.number().int().positive(), date: z.string() }))
				.safeParse(JSON.parse(rows));
			if (!parsed.success) throw new ActionError({ code: "BAD_REQUEST", message: "Previzualizarea nu mai este validă." });
			const db = getDb();
			return run(async () => {
				const rowsIn = parsed.data.map((r, i) => ({ line: i + 1, awb: r.awb, amount: r.amount, date: new Date(r.date) }));
				const matches = await ops.matchBorderou(db, rowsIn);
				const good = matches.filter((m) => (m.state === "ok" || m.state === "diferenta") && m.paymentId && m.amount && m.date);
				const settled = await ops.settlePayments(
					db,
					good.map((m) => ({ paymentId: m.paymentId!, amount: m.amount!, date: m.date! })),
					who,
				);
				return { settled };
			});
		},
	}),
	retryEmail: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async ({ id }, context) => {
			actor(context.locals);
			await retryEmail(getDb(), id);
			flushSoon(context.locals);
		},
	}),
	saveSettings: defineAction({
		accept: "form",
		input: z.object({
			company_name: text(120),
			company_cui: text(20),
			company_regCom: text(40),
			company_address: text(200),
			company_phone: text(40),
			company_email: z.string().trim().pipe(z.email("Emailul firmei nu este valid.").or(z.literal("contact@daico.ro"))),
			company_iban: text(40),
			company_bank: text(80),
			vat_payer: z.boolean(),
			vat_rate: z.coerce.number().int().min(0).max(30),
			shipping_fee: money("Scrie costul livrării în lei."),
			shipping_freeThreshold: optionalMoney("Scrie pragul de livrare gratuită în lei."),
			shipping_estimate: text(80),
			returns_address: text(300),
			returns_exchangeDays: z.coerce.number().int().min(1).max(30),
			checkout_paused: z.boolean(),
			checkout_pauseMessage: text(300),
			checkout_bankTransfer: z.boolean(),
			checkout_transferDays: z.coerce.number().int().min(1).max(14),
			checkout_phoneConfirmAbove: optionalMoney("Scrie pragul în lei."),
			stock_lowThreshold: z.coerce.number().int().min(0).max(100),
			home_announcement: text(160),
			home_heroTitle: text(160),
			home_heroText: text(400),
			home_heroCtaLabel: text(40),
			home_heroCtaHref: text(200),
			home_heroAlt: text(200),
		}),
		handler: async (input, context) => {
			const who = actor(context.locals);
			const db = getDb();
			await run(async () => {
				const current = await getSettings(db);
				await saveSettings(db, {
					company: {
						name: input.company_name,
						cui: input.company_cui,
						regCom: input.company_regCom,
						address: input.company_address,
						phone: input.company_phone,
						email: input.company_email || current.company.email,
						iban: input.company_iban,
						bank: input.company_bank,
					},
					vat: { payer: input.vat_payer, rate: input.vat_rate },
					shipping: { fee: input.shipping_fee, freeThreshold: input.shipping_freeThreshold, estimate: input.shipping_estimate },
					returns: { address: input.returns_address, exchangeDays: input.returns_exchangeDays },
					checkout: {
						paused: input.checkout_paused,
						pauseMessage: input.checkout_pauseMessage,
						bankTransfer: input.checkout_bankTransfer,
						transferDays: input.checkout_transferDays,
						phoneConfirmAbove: input.checkout_phoneConfirmAbove,
					},
					stock: { lowThreshold: input.stock_lowThreshold },
					home: {
						...current.home,
						announcement: input.home_announcement,
						heroTitle: input.home_heroTitle,
						heroText: input.home_heroText,
						heroCtaLabel: input.home_heroCtaLabel,
						heroCtaHref: input.home_heroCtaHref || "/noutati",
						heroAlt: input.home_heroAlt,
					},
				});
				await logStatement(db, who, "settings.save", "settings", "shop");
			});
		},
	}),
	saveHomeImage: defineAction({
		accept: "form",
		input: z.object({ target: z.enum(["heroImage", "heroImageMobile"]), file: z.instanceof(File, { message: "Alege o imagine." }) }),
		handler: async ({ target, file }, context) => {
			const who = actor(context.locals);
			const db = getDb();
			await run(async () => {
				const stored = await storeImage(env, file, "home");
				const current = await getSettings(db);
				const url = imageUrl(mediaBase(), stored.baseKey, stored.widths[stored.widths.length - 1]);
				await saveSettings(db, { ...current, home: { ...current.home, [target]: url } });
				await logStatement(db, who, "settings.image", "settings", target, { url });
				// Remove the processed sizes of the replaced image when it was uploaded here.
				const prefix = mediaBase().replace(/\/$/, "");
				const previous = current.home[target];
				if (previous.startsWith(`${prefix}/home/`)) {
					const base = previous.slice(prefix.length + 1).replace(/-\d+\.webp$/, "");
					await env.MEDIA.delete(IMAGE_WIDTHS.map((w) => `${base}-${w}.webp`));
				}
			});
		},
	}),
};
