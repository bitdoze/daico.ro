import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { adminProblem } from "../../../server/auth/guards";
import { getDb } from "../../../server/env";
import { DomainError } from "../../../server/services/errors";
import { storeImage } from "../../../server/services/images";
import { addProductImage } from "../../../server/services/products";

/** Product photos: stores the original privately, WebP sizes in the public bucket, and links them. */
export const POST: APIRoute = async ({ request, locals }) => {
	const problem = adminProblem(locals);
	if (problem) return Response.json({ error: "Nu ai acces." }, { status: problem === "login" || problem === "stale" ? 401 : 403 });
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return Response.json({ error: "Cerere invalidă." }, { status: 400 });
	}
	const productId = Number(form.get("productId"));
	const color = form.get("color")?.toString().trim() || null;
	const files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
	if (!Number.isSafeInteger(productId) || productId <= 0) return Response.json({ error: "Produs invalid." }, { status: 400 });
	if (!files.length) return Response.json({ error: "Alege cel puțin o imagine." }, { status: 400 });
	if (files.length > 12) return Response.json({ error: "Cel mult 12 imagini odată." }, { status: 400 });
	const db = getDb();
	const stored = [];
	for (const file of files) {
		try {
			const image = await storeImage(env, file, `p/${productId}`);
			await addProductImage(db, productId, image, color);
			stored.push(image.baseKey);
		} catch (error) {
			const message = error instanceof DomainError ? error.message : "Încărcarea a eșuat.";
			return Response.json({ error: message, stored }, { status: 400 });
		}
	}
	return Response.json({ ok: true, stored });
};
