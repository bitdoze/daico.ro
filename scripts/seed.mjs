#!/usr/bin/env node
/**
 * Seeds the local D1 database with a demo catalog: categories, 28 products with variants and stock,
 * collections, suppliers, discount codes and settings. Photos are uploaded through the running dev
 * server (it processes them with the Images binding); pass the admin session cookie to include them.
 *
 *   npm run db:migrate
 *   npx astro dev                     # terminal 1
 *   npm run seed -- --fresh           # terminal 2 (content only)
 *   SEED_COOKIE="better-auth.session_token=…" npm run seed -- --fresh   # also uploads photos
 *
 * The cookie is the request Cookie header of a signed-in admin (DevTools → Network → any /admin request).
 * Photos are Unsplash stand-ins, listed in scripts/seed-data.mjs; replace them with real photos before launch.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	CATEGORIES,
	CLOTHES_SIZES,
	COLLECTIONS,
	DISCOUNTS,
	PRODUCTS,
	SUPPLIERS,
	garmentMeasurements,
	INSOLE_MM,
} from "./seed-data.mjs";

const LOCAL_DATABASE_ID = "d41c0000-0000-4000-8000-000000000001";
const BASE = process.env.SEED_URL ?? "http://localhost:4321";
const COOKIE = process.env.SEED_COOKIE ?? "";
const args = process.argv.slice(2);
const FRESH = args.includes("--fresh");
const NO_IMAGES = args.includes("--no-images") || !COOKIE;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PHOTO_CACHE = join(tmpdir(), "daico-seed-photos");
const DAY = 86_400_000;

/* ------------------------------------------------------------------ SQL */

const sqlValue = (value) => {
	if (value === null || value === undefined) return "NULL";
	if (typeof value === "number") return String(value);
	if (typeof value === "boolean") return value ? "1" : "0";
	return `'${String(value).replaceAll("'", "''")}'`;
};
const row = (values) => `(${values.map(sqlValue).join(", ")})`;

function d1Raw(statement) {
	const body = JSON.stringify({ sql: statement, params: [] });
	let output;
	try {
		output = execFileSync("npx", ["cf", "d1", "raw", LOCAL_DATABASE_ID, "--local", "--body", body], {
			cwd: ROOT,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch (error) {
		const detail = [error.stderr, error.stdout].filter(Boolean).join("\n").trim();
		throw new Error(`cf d1 raw failed: ${detail.slice(0, 800) || error.message}`);
	}
	const parsed = JSON.parse(output);
	const failed = parsed.find((r) => !r?.success);
	if (failed) throw new Error(`SQL failed: ${JSON.stringify(failed).slice(0, 500)}`);
	return parsed;
}

function d1Query(statement) {
	const parsed = d1Raw(statement);
	return parsed.flatMap((r) => {
		const columns = r.results?.columns ?? [];
		return (r.results?.rows ?? []).map((values) => Object.fromEntries(columns.map((name, i) => [name, values[i]])));
	});
}

/** Runs the statements in batches so no single argument gets too large. */
function run(statements) {
	const batchSize = 60_000;
	let batch = [];
	let size = 0;
	const flush = () => {
		if (!batch.length) return;
		d1Raw(batch.join(";\n") + ";");
		batch = [];
		size = 0;
	};
	for (const statement of statements) {
		if (size + statement.length > batchSize) flush();
		batch.push(statement);
		size += statement.length + 1;
	}
	flush();
}

/* ------------------------------------------------------------------ helpers */

const normalizeSearch = (text) =>
	text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

function markdownToHtml(md) {
	const paragraphs = md.trim().split(/\n{2,}/);
	return paragraphs
		.map((block) => {
			const lines = block.split("\n").map((l) => l.trim());
			if (lines.every((l) => l.startsWith("- "))) {
				return `<ul>${lines.map((l) => `<li>${escapeHtml(l.slice(2))}</li>`).join("")}</ul>`;
			}
			return `<p>${lines.map(escapeHtml).join("<br>")}</p>`;
		})
		.join("\n");
}
const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const hash = (text) => {
	let h = 7;
	for (const ch of text) h = (h * 31 + ch.codePointAt(0)) % 100_003;
	return h;
};

const colorCode = (name) =>
	normalizeSearch(name)
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "")
		.slice(0, 4) || "COL";

/* ------------------------------------------------------------------ plan */

const now = Date.now();
const products = PRODUCTS.map((raw, index) => {
	const colors = raw.colors ?? [raw.color];
	const variants = [];
	for (const [colorIndex, color] of colors.entries()) {
		for (const [sizeIndex, size] of raw.sizes.entries()) {
			const sku =
				colors.length > 1 ? `${raw.code}-${colorCode(color.name)}-${size}` : `${raw.code}-${size}`;
			const soldOut = (raw.soldOut ?? []).includes(`${color.name}|${size}`) || (raw.soldOut ?? []).includes(size);
			let stock = soldOut ? 0 : 3 + (hash(sku) % 6);
			if (sku === "DC-PAN-002-43") stock = 1;
			const measurements =
				raw.measureMap?.[size] ??
				(raw.kind === "haine" && CLOTHES_SIZES.includes(size)
					? garmentMeasurements(raw.lengthCm ?? 70)[size]
					: "");
			variants.push({
				sku,
				size,
				color: colors.length > 1 || raw.color ? color.name : "",
				colorHex: color.hex,
				price: raw.price,
				compareAt: raw.compareAt ?? null,
				stock,
				measurements,
				insoleMm: raw.kind === "pantofi" ? INSOLE_MM[size] : null,
				position: colorIndex * 100 + sizeIndex,
			});
		}
	}
	return {
		raw,
		index,
		colors,
		variants,
		publishedAt: now - Math.round(index * 1.4 * DAY),
	};
});

/* ------------------------------------------------------------------ SQL build */

const statements = [];
if (FRESH) {
	for (const table of [
		"collection_products",
		"price_history",
		"stock_movements",
		"product_images",
		"product_variants",
		"products",
		"collections",
		"categories",
		"suppliers",
		"discount_redemptions",
		"discount_codes",
	]) {
		statements.push(`DELETE FROM ${table}`);
	}
} else {
	const existing = d1Query("SELECT (SELECT COUNT(*) FROM categories) AS c, (SELECT COUNT(*) FROM products) AS p");
	if (existing[0]?.c > 0 || existing[0]?.p > 0) {
		console.error("Baza de date are deja date în catalog. Rulează cu --fresh ca să resetez catalogul.");
		process.exit(1);
	}
}

// Categories: roots then children.
const categoryIds = new Map();
let nextCategoryId = 1;
const rootIds = [];
for (const root of CATEGORIES) {
	const id = nextCategoryId++;
	categoryIds.set(root.slug, id);
	rootIds.push({ root, id });
	statements.push(
		`INSERT INTO categories (id, parent_id, name, slug, kind, position, description) VALUES ${row([id, null, root.name, root.slug, root.kind, root.position, root.description])}`,
	);
}
for (const { root, id: parentId } of rootIds) {
	let position = 1;
	for (const child of root.children) {
		const id = nextCategoryId++;
		categoryIds.set(child.slug, id);
		statements.push(
			`INSERT INTO categories (id, parent_id, name, slug, kind, position, description) VALUES ${row([id, parentId, child.name, child.slug, root.kind, position++, ""])}`,
		);
	}
}

// Collections.
const collectionIds = new Map();
for (const [i, collection] of COLLECTIONS.entries()) {
	const id = i + 1;
	collectionIds.set(collection.slug, id);
	statements.push(
		`INSERT INTO collections (id, name, slug, description, featured, position) VALUES ${row([id, collection.name, collection.slug, collection.description, collection.featured, collection.position])}`,
	);
}

// Suppliers.
for (const [i, supplier] of SUPPLIERS.entries()) {
	statements.push(
		`INSERT INTO suppliers (id, name, contact, reference, notes) VALUES ${row([i + 1, supplier.name, supplier.contact, supplier.reference, supplier.notes])}`,
	);
}

// Discount codes.
for (const discount of DISCOUNTS) {
	statements.push(
		`INSERT INTO discount_codes (code, type, value, min_subtotal, max_uses, active) VALUES ${row([discount.code, discount.type, discount.value, discount.minSubtotal, discount.maxUses, discount.active])}`,
	);
}

// Products, variants, price history and initial stock movements.
const productIds = new Map();
let nextVariantId = 1;
let nextMovementId = 1;
let nextPriceHistoryId = 1;
for (const product of products) {
	const { raw } = product;
	const productId = product.index + 1;
	productIds.set(raw.code, productId);
	const categoryId = categoryIds.get(raw.category);
	if (!categoryId) throw new Error(`Categorie necunoscută: ${raw.category}`);
	const html = markdownToHtml(raw.descriptionMd);
	const searchText = normalizeSearch(
		[raw.name, raw.brand, raw.category, ...product.colors.map((c) => c.name)].join(" "),
	);
	const producer = raw.producer ?? { name: "Atelier Textil Nord S.R.L.", contact: "Str. Exemplu, Cluj-Napoca · contact@example.com" };
	statements.push(
		`INSERT INTO products (id, name, slug, brand, category_id, description_md, description_html, status, published_at, composition, care, producer_name, producer_contact, return_note, no_return_after_unsealing, attributes, gender, age_group, seo_title, seo_description, search_text, created_at, updated_at) VALUES ${row([
			productId,
			raw.name,
			raw.slug,
			raw.brand,
			categoryId,
			raw.descriptionMd,
			html,
			"active",
			product.publishedAt,
			raw.composition,
			raw.care,
			producer.name,
			producer.contact,
			raw.returnNote ?? "",
			raw.noReturnAfterUnsealing ?? false,
			JSON.stringify(raw.attributes ?? {}),
			raw.gender,
			"adult",
			null,
			null,
			searchText,
			product.publishedAt,
			product.publishedAt,
		])}`,
	);
	for (const variant of product.variants) {
		const variantId = nextVariantId++;
		statements.push(
			`INSERT INTO product_variants (id, product_id, sku, size, color, color_hex, price, compare_at_price, on_hand, reserved, unavailable, version, active, position, insole_mm, measurements) VALUES ${row([
				variantId,
				productId,
				variant.sku,
				variant.size,
				variant.color,
				variant.colorHex,
				variant.price,
				variant.compareAt,
				variant.stock,
				0,
				0,
				1,
				true,
				variant.position,
				variant.insoleMm,
				variant.measurements,
			])}`,
		);
		if (variant.compareAt) {
			statements.push(
				`INSERT INTO price_history (id, variant_id, price, at) VALUES ${row([nextPriceHistoryId++, variantId, variant.compareAt, now - 40 * DAY])}`,
			);
			statements.push(
				`INSERT INTO price_history (id, variant_id, price, at) VALUES ${row([nextPriceHistoryId++, variantId, variant.price, now - 5 * DAY])}`,
			);
		} else {
			statements.push(
				`INSERT INTO price_history (id, variant_id, price, at) VALUES ${row([nextPriceHistoryId++, variantId, variant.price, product.publishedAt])}`,
			);
		}
		if (variant.stock > 0) {
			statements.push(
				`INSERT INTO stock_movements (id, variant_id, on_hand_delta, reserved_delta, unavailable_delta, reason, note, created_at) VALUES ${row([
					nextMovementId++,
					variantId,
					variant.stock,
					0,
					0,
					"corectie",
					"Stoc inițial (seed)",
					product.publishedAt,
				])}`,
			);
		}
	}
}

// Collection contents.
for (const collection of COLLECTIONS) {
	const collectionId = collectionIds.get(collection.slug);
	collection.products.forEach((code, position) => {
		const productId = productIds.get(code);
		if (!productId) throw new Error(`Produs necunoscut în colecție: ${code}`);
		statements.push(
			`INSERT INTO collection_products (collection_id, product_id, position) VALUES ${row([collectionId, productId, position])}`,
		);
	});
}

// Shop settings: company placeholders (clearly marked demo values) and description shown on the home page.
const settings = {
	company: {
		name: "Daico Retail S.R.L. (date demo)",
		cui: "RO00000000",
		regCom: "J40/0000/2026",
		address: "Str. Franceză, Sector 3, București",
		phone: "021 000 0000",
		email: "contact@daico.ro",
		iban: "RO49AAAA1B31007593840000",
		bank: "Banca demo",
	},
	vat: { payer: false, rate: 21 },
	shipping: { fee: 1999, freeThreshold: 30000, estimate: "1–3 zile lucrătoare" },
	returns: { address: "Daico Retail S.R.L., Str. Franceză, Sector 3, București", exchangeDays: 14 },
	checkout: { paused: false, pauseMessage: "", bankTransfer: true, transferDays: 3, phoneConfirmAbove: 80000 },
	stock: { lowThreshold: 2 },
	home: {
		announcement: "Livrare gratuită peste 300 lei · Retur în 14 zile",
		heroTitle: "Haine, pantofi și genți pentru iarnă",
		heroText: "Paltoane, ghete și genți încăpătoare, cu măsurători reale pe fiecare mărime și retur simplu în 14 zile.",
		heroCtaLabel: "Vezi noutățile",
		heroCtaHref: "/noutati",
		heroImage: "/images/hero.webp",
		heroImageMobile: "/images/hero-mobile.webp",
		heroAlt: "Ținută de iarnă din colecția daico",
	},
};
statements.push(
	`INSERT INTO settings (key, value, version) VALUES ('shop', ${sqlValue(JSON.stringify(settings))}, 1) ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = settings.version + 1`,
);

console.log(`Scriu în D1: ${CATEGORIES.length} categorii, ${products.length} produse, ${nextVariantId - 1} variante, ${COLLECTIONS.length} colecții…`);
run(statements);
console.log("Catalog salvat.");

/* ------------------------------------------------------------------ photos */

if (NO_IMAGES) {
	if (!COOKIE) console.log("Fotografiile nu au fost încărcate (lipsește SEED_COOKIE). Rulează din nou cu SEED_COOKIE ca să le încarci.");
	else console.log("Fotografiile au fost sărite (--no-images).");
	process.exit(0);
}

async function download(photoId) {
	if (!existsSync(PHOTO_CACHE)) mkdirSync(PHOTO_CACHE, { recursive: true });
	const file = join(PHOTO_CACHE, `${photoId}.jpg`);
	if (!existsSync(file)) {
		const response = await fetch(`https://images.unsplash.com/${photoId}?w=1200&q=80&fit=max`);
		if (!response.ok) throw new Error(`Descărcare eșuată pentru ${photoId}: ${response.status}`);
		writeFileSync(file, Buffer.from(await response.arrayBuffer()));
	}
	return readFileSync(file);
}

async function postMultipart(path, fields, files) {
	const form = new FormData();
	for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
	for (const [key, buffer, type] of files) form.append(key, new Blob([buffer], { type }), "photo.jpg");
	const response = await fetch(`${BASE}${path}`, {
		method: "POST",
		headers: { cookie: COOKIE, referer: `${BASE}/admin` },
		body: form,
		redirect: "manual",
	});
	return response;
}

async function uploadProductPhotos() {
	let uploaded = 0;
	let failed = 0;
	const concurrency = 4;
	const queue = [];
	for (const product of products) {
		const { raw } = product;
		const productId = productIds.get(raw.code);
		for (const [index, photoId] of raw.photos.entries()) {
			queue.push({ productId, raw, photoId, index });
		}
	}
	let cursor = 0;
	async function worker() {
		while (cursor < queue.length) {
			const item = queue[cursor++];
			try {
				const buffer = await download(item.photoId);
				const response = await postMultipart(
					"/api/admin/upload",
					{ productId: item.productId, color: productColor(item.raw) },
					[["file", buffer, "image/jpeg"]],
				);
				if (!response.ok) {
					failed++;
					console.error(`upload ${item.raw.code} #${item.index + 1}: HTTP ${response.status} ${(await response.text()).slice(0, 160)}`);
				} else {
					uploaded++;
					process.stdout.write(`\rFotografii produse: ${uploaded + failed}/${queue.length}`);
				}
			} catch (error) {
				failed++;
				console.error(`upload ${item.raw.code}:`, error.message);
			}
		}
	}
	await Promise.all(Array.from({ length: concurrency }, worker));
	process.stdout.write("\n");
	if (failed) console.warn(`${failed} fotografii nu s-au încărcat.`);
}

function productColor(raw) {
	const first = raw.colors?.[0] ?? raw.color;
	return first?.name ?? "";
}

async function uploadListingImages() {
	for (const root of CATEGORIES) {
		const id = categoryIds.get(root.slug);
		if (!root.image) continue;
		const response = await postMultipart(
			`/admin/categorii?edit=${id}&_action=adminCatalog.uploadListingImage`,
			{ target: "category", id },
			[["file", await download(root.image), "image/jpeg"]],
		);
		console.log(`Categorie ${root.name}: imagine ${response.status < 400 ? "salvată" : `eșuată (${response.status})`}`);
	}
	for (const collection of COLLECTIONS) {
		if (!collection.image) continue;
		const id = collectionIds.get(collection.slug);
		const response = await postMultipart(
			`/admin/colectii/${id}?_action=adminCatalog.uploadListingImage`,
			{ target: "collection", id },
			[["file", await download(collection.image), "image/jpeg"]],
		);
		console.log(`Colecție ${collection.name}: imagine ${response.status < 400 ? "salvată" : `eșuată (${response.status})`}`);
	}
}

try {
	await uploadProductPhotos();
	await uploadListingImages();
	const counts = d1Query(
		"SELECT (SELECT COUNT(*) FROM product_images) AS photos, (SELECT COUNT(*) FROM categories WHERE image_key IS NOT NULL) AS categories, (SELECT COUNT(*) FROM collections WHERE image_key IS NOT NULL) AS collections",
	)[0];
	console.log(`Gata. Fotografii în catalog: ${counts.photos}, categorii cu imagine: ${counts.categories}, colecții cu imagine: ${counts.collections}.`);
} catch (error) {
	console.error("Încărcarea fotografiilor a eșuat:", error.message);
	process.exit(1);
}
