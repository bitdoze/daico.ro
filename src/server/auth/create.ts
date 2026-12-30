/** Auth options without any Cloudflare import, so tooling and tests can build the same instance. */
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { admin, captcha, twoFactor } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import type { DB } from "../db";
import * as schema from "../db/schema";

export type AuthDeps = {
	db: DB;
	secret: string;
	baseURL: string;
	sendVerification: (email: string, url: string) => Promise<void>;
	sendReset: (email: string, url: string) => Promise<void>;
	turnstileSecret?: string;
};

export function createAuth(deps: AuthDeps) {
	const plugins: NonNullable<BetterAuthOptions["plugins"]> = [admin(), twoFactor({ issuer: "daico" })];
	if (deps.turnstileSecret) {
		plugins.push(captcha({ provider: "cloudflare-turnstile", secretKey: deps.turnstileSecret }));
	}
	return betterAuth({
		appName: "daico",
		baseURL: deps.baseURL,
		secret: deps.secret,
		database: drizzleAdapter(deps.db, { provider: "sqlite", schema, transaction: false }),
		emailAndPassword: {
			enabled: true,
			minPasswordLength: 10,
			requireEmailVerification: true,
			revokeSessionsOnPasswordReset: true,
			sendResetPassword: async ({ user, url }) => deps.sendReset(user.email, url),
		},
		emailVerification: {
			sendOnSignUp: true,
			sendOnSignIn: true,
			autoSignInAfterVerification: true,
			sendVerificationEmail: async ({ user, url }) => deps.sendVerification(user.email, url),
		},
		user: {
			additionalFields: { phone: { type: "string", required: false } },
			deleteUser: {
				enabled: true,
				// Orders stay for accounting; they are just detached from the account.
				beforeDelete: async (user) => {
					await deps.db.update(schema.orders).set({ userId: null }).where(eq(schema.orders.userId, user.id));
				},
			},
		},
		session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
		rateLimit: {
			enabled: true,
			storage: "database",
			window: 60,
			max: 100,
			customRules: {
				"/sign-in/email": { window: 60, max: 5 },
				"/sign-up/email": { window: 300, max: 5 },
				"/request-password-reset": { window: 300, max: 3 },
				"/two-factor/*": { window: 60, max: 5 },
			},
		},
		advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
		plugins,
	});
}

export type Auth = ReturnType<typeof createAuth>;
