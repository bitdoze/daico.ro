/**
 * Stock quantities change only here and in the order services, always together with a movement row.
 * The database CHECKs refuse any change that would oversell, so a failed statement aborts the whole batch.
 */
import { eq, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { DB } from "../db";
import { productVariants, stockMovements } from "../db/schema";
import { dbErrorText, DomainError } from "./errors";

export const available = (v: { onHand: number; reserved: number; unavailable: number }) =>
	v.onHand - v.reserved - v.unavailable;

export type StockDelta = { onHand?: number; reserved?: number; unavailable?: number };

/** Movement row + quantity update for one variant. */
export function stockStatements(
	db: DB,
	variantId: number,
	delta: StockDelta,
	meta: { reason: string; note?: string; orderId?: number | SQL; actorId?: string | null },
): BatchItem<"sqlite">[] {
	const { onHand = 0, reserved = 0, unavailable = 0 } = delta;
	return [
		db.insert(stockMovements).values({
			variantId,
			orderId: meta.orderId,
			onHandDelta: onHand,
			reservedDelta: reserved,
			unavailableDelta: unavailable,
			reason: meta.reason,
			note: meta.note ?? "",
			actorId: meta.actorId ?? null,
		}),
		db
			.update(productVariants)
			.set({
				onHand: sql`${productVariants.onHand} + ${onHand}`,
				reserved: sql`${productVariants.reserved} + ${reserved}`,
				unavailable: sql`${productVariants.unavailable} + ${unavailable}`,
			})
			.where(eq(productVariants.id, variantId)),
	];
}

/**
 * Admin correction as a difference (+3, -1), so an order placed meanwhile is not overwritten.
 * A negative `writeOff` removes unsellable units (on hand and unavailable together).
 */
export async function adjustStock(
	db: DB,
	variantId: number,
	input: { delta?: number; hold?: number; writeOff?: number; note?: string },
	actor: { id: string | null },
): Promise<void> {
	const { delta = 0, hold = 0, writeOff = 0 } = input;
	if (![delta, hold, writeOff].every(Number.isInteger) || writeOff < 0) {
		throw new DomainError("invalid", "Cantitățile trebuie să fie numere întregi.");
	}
	if (!delta && !hold && !writeOff) return;
	const statements = stockStatements(
		db,
		variantId,
		{ onHand: delta - writeOff, unavailable: hold - writeOff },
		{ reason: writeOff ? "scoatere" : hold ? "blocare" : "corectie", note: input.note, actorId: actor.id },
	);
	try {
		await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
	} catch (error) {
		if (dbErrorText(error).includes("CHECK constraint")) {
			throw new DomainError("stock", "Corecția ar lăsa stocul sub cantitatea rezervată sau blocată.");
		}
		throw error;
	}
}
