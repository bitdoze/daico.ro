/** Public image URLs: `${base}/${baseKey}-${width}.webp`. */
export type Picture = { src: string; srcset: string; alt: string; width: number; height: number };

export function imageUrl(base: string, baseKey: string, width: number): string {
	return `${base.replace(/\/$/, "")}/${baseKey}-${width}.webp`;
}

export function picture(
	base: string,
	image: { baseKey: string; widths: number[]; alt: string; width: number; height: number },
	fallbackAlt = "",
): Picture {
	const widths = [...image.widths].sort((a, b) => a - b);
	const src = imageUrl(base, image.baseKey, widths.find((w) => w >= 800) ?? widths[widths.length - 1]);
	return {
		src,
		srcset: widths.map((w) => `${imageUrl(base, image.baseKey, w)} ${w}w`).join(", "),
		alt: image.alt || fallbackAlt,
		width: image.width,
		height: image.height,
	};
}

/** Category and collection images are stored in `imageKey` as "{baseKey}|{width},{width}". */
export function keyImage(base: string, imageKey: string, alt: string): Picture {
	const [baseKey, list = ""] = imageKey.split("|");
	const widths = list.split(",").map(Number);
	const src = imageUrl(base, baseKey, widths.find((w) => w >= 800) ?? widths[widths.length - 1]);
	return {
		src,
		srcset: widths.map((w) => `${imageUrl(base, baseKey, w)} ${w}w`).join(", "),
		alt,
		// The stored key has no dimensions; listing images sit in 4:5 frames.
		width: 800,
		height: 1000,
	};
}

/** Widths generated at upload; an original narrower than a width is not upscaled. */
export const IMAGE_WIDTHS = [400, 800, 1200, 1600] as const;
