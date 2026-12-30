/**
 * Cloudflare resources per environment: `astro dev` (development), `--mode staging`, production.
 * Optional deploy-time variables (set the optional secrets' names in the deploy shell too): D1_DATABASE_ID, SITE_URL, ADMIN_EMAIL, EMAIL_ALLOWLIST, TURNSTILE_SITE_KEY.
 * Secrets (dashboard or `cf workers secrets`; `.dev.vars` locally): BETTER_AUTH_SECRET and, optionally,
 * TURNSTILE_SECRET_KEY, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STAGING_PASSWORD.
 */
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

// Optional secrets are declared only where set, so a deploy never requires keys for features not in use.
const devVars = existsSync(".dev.vars") ? parseEnv(readFileSync(".dev.vars", "utf8")) : {};
const optionalSecrets = Object.fromEntries(
	["TURNSTILE_SECRET_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STAGING_PASSWORD"]
		.filter((name) => process.env[name] || devVars[name])
		.map((name) => [name, bindings.secret()]),
);

export default defineConfig((ctx) => {
	const mode = ctx.mode === "production" || ctx.mode === "staging" ? ctx.mode : "development";
	const suffix = mode === "production" ? "" : `-${mode === "staging" ? "staging" : "dev"}`;
	const siteUrl =
		process.env.SITE_URL ??
		{ production: "https://daico.ro", staging: "https://staging.daico.ro", development: "http://localhost:4321" }[mode];
	// Locally the ID only names the on-disk database; in the cloud an omitted ID is provisioned by name.
	const databaseId =
		process.env.D1_DATABASE_ID ?? (mode === "development" ? "d41c0000-0000-4000-8000-000000000001" : undefined);
	return {
		worker: {
			name: `daico-web${suffix}`,
			compatibilityDate: "2026-12-01",
			compatibilityFlags: ["nodejs_compat"],
			entrypoint,
			...(mode !== "development" && { domains: [new URL(siteUrl).hostname] }),
			triggers: [
				triggers.scheduled({ schedule: "*/5 * * * *" }),
				triggers.scheduled({ schedule: "20 1 * * *" }),
				triggers.scheduled({ schedule: "40 1 * * SUN" }),
			],
			env: {
				DB: bindings.d1({ name: `daico${suffix}`, jurisdiction: "eu", ...(databaseId && { id: databaseId }) }),
				/** Public: optimized product photos only. */
				MEDIA: bindings.r2({ name: `daico-media${suffix}` }),
				/** Originals, invoices and other documents, served only after a rights check. */
				PRIVATE: bindings.r2({ name: `daico-private${suffix}`, jurisdiction: "eu" }),
				BACKUPS: bindings.r2({ name: `daico-backups${suffix}`, jurisdiction: "eu" }),
				IMAGES: bindings.images(),
				EMAIL: bindings.sendEmail(),
				APP_ENV: bindings.text(mode),
				SITE_URL: bindings.text(siteUrl),
				MEDIA_BASE_URL: bindings.text(mode === "production" ? "https://img.daico.ro" : "/media"),
				EMAIL_FROM: bindings.text("comenzi@daico.ro"),
				ADMIN_EMAIL: bindings.text(process.env.ADMIN_EMAIL ?? "contact@daico.ro"),
				EMAIL_ALLOWLIST: bindings.text(process.env.EMAIL_ALLOWLIST ?? ""),
				TURNSTILE_SITE_KEY: bindings.text(process.env.TURNSTILE_SITE_KEY ?? ""),
				BETTER_AUTH_SECRET: bindings.secret(),
				...optionalSecrets,
			},
		},
	};
});
