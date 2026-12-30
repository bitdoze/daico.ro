import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { adminProblem } from "../../../../server/auth/guards";
import { getDb } from "../../../../server/env";
import { getInvoice } from "../../../../server/services/admin-ops";

/** Invoice/storno PDF download for admins only (bundled with the order detail page). */
export const GET: APIRoute = async ({ params, locals }) => {
	if (adminProblem(locals)) return new Response("Nu ai acces.", { status: 403 });
	const id = Number(params.id);
	const invoice = Number.isSafeInteger(id) ? await getInvoice(getDb(), id) : undefined;
	const file = invoice ? await env.PRIVATE.get(invoice.pdfKey) : null;
	if (!invoice || !file) return new Response("Documentul nu există.", { status: 404 });
	const name = `${invoice.kind}-${invoice.series}-${invoice.number}`.replace(/[^\w.-]+/g, "_");
	return new Response(file.body, {
		headers: {
			"Content-Type": "application/pdf",
			"Content-Disposition": `inline; filename="${name}.pdf"`,
			"Cache-Control": "private, no-store",
		},
	});
};
