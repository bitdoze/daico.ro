export type SeoProps = {
	title: string;
	description?: string;
	/** Canonical path (with any indexable query); defaults to the current path. */
	canonical?: string;
	noindex?: boolean;
	/** Absolute or site-relative image for link previews. */
	image?: string;
	ogType?: "website" | "article" | "product";
	jsonLd?: object | object[];
};
