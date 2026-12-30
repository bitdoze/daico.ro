/**
 * D1 schema. Money columns are integer bani, timestamps are integer milliseconds (UTC).
 * Stock invariant lives in the database: reserved + unavailable <= on_hand, all >= 0.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import {
	CATEGORY_KINDS, GENDERS, ORDER_STATUSES, PAYMENT_METHODS, PAYMENT_STATUSES, PRODUCT_STATUSES,
	RETURN_KINDS, RETURN_STATUSES,
} from "../../shared/labels";

const id = () => integer("id").primaryKey({ autoIncrement: true });
const bool = (name: string) => integer(name, { mode: "boolean" });
const at = (name: string) => integer(name, { mode: "timestamp_ms" });
const now = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;
const createdAt = () => at("created_at").notNull().default(now);
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();

/* ---------------------------------------------------------------- Better Auth */

export const user = sqliteTable("user", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	email: text("email").notNull().unique(),
	emailVerified: bool("email_verified").notNull().default(false),
	image: text("image"),
	createdAt: createdAt(),
	updatedAt: at("updated_at").notNull().default(now),
	role: text("role").default("user"),
	banned: bool("banned").default(false),
	banReason: text("ban_reason"),
	banExpires: at("ban_expires"),
	twoFactorEnabled: bool("two_factor_enabled").default(false),
	phone: text("phone"),
});

export const session = sqliteTable(
	"session",
	{
		id: text("id").primaryKey(),
		expiresAt: at("expires_at").notNull(),
		token: text("token").notNull().unique(),
		createdAt: createdAt(),
		updatedAt: at("updated_at").notNull(),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
		impersonatedBy: text("impersonated_by"),
	},
	(t) => [index("session_user_idx").on(t.userId)],
);

export const account = sqliteTable(
	"account",
	{
		id: text("id").primaryKey(),
		accountId: text("account_id").notNull(),
		providerId: text("provider_id").notNull(),
		userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		idToken: text("id_token"),
		accessTokenExpiresAt: at("access_token_expires_at"),
		refreshTokenExpiresAt: at("refresh_token_expires_at"),
		scope: text("scope"),
		password: text("password"),
		createdAt: createdAt(),
		updatedAt: at("updated_at").notNull(),
	},
	(t) => [index("account_user_idx").on(t.userId)],
);

export const verification = sqliteTable(
	"verification",
	{
		id: text("id").primaryKey(),
		identifier: text("identifier").notNull(),
		value: text("value").notNull(),
		expiresAt: at("expires_at").notNull(),
		createdAt: createdAt(),
		updatedAt: at("updated_at").notNull().default(now),
	},
	(t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const twoFactor = sqliteTable(
	"two_factor",
	{
		id: text("id").primaryKey(),
		secret: text("secret").notNull(),
		backupCodes: text("backup_codes").notNull(),
		userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
		verified: bool("verified").default(true),
		failedVerificationCount: integer("failed_verification_count").default(0),
		lockedUntil: at("locked_until"),
	},
	(t) => [index("two_factor_user_idx").on(t.userId), index("two_factor_secret_idx").on(t.secret)],
);

export const rateLimit = sqliteTable("rate_limit", {
	id: text("id").primaryKey(),
	key: text("key").notNull().unique(),
	count: integer("count").notNull(),
	lastRequest: integer("last_request").notNull(),
});

/* ---------------------------------------------------------------- Catalog */

export const categories = sqliteTable(
	"categories",
	{
		id: id(),
		parentId: integer("parent_id"),
		name: text("name").notNull(),
		slug: text("slug").notNull(),
		kind: text("kind", { enum: CATEGORY_KINDS }).notNull().default("altele"),
		position: integer("position").notNull().default(0),
		description: text("description").notNull().default(""),
		seoTitle: text("seo_title"),
		seoDescription: text("seo_description"),
		imageKey: text("image_key"),
	},
	(t) => [
		uniqueIndex("categories_parent_slug").on(t.parentId, t.slug),
		uniqueIndex("categories_root_slug").on(t.slug).where(sql`parent_id IS NULL`),
	],
);

export const collections = sqliteTable("collections", {
	id: id(),
	name: text("name").notNull(),
	slug: text("slug").notNull().unique(),
	description: text("description").notNull().default(""),
	seoTitle: text("seo_title"),
	seoDescription: text("seo_description"),
	imageKey: text("image_key"),
	featured: bool("featured").notNull().default(false),
	position: integer("position").notNull().default(0),
});

export const suppliers = sqliteTable("suppliers", {
	id: id(),
	name: text("name").notNull(),
	contact: text("contact").notNull().default(""),
	reference: text("reference").notNull().default(""),
	notes: text("notes").notNull().default(""),
});

export const products = sqliteTable(
	"products",
	{
		id: id(),
		name: text("name").notNull(),
		slug: text("slug").notNull().unique(),
		brand: text("brand").notNull().default(""),
		categoryId: integer("category_id").notNull().references(() => categories.id),
		descriptionMd: text("description_md").notNull().default(""),
		descriptionHtml: text("description_html").notNull().default(""),
		status: text("status", { enum: PRODUCT_STATUSES }).notNull().default("draft"),
		publishedAt: at("published_at"),
		composition: text("composition").notNull().default(""),
		care: text("care").notNull().default(""),
		producerName: text("producer_name").notNull().default(""),
		producerContact: text("producer_contact").notNull().default(""),
		returnNote: text("return_note").notNull().default(""),
		noReturnAfterUnsealing: bool("no_return_after_unsealing").notNull().default(false),
		attributes: json<Record<string, string>>("attributes").notNull().default({}),
		gender: text("gender", { enum: GENDERS }).notNull().default("unisex"),
		ageGroup: text("age_group", { enum: ["adult", "copii"] }).notNull().default("adult"),
		seoTitle: text("seo_title"),
		seoDescription: text("seo_description"),
		searchText: text("search_text").notNull().default(""),
		createdAt: createdAt(),
		updatedAt: at("updated_at").notNull().default(now),
	},
	(t) => [index("products_category_idx").on(t.categoryId), index("products_status_idx").on(t.status, t.publishedAt)],
);

export const collectionProducts = sqliteTable(
	"collection_products",
	{
		collectionId: integer("collection_id").notNull().references(() => collections.id, { onDelete: "cascade" }),
		productId: integer("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
		position: integer("position").notNull().default(0),
	},
	(t) => [primaryKey({ columns: [t.collectionId, t.productId] })],
);

export const productVariants = sqliteTable(
	"product_variants",
	{
		id: id(),
		productId: integer("product_id").notNull().references(() => products.id),
		sku: text("sku").notNull().unique(),
		gtin: text("gtin"),
		mpn: text("mpn"),
		size: text("size").notNull().default(""),
		color: text("color").notNull().default(""),
		colorHex: text("color_hex"),
		price: integer("price").notNull(),
		/** Lowest price of the 30 days before the last reduction; null when not reduced. */
		compareAtPrice: integer("compare_at_price"),
		supplierId: integer("supplier_id").references(() => suppliers.id),
		costPrice: integer("cost_price"),
		weightG: integer("weight_g"),
		insoleMm: integer("insole_mm"),
		measurements: text("measurements").notNull().default(""),
		onHand: integer("on_hand").notNull().default(0),
		reserved: integer("reserved").notNull().default(0),
		unavailable: integer("unavailable").notNull().default(0),
		/** Bumped on every change that affects a checkout calculation. */
		version: integer("version").notNull().default(1),
		active: bool("active").notNull().default(true),
		position: integer("position").notNull().default(0),
	},
	(t) => [
		index("variants_product_idx").on(t.productId),
		check("variant_on_hand", sql`on_hand >= 0`),
		check("variant_reserved", sql`reserved >= 0`),
		check("variant_unavailable", sql`unavailable >= 0`),
		check("variant_no_oversell", sql`reserved + unavailable <= on_hand`),
		check("variant_price", sql`price > 0`),
	],
);

export const productImages = sqliteTable(
	"product_images",
	{
		id: id(),
		productId: integer("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
		/** Private bucket key of the uploaded original. */
		originalKey: text("original_key").notNull(),
		/** Public bucket key prefix; files are `${baseKey}-${width}.webp`. */
		baseKey: text("base_key").notNull(),
		widths: json<number[]>("widths").notNull(),
		alt: text("alt").notNull().default(""),
		color: text("color"),
		position: integer("position").notNull().default(0),
		width: integer("width").notNull(),
		height: integer("height").notNull(),
	},
	(t) => [index("images_product_idx").on(t.productId, t.position)],
);

export const priceHistory = sqliteTable(
	"price_history",
	{
		id: id(),
		variantId: integer("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
		price: integer("price").notNull(),
		at: at("at").notNull().default(now),
	},
	(t) => [index("price_history_variant_idx").on(t.variantId, t.at)],
);

export const stockMovements = sqliteTable(
	"stock_movements",
	{
		id: id(),
		variantId: integer("variant_id").notNull().references(() => productVariants.id),
		orderId: integer("order_id"),
		onHandDelta: integer("on_hand_delta").notNull().default(0),
		reservedDelta: integer("reserved_delta").notNull().default(0),
		unavailableDelta: integer("unavailable_delta").notNull().default(0),
		reason: text("reason").notNull(),
		note: text("note").notNull().default(""),
		actorId: text("actor_id"),
		createdAt: createdAt(),
	},
	(t) => [index("movements_variant_idx").on(t.variantId, t.createdAt), index("movements_order_idx").on(t.orderId)],
);

export const redirects = sqliteTable("redirects", {
	fromPath: text("from_path").primaryKey(),
	/** Null means the resource is gone (410). */
	toPath: text("to_path"),
	createdAt: createdAt(),
});

/* ---------------------------------------------------------------- Customers, carts */

export const carts = sqliteTable(
	"carts",
	{
		id: text("id").primaryKey(),
		userId: text("user_id").unique().references(() => user.id, { onDelete: "cascade" }),
		createdAt: createdAt(),
		updatedAt: at("updated_at").notNull().default(now),
	},
	(t) => [index("carts_updated_idx").on(t.updatedAt)],
);

export const cartItems = sqliteTable(
	"cart_items",
	{
		cartId: text("cart_id").notNull().references(() => carts.id, { onDelete: "cascade" }),
		variantId: integer("variant_id").notNull().references(() => productVariants.id, { onDelete: "cascade" }),
		qty: integer("qty").notNull(),
		addedAt: at("added_at").notNull().default(now),
	},
	(t) => [primaryKey({ columns: [t.cartId, t.variantId] }), check("cart_qty", sql`qty > 0`)],
);

export const addresses = sqliteTable(
	"addresses",
	{
		id: id(),
		userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
		label: text("label").notNull().default(""),
		name: text("name").notNull(),
		phone: text("phone").notNull(),
		county: text("county").notNull(),
		city: text("city").notNull(),
		street: text("street").notNull(),
		postalCode: text("postal_code").notNull().default(""),
		isDefault: bool("is_default").notNull().default(false),
	},
	(t) => [index("addresses_user_idx").on(t.userId)],
);

export const favorites = sqliteTable(
	"favorites",
	{
		userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
		productId: integer("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
		createdAt: createdAt(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.productId] })],
);

/* ---------------------------------------------------------------- Orders */

export type Address = {
	name: string;
	phone: string;
	county: string;
	city: string;
	street: string;
	postalCode: string;
};
export type Billing = Address & { company?: string; cui?: string; regCom?: string };

export const orders = sqliteTable(
	"orders",
	{
		id: id(),
		number: integer("number").notNull().unique(),
		idempotencyKey: text("idempotency_key").notNull().unique(),
		accessToken: text("access_token").notNull().unique(),
		accessTokenExpiresAt: at("access_token_expires_at").notNull(),
		accessTokenRevokedAt: at("access_token_revoked_at"),
		userId: text("user_id"),
		email: text("email").notNull(),
		phone: text("phone").notNull(),
		customerType: text("customer_type", { enum: ["pf", "pj"] }).notNull().default("pf"),
		billing: json<Billing>("billing").notNull(),
		shipping: json<Address>("shipping").notNull(),
		itemsTotal: integer("items_total").notNull(),
		discountTotal: integer("discount_total").notNull().default(0),
		shippingTotal: integer("shipping_total").notNull(),
		total: integer("total").notNull(),
		vatRate: integer("vat_rate").notNull().default(0),
		vatTotal: integer("vat_total").notNull().default(0),
		status: text("status", { enum: ORDER_STATUSES }).notNull(),
		paymentMethod: text("payment_method", { enum: PAYMENT_METHODS }).notNull(),
		paymentStatus: text("payment_status", { enum: PAYMENT_STATUSES }).notNull().default("neplatita"),
		discountCode: text("discount_code"),
		courier: text("courier"),
		awb: text("awb"),
		shippedAt: at("shipped_at"),
		deliveredAt: at("delivered_at"),
		termsVersion: text("terms_version").notNull(),
		termsAcceptedAt: at("terms_accepted_at").notNull(),
		/** Original order for a size exchange. */
		parentOrderId: integer("parent_order_id"),
		/** Set for unpaid transfer/card orders and exchanges; cron releases stock after it. */
		reservationExpiresAt: at("reservation_expires_at"),
		customerNote: text("customer_note").notNull().default(""),
		internalNote: text("internal_note").notNull().default(""),
		stripeSessionId: text("stripe_session_id"),
		createdAt: createdAt(),
		updatedAt: at("updated_at").notNull().default(now),
	},
	(t) => [
		index("orders_user_idx").on(t.userId),
		index("orders_email_idx").on(t.email),
		index("orders_status_idx").on(t.status, t.createdAt),
		index("orders_awb_idx").on(t.awb),
	],
);

export const orderItems = sqliteTable(
	"order_items",
	{
		id: id(),
		orderId: integer("order_id").notNull().references(() => orders.id),
		variantId: integer("variant_id").notNull().references(() => productVariants.id),
		productId: integer("product_id").notNull(),
		sku: text("sku").notNull(),
		name: text("name").notNull(),
		brand: text("brand").notNull().default(""),
		size: text("size").notNull().default(""),
		color: text("color").notNull().default(""),
		imageKey: text("image_key"),
		qty: integer("qty").notNull(),
		unitPrice: integer("unit_price").notNull(),
		/** Share of the order discount allocated to this whole line. */
		discountAllocated: integer("discount_allocated").notNull().default(0),
		vatRate: integer("vat_rate").notNull().default(0),
		unitCost: integer("unit_cost"),
		noReturnAfterUnsealing: bool("no_return_after_unsealing").notNull().default(false),
	},
	(t) => [index("order_items_order_idx").on(t.orderId), check("order_item_qty", sql`qty > 0`)],
);

export const orderEvents = sqliteTable(
	"order_events",
	{
		id: id(),
		orderId: integer("order_id").notNull().references(() => orders.id),
		seq: integer("seq").notNull(),
		type: text("type").notNull(),
		data: json<Record<string, unknown>>("data").notNull().default({}),
		actorId: text("actor_id"),
		actorName: text("actor_name"),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex("order_events_seq").on(t.orderId, t.seq)],
);

export const withdrawals = sqliteTable(
	"withdrawals",
	{
		id: id(),
		orderId: integer("order_id").notNull().references(() => orders.id),
		kind: text("kind", { enum: RETURN_KINDS }).notNull().default("retragere"),
		status: text("status", { enum: RETURN_STATUSES }).notNull().default("primita"),
		name: text("name").notNull(),
		email: text("email").notNull(),
		reason: text("reason").notNull().default(""),
		iban: text("iban"),
		/** Replacement order of a size exchange. */
		exchangeOrderId: integer("exchange_order_id"),
		/** Set when the confirmation email left the outbox. */
		confirmationSentAt: at("confirmation_sent_at"),
		refundDueAt: at("refund_due_at"),
		note: text("note").notNull().default(""),
		createdAt: createdAt(),
	},
	(t) => [index("withdrawals_order_idx").on(t.orderId), index("withdrawals_status_idx").on(t.status)],
);

export const withdrawalItems = sqliteTable(
	"withdrawal_items",
	{
		id: id(),
		withdrawalId: integer("withdrawal_id").notNull().references(() => withdrawals.id),
		orderItemId: integer("order_item_id").notNull().references(() => orderItems.id),
		qty: integer("qty").notNull(),
		received: integer("received").notNull().default(0),
		/** Checked and put back on sale. */
		accepted: integer("accepted").notNull().default(0),
		/** Checked and unsellable (stays unavailable until written off). */
		rejected: integer("rejected").notNull().default(0),
	},
	(t) => [
		index("withdrawal_items_w_idx").on(t.withdrawalId),
		check("withdrawal_qty", sql`qty > 0`),
		check("withdrawal_received", sql`received >= 0 AND received <= qty`),
		check("withdrawal_checked", sql`accepted >= 0 AND rejected >= 0 AND accepted + rejected <= received`),
	],
);

/* ---------------------------------------------------------------- Money */

export const discountCodes = sqliteTable(
	"discount_codes",
	{
		id: id(),
		code: text("code").notNull().unique(),
		type: text("type", { enum: ["percent", "amount"] }).notNull(),
		value: integer("value").notNull(),
		minSubtotal: integer("min_subtotal").notNull().default(0),
		startsAt: at("starts_at"),
		endsAt: at("ends_at"),
		maxUses: integer("max_uses"),
		usedCount: integer("used_count").notNull().default(0),
		active: bool("active").notNull().default(true),
		version: integer("version").notNull().default(1),
	},
	() => [check("discount_uses", sql`max_uses IS NULL OR used_count <= max_uses`)],
);

export const discountRedemptions = sqliteTable("discount_redemptions", {
	id: id(),
	codeId: integer("code_id").notNull().references(() => discountCodes.id),
	orderId: integer("order_id").notNull().unique().references(() => orders.id),
	amount: integer("amount").notNull(),
	createdAt: createdAt(),
});

export const payments = sqliteTable(
	"payments",
	{
		id: id(),
		orderId: integer("order_id").notNull().references(() => orders.id),
		method: text("method", { enum: PAYMENT_METHODS }).notNull(),
		amount: integer("amount").notNull(),
		reference: text("reference").notNull().default(""),
		receivedAt: at("received_at").notNull().default(now),
		/** Ramburs: when the courier paid us, and how much. */
		courierSettledAt: at("courier_settled_at"),
		courierSettledAmount: integer("courier_settled_amount"),
		createdAt: createdAt(),
	},
	(t) => [index("payments_order_idx").on(t.orderId), check("payment_amount", sql`amount >= 0`)],
);

export const stripeEvents = sqliteTable("stripe_events", {
	id: text("id").primaryKey(),
	type: text("type").notNull(),
	createdAt: createdAt(),
});

export const refunds = sqliteTable(
	"refunds",
	{
		id: id(),
		orderId: integer("order_id").notNull().references(() => orders.id),
		withdrawalId: integer("withdrawal_id"),
		operationKey: text("operation_key").notNull().unique(),
		productsAmount: integer("products_amount").notNull(),
		shippingAmount: integer("shipping_amount").notNull().default(0),
		amount: integer("amount").notNull(),
		method: text("method", { enum: ["transfer", "card", "numerar"] }).notNull(),
		status: text("status", { enum: ["in_curs", "efectuata", "esuata"] }).notNull().default("in_curs"),
		reference: text("reference").notNull().default(""),
		createdBy: text("created_by"),
		createdAt: createdAt(),
		completedAt: at("completed_at"),
	},
	(t) => [index("refunds_order_idx").on(t.orderId), check("refund_amount", sql`amount > 0`)],
);

export const invoices = sqliteTable(
	"invoices",
	{
		id: id(),
		orderId: integer("order_id").notNull().references(() => orders.id),
		kind: text("kind", { enum: ["factura", "storno"] }).notNull(),
		relatedInvoiceId: integer("related_invoice_id"),
		series: text("series").notNull(),
		number: text("number").notNull(),
		issuedAt: at("issued_at").notNull(),
		amount: integer("amount").notNull(),
		pdfKey: text("pdf_key").notNull(),
		createdAt: createdAt(),
	},
	(t) => [index("invoices_order_idx").on(t.orderId)],
);

/* ---------------------------------------------------------------- Operations */

export const settings = sqliteTable("settings", {
	key: text("key").primaryKey(),
	value: json<unknown>("value").notNull(),
	version: integer("version").notNull().default(1),
});

export const adminLog = sqliteTable(
	"admin_log",
	{
		id: id(),
		actorId: text("actor_id"),
		actorName: text("actor_name").notNull().default(""),
		action: text("action").notNull(),
		entity: text("entity").notNull(),
		entityId: text("entity_id").notNull().default(""),
		details: json<Record<string, unknown>>("details").notNull().default({}),
		createdAt: createdAt(),
	},
	(t) => [index("admin_log_created_idx").on(t.createdAt)],
);

export const emailOutbox = sqliteTable(
	"email_outbox",
	{
		id: id(),
		/** `${event}:${recipient}`; a repeated event never sends twice. */
		eventKey: text("event_key").notNull().unique(),
		recipient: text("recipient").notNull(),
		type: text("type").notNull(),
		subject: text("subject").notNull(),
		html: text("html").notNull(),
		body: text("body").notNull(),
		/** 1 = legally required (withdrawal confirmation). */
		priority: integer("priority").notNull().default(0),
		orderId: integer("order_id"),
		attempts: integer("attempts").notNull().default(0),
		nextAttemptAt: at("next_attempt_at").notNull().default(now),
		lockedUntil: at("locked_until"),
		sentAt: at("sent_at"),
		failedAt: at("failed_at"),
		lastError: text("last_error"),
		createdAt: createdAt(),
	},
	(t) => [index("outbox_pending_idx").on(t.sentAt, t.failedAt, t.nextAttemptAt)],
);
