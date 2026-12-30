/** What the checkout island shows; built on the server from the stored cart. */
import type { Totals } from "./cart";

export type QuoteLine = {
	variantId: number;
	name: string;
	detail: string;
	qty: number;
	lineTotal: number;
	image: string | null;
	/** Sealed hygiene products cannot be returned once unsealed; said before ordering. */
	noReturnAfterUnsealing: boolean;
};

export type Quote = Totals & {
	lines: QuoteLine[];
	/** The applied code; null when none or when it cannot be used. */
	discountCode: string | null;
	discountError: string | null;
	/** Why the order cannot be placed as the cart stands. */
	problem: string | null;
};

export type CheckoutPrefill = {
	name: string;
	email: string;
	phone: string;
	county: string;
	city: string;
	street: string;
	postalCode: string;
};
