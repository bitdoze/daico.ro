import { ActionError } from "astro:actions";
import type { Actor } from "../services/orders";

/** Admin sessions older than this must sign in again. */
const ADMIN_SESSION_HOURS = 12;

export type AdminProblem = "login" | "forbidden" | "2fa" | "stale";

/** Why the visitor may not use the admin; null when allowed. */
export function adminProblem(locals: App.Locals): AdminProblem | null {
	const { user, session } = locals;
	if (!user || !session) return "login";
	if (user.role !== "admin" || user.banned) return "forbidden";
	if (!user.twoFactorEnabled) return "2fa";
	if (Date.now() - new Date(session.createdAt).getTime() > ADMIN_SESSION_HOURS * 3_600_000) return "stale";
	return null;
}

/** Call first in every admin action: actions have their own URL, page protection does not cover them. */
export function requireAdmin(locals: App.Locals): Actor {
	const problem = adminProblem(locals);
	if (problem) {
		throw new ActionError({
			code: problem === "login" || problem === "stale" ? "UNAUTHORIZED" : "FORBIDDEN",
			message:
				problem === "2fa"
					? "Activează autentificarea în doi pași ca să folosești adminul."
					: problem === "stale"
						? "Sesiunea de admin a expirat. Autentifică-te din nou."
						: "Nu ai acces.",
		});
	}
	return { id: locals.user!.id, name: locals.user!.name };
}

export function requireUser(locals: App.Locals) {
	if (!locals.user) throw new ActionError({ code: "UNAUTHORIZED", message: "Autentifică-te ca să continui." });
	return locals.user;
}
