import type { APIRoute } from "astro";
import { getDb } from "../../server/env";
import { exportData } from "../../server/services/account";

export const GET: APIRoute = async ({ locals }) =>
	new Response(JSON.stringify(await exportData(getDb(), locals.user!), null, 2), {
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Disposition": 'attachment; filename="datele-mele-daico.json"',
		},
	});
