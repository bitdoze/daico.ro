import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { getDb, mailContext } from "../../server/env";
import { handleStripeWebhook, stripeClient } from "../../server/services/stripe";

/** Stripe webhook: the raw body and signature are verified before anything changes. */
export const POST: APIRoute = async ({ request }) => {
	const secret = env.STRIPE_SECRET_KEY;
	const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
	if (!secret || !webhookSecret) return new Response("Not found", { status: 404 });
	const signature = request.headers.get("stripe-signature");
	if (!signature) return new Response("Lipsește semnătura.", { status: 400 });
	const payload = await request.text();
	const db = getDb();
	try {
		await handleStripeWebhook(db, stripeClient(secret), webhookSecret, payload, signature, await mailContext(db));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error("stripe_webhook_failed", message);
		// Stripe retries 5xx; a bad signature (4xx) is never retried.
		return new Response(`Webhook respins: ${message}`, { status: message.toLowerCase().includes("signature") ? 400 : 500 });
	}
	return new Response("ok");
};
