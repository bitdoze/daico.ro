/**
 * Uploads are resized once: the original stays private, WebP widths go to the public bucket.
 * The type is checked from the file content (Images `info`), never from the name; SVG is refused.
 */
import { IMAGE_WIDTHS } from "../../shared/media";
import { DomainError } from "./errors";
import { randomToken } from "./orders";

export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const FORMATS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" };

export type StoredImage = { originalKey: string; baseKey: string; widths: number[]; width: number; height: number };
export type ImageEnv = { IMAGES: ImagesBinding; MEDIA: R2Bucket; PRIVATE: R2Bucket };

export async function storeImage(env: ImageEnv, file: Blob, folder: string): Promise<StoredImage> {
	if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
		throw new DomainError("invalid", "Imaginea trebuie să aibă cel mult 12 MB.");
	}
	const bytes = await file.arrayBuffer();
	const stream = () => new Blob([bytes]).stream();
	let info: ImageInfoResponse;
	try {
		info = await env.IMAGES.info(stream());
	} catch {
		throw new DomainError("invalid", "Fișierul nu este o imagine validă.");
	}
	if (!(info.format in FORMATS) || !("width" in info)) {
		throw new DomainError("invalid", "Acceptăm doar JPEG, PNG, WebP sau AVIF.");
	}
	const name = randomToken(12);
	const originalKey = `originals/${folder}/${name}.${FORMATS[info.format]}`;
	const baseKey = `${folder}/${name}`;
	await env.PRIVATE.put(originalKey, bytes, { httpMetadata: { contentType: info.format } });
	// Never upscale: a small original produces only the widths it covers, plus its own width.
	const widths: number[] = IMAGE_WIDTHS.filter((w) => w <= info.width);
	if (!widths.length || (info.width < IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1] && !widths.includes(info.width))) {
		widths.push(info.width);
	}
	for (const width of widths) {
		const result = await env.IMAGES.input(stream()).transform({ width }).output({ format: "image/webp", quality: 82 });
		await env.MEDIA.put(`${baseKey}-${width}.webp`, await result.response().arrayBuffer(), {
			httpMetadata: { contentType: "image/webp", cacheControl: "public, max-age=31536000, immutable" },
		});
	}
	const largest = Math.max(...widths);
	return { originalKey, baseKey, widths, width: largest, height: Math.round((info.height * largest) / info.width) };
}

export async function deleteImage(env: ImageEnv, image: Pick<StoredImage, "originalKey" | "baseKey" | "widths">): Promise<void> {
	await env.MEDIA.delete(image.widths.map((w) => `${image.baseKey}-${w}.webp`));
	await env.PRIVATE.delete(image.originalKey);
}
