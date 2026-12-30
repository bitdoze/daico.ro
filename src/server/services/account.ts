/** Customer account data: every query is scoped to the signed-in user. */
import { and, asc, desc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import type { DB } from "../db";
import { addresses, favorites, invoices, orderItems, orders, products, session, user } from "../db/schema";
import { DomainError } from "./errors";

export type AccountUser = { id: string; email: string; emailVerified: boolean };

/**
 * Orders placed while signed in, plus guest orders sent to the same address once
 * the user has proven they own it (otherwise anyone could claim another's email).
 */
export function ownOrders(who: AccountUser) {
	return or(
		eq(orders.userId, who.id),
		who.emailVerified ? and(isNull(orders.userId), eq(orders.email, who.email.toLowerCase())) : undefined,
	)!;
}

export function listOrders(db: DB, who: AccountUser, limit = 100) {
	return db
		.select({
			number: orders.number,
			status: orders.status,
			total: orders.total,
			paymentStatus: orders.paymentStatus,
			createdAt: orders.createdAt,
		})
		.from(orders)
		.where(ownOrders(who))
		.orderBy(desc(orders.createdAt), desc(orders.number))
		.limit(limit);
}

export async function findOrder(db: DB, who: AccountUser, number: number) {
	const row = await db
		.select()
		.from(orders)
		.where(and(eq(orders.number, number), ownOrders(who)))
		.get();
	return row ?? null;
}

export async function findInvoice(db: DB, who: AccountUser, id: number) {
	const row = await db
		.select({ invoice: invoices })
		.from(invoices)
		.innerJoin(orders, eq(orders.id, invoices.orderId))
		.where(and(eq(invoices.id, id), ownOrders(who)))
		.get();
	return row?.invoice ?? null;
}

export function listAddresses(db: DB, userId: string) {
	return db
		.select()
		.from(addresses)
		.where(eq(addresses.userId, userId))
		.orderBy(desc(addresses.isDefault), asc(addresses.id));
}

export type AddressInput = Omit<typeof addresses.$inferInsert, "id" | "userId" | "isDefault">;

const MAX_ADDRESSES = 20;
const notFound = () => new DomainError("not_found", "Adresa nu există.");
const ownAddress = (userId: string, id: number) => and(eq(addresses.id, id), eq(addresses.userId, userId));

export async function saveAddress(
	db: DB,
	userId: string,
	id: number | undefined,
	input: AddressInput,
	makeDefault: boolean,
): Promise<void> {
	const existing = await listAddresses(db, userId);
	const current = existing.find((a) => a.id === id);
	if (id !== undefined && !current) throw notFound();
	if (id === undefined && existing.length >= MAX_ADDRESSES) {
		throw new DomainError("conflict", `Poți salva cel mult ${MAX_ADDRESSES} adrese.`);
	}
	// The first address is the default; editing never silently removes the default.
	const isDefault = makeDefault || existing.length === 0 || (current?.isDefault ?? false);
	const write =
		id === undefined
			? db.insert(addresses).values({ ...input, userId, isDefault })
			: db.update(addresses).set({ ...input, isDefault }).where(ownAddress(userId, id));
	if (isDefault) await db.batch([db.update(addresses).set({ isDefault: false }).where(eq(addresses.userId, userId)), write]);
	else await write;
}

export async function setDefaultAddress(db: DB, userId: string, id: number): Promise<void> {
	const found = await db.select({ id: addresses.id }).from(addresses).where(ownAddress(userId, id)).get();
	if (!found) throw notFound();
	await db.batch([
		db.update(addresses).set({ isDefault: false }).where(eq(addresses.userId, userId)),
		db.update(addresses).set({ isDefault: true }).where(ownAddress(userId, id)),
	]);
}

export async function deleteAddress(db: DB, userId: string, id: number): Promise<void> {
	const [removed] = await db.delete(addresses).where(ownAddress(userId, id)).returning({ isDefault: addresses.isDefault });
	if (!removed) throw notFound();
	if (!removed.isDefault) return;
	const next = (await listAddresses(db, userId))[0];
	if (next) await db.update(addresses).set({ isDefault: true }).where(ownAddress(userId, next.id));
}

export async function removeFavorite(db: DB, userId: string, productId: number): Promise<void> {
	await db.delete(favorites).where(and(eq(favorites.userId, userId), eq(favorites.productId, productId)));
}

/** Returns whether the product is a favorite afterwards. */
export async function toggleFavorite(db: DB, userId: string, productId: number): Promise<boolean> {
	const removed = await db
		.delete(favorites)
		.where(and(eq(favorites.userId, userId), eq(favorites.productId, productId)))
		.returning({ id: favorites.productId });
	if (removed.length) return false;
	const product = await db
		.select({ id: products.id })
		.from(products)
		.where(and(eq(products.id, productId), eq(products.status, "active")))
		.get();
	if (!product) throw new DomainError("not_found", "Produsul nu mai este disponibil.");
	await db.insert(favorites).values({ userId, productId }).onConflictDoNothing();
	return true;
}

export async function favoriteIds(db: DB, userId: string): Promise<number[]> {
	const rows = await db
		.select({ id: favorites.productId })
		.from(favorites)
		.where(eq(favorites.userId, userId))
		.orderBy(desc(favorites.createdAt));
	return rows.map((r) => r.id);
}

export function listSessions(db: DB, userId: string) {
	return db
		.select({ id: session.id, userAgent: session.userAgent, ipAddress: session.ipAddress, updatedAt: session.updatedAt })
		.from(session)
		.where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())))
		.orderBy(desc(session.updatedAt));
}

export async function revokeSession(db: DB, userId: string, id: string): Promise<void> {
	await db.delete(session).where(and(eq(session.id, id), eq(session.userId, userId)));
}

export async function revokeOtherSessions(db: DB, userId: string, keepId: string): Promise<void> {
	await db.delete(session).where(and(eq(session.userId, userId), ne(session.id, keepId)));
}

export async function updateProfile(db: DB, userId: string, profile: { name: string; phone: string | null }) {
	await db.update(user).set({ ...profile, updatedAt: new Date() }).where(eq(user.id, userId));
}

/** Everything we keep about the customer, without internal fields. */
export async function exportData(db: DB, who: AccountUser) {
	const [profile, savedAddresses, orderRows, itemRows, favoriteRows] = await Promise.all([
		db
			.select({ name: user.name, email: user.email, phone: user.phone, createdAt: user.createdAt })
			.from(user)
			.where(eq(user.id, who.id))
			.get(),
		listAddresses(db, who.id),
		db.select().from(orders).where(ownOrders(who)).orderBy(asc(orders.createdAt)),
		db
			.select({ item: orderItems })
			.from(orderItems)
			.innerJoin(orders, eq(orders.id, orderItems.orderId))
			.where(ownOrders(who)),
		db
			.select({ name: products.name, slug: products.slug, addedAt: favorites.createdAt })
			.from(favorites)
			.innerJoin(products, eq(products.id, favorites.productId))
			.where(eq(favorites.userId, who.id)),
	]);
	return {
		exportedAt: new Date(),
		profile,
		addresses: savedAddresses.map(({ userId: _, id: __, ...address }) => address),
		orders: orderRows.map((o) => ({
			number: o.number,
			createdAt: o.createdAt,
			status: o.status,
			paymentMethod: o.paymentMethod,
			paymentStatus: o.paymentStatus,
			email: o.email,
			phone: o.phone,
			billing: o.billing,
			shipping: o.shipping,
			itemsTotal: o.itemsTotal,
			discountTotal: o.discountTotal,
			shippingTotal: o.shippingTotal,
			total: o.total,
			awb: o.awb,
			customerNote: o.customerNote,
			items: itemRows
				.filter(({ item }) => item.orderId === o.id)
				.map(({ item }) => ({
					name: item.name,
					sku: item.sku,
					size: item.size,
					color: item.color,
					qty: item.qty,
					unitPrice: item.unitPrice,
				})),
		})),
		favorites: favoriteRows,
	};
}
