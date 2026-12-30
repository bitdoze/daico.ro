import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DB } from "../src/server/db";
import { discountCodes, emailOutbox, orders, productVariants, refunds } from "../src/server/db/schema";
import { DomainError } from "../src/server/services/errors";
import {
	cancelOrder, markDelivered, markPaid, modifyOrder, orderDetails, placeOrder, shipOrder, createExchange,
	expireReservations,
} from "../src/server/services/orders";
import { completeRefund, createRefund, createWithdrawal, inspectReturn, receiveReturn, suggestedRefund } from "../src/server/services/returns";
import { actor, ctx, makeProduct, order, testDb } from "./db";

let db: DB;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await testDb()));
afterAll(() => dispose());

const stockOf = async (id: number) => {
	const v = (await db.select().from(productVariants).where(eq(productVariants.id, id)).get())!;
	return { onHand: v.onHand, reserved: v.reserved, unavailable: v.unavailable };
};
const code = (promise: Promise<unknown>) => promise.then(
	() => "ok",
	(e: unknown) => (e instanceof DomainError ? e.code : String(e)),
);

describe("placing orders", () => {
	it("sells the last unit exactly once, even concurrently", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "38", onHand: 1 }]);
		const results = await Promise.all([
			code(placeOrder(db, order([{ variantId: v.id, qty: 1 }], 11_999), ctx)),
			code(placeOrder(db, order([{ variantId: v.id, qty: 1 }], 11_999), ctx)),
		]);
		expect(results.sort()).toEqual(["ok", "stock"]);
		expect(await stockOf(v.id)).toEqual({ onHand: 1, reserved: 1, unavailable: 0 });
	});

	it("rolls back the whole order, voucher and email when one line has no stock", async () => {
		const { variants: [a] } = await makeProduct(db, [{ size: "M", onHand: 5 }]);
		const { variants: [b] } = await makeProduct(db, [{ size: "M", onHand: 0 }]);
		await db.insert(discountCodes).values({ code: "ROLL", type: "amount", value: 1000, maxUses: 5 });
		const before = (await db.select().from(emailOutbox)).length;
		const result = await code(
			placeOrder(db, order([{ variantId: a.id, qty: 1 }, { variantId: b.id, qty: 1 }], 20_999, { discountCode: "roll" }), ctx),
		);
		expect(result).toBe("stock");
		expect(await stockOf(a.id)).toMatchObject({ reserved: 0 });
		expect((await db.select().from(discountCodes).where(eq(discountCodes.code, "ROLL")).get())!.usedCount).toBe(0);
		expect((await db.select().from(emailOutbox)).length).toBe(before);
	});

	it("returns the same order for a repeated submit", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "S", onHand: 5 }]);
		const input = order([{ variantId: v.id, qty: 1 }], 11_999);
		const first = await placeOrder(db, input, ctx);
		const second = await placeOrder(db, input, ctx);
		expect(second.number).toBe(first.number);
		expect(await stockOf(v.id)).toMatchObject({ reserved: 1 });
	});

	it("asks to reconfirm when the price changed", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "S", onHand: 5 }]);
		await db.update(productVariants).set({ price: 12_000, version: 2 }).where(eq(productVariants.id, v.id));
		expect(await code(placeOrder(db, order([{ variantId: v.id, qty: 1 }], 11_999), ctx))).toBe("price_changed");
		expect(await stockOf(v.id)).toMatchObject({ reserved: 0 });
	});

	it("consumes a single-use code only once between two buyers", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "L", onHand: 10, price: 40_000 }]);
		await db.insert(discountCodes).values({ code: "ONCE", type: "percent", value: 10, maxUses: 1 });
		const results = await Promise.all(
			[1, 2].map(() => code(placeOrder(db, order([{ variantId: v.id, qty: 1 }], 36_000, { discountCode: "ONCE" }), ctx))),
		);
		expect(results.sort()).toEqual(["discount", "ok"]);
		expect(await stockOf(v.id)).toMatchObject({ reserved: 1 });
	});
});

describe("fulfilment", () => {
	it("cancel and ship at the same moment never move stock twice", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "40", onHand: 3 }]);
		const placed = await placeOrder(db, order([{ variantId: v.id, qty: 1 }], 11_999), ctx);
		const results = await Promise.all([
			code(cancelOrder(db, placed.orderId, actor, "test", ctx)),
			code(shipOrder(db, placed.orderId, { courier: "FAN", awb: "1" }, actor, ctx)),
		]);
		expect(results.filter((r) => r === "ok")).toHaveLength(1);
		const stock = await stockOf(v.id);
		expect(stock.reserved).toBe(0);
		expect([2, 3]).toContain(stock.onHand);
		expect(await code(cancelOrder(db, placed.orderId, actor, "again", ctx))).toBe("state");
	});

	it("changes the size twice and back, keeping reservations exact", async () => {
		const { variants: [s38, s39] } = await makeProduct(db, [{ size: "38", onHand: 1 }, { size: "39", onHand: 1 }]);
		const placed = await placeOrder(db, order([{ variantId: s38.id, qty: 1 }], 11_999), ctx);
		const swap = async (variantId: number) => {
			const { order: row, items } = await orderDetails(db, placed.orderId);
			await modifyOrder(db, placed.orderId, { lines: [{ itemId: items[0].id, variantId, qty: 1 }], shipping: row.shipping }, actor, ctx);
		};
		await swap(s39.id);
		await swap(s38.id);
		await swap(s39.id);
		expect(await stockOf(s38.id)).toMatchObject({ reserved: 0 });
		expect(await stockOf(s39.id)).toMatchObject({ reserved: 1 });
		await cancelOrder(db, placed.orderId, actor, "x", ctx);
		expect(await stockOf(s39.id)).toEqual({ onHand: 1, reserved: 0, unavailable: 0 });
	});

	it("delivers a COD order, takes a partial return with discount, and refunds only what was paid", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "M", onHand: 5, price: 10_000 }]);
		await db.insert(discountCodes).values({ code: "TEN", type: "amount", value: 1001 });
		const placed = await placeOrder(db, order([{ variantId: v.id, qty: 3 }], 28_999 + 1999, { discountCode: "TEN" }), ctx);
		await shipOrder(db, placed.orderId, { courier: "FAN", awb: "2" }, actor, ctx);
		await markDelivered(db, placed.orderId, actor);
		let details = await orderDetails(db, placed.orderId);
		expect(details.order.paymentStatus).toBe("platita");
		expect(details.payments.map((p) => p.amount)).toEqual([details.order.total]);

		const request = { orderNumber: placed.number, email: "ANA@daico.test", name: "Ana", reason: "", iban: null, lines: [{ orderItemId: details.items[0].id, qty: 2 }] };
		const withdrawal = await createWithdrawal(db, request, ctx);
		expect(await code(createWithdrawal(db, request, ctx))).toBe("invalid");

		details = await orderDetails(db, placed.orderId);
		const line = details.withdrawals[0].items[0];
		await receiveReturn(db, withdrawal.id, [{ id: line.id, received: 2 }], actor);
		expect(await stockOf(v.id)).toEqual({ onHand: 4, reserved: 0, unavailable: 2 });
		await inspectReturn(db, withdrawal.id, [{ id: line.id, accepted: 1, rejected: 1 }], actor);
		expect(await stockOf(v.id)).toEqual({ onHand: 4, reserved: 0, unavailable: 1 });

		const suggested = suggestedRefund(details.order, details.items, [{ orderItemId: details.items[0].id, qty: 2 }]);
		expect(suggested).toEqual({ products: 20_000 - 667, shipping: 0 });
		const refundId = await createRefund(db, { orderId: placed.orderId, withdrawalId: withdrawal.id, productsAmount: suggested.products, shippingAmount: 0, method: "transfer", operationKey: "r1" }, actor);
		expect(await createRefund(db, { orderId: placed.orderId, withdrawalId: withdrawal.id, productsAmount: suggested.products, shippingAmount: 0, method: "transfer", operationKey: "r1" }, actor)).toBe(refundId);
		expect(await code(createRefund(db, { orderId: placed.orderId, withdrawalId: null, productsAmount: details.order.total, shippingAmount: 0, method: "transfer", operationKey: "r2" }, actor))).toBe("invalid");
		expect(await code(completeRefund(db, refundId, "", actor, ctx))).toBe("invalid");
		await completeRefund(db, refundId, "OP123", actor, ctx);
		expect((await orderDetails(db, placed.orderId)).order.paymentStatus).toBe("partial_rambursata");
	});

	it("cancels an unshipped order on full withdrawal and records the declaration", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "M", onHand: 2 }]);
		const placed = await placeOrder(db, order([{ variantId: v.id, qty: 1 }], 11_999), ctx);
		await createWithdrawal(db, { orderNumber: placed.number, email: "ana@daico.test", name: "Ana", reason: "", iban: null, lines: [] }, ctx);
		const details = await orderDetails(db, placed.orderId);
		expect(details.order.status).toBe("anulata");
		expect(details.withdrawals[0].status).toBe("verificata");
		expect(await stockOf(v.id)).toMatchObject({ reserved: 0 });
	});

	it("reserves the new size for an exchange and releases it when abandoned", async () => {
		const { variants: [a, b] } = await makeProduct(db, [{ size: "37", onHand: 1 }, { size: "38", onHand: 1 }]);
		const placed = await placeOrder(db, order([{ variantId: a.id, qty: 1 }], 11_999), ctx);
		await shipOrder(db, placed.orderId, { courier: "FAN", awb: "3" }, actor, ctx);
		await markDelivered(db, placed.orderId, actor);
		const { items } = await orderDetails(db, placed.orderId);
		const exchange = await createExchange(db, placed.orderId, { orderItemId: items[0].id, variantId: b.id, qty: 1 }, actor, ctx);
		expect(await stockOf(b.id)).toMatchObject({ reserved: 1 });
		await db.update(orders).set({ reservationExpiresAt: new Date(Date.now() - 1000) }).where(eq(orders.id, exchange.orderId));
		await expireReservations(db, ctx);
		expect(await stockOf(b.id)).toMatchObject({ reserved: 0 });
		const original = await orderDetails(db, placed.orderId);
		expect(original.withdrawals[0].status).toBe("anulata");
	});

	it("queues a refund when a card payment arrives after cancellation", async () => {
		const { variants: [v] } = await makeProduct(db, [{ size: "U", onHand: 2 }]);
		const placed = await placeOrder(db, order([{ variantId: v.id, qty: 1 }], 11_999, { paymentMethod: "card", cardEnabled: true }), ctx);
		await cancelOrder(db, placed.orderId, actor, "expirata", ctx);
		const result = await markPaid(db, placed.orderId, { amount: 11_999, reference: "pi_1" }, actor, ctx);
		expect(result.late).toBe(true);
		const queued = await db.select().from(refunds).where(eq(refunds.orderId, placed.orderId));
		expect(queued.map((r) => [r.amount, r.status, r.method])).toEqual([[11_999, "in_curs", "card"]]);
		expect((await markPaid(db, placed.orderId, { amount: 11_999, reference: "pi_1" }, actor, ctx)).late).toBe(false);
	});
});
