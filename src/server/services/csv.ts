/**
 * CSV export and two-step import of variants. Import matches rows by SKU, changes only the cells that
 * differ, and applies stock as the difference to the quantity seen at preview.
 */
import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { DB } from "../db";
import { categories, productVariants, products } from "../db/schema";
import { parseLei } from "../../shared/format";
import { PRODUCT_STATUS_LABEL } from "../../shared/labels";
import { dbErrorText, DomainError } from "./errors";
import type { Actor } from "./orders";
import { priceChange } from "./pricing";
import { publishProblems, getProduct, runBatch } from "./products";
import { logStatement } from "./security";
import { stockStatements } from "./stock";

const HEADERS = [
	"sku", "produs_slug", "produs", "brand", "categorie", "stare", "marime", "culoare", "pret", "cost", "gtin", "mpn",
	"greutate_g", "talpa_mm", "masuratori", "activ", "stoc_fizic", "rezervat", "indisponibil", "disponibil",
] as const;

const money = (bani: number | null) => (bani === null ? "" : (bani / 100).toFixed(2).replace(".", ","));

/** Spreadsheet programs run cells starting with these as formulas. */
function cell(value: string | number): string {
	let text = String(value);
	if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Semicolon separated with a BOM, so Excel on a Romanian system opens it correctly. */
export async function exportCsv(db: DB): Promise<string> {
	const rows = await db
		.select({ v: productVariants, p: products, category: categories.name })
		.from(productVariants)
		.innerJoin(products, eq(products.id, productVariants.productId))
		.innerJoin(categories, eq(categories.id, products.categoryId))
		.where(ne(products.status, "archived"))
		.orderBy(asc(products.name), asc(products.id), asc(productVariants.position), asc(productVariants.id));
	const lines = rows.map(({ v, p, category }) =>
		[
			v.sku, p.slug, p.name, p.brand, category, PRODUCT_STATUS_LABEL[p.status], v.size, v.color, money(v.price),
			money(v.costPrice), v.gtin ?? "", v.mpn ?? "", v.weightG ?? "", v.insoleMm ?? "", v.measurements,
			v.active ? "da" : "nu", v.onHand, v.reserved, v.unavailable, v.onHand - v.reserved - v.unavailable,
		]
			.map(cell)
			.join(";"),
	);
	return `\uFEFF${[HEADERS.join(";"), ...lines].join("\r\n")}\r\n`;
}

export function parseCsv(text: string): string[][] {
	const source = text.replace(/^\uFEFF/, "");
	const header = source.slice(0, source.indexOf("\n") + 1 || source.length);
	const separator = header.includes(";") ? ";" : ",";
	const rows: string[][] = [];
	let row: string[] = [];
	let value = "";
	let quoted = false;
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (quoted) {
			if (c !== '"') value += c;
			else if (source[i + 1] === '"') value += source[++i];
			else quoted = false;
		} else if (c === '"' && value === "") quoted = true;
		else if (c === separator) {
			row.push(value);
			value = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && source[i + 1] === "\n") i++;
			row.push(value);
			rows.push(row);
			row = [];
			value = "";
		} else value += c;
	}
	if (quoted) throw new DomainError("invalid", "Fișierul are ghilimele neînchise.");
	if (value || row.length) rows.push([...row, value]);
	return rows;
}

/** Only cells that differ from the database at preview time. */
export type ImportChange = {
	line: number;
	sku: string;
	price?: number;
	costPrice?: number | null;
	gtin?: string | null;
	mpn?: string | null;
	weightG?: number | null;
	insoleMm?: number | null;
	measurements?: string;
	active?: boolean;
	stock?: { seen: number; target: number };
};

export type ImportPreview = {
	errors: { line: number; sku: string; message: string }[];
	rows: { line: number; sku: string; name: string; differences: string[] }[];
	changes: ImportChange[];
	unchanged: number;
};

export async function previewImport(db: DB, text: string): Promise<ImportPreview> {
	const [header, ...data] = parseCsv(text);
	const names = (header ?? []).map((h) => h.trim().toLowerCase());
	if (!names.includes("sku")) throw new DomainError("invalid", "Lipsește coloana „sku” din primul rând.");
	if (data.length > 2000) throw new DomainError("invalid", "Importă cel mult 2000 de rânduri o dată.");
	const existing = await db
		.select({ v: productVariants, name: products.name })
		.from(productVariants)
		.innerJoin(products, eq(products.id, productVariants.productId));
	const bySku = new Map(existing.map((e) => [e.v.sku, e]));
	const result: ImportPreview = { errors: [], rows: [], changes: [], unchanged: 0 };
	const seenSkus = new Map<string, number>();

	for (const [index, values] of data.entries()) {
		if (values.every((v) => !v.trim())) continue;
		const line = index + 2;
		// A column that is absent leaves the field alone; `'` guards added at export are removed.
		const get = (column: (typeof HEADERS)[number]) => {
			const at = names.indexOf(column);
			return at < 0 ? null : (values[at] ?? "").trim().replace(/^'(?=[=+\-@])/, "");
		};
		const sku = get("sku") ?? "";
		const fail = (message: string) => result.errors.push({ line, sku, message });
		if (values.length !== names.length) {
			fail(`Rândul are ${values.length} coloane în loc de ${names.length}.`);
			continue;
		}
		const found = bySku.get(sku);
		if (!found) {
			fail(sku ? "SKU necunoscut. Importul actualizează doar variante existente." : "Lipsește SKU-ul.");
			continue;
		}
		if (seenSkus.has(sku)) {
			fail(`SKU duplicat (apare și pe rândul ${seenSkus.get(sku)}).`);
			continue;
		}
		seenSkus.set(sku, line);

		const v = found.v;
		const change: ImportChange = { line, sku };
		const differences: string[] = [];
		const errorsBefore = result.errors.length;
		const integer = (column: "greutate_g" | "talpa_mm" | "stoc_fizic") => {
			const raw = get(column);
			if (raw === null) return undefined;
			if (raw === "") return null;
			if (/^\d{1,6}$/.test(raw)) return Number(raw);
			fail(`„${column}” trebuie să fie un număr întreg pozitiv.`);
			return undefined;
		};

		const priceRaw = get("pret");
		if (priceRaw !== null) {
			const price = parseLei(priceRaw);
			if (price === null || price <= 0) fail(`Preț invalid: „${priceRaw}”.`);
			else if (price !== v.price) {
				change.price = price;
				differences.push(`preț ${money(v.price)} → ${money(price)}`);
			}
		}
		const costRaw = get("cost");
		if (costRaw !== null) {
			const cost = costRaw === "" ? null : parseLei(costRaw);
			if (costRaw !== "" && cost === null) fail(`Cost invalid: „${costRaw}”.`);
			else if (cost !== v.costPrice) {
				change.costPrice = cost;
				differences.push(`cost ${money(v.costPrice) || "-"} → ${money(cost) || "-"}`);
			}
		}
		for (const [column, field] of [["gtin", "gtin"], ["mpn", "mpn"]] as const) {
			const raw = get(column);
			if (raw === null || raw === (v[field] ?? "")) continue;
			if (field === "gtin" && raw && !/^(\d{8}|\d{12,14})$/.test(raw)) {
				fail("GTIN/EAN trebuie să aibă 8, 12, 13 sau 14 cifre.");
				continue;
			}
			change[field] = raw || null;
			differences.push(`${column} ${v[field] ?? "-"} → ${raw || "-"}`);
		}
		for (const [column, field] of [["greutate_g", "weightG"], ["talpa_mm", "insoleMm"]] as const) {
			const n = integer(column);
			if (n === undefined || n === v[field]) continue;
			change[field] = n;
			differences.push(`${column} ${v[field] ?? "-"} → ${n ?? "-"}`);
		}
		const measurements = get("masuratori");
		if (measurements !== null && measurements !== v.measurements.trim()) {
			change.measurements = measurements;
			differences.push("măsurători");
		}
		const active = get("activ")?.toLowerCase();
		if (active !== undefined) {
			if (active !== "da" && active !== "nu") fail("„activ” trebuie să fie „da” sau „nu”.");
			else if ((active === "da") !== v.active) {
				change.active = active === "da";
				differences.push(change.active ? "activare" : "dezactivare");
			}
		}
		const stock = integer("stoc_fizic");
		if (typeof stock === "number" && stock !== v.onHand) {
			if (stock < v.reserved + v.unavailable) {
				fail(`Stocul ${stock} este sub cantitatea rezervată și blocată (${v.reserved + v.unavailable}).`);
			} else {
				change.stock = { seen: v.onHand, target: stock };
				const delta = stock - v.onHand;
				differences.push(`stoc ${v.onHand} → ${stock} (${delta > 0 ? "+" : ""}${delta})`);
			}
		}

		if (result.errors.length > errorsBefore) continue;
		if (!differences.length) {
			result.unchanged++;
			continue;
		}
		result.changes.push(change);
		result.rows.push({ line, sku, name: [found.name, v.color, v.size].filter(Boolean).join(", "), differences });
	}
	return result;
}

export type ImportResult = { applied: number; failed: { line: number; sku: string; message: string }[] };

/** Each row is one atomic batch: a row whose stock moved since the preview is skipped whole. */
export async function applyImport(db: DB, changes: ImportChange[], actor: Actor): Promise<ImportResult> {
	const result: ImportResult = { applied: 0, failed: [] };
	for (const { line, sku, price, stock, ...fields } of changes) {
		const fail = (message: string) => result.failed.push({ line, sku, message });
		const variant = await db.select().from(productVariants).where(eq(productVariants.sku, sku)).get();
		if (!variant) {
			fail("Varianta nu mai există.");
			continue;
		}
		if (fields.active === false) {
			const found = await getProduct(db, variant.productId);
			if (
				found?.product.status === "active" &&
				publishProblems(found.product, found.variants.filter((v) => v.id !== variant.id), found.images).length
			) {
				fail("Este ultima variantă activă a unui produs publicat.");
				continue;
			}
		}
		const statements: BatchItem<"sqlite">[] = [];
		if (stock) {
			statements.push(
				// Matches only when stock moved since the preview, and then breaks a CHECK, aborting the row.
				db
					.update(productVariants)
					.set({ onHand: -1 })
					.where(and(eq(productVariants.id, variant.id), ne(productVariants.onHand, stock.seen))),
				...stockStatements(db, variant.id, { onHand: stock.target - stock.seen }, { reason: "import", actorId: actor.id }),
			);
		}
		if (price !== undefined) statements.push(...(await priceChange(db, variant.id, price)));
		if (Object.keys(fields).length) {
			statements.push(
				db
					.update(productVariants)
					.set({ ...fields, ...(fields.active !== undefined && { version: sql`${productVariants.version} + 1` }) })
					.where(eq(productVariants.id, variant.id)),
			);
		}
		statements.push(logStatement(db, actor, "import_csv", "varianta", variant.id, { sku, price, stock, ...fields }));
		try {
			await runBatch(db, statements);
			result.applied++;
		} catch (error) {
			if (!dbErrorText(error).includes("CHECK constraint")) throw error;
			fail("Stocul s-a schimbat după previzualizare. Previzualizează din nou fișierul.");
		}
	}
	return result;
}
