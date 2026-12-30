import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

/** Development and staging only; production serves the public bucket from img.daico.ro. */
export const GET: APIRoute = async ({ params }) => {
	const object = params.key ? await env.MEDIA.get(params.key) : null;
	if (!object) return new Response("Not found", { status: 404 });
	return new Response(object.body, {
		headers: {
			"Content-Type": object.httpMetadata?.contentType ?? "image/webp",
			"Cache-Control": "public, max-age=31536000, immutable",
			ETag: object.httpEtag,
		},
	});
};
