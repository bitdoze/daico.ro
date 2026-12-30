/// <reference types="astro/client" />

// Secrets that only exist when the feature is configured (see cloudflare.config.ts).
declare namespace Cloudflare {
	interface Env {
		TURNSTILE_SECRET_KEY?: string;
		STRIPE_SECRET_KEY?: string;
		STRIPE_WEBHOOK_SECRET?: string;
		STAGING_PASSWORD?: string;
	}
}

declare namespace App {
	interface Locals {
		cfContext: ExecutionContext;
		user: import("./server/auth").SessionUser | null;
		session: import("./server/auth").SessionData | null;
		cartId: string | null;
	}
}
