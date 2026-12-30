import { ActionError, defineAction } from "astro:actions";
import { z } from "astro/zod";
import { isAPIError } from "better-auth/api";
import { getAuth } from "../server/auth";
import { requireUser } from "../server/auth/guards";
import { flushSoon, getDb, mailContext } from "../server/env";
import * as service from "../server/services/account";
import { cancelOrder } from "../server/services/orders";
import { rateLimited } from "../server/services/security";
import { COUNTIES } from "../shared/labels";
import { run } from "./util";

const text = (message: string, max: number) =>
	z.string({ error: message }).trim().min(1, message).max(max, `Cel mult ${max} de caractere.`);
const id = z.coerce.number().int().positive();
const PHONE = /^\+?[0-9][0-9 .-]{8,17}$/;
const PHONE_ERROR = "Scrie un număr de telefon valid.";

export const account = {
	toggleFavorite: defineAction({
		input: z.object({ productId: z.number().int().positive() }),
		handler: async ({ productId }, context) => {
			const user = requireUser(context.locals);
			return { favorite: await run(() => service.toggleFavorite(getDb(), user.id, productId)) };
		},
	}),

	removeFavorite: defineAction({
		accept: "form",
		input: z.object({ productId: id }),
		handler: async ({ productId }, context) => {
			const user = requireUser(context.locals);
			await run(() => service.removeFavorite(getDb(), user.id, productId));
		},
	}),

	saveAddress: defineAction({
		accept: "form",
		input: z.object({
			id: id.optional(),
			label: z.string().trim().max(40, "Cel mult 40 de caractere.").optional(),
			name: text("Completează numele.", 100),
			phone: text(PHONE_ERROR, 20).regex(PHONE, PHONE_ERROR),
			county: z.enum(COUNTIES, { error: "Alege județul." }),
			city: text("Completează localitatea.", 100),
			street: text("Completează strada și numărul.", 200),
			postalCode: z.string().trim().regex(/^\d{6}$/, "Codul poștal are 6 cifre.").optional(),
			isDefault: z.boolean(),
		}),
		handler: async ({ id, isDefault, label = "", postalCode = "", ...address }, context) => {
			const user = requireUser(context.locals);
			await run(() => service.saveAddress(getDb(), user.id, id, { ...address, label, postalCode }, isDefault));
		},
	}),

	setDefaultAddress: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async (input, context) => {
			const user = requireUser(context.locals);
			await run(() => service.setDefaultAddress(getDb(), user.id, input.id));
		},
	}),

	deleteAddress: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async (input, context) => {
			const user = requireUser(context.locals);
			await run(() => service.deleteAddress(getDb(), user.id, input.id));
		},
	}),

	updateProfile: defineAction({
		accept: "form",
		input: z.object({
			name: text("Completează numele.", 100),
			phone: z.string().trim().regex(PHONE, PHONE_ERROR).optional(),
		}),
		handler: async ({ name, phone }, context) => {
			const user = requireUser(context.locals);
			await service.updateProfile(getDb(), user.id, { name, phone: phone ?? null });
		},
	}),

	revokeSession: defineAction({
		accept: "form",
		input: z.object({ id: z.string().min(1) }),
		handler: async (input, context) => {
			const user = requireUser(context.locals);
			await service.revokeSession(getDb(), user.id, input.id);
		},
	}),

	revokeOtherSessions: defineAction({
		accept: "form",
		handler: async (_, context) => {
			const user = requireUser(context.locals);
			await service.revokeOtherSessions(getDb(), user.id, context.locals.session!.id);
		},
	}),

	cancelOrder: defineAction({
		accept: "form",
		input: z.object({ number: id }),
		handler: async ({ number }, context) => {
			const user = requireUser(context.locals);
			const db = getDb();
			const order = await service.findOrder(db, user, number);
			if (!order) throw new ActionError({ code: "NOT_FOUND", message: "Comanda nu există." });
			await run(async () =>
				cancelOrder(db, order.id, { id: user.id, name: user.name }, "Anulată de client din cont", await mailContext(db), {
					onlyStatuses: ["asteapta_plata", "noua"],
				}),
			);
			flushSoon(context.locals);
		},
	}),

	deleteAccount: defineAction({
		accept: "form",
		input: z.object({ password: z.string({ error: "Scrie parola." }).min(1, "Scrie parola.").max(128) }),
		handler: async ({ password }, context) => {
			const user = requireUser(context.locals);
			if (user.role === "admin") {
				throw new ActionError({ code: "FORBIDDEN", message: "Un cont de administrator nu poate fi șters de aici." });
			}
			// Server calls skip Better Auth's HTTP rate limit.
			if (await rateLimited(getDb(), `delete-account:${user.id}`, 5, 300)) {
				throw new ActionError({ code: "TOO_MANY_REQUESTS", message: "Prea multe încercări. Așteaptă câteva minute." });
			}
			try {
				await getAuth().api.deleteUser({ headers: context.request.headers, body: { password } });
			} catch (error) {
				if (isAPIError(error) && error.body?.code === "INVALID_PASSWORD") {
					throw new ActionError({ code: "BAD_REQUEST", message: "Parola nu este corectă." });
				}
				throw error;
			}
		},
	}),
};
