import { ActionError } from "astro:actions";
import { DomainError } from "../server/services/errors";

/** Turns rule violations into action errors with their Romanian message. */
export async function run<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof DomainError) {
			throw new ActionError({
				code: error.code === "not_found" ? "NOT_FOUND" : error.code === "conflict" || error.code === "price_changed" ? "CONFLICT" : "BAD_REQUEST",
				message: error.message,
			});
		}
		throw error;
	}
}
