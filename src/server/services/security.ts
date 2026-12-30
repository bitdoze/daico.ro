import { sql } from "drizzle-orm";
import type { DB } from "../db";
import { adminLog } from "../db/schema";

/** Fixed window counter in D1 (memory differs between Worker isolates). True when over the limit. */
export async function rateLimited(db: DB, key: string, limit: number, windowSeconds: number): Promise<boolean> {
	const now = Date.now();
	const since = now - windowSeconds * 1000;
	const id = `app:${key}`;
	const row = await db.get<{ count: number }>(sql`
		INSERT INTO rate_limit (id, key, count, last_request) VALUES (${id}, ${id}, 1, ${now})
		ON CONFLICT(key) DO UPDATE SET
			count = CASE WHEN last_request < ${since} THEN 1 ELSE count + 1 END,
			last_request = CASE WHEN last_request < ${since} THEN ${now} ELSE last_request END
		RETURNING count`);
	return (row?.count ?? 1) > limit;
}

export const clientIp = (headers: Headers) => headers.get("cf-connecting-ip") ?? "local";

/** Cloudflare Turnstile; passes when no secret is configured. */
export async function verifyTurnstile(secret: string | undefined, token: string | null, ip: string): Promise<boolean> {
	if (!secret) return true;
	if (!token) return false;
	const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
		method: "POST",
		body: new URLSearchParams({ secret, response: token, remoteip: ip }),
	});
	if (!response.ok) return false;
	const result: unknown = await response.json();
	return typeof result === "object" && result !== null && "success" in result && result.success === true;
}

/** Who changed what in the admin. */
export function logStatement(
	db: DB,
	actor: { id: string | null; name: string },
	action: string,
	entity: string,
	entityId: string | number,
	details: Record<string, unknown> = {},
) {
	return db.insert(adminLog).values({
		actorId: actor.id,
		actorName: actor.name,
		action,
		entity,
		entityId: String(entityId),
		details,
	});
}
