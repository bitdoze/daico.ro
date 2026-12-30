import { picture, type Picture } from "../shared/media";

/** Category/collection images are stored as "baseKey|400,800,1200". */
export function listingPicture(mediaBase: string, imageKey: string | null, alt: string, width = 1200, height = 1500): Picture | null {
	if (!imageKey) return null;
	const [baseKey, list = ""] = imageKey.split("|");
	const widths = list.split(",").map(Number).filter((w) => w > 0);
	if (!baseKey || widths.length === 0) return null;
	return picture(mediaBase, { baseKey, widths, alt, width, height });
}

/** Fallback photograph shipped in /public/images when a category or collection has no uploaded image. */
export function staticPicture(path: string, alt: string, width = 1200, height = 1500): Picture {
	return { src: path, srcset: "", alt, width, height };
}
