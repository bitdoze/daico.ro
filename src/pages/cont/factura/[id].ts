import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { getDb } from "../../../server/env";
import { findInvoice } from "../../../server/services/account";

export const GET: APIRoute = async ({ params, locals }) => {
	const id = Number(params.id);
	// The middleware already sends signed-out visitors to sign in.
	const invoice = Number.isSafeInteger(id) ? await findInvoice(getDb(), locals.user!, id) : null;
	const file = invoice && (await env.PRIVATE.get(invoice.pdfKey));
	if (!invoice || !file) return new Response("Factura nu există.", { status: 404 });
	const name = `${invoice.kind}-${invoice.series}-${invoice.number}`.replace(/[^\w.-]+/g, "_");
	return new Response(file.body, {
		headers: {
			"Content-Type": "application/pdf",
			"Content-Disposition": `attachment; filename="${name}.pdf"`,
		},
	});
};
