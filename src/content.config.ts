import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { glob } from "astro/loaders";

const pagini = defineCollection({
	loader: glob({ pattern: "*.mdx", base: "./src/content/pagini" }),
	schema: z.object({
		title: z.string(),
		description: z.string(),
		version: z.string().optional(),
	}),
});

const blog = defineCollection({
	loader: glob({ pattern: "*.md", base: "./src/content/blog" }),
	schema: z.object({
		title: z.string(),
		description: z.string(),
		publishedAt: z.coerce.date(),
		updatedAt: z.coerce.date().optional(),
		draft: z.boolean(),
		cover: z.string().optional(),
		coverAlt: z.string().optional(),
		relatedSkus: z.array(z.string()).default([]),
	}),
});

export const collections = { pagini, blog };
