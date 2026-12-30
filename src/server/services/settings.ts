import { eq, sql } from "drizzle-orm";
import type { DB } from "../db";
import { settings } from "../db/schema";

export type ShopSettings = {
	company: {
		name: string;
		cui: string;
		regCom: string;
		address: string;
		phone: string;
		email: string;
		iban: string;
		bank: string;
	};
	vat: { payer: boolean; rate: number };
	shipping: { fee: number; freeThreshold: number | null; estimate: string };
	returns: { address: string; exchangeDays: number };
	checkout: {
		paused: boolean;
		pauseMessage: string;
		bankTransfer: boolean;
		transferDays: number;
		/** Orders above this are confirmed by phone before shipping. */
		phoneConfirmAbove: number | null;
	};
	stock: { lowThreshold: number };
	home: {
		announcement: string;
		heroTitle: string;
		heroText: string;
		heroCtaLabel: string;
		heroCtaHref: string;
		heroImage: string;
		heroImageMobile: string;
		heroAlt: string;
	};
};

export const DEFAULT_SETTINGS: ShopSettings = {
	company: {
		name: "Daico (date de completat în admin)",
		cui: "",
		regCom: "",
		address: "",
		phone: "",
		email: "contact@daico.ro",
		iban: "",
		bank: "",
	},
	vat: { payer: false, rate: 21 },
	shipping: { fee: 1999, freeThreshold: 30000, estimate: "1–3 zile lucrătoare" },
	returns: { address: "", exchangeDays: 14 },
	checkout: { paused: false, pauseMessage: "", bankTransfer: false, transferDays: 3, phoneConfirmAbove: 80000 },
	stock: { lowThreshold: 2 },
	home: {
		announcement: "Livrare gratuită peste 300 lei · Retur în 14 zile",
		heroTitle: "Haine, pantofi și genți pentru iarnă",
		heroText: "Paltoane, ghete și genți încăpătoare, cu măsurători reale pe fiecare mărime.",
		heroCtaLabel: "Vezi noutățile",
		heroCtaHref: "/noutati",
		heroImage: "/images/hero.webp",
		heroImageMobile: "/images/hero-mobile.webp",
		heroAlt: "Ținută de iarnă din colecția daico",
	},
};

const KEY = "shop";

/** `version` 0 means the defaults are in effect (no row yet). */
export async function getSettings(db: DB): Promise<ShopSettings & { version: number }> {
	const row = await db.select().from(settings).where(eq(settings.key, KEY)).get();
	if (!row) return { ...DEFAULT_SETTINGS, version: 0 };
	const stored = row.value as Partial<ShopSettings>;
	const merged = {} as Record<string, unknown>;
	for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof ShopSettings)[]) {
		merged[key] = { ...DEFAULT_SETTINGS[key], ...(stored[key] as object | undefined) };
	}
	return { ...(merged as ShopSettings), version: row.version };
}

export async function saveSettings(db: DB, value: ShopSettings): Promise<void> {
	await db
		.insert(settings)
		.values({ key: KEY, value, version: 1 })
		.onConflictDoUpdate({ target: settings.key, set: { value, version: sql`${settings.version} + 1` } });
}
