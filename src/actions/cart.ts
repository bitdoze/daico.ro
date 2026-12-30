import { defineAction, type ActionAPIContext } from "astro:actions";
import { z } from "astro/zod";
import { getDb, mediaBase } from "../server/env";
import { addToCart, CART_COOKIE, CART_COOKIE_MAX_AGE, cartView, resolveCart, setCartQty } from "../server/services/cart";
import { getSettings } from "../server/services/settings";
import { run } from "./util";

/** Cart id for this visitor, keeping the cookie in step. */
export async function cartFor(context: ActionAPIContext, create: boolean) {
	const db = getDb();
	const { cartId, dropCookie, newCookie } = await resolveCart(
		db,
		{ cookieId: context.cookies.get(CART_COOKIE)?.value ?? null, userId: context.locals.user?.id ?? null },
		create,
	);
	if (dropCookie) context.cookies.delete(CART_COOKIE, { path: "/" });
	if (newCookie) {
		context.cookies.set(CART_COOKIE, newCookie, {
			path: "/",
			httpOnly: true,
			secure: context.url.protocol === "https:",
			sameSite: "lax",
			maxAge: CART_COOKIE_MAX_AGE,
		});
	}
	return { db, cartId };
}

async function view(db: ReturnType<typeof getDb>, cartId: string | null) {
	return cartView(db, cartId, await getSettings(db), mediaBase());
}

export const cart = {
	get: defineAction({
		handler: async (_input, context) => {
			const { db, cartId } = await cartFor(context, false);
			return view(db, cartId);
		},
	}),
	add: defineAction({
		input: z.object({ variantId: z.number().int().positive(), qty: z.number().int().min(1).max(10).default(1) }),
		handler: async (input, context) =>
			run(async () => {
				const { db, cartId } = await cartFor(context, true);
				await addToCart(db, cartId!, input.variantId, input.qty);
				return view(db, cartId);
			}),
	}),
	set: defineAction({
		input: z.object({ variantId: z.number().int().positive(), qty: z.number().int().min(0).max(10) }),
		handler: async (input, context) =>
			run(async () => {
				const { db, cartId } = await cartFor(context, false);
				if (cartId) await setCartQty(db, cartId, input.variantId, input.qty);
				return view(db, cartId);
			}),
	}),
};
