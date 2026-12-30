/** Admin writes for categories, collections, suppliers and discount codes, plus the stock list. */
import { and, asc, count, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { DB } from "../db";
import {
	categories, collectionProducts, collections, discountCodes, productImages, productVariants, products, redirects,
	stockMovements, suppliers, user,
} from "../db/schema";
import { normalizeSearch, RESERVED_SLUGS, slugify, TZ } from "../../shared/format";
import type { CategoryKind } from "../../shared/labels";
import { DomainError } from "./errors";
import type { StoredImage } from "./images";
import type { Actor } from "./orders";
import { redirectStatements, refreshSearchText, runBatch } from "./products";
import { logStatement } from "./security";
import { adjustStock } from "./stock";

/* ------------------------------------------------------------------ Categories */

export type CategoryInput = {
	name: string;
	slug: string;
	parentId: number | null;
	kind: CategoryKind;
	position: number;
	description: string;
	seoTitle: string;
	seoDescription: string;
};

export async function saveCategory(db: DB, id: number | null, input: CategoryInput, actor: Actor): Promise<number> {
	const all = await db.select().from(categories);
	const current = id ? all.find((c) => c.id === id) : null;
	if (id && !current) throw new DomainError("not_found", "Categoria nu există.");
	const slug = slugify(input.slug || input.name);
	if (!slug) throw new DomainError("invalid", "Adresa (slug) trebuie să conțină litere sau cifre.");
	if (RESERVED_SLUGS.includes(slug)) throw new DomainError("invalid", `Adresa „${slug}” este rezervată de magazin. Alege alta.`);
	const parent = input.parentId ? all.find((c) => c.id === input.parentId) : null;
	if (input.parentId && (!parent || parent.parentId !== null || parent.id === id)) {
		throw new DomainError("invalid", "Părintele trebuie să fie o categorie principală.");
	}
	const children = all.filter((c) => c.parentId === id && id !== null);
	if (parent && children.length) throw new DomainError("invalid", "O categorie cu subcategorii nu poate deveni subcategorie.");
	if (all.some((c) => c.id !== id && c.slug === slug && c.parentId === input.parentId)) {
		throw new DomainError("conflict", `Există deja o categorie cu adresa „${slug}” la același nivel.`);
	}
	const values = {
		...input,
		slug,
		seoTitle: input.seoTitle || null,
		seoDescription: input.seoDescription || null,
	};
	const path = parent ? `/${parent.slug}/${slug}` : `/${slug}`;

	if (!current) {
		const [row] = await db.insert(categories).values(values).returning({ id: categories.id });
		await runBatch(db, [
			db.delete(redirects).where(eq(redirects.fromPath, path)),
			logStatement(db, actor, "creare", "categorie", row.id, { name: input.name }),
		]);
		return row.id;
	}

	const oldParent = all.find((c) => c.id === current.parentId);
	const oldPath = oldParent ? `/${oldParent.slug}/${current.slug}` : `/${current.slug}`;
	await runBatch(db, [
		db.update(categories).set(values).where(eq(categories.id, current.id)),
		...(oldPath === path
			? []
			: [
					...redirectStatements(db, oldPath, path),
					...children.flatMap((child) => redirectStatements(db, `${oldPath}/${child.slug}`, `${path}/${child.slug}`)),
				]),
		logStatement(db, actor, "editare", "categorie", current.id, { name: input.name, from: oldPath, to: path }),
	]);
	if (current.name !== input.name || current.parentId !== input.parentId) {
		const ids = [current.id, ...children.map((c) => c.id)];
		const affected = await db.select({ id: products.id }).from(products).where(inArray(products.categoryId, ids));
		for (const p of affected) await refreshSearchText(db, p.id);
	}
	return current.id;
}

export async function deleteCategory(db: DB, id: number, actor: Actor): Promise<void> {
	const category = await db.select().from(categories).where(eq(categories.id, id)).get();
	if (!category) return;
	const [used, child] = await Promise.all([
		db.select({ n: count() }).from(products).where(eq(products.categoryId, id)).get(),
		db.select({ id: categories.id }).from(categories).where(eq(categories.parentId, id)).get(),
	]);
	if (used?.n) throw new DomainError("state", `Categoria are ${used.n} produse. Mută-le în altă categorie înainte.`);
	if (child) throw new DomainError("state", "Categoria are subcategorii. Șterge-le sau mută-le înainte.");
	const parent = category.parentId ? await db.select().from(categories).where(eq(categories.id, category.parentId)).get() : null;
	await runBatch(db, [
		db.delete(categories).where(eq(categories.id, id)),
		// A removed subcategory leads to its parent; a removed top category is gone.
		...redirectStatements(db, parent ? `/${parent.slug}/${category.slug}` : `/${category.slug}`, parent ? `/${parent.slug}` : null),
		logStatement(db, actor, "stergere", "categorie", id, { name: category.name }),
	]);
}

/* ------------------------------------------------------------------ Collections */

export type CollectionInput = {
	name: string;
	slug: string;
	description: string;
	seoTitle: string;
	seoDescription: string;
	featured: boolean;
	position: number;
};

export async function listCollections(db: DB) {
	const [rows, counts] = await Promise.all([
		db.select().from(collections).orderBy(asc(collections.position), asc(collections.name)),
		db.select({ id: collectionProducts.collectionId, n: count() }).from(collectionProducts).groupBy(collectionProducts.collectionId),
	]);
	return rows.map((r) => ({ ...r, products: counts.find((c) => c.id === r.id)?.n ?? 0 }));
}

export async function saveCollection(db: DB, id: number | null, input: CollectionInput): Promise<number> {
	const current = id ? await db.select().from(collections).where(eq(collections.id, id)).get() : null;
	if (id && !current) throw new DomainError("not_found", "Colecția nu există.");
	const slug = slugify(input.slug || input.name);
	if (!slug) throw new DomainError("invalid", "Adresa (slug) trebuie să conțină litere sau cifre.");
	const taken = await db
		.select({ id: collections.id })
		.from(collections)
		.where(and(eq(collections.slug, slug), ne(collections.id, id ?? 0)))
		.get();
	if (taken) throw new DomainError("conflict", `Există deja o colecție cu adresa „${slug}”.`);
	const values = { ...input, slug, seoTitle: input.seoTitle || null, seoDescription: input.seoDescription || null };
	const path = `/colectii/${slug}`;
	if (!current) {
		const [row] = await db.insert(collections).values(values).returning({ id: collections.id });
		await db.delete(redirects).where(eq(redirects.fromPath, path));
		return row.id;
	}
	await runBatch(db, [
		db.update(collections).set(values).where(eq(collections.id, current.id)),
		...(current.slug === slug ? [] : redirectStatements(db, `/colectii/${current.slug}`, path)),
	]);
	return current.id;
}

export async function deleteCollection(db: DB, id: number, actor: Actor): Promise<void> {
	const row = await db.select().from(collections).where(eq(collections.id, id)).get();
	if (!row) return;
	await runBatch(db, [
		db.delete(collectionProducts).where(eq(collectionProducts.collectionId, id)),
		db.delete(collections).where(eq(collections.id, id)),
		...redirectStatements(db, `/colectii/${row.slug}`, null),
		logStatement(db, actor, "stergere", "colectie", id, { name: row.name }),
	]);
}

export async function collectionItems(db: DB, collectionId: number) {
	return db
		.select({ id: products.id, name: products.name, brand: products.brand, status: products.status })
		.from(collectionProducts)
		.innerJoin(products, eq(products.id, collectionProducts.productId))
		.where(eq(collectionProducts.collectionId, collectionId))
		.orderBy(asc(collectionProducts.position), asc(products.name));
}

export async function changeCollectionProduct(
	db: DB,
	collectionId: number,
	productId: number,
	op: "add" | "remove" | "up" | "down",
): Promise<void> {
	const ids = (await collectionItems(db, collectionId)).map((p) => p.id);
	const index = ids.indexOf(productId);
	if (op === "add") {
		if (index >= 0) return;
		await db.insert(collectionProducts).values({ collectionId, productId, position: ids.length });
		return;
	}
	if (index < 0) return;
	ids.splice(index, 1);
	if (op !== "remove") ids.splice(Math.max(0, index + (op === "up" ? -1 : 1)), 0, productId);
	await runBatch(db, [
		...(op === "remove"
			? [db.delete(collectionProducts).where(and(eq(collectionProducts.collectionId, collectionId), eq(collectionProducts.productId, productId)))]
			: []),
		...ids.map((id, position) =>
			db.update(collectionProducts).set({ position }).where(and(eq(collectionProducts.collectionId, collectionId), eq(collectionProducts.productId, id))),
		),
	]);
}

/** Sets a category or collection image and returns the previous key so its files can be erased. */
export async function setListingImage(
	db: DB,
	target: "category" | "collection",
	id: number,
	stored: StoredImage | null,
): Promise<{ previous: string | null }> {
	const table = target === "category" ? categories : collections;
	const row = await db.select({ imageKey: table.imageKey }).from(table).where(eq(table.id, id)).get();
	if (!row) throw new DomainError("not_found", "Nu există.");
	const imageKey = stored ? `${stored.baseKey}|${[...stored.widths].sort((a, b) => a - b).join(",")}` : null;
	await db.update(table).set({ imageKey }).where(eq(table.id, id));
	return { previous: row.imageKey };
}

/* ------------------------------------------------------------------ Suppliers */

export type SupplierInput = { name: string; contact: string; reference: string; notes: string };

export async function saveSupplier(db: DB, id: number | null, input: SupplierInput): Promise<void> {
	if (id) await db.update(suppliers).set(input).where(eq(suppliers.id, id));
	else await db.insert(suppliers).values(input);
}

export async function deleteSupplier(db: DB, id: number, actor: Actor): Promise<void> {
	const used = await db.select({ n: count() }).from(productVariants).where(eq(productVariants.supplierId, id)).get();
	if (used?.n) throw new DomainError("state", `Furnizorul este legat de ${used.n} variante și nu poate fi șters.`);
	await runBatch(db, [
		db.delete(suppliers).where(eq(suppliers.id, id)),
		logStatement(db, actor, "stergere", "furnizor", id),
	]);
}

/* ------------------------------------------------------------------ Discount codes */

/** UTC instant of local (Europe/Bucharest) midnight starting the day `yyyy-mm-dd`. */
export function localMidnight(day: string): Date {
	const utc = Date.parse(`${day}T00:00:00Z`);
	const hour = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" });
	// Bucharest is UTC+2 or +3, so local time at UTC midnight is the offset.
	return new Date(utc - Number(hour.format(utc)) * 3_600_000);
}

export type DiscountInput = {
	code: string;
	type: "percent" | "amount";
	value: number;
	minSubtotal: number;
	startsOn: string;
	endsOn: string;
	maxUses: number | null;
	active: boolean;
};

export async function saveDiscount(db: DB, id: number | null, input: DiscountInput, actor: Actor): Promise<void> {
	const code = input.code.trim().toUpperCase();
	if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
		throw new DomainError("invalid", "Codul are 3–30 de caractere: litere fără diacritice, cifre, „-” sau „_”.");
	}
	if (input.value <= 0 || (input.type === "percent" && (input.value > 100 || !Number.isInteger(input.value)))) {
		throw new DomainError("invalid", "Valoarea trebuie să fie pozitivă; procentul este un număr întreg de cel mult 100.");
	}
	const startsAt = input.startsOn ? localMidnight(input.startsOn) : null;
	// The end date is inclusive: the code stops at the following local midnight.
	const endsAt = input.endsOn
		? localMidnight(new Date(Date.parse(`${input.endsOn}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10))
		: null;
	if (startsAt && endsAt && endsAt <= startsAt) throw new DomainError("invalid", "Data de sfârșit este înaintea celei de început.");
	const taken = await db
		.select({ id: discountCodes.id })
		.from(discountCodes)
		.where(and(eq(discountCodes.code, code), ne(discountCodes.id, id ?? 0)))
		.get();
	if (taken) throw new DomainError("conflict", `Codul ${code} există deja.`);
	const values = {
		code,
		type: input.type,
		value: input.value,
		minSubtotal: input.minSubtotal,
		startsAt,
		endsAt,
		maxUses: input.maxUses,
		active: input.active,
	};
	if (!id) {
		await runBatch(db, [
			db.insert(discountCodes).values(values),
			logStatement(db, actor, "creare", "cod_reducere", code, values),
		]);
		return;
	}
	const current = await db.select().from(discountCodes).where(eq(discountCodes.id, id)).get();
	if (!current) throw new DomainError("not_found", "Codul nu există.");
	if (input.maxUses !== null && input.maxUses < current.usedCount) {
		throw new DomainError("invalid", `Codul a fost deja folosit de ${current.usedCount} ori; limita nu poate fi mai mică.`);
	}
	await runBatch(db, [
		db.update(discountCodes).set({ ...values, version: sql`${discountCodes.version} + 1` }).where(eq(discountCodes.id, id)),
		logStatement(db, actor, "editare", "cod_reducere", code, values),
	]);
}

export const listDiscounts = (db: DB) => db.select().from(discountCodes).orderBy(desc(discountCodes.id));

/* ------------------------------------------------------------------ Stock */

export const STOCK_PAGE = 100;

export async function listStock(db: DB, filter: { q: string; low: boolean; threshold: number; page: number }) {
	const where: SQL[] = [ne(products.status, "archived"), eq(productVariants.active, true)];
	const q = normalizeSearch(filter.q).slice(0, 40).replace(/[%_]/g, "");
	if (q) where.push(sql`(${products.searchText} like ${`%${q}%`} or lower(${productVariants.sku}) like ${`%${q}%`})`);
	if (filter.low) {
		where.push(sql`${productVariants.onHand} - ${productVariants.reserved} - ${productVariants.unavailable} <= ${filter.threshold}`);
	}
	const condition = and(...where);
	const [rows, total] = await Promise.all([
		db
			.select({
				id: productVariants.id,
				productId: products.id,
				name: products.name,
				sku: productVariants.sku,
				size: productVariants.size,
				color: productVariants.color,
				onHand: productVariants.onHand,
				reserved: productVariants.reserved,
				unavailable: productVariants.unavailable,
			})
			.from(productVariants)
			.innerJoin(products, eq(products.id, productVariants.productId))
			.where(condition)
			.orderBy(asc(products.name), asc(productVariants.position), asc(productVariants.id))
			.limit(STOCK_PAGE)
			.offset((filter.page - 1) * STOCK_PAGE),
		db.select({ n: count() }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(condition).get(),
	]);
	return { rows, total: total?.n ?? 0 };
}

export async function movementHistory(db: DB, variantId: number) {
	const variant = await db
		.select({ sku: productVariants.sku, size: productVariants.size, color: productVariants.color, name: products.name })
		.from(productVariants)
		.innerJoin(products, eq(products.id, productVariants.productId))
		.where(eq(productVariants.id, variantId))
		.get();
	if (!variant) return null;
	const movements = await db
		.select({
			id: stockMovements.id,
			at: stockMovements.createdAt,
			reason: stockMovements.reason,
			note: stockMovements.note,
			orderId: stockMovements.orderId,
			onHand: stockMovements.onHandDelta,
			reserved: stockMovements.reservedDelta,
			unavailable: stockMovements.unavailableDelta,
			actor: user.name,
		})
		.from(stockMovements)
		.leftJoin(user, eq(user.id, stockMovements.actorId))
		.where(eq(stockMovements.variantId, variantId))
		.orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
		.limit(200);
	return { variant, movements };
}

export async function correctStock(
	db: DB,
	variantId: number,
	input: { delta: number; writeOff: number; note: string },
	actor: Actor,
): Promise<void> {
	if (!input.delta && !input.writeOff) throw new DomainError("invalid", "Scrie o diferență, de exemplu +3 sau -1.");
	await adjustStock(db, variantId, input, actor);
	await logStatement(db, actor, "stoc", "varianta", variantId, input);
}

/** First photo of each product, for admin thumbnails. */
export async function firstImages(db: DB, productIds: number[]) {
	if (!productIds.length) return new Map<number, typeof productImages.$inferSelect>();
	const rows = await db
		.select()
		.from(productImages)
		.where(inArray(productImages.productId, productIds.slice(0, 90)))
		.orderBy(desc(productImages.position), desc(productImages.id));
	return new Map(rows.map((r) => [r.productId, r]));
}
