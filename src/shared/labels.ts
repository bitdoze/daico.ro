export const ORDER_STATUSES = [
	"asteapta_plata", "noua", "in_pregatire", "expediata", "livrata", "refuzata", "returnata", "anulata",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
	asteapta_plata: "Așteaptă plata",
	noua: "Primită",
	in_pregatire: "În pregătire",
	expediata: "Expediată",
	livrata: "Livrată",
	refuzata: "Refuzată la livrare",
	returnata: "Returnată",
	anulata: "Anulată",
};

export const PAYMENT_METHODS = ["ramburs", "transfer", "card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
	ramburs: "Ramburs (plată la livrare)",
	transfer: "Transfer bancar",
	card: "Card bancar",
};

export const PAYMENT_STATUSES = ["neplatita", "platita", "partial_rambursata", "rambursata"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
	neplatita: "Neplătită",
	platita: "Plătită",
	partial_rambursata: "Rambursată parțial",
	rambursata: "Rambursată",
};

export const RETURN_KINDS = ["retragere", "refuz", "schimb"] as const;
export type ReturnKind = (typeof RETURN_KINDS)[number];
export const RETURN_KIND_LABEL: Record<ReturnKind, string> = {
	retragere: "Retragere din contract",
	refuz: "Colet refuzat",
	schimb: "Schimb de mărime",
};

export const RETURN_STATUSES = ["primita", "receptionata", "verificata", "rambursata", "respinsa", "anulata"] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];
export const RETURN_STATUS_LABEL: Record<ReturnStatus, string> = {
	primita: "Cerere primită",
	receptionata: "Colet recepționat",
	verificata: "Produse verificate",
	rambursata: "Rambursată",
	respinsa: "Respinsă",
	anulata: "Anulată",
};

export const PRODUCT_STATUSES = ["draft", "active", "archived"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];
export const PRODUCT_STATUS_LABEL: Record<ProductStatus, string> = {
	draft: "Ciornă",
	active: "Publicat",
	archived: "Arhivat",
};

export const CATEGORY_KINDS = ["haine", "pantofi", "genti", "altele"] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const GENDERS = ["femei", "barbati", "unisex"] as const;
export type Gender = (typeof GENDERS)[number];
export const GENDER_LABEL: Record<Gender, string> = { femei: "Femei", barbati: "Bărbați", unisex: "Unisex" };

/** Typed product attributes per category kind (stored in products.attributes). */
export const ATTRIBUTE_FIELDS: Record<CategoryKind, { key: string; label: string }[]> = {
	haine: [
		{ key: "croiala", label: "Croială" },
		{ key: "elasticitate", label: "Elasticitate" },
		{ key: "lungime", label: "Lungime" },
	],
	pantofi: [
		{ key: "calapod", label: "Calapod" },
		{ key: "toc", label: "Înălțime toc" },
		{ key: "exterior", label: "Material exterior" },
		{ key: "interior", label: "Material interior" },
		{ key: "talpa", label: "Material talpă" },
	],
	genti: [
		{ key: "dimensiuni", label: "Dimensiuni (lățime × înălțime × adâncime)" },
		{ key: "curea", label: "Lungime curea" },
		{ key: "compartimente", label: "Compartimente" },
		{ key: "inchidere", label: "Închidere" },
	],
	altele: [],
};

export const COUNTIES = [
	"Alba", "Arad", "Argeș", "Bacău", "Bihor", "Bistrița-Năsăud", "Botoșani", "Brăila", "Brașov", "București",
	"Buzău", "Călărași", "Caraș-Severin", "Cluj", "Constanța", "Covasna", "Dâmbovița", "Dolj", "Galați",
	"Giurgiu", "Gorj", "Harghita", "Hunedoara", "Ialomița", "Iași", "Ilfov", "Maramureș", "Mehedinți", "Mureș",
	"Neamț", "Olt", "Prahova", "Sălaj", "Satu Mare", "Sibiu", "Suceava", "Teleorman", "Timiș", "Tulcea",
	"Vâlcea", "Vaslui", "Vrancea",
] as const;
