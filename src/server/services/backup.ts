/**
 * Logical D1 export and a copy of private files into a separate bucket. Nothing is ever deleted from the
 * backup, so a bad deletion in the live data is not propagated. D1 Time Travel covers quick rollbacks.
 */
const SKIP = ["session", "verification", "rate_limit"];
const PAGE = 500;

export async function exportDatabase(db: D1Database, bucket: R2Bucket, day: string): Promise<number> {
	const tables = await db
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'd1\\_%' ESCAPE '\\'")
		.all<{ name: string }>();
	let rows = 0;
	for (const { name } of tables.results) {
		if (SKIP.includes(name)) continue;
		const lines: string[] = [];
		for (let offset = 0; ; offset += PAGE) {
			const page = await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid LIMIT ? OFFSET ?`).bind(PAGE, offset).all();
			for (const row of page.results) lines.push(JSON.stringify(row));
			if (page.results.length < PAGE) break;
		}
		rows += lines.length;
		await bucket.put(`db/${day}/${name}.jsonl`, lines.join("\n"));
	}
	return rows;
}

/** Copies originals and documents that are not in the backup yet. */
export async function copyNewFiles(source: R2Bucket, target: R2Bucket): Promise<number> {
	let copied = 0;
	let cursor: string | undefined;
	do {
		const page = await source.list({ cursor, limit: 500 });
		for (const object of page.objects) {
			const key = `files/${object.key}`;
			if (await target.head(key)) continue;
			const body = await source.get(object.key);
			if (!body) continue;
			await target.put(key, body.body, { httpMetadata: body.httpMetadata });
			copied++;
		}
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return copied;
}
