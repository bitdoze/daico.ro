import type { APIRoute } from "astro";
import { adminProblem } from "../../../server/auth/guards";
import { getDb } from "../../../server/env";
import { exportCsv } from "../../../server/services/csv";

export const GET: APIRoute = async ({ locals }) => {
	if (adminProblem(locals)) return new Response("Nu ai acces.", { status: 403 });
	const csv = await exportCsv(getDb());
	const date = new Date().toISOString().slice(0, 10);
	return new Response(csv, {
		headers: {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="daico-stoc-${date}.csv"`,
			"Cache-Control": "no-store",
		},
	});
};
