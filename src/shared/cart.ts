import type { Picture } from "./media";

export type Totals = {
	itemsTotal: number;
	discountTotal: number;
	shippingTotal: number;
	total: number;
	vatRate: number;
	vatTotal: number;
	/** Amount still missing for free shipping; null when there is no threshold or it is reached. */
	freeShippingMissing: number | null;
};

export type CartLine = {
	variantId: number;
	productId: number;
	sku: string;
	href: string;
	name: string;
	brand: string;
	size: string;
	color: string;
	qty: number;
	unitPrice: number;
	compareAt: number | null;
	image: Picture | null;
	/** Units that can be ordered now; 0 when sold out or unpublished. */
	available: number;
};

export type CartView = Totals & { lines: CartLine[]; count: number };
