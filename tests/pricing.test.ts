import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DB } from "../src/server/db";
import { priceHistory, productVariants } from "../src/server/db/schema";
import { allocate, computeTotals, lowestPriceBefore, priceChange } from "../src/server/services/pricing";
import { DEFAULT_SETTINGS } from "../src/server/services/settings";
import { parseLei } from "../src/shared/format";
import { makeProduct, testDb } from "./db";

let db: DB;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await testDb()));
afterAll(() => dispose());

const DAY = 86_400_000;

describe("money", () => {
	it("splits discounts to the exact total", () => {
		const shares = allocate(1000, [3333, 3333, 3334]);
		expect(shares.reduce((a, b) => a + b)).toBe(1000);
		expect(allocate(0, [1, 2])).toEqual([0, 0]);
	});

	it("applies free shipping on the amount after discount", () => {
		const lines = [{ unitPrice: 31_000, qty: 1 }];
		expect(computeTotals(lines, DEFAULT_SETTINGS).shippingTotal).toBe(0);
		expect(computeTotals(lines, DEFAULT_SETTINGS, { type: "percent", value: 10 })).toMatchObject({
			discountTotal: 3100,
			shippingTotal: 1999,
			freeShippingMissing: 30_000 - 27_900,
		});
		expect(computeTotals(lines, { ...DEFAULT_SETTINGS, vat: { payer: true, rate: 21 } }).vatTotal).toBe(5380);
	});

	it("parses Romanian amounts", () => {
		expect([parseLei("1.299,90"), parseLei("199.5"), parseLei("200 lei"), parseLei("-1"), parseLei("abc")]).toEqual([129_990, 19_950, 20_000, null, null]);
	});
});

describe("30-day reference price", () => {
	const now = 100 * DAY;
	it("takes the lowest price in effect during the window, including one set before it", () => {
		expect(lowestPriceBefore([{ price: 100, at: 0 }, { price: 150, at: 90 * DAY }], now)).toBe(100);
		expect(lowestPriceBefore([{ price: 100, at: 0 }, { price: 150, at: 60 * DAY }], now)).toBe(150);
		expect(lowestPriceBefore([], now)).toBeNull();
	});

	it("shows the lowest recent price as the struck price, not an inflated one", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "M", onHand: 1, price: 20_000 }]);
		await db.update(priceHistory).set({ at: new Date(Date.now() - 60 * DAY) }).where(eq(priceHistory.variantId, v.id));
		const change = async (price: number, at: number) => {
			const statements = await priceChange(db, v.id, price, at);
			await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
			return (await db.select().from(productVariants).where(eq(productVariants.id, v.id)).get())!;
		};
		// Raised just before a "sale": the reference must stay at the old lower price.
		await change(30_000, Date.now() - 5 * DAY);
		expect((await change(25_000, Date.now() - DAY)).compareAtPrice).toBeNull();
		const sale = await change(15_000, Date.now());
		expect(sale).toMatchObject({ price: 15_000, compareAtPrice: 20_000, version: 4 });
	});
});
