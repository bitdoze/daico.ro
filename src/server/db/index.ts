import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";

export type DB = DrizzleD1Database<typeof schema>;

/** Services take a `DB` so they run the same in the Worker and in tests. */
export function createDb(d1: D1Database): DB {
	return drizzle(d1, { schema });
}

export { schema };
