/** `?next=` after sign-in: only a path on this site, otherwise the account page. */
export function safeNext(raw: string | null | undefined): string {
	if (!raw?.startsWith("/")) return "/cont";
	const base = "http://site.invalid";
	const url = new URL(raw, base);
	const path = url.pathname + url.search + url.hash;
	// "//host" and "/\host" resolve elsewhere; "/.//host" normalizes into "//host".
	return url.origin === base && !path.startsWith("//") ? path : "/cont";
}
