import { defineAction } from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";
import { requireAdmin } from "../server/auth/guards";
import { getDb } from "../server/env";
import * as catalog from "../server/services/catalog-admin";
import { applyImport, previewImport, type ImportChange } from "../server/services/csv";
import { DomainError } from "../server/services/errors";
import { deleteImage, storeImage, type StoredImage } from "../server/services/images";
import * as service from "../server/services/products";
import { ATTRIBUTE_FIELDS, CATEGORY_KINDS, GENDERS, PRODUCT_STATUSES } from "../shared/labels";
import { parseLei } from "../shared/format";
import { run } from "./util";

/* Form values arrive as strings, empty or missing when not filled in. */
const text = (max = 200) =>
	z.string().nullish().transform((v) => v?.trim() ?? "").pipe(z.string().max(max, `Cel mult ${max} de caractere.`));
const required = (max = 200) => text(max).pipe(z.string().min(1, "Completează acest câmp."));
const id = z.coerce.number().int().positive();
const optionalId = text().transform((v) => (v ? Number(v) : null)).pipe(z.number().int().positive().nullable());
const optionalInt = text().transform((v, ctx) => {
	if (!v) return null;
	if (/^\d{1,7}$/.test(v)) return Number(v);
	ctx.addIssue({ code: "custom", message: "Scrie un număr întreg." });
	return z.NEVER;
});
const signedInt = text().transform((v, ctx) => {
	if (!v) return 0;
	if (/^[+-]?\d{1,6}$/.test(v)) return Number(v);
	ctx.addIssue({ code: "custom", message: "Scrie un număr întreg, de exemplu +3 sau -1." });
	return z.NEVER;
});
const optionalMoney = text().transform((v, ctx) => {
	if (!v) return null;
	const bani = parseLei(v);
	if (bani !== null) return bani;
	ctx.addIssue({ code: "custom", message: "Scrie o sumă în lei, de exemplu 199,99." });
	return z.NEVER;
});
const money = optionalMoney.pipe(z.number("Completează prețul.").positive("Prețul trebuie să fie mai mare decât zero."));
const hex = text().pipe(z.string().regex(/^(#[0-9a-fA-F]{6})?$/, "Culoarea este de forma #1a2b3c."));

const attributeKeys = Object.values(ATTRIBUTE_FIELDS).flatMap((fields) => fields.map((f) => f.key));
const attributeShape = Object.fromEntries(attributeKeys.map((key) => [`attr_${key}`, text(300)])) as Record<
	string,
	ReturnType<typeof text>
>;

async function eraseImage(image: Pick<StoredImage, "originalKey" | "baseKey" | "widths">) {
	await deleteImage(env, image);
}

export const adminCatalog = {
	saveProduct: defineAction({
		accept: "form",
		input: z.object({
			id: optionalId,
			name: required(150),
			slug: text(100),
			brand: text(80),
			categoryId: z.coerce.number("Alege o categorie.").int().positive("Alege o categorie."),
			descriptionMd: text(20000),
			composition: text(1000),
			care: text(1000),
			producerName: text(200),
			producerContact: text(400),
			returnNote: text(600),
			noReturnAfterUnsealing: z.boolean(),
			gender: z.enum(GENDERS),
			ageGroup: z.enum(["adult", "copii"]),
			seoTitle: text(70),
			seoDescription: text(170),
			...attributeShape,
		}),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			const { id: productId, ...rest } = input;
			const values: Record<string, unknown> = rest;
			const attributes: Record<string, string> = {};
			for (const key of attributeKeys) {
				const value = values[`attr_${key}`];
				delete values[`attr_${key}`];
				if (typeof value === "string" && value) attributes[key] = value;
			}
			const product = { ...rest, attributes };
			return run(async () => {
				if (!productId) return { id: await service.createProduct(getDb(), product, actor) };
				await service.updateProduct(getDb(), productId, product, actor);
				return { id: productId };
			});
		},
	}),

	setStatus: defineAction({
		accept: "form",
		input: z.object({ id, status: z.enum(PRODUCT_STATUSES) }),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			await run(() => service.setProductStatus(getDb(), input.id, input.status, actor));
			return input;
		},
	}),

	duplicate: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			return { id: await run(() => service.duplicateProduct(getDb(), input.id, actor)) };
		},
	}),

	previewMarkdown: defineAction({
		input: z.object({ markdown: z.string().max(20000) }),
		handler: (input, context) => {
			requireAdmin(context.locals);
			return { html: service.renderMarkdown(input.markdown) };
		},
	}),

	generateVariants: defineAction({
		accept: "form",
		input: z.object({
			productId: id,
			colors: text(2000),
			size: z.array(z.string().max(20)),
			sizesExtra: text(500),
			price: money,
			costPrice: optionalMoney,
			supplierId: optionalId,
		}),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			// One colour per line, with an optional swatch: "Negru #111111".
			const colors = input.colors
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean)
				.map((line) => {
					const swatch = line.match(/#[0-9a-fA-F]{6}$/)?.[0] ?? null;
					return { color: line.replace(/#[0-9a-fA-F]{6}$/, "").trim(), hex: swatch };
				});
			const extra = input.sizesExtra.split(/[;\n]|,\s+/).map((s) => s.trim()).filter(Boolean);
			const sizes = [...new Set([...input.size, ...extra])];
			const added = await run(() =>
				service.generateVariants(getDb(), input.productId, { ...input, colors, sizes }, actor),
			);
			return { added };
		},
	}),

	saveVariant: defineAction({
		accept: "form",
		input: z.object({
			id,
			price: money,
			costPrice: optionalMoney,
			supplierId: optionalId,
			gtin: text(14).pipe(z.string().regex(/^(\d{8}|\d{12,14})?$/, "GTIN/EAN are 8, 12, 13 sau 14 cifre.")),
			mpn: text(70),
			colorHex: hex,
			weightG: optionalInt,
			insoleMm: optionalInt,
			measurements: text(500),
			active: z.boolean(),
		}),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			const { id: variantId, ...values } = input;
			await run(() => service.updateVariant(getDb(), variantId, { ...values, colorHex: values.colorHex || null }, actor));
			return { id: variantId };
		},
	}),

	adjustStock: defineAction({
		accept: "form",
		input: z.object({ variantId: id, delta: signedInt, writeOff: signedInt, note: text(200) }),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			const { variantId, ...change } = input;
			await run(() => catalog.correctStock(getDb(), variantId, change, actor));
			return { variantId };
		},
	}),

	updateImage: defineAction({
		input: z.object({ id, alt: z.string().trim().max(200), color: z.string().max(60).nullable() }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			await run(() => service.updateProductImage(getDb(), input.id, { alt: input.alt, color: input.color || null }));
		},
	}),

	reorderImages: defineAction({
		input: z.object({ productId: id, ids: z.array(id).max(100) }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			await run(() => service.reorderImages(getDb(), input.productId, input.ids));
		},
	}),

	deleteImage: defineAction({
		input: z.object({ id }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			const orphan = await run(() => service.removeProductImage(getDb(), input.id));
			if (orphan) await eraseImage(orphan);
		},
	}),

	uploadListingImage: defineAction({
		accept: "form",
		input: z.object({ target: z.enum(["category", "collection"]), id, file: z.instanceof(File, { message: "Alege o imagine." }) }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			await run(async () => {
				const stored = await storeImage(env, input.file, input.target === "category" ? "cat" : "col");
				const { previous } = await catalog.setListingImage(getDb(), input.target, input.id, stored);
				if (previous) {
					const [baseKey, list] = previous.split("|");
					const widths = (list ?? "").split(",").map(Number).filter((w) => w > 0);
					if (baseKey && widths.length) await deleteImage(env, { originalKey: `originals/${baseKey}.jpg`, baseKey, widths });
				}
			});
		},
	}),

	removeListingImage: defineAction({
		accept: "form",
		input: z.object({ target: z.enum(["category", "collection"]), id }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			await run(() => catalog.setListingImage(getDb(), input.target, input.id, null));
		},
	}),

	saveCategory: defineAction({
		accept: "form",
		input: z.object({
			id: optionalId,
			name: required(60),
			slug: text(60),
			parentId: optionalId,
			kind: z.enum(CATEGORY_KINDS),
			position: signedInt,
			description: text(2000),
			seoTitle: text(70),
			seoDescription: text(170),
		}),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			const { id: categoryId, ...values } = input;
			return { id: await run(() => catalog.saveCategory(getDb(), categoryId, values, actor)) };
		},
	}),

	deleteCategory: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			await run(() => catalog.deleteCategory(getDb(), input.id, actor));
		},
	}),

	saveCollection: defineAction({
		accept: "form",
		input: z.object({
			id: optionalId,
			name: required(80),
			slug: text(80),
			description: text(2000),
			seoTitle: text(70),
			seoDescription: text(170),
			featured: z.boolean(),
			position: signedInt,
		}),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			const { id: collectionId, ...values } = input;
			return { id: await run(() => catalog.saveCollection(getDb(), collectionId, values)) };
		},
	}),

	deleteCollection: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			await run(() => catalog.deleteCollection(getDb(), input.id, actor));
		},
	}),

	collectionProduct: defineAction({
		accept: "form",
		input: z.object({ collectionId: id, productId: id, op: z.enum(["add", "remove", "up", "down"]) }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			await run(() => catalog.changeCollectionProduct(getDb(), input.collectionId, input.productId, input.op));
			return input;
		},
	}),

	saveSupplier: defineAction({
		accept: "form",
		input: z.object({ id: optionalId, name: required(120), contact: text(400), reference: text(120), notes: text(2000) }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			const { id: supplierId, ...values } = input;
			await run(() => catalog.saveSupplier(getDb(), supplierId, values));
		},
	}),

	deleteSupplier: defineAction({
		accept: "form",
		input: z.object({ id }),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			await run(() => catalog.deleteSupplier(getDb(), input.id, actor));
		},
	}),

	saveDiscount: defineAction({
		accept: "form",
		input: z.object({
			id: optionalId,
			code: required(30),
			type: z.enum(["percent", "amount"]),
			value: required(12),
			minSubtotal: optionalMoney,
			startsOn: text().pipe(z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Dată invalidă.")),
			endsOn: text().pipe(z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Dată invalidă.")),
			maxUses: optionalInt,
			active: z.boolean(),
		}),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			const { id: codeId, ...rest } = input;
			// "amount" is typed in lei, "percent" as a whole number.
			const value = rest.type === "amount" ? (parseLei(rest.value) ?? 0) : Number(rest.value.replace("%", ""));
			await run(() =>
				catalog.saveDiscount(getDb(), codeId, { ...rest, value, minSubtotal: rest.minSubtotal ?? 0 }, actor),
			);
		},
	}),

	importPreview: defineAction({
		accept: "form",
		input: z.object({ file: z.instanceof(File, { message: "Alege un fișier CSV." }) }),
		handler: async (input, context) => {
			requireAdmin(context.locals);
			return run(async () => {
				if (input.file.size > 900_000) throw new DomainError("invalid", "Fișierul CSV trebuie să aibă sub 900 KB.");
				return previewImport(getDb(), await input.file.text());
			});
		},
	}),

	importApply: defineAction({
		accept: "form",
		input: z.object({ changes: z.string() }),
		handler: async (input, context) => {
			const actor = requireAdmin(context.locals);
			return run(async () => {
				const amount = z.number().int().nonnegative();
				const parsed = z
					.array(
						z.strictObject({
							line: amount,
							sku: z.string(),
							price: amount.positive().optional(),
							costPrice: amount.nullable().optional(),
							gtin: z.string().nullable().optional(),
							mpn: z.string().nullable().optional(),
							weightG: amount.nullable().optional(),
							insoleMm: amount.nullable().optional(),
							measurements: z.string().optional(),
							active: z.boolean().optional(),
							stock: z.object({ seen: amount, target: amount }).optional(),
						}),
					)
					.safeParse(JSON.parse(input.changes));
				if (!parsed.success) throw new DomainError("invalid", "Previzualizarea nu mai este validă. Încarcă din nou fișierul.");
				const changes: ImportChange[] = parsed.data;
				return applyImport(getDb(), changes, actor);
			});
		},
	}),
};
