import { defineConfig } from "vitest/config";

export default defineConfig({
	// Services run in Node against workerd's D1 (Miniflare), the same SQLite engine as production.
	test: { include: ["tests/**/*.test.ts"], testTimeout: 20_000, hookTimeout: 30_000 },
});
