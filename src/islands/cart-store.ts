/** Cart state shared by every island on the page (header, product page, cart page). */
import { actions } from "astro:actions";
import { createSignal } from "solid-js";
import type { CartView } from "../shared/cart";

export const [cart, setCart] = createSignal<CartView | null>(null);
export const [drawerOpen, setDrawerOpen] = createSignal(false);
export const [busy, setBusy] = createSignal(false);

async function apply(request: Promise<{ data?: CartView; error?: { message: string } }>): Promise<string | null> {
	setBusy(true);
	const { data, error } = await request;
	setBusy(false);
	if (data) setCart(data);
	return error ? error.message : null;
}

export const loadCart = () => apply(actions.cart.get());

/** Returns an error message, or null after adding (and opening the drawer). */
export async function addToCart(variantId: number, qty = 1): Promise<string | null> {
	const error = await apply(actions.cart.add({ variantId, qty }));
	if (!error) setDrawerOpen(true);
	return error;
}

export const setCartQty = (variantId: number, qty: number) => apply(actions.cart.set({ variantId, qty }));
