import { env } from "cloudflare:workers";
import { defineMiddleware, sequence } from "astro:middleware";
import { getAuth } from "./server/auth";
import { getDb } from "./server/env";
import { CART_COOKIE, resolveCart } from "./server/services/cart";
import { adminProblem } from "./server/auth/guards";

const PRIVATE = /^\/(cont|admin|cos|comanda|autentificare|inregistrare|parola-uitata|resetare-parola|retragere|api|_actions)(\/|$)/;

/** Staging is password protected and never indexed; other hosts move to the canonical domain. */
const environment = defineMiddleware(async (context, next) => {
	const { request, url } = context;
	if (env.APP_ENV === "staging" && env.STAGING_PASSWORD && url.pathname !== "/api/stripe") {
		if (request.headers.get("authorization") !== `Basic ${btoa(`daico:${env.STAGING_PASSWORD}`)}`) {
			return new Response("Acces restricționat", {
				status: 401,
				headers: { "WWW-Authenticate": 'Basic realm="staging"', "X-Robots-Tag": "noindex" },
			});
		}
	}
	if (env.APP_ENV === "production") {
		const canonical = new URL(env.SITE_URL);
		if (url.host !== canonical.host && (request.method === "GET" || request.method === "HEAD")) {
			return context.redirect(new URL(url.pathname + url.search, canonical).href, 301);
		}
	}
	const response = await next();
	if (env.APP_ENV !== "production") response.headers.set("X-Robots-Tag", "noindex");
	return response;
});

const session = defineMiddleware(async (context, next) => {
	context.locals.user = null;
	context.locals.session = null;
	if (context.request.headers.get("cookie")?.includes("better-auth")) {
		const current = await getAuth().api.getSession({ headers: context.request.headers });
		if (current) {
			context.locals.user = current.user;
			context.locals.session = current.session;
		}
	}

	const { pathname, search } = context.url;
	const signIn = `/autentificare?next=${encodeURIComponent(pathname + search)}`;
	if (pathname === "/cont" || pathname.startsWith("/cont/")) {
		if (!context.locals.user) return context.redirect(signIn);
	}
	if (pathname === "/admin" || pathname.startsWith("/admin/")) {
		const problem = adminProblem(context.locals);
		if (problem === "login" || problem === "stale") return context.redirect(signIn);
		if (problem === "2fa") return context.redirect("/cont/setari?2fa=obligatoriu");
		if (problem) return new Response("Nu ai acces.", { status: 403 });
	}
	if (pathname.startsWith("/api/auth/admin") && adminProblem(context.locals)) {
		return new Response("Nu ai acces.", { status: 403 });
	}

	// Resolved before rendering: merging a guest cart after sign-in may need to drop the cookie.
	context.locals.cartId = null;
	const cookieId = context.cookies.get(CART_COOKIE)?.value ?? null;
	if ((cookieId || context.locals.user) && context.request.method === "GET" && context.request.headers.get("accept")?.includes("text/html")) {
		const cart = await resolveCart(getDb(), { cookieId, userId: context.locals.user?.id ?? null });
		context.locals.cartId = cart.cartId;
		if (cart.dropCookie) context.cookies.delete(CART_COOKIE, { path: "/" });
	}
	return next();
});

const headers = defineMiddleware(async (context, next) => {
	const response = await next();
	const h = response.headers;
	h.set("X-Content-Type-Options", "nosniff");
	h.set("X-Frame-Options", "DENY");
	h.set("Referrer-Policy", context.url.pathname.startsWith("/comanda/confirmare") ? "no-referrer" : "strict-origin-when-cross-origin");
	h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
	if (env.APP_ENV === "production") h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
	if (PRIVATE.test(context.url.pathname)) {
		h.set("Cache-Control", "no-store");
		h.set("X-Robots-Tag", "noindex");
	}
	return response;
});

export const onRequest = sequence(environment, headers, session);
