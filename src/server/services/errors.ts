/** A rule violation with a message safe to show the person who triggered it (Romanian). */
export class DomainError extends Error {
	constructor(
		public code:
			| "stock" | "price_changed" | "discount" | "conflict" | "state" | "invalid" | "not_found" | "paused" | "expired",
		message: string,
		public data: Record<string, unknown> = {},
	) {
		super(message);
		this.name = "DomainError";
	}
}

/** D1/Drizzle wrap the SQLite message in `cause`; collect the whole chain. */
export function dbErrorText(error: unknown): string {
	let text = "";
	let current: unknown = error;
	while (current) {
		text += ` ${current instanceof Error ? current.message : String(current)}`;
		current = current instanceof Error ? current.cause : null;
	}
	return text;
}
