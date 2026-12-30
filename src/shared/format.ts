/** Money is always integer bani (199,99 lei = 19999). */
const lei = new Intl.NumberFormat("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const leiShort = new Intl.NumberFormat("ro-RO", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/** "199,99 lei"; whole amounts drop the decimals ("200 lei"). */
export function formatLei(bani: number): string {
	return `${(bani % 100 === 0 ? leiShort : lei).format(bani / 100)} lei`;
}

/** Parses user input such as "1.299,90", "1299.90" or "1299" into bani; null when invalid. */
export function parseLei(input: string): number | null {
	let s = input.trim().replace(/\s|lei|ron/gi, "");
	if (!s) return null;
	if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
	if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
	return Math.round(Number(s) * 100);
}

export const TZ = "Europe/Bucharest";

export function formatDate(at: Date | number): string {
	return new Intl.DateTimeFormat("ro-RO", { dateStyle: "long", timeZone: TZ }).format(at);
}

export function formatDateTime(at: Date | number): string {
	return new Intl.DateTimeFormat("ro-RO", { dateStyle: "medium", timeStyle: "short", timeZone: TZ }).format(at);
}

const DIACRITICS = /[\u0300-\u036f]/g;

/** Lowercase, no diacritics, single spaces: used for search_text and query normalisation. */
export function normalizeSearch(text: string): string {
	return text.normalize("NFD").replace(DIACRITICS, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function slugify(text: string): string {
	return normalizeSearch(text)
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80);
}

/** Addresses that can never be used as category slugs. */
export const RESERVED_SLUGS: readonly string[] = [
	"cont", "admin", "cos", "comanda", "produs", "colectii", "noutati", "reduceri", "feed", "blog",
	"cauta", "autentificare", "inregistrare", "parola-uitata", "resetare-parola", "retragere", "termeni",
	"confidentialitate", "cookies", "livrare", "retur", "ghid-marimi", "contact", "despre", "api",
	"media", "favicon.ico", "favicon.svg", "robots.txt", "sitemap.xml", "_actions", "_astro", "404", "500",
];

/** Sizes ordering: letter sizes first in their natural order, then numeric. */
const LETTER_SIZES = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
export function compareSizes(a: string, b: string): number {
	const ia = LETTER_SIZES.indexOf(a.toUpperCase());
	const ib = LETTER_SIZES.indexOf(b.toUpperCase());
	if (ia >= 0 && ib >= 0) return ia - ib;
	const na = Number(a.replace(",", "."));
	const nb = Number(b.replace(",", "."));
	if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
	if (ia >= 0) return -1;
	if (ib >= 0) return 1;
	return a.localeCompare(b, "ro");
}
