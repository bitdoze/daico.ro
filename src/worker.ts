import { handle } from "@astrojs/cloudflare/handler";
import { runCron } from "./server/cron";

export default {
	fetch: handle,
	async scheduled(controller, _env, ctx) {
		ctx.waitUntil(runCron(controller.cron));
	},
} satisfies ExportedHandler<Env>;
