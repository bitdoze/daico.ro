import { actions } from "astro:actions";
import { createMemo, createSignal, For, Show } from "solid-js";
import { formatLei } from "../shared/format";
import { addToCart, busy } from "./cart-store";
import Icon from "./Icon";

export type VariantView = {
	id: number;
	sku: string;
	size: string;
	color: string;
	colorHex: string | null;
	price: number;
	compareAt: number | null;
	available: number;
	insoleMm: number | null;
};

export type ImageView = {
	src: string;
	srcset: string;
	alt: string;
	color: string | null;
	width: number;
	height: number;
};

const lowestPrice = (list: VariantView[]) => list.reduce((a, b) => (b.price < a.price ? b : a));

/** Gallery, colour and size picker, add to cart and favourite for the product page. */
export default function ProductPurchase(props: {
	productId: number;
	name: string;
	variants: VariantView[];
	images: ImageView[];
	initialSku: string | null;
	favorite: boolean;
	signedIn: boolean;
}) {
	const preselected = props.initialSku ? props.variants.find((v) => v.sku === props.initialSku) : undefined;
	const first = preselected ?? props.variants.find((v) => v.available > 0) ?? props.variants[0];
	const singleSize = new Set(props.variants.map((v) => v.size)).size <= 1;
	const [color, setColor] = createSignal(first.color);
	// Only preselect a size when it is the only one or came from a direct link; an accidental click on the first size is easy to miss.
	const [size, setSize] = createSignal(singleSize || preselected ? first.size : "");
	const [favorite, setFavorite] = createSignal(props.favorite);
	const [error, setError] = createSignal("");
	const [imageIndex, setImageIndex] = createSignal(0);
	let zoom: HTMLDialogElement | undefined;

	const colors = createMemo(() => [...new Set(props.variants.map((v) => v.color))]);
	const colorHex = (name: string) => props.variants.find((v) => v.color === name)?.colorHex ?? null;
	const colorVariants = createMemo(() => props.variants.filter((v) => v.color === color()));
	const sizes = createMemo(() => {
		// One entry per size for the chosen colour, in the order variants were saved (sorted by size server-side).
		const seen = new Set<string>();
		return colorVariants().filter((v) => (seen.has(v.size) ? false : (seen.add(v.size), true)));
	});
	const chosen = createMemo(() => colorVariants().find((v) => v.size === size()));
	const priceShown = createMemo<VariantView>(() => {
		const v = chosen();
		if (v) return v;
		const stock = colorVariants().filter((c) => c.available > 0);
		const pool = stock.length ? stock : colorVariants();
		return (pool.length ? lowestPrice(pool) : props.variants[0]) as VariantView;
	});
	const hasChosen = () => {
		const v = chosen();
		return v !== undefined && v.available > 0;
	};
	const addLabel = () => {
		if (busy()) return "Se adaugă…";
		if (hasChosen()) return "Adaugă în coș";
		if (chosen() === undefined && sizes().length > 1) return "Alege mărimea";
		return "Stoc epuizat";
	};
	const gallery = createMemo(() => {
		const own = props.images.filter((i) => i.color === color());
		const list = own.length ? own : props.images;
		return list.length ? list : [];
	});
	const current = createMemo(() => gallery()[Math.min(imageIndex(), gallery().length - 1)]);
	const otherColorsStock = createMemo(() =>
		props.variants.filter((v) => v.color !== color() && v.available > 0).length,
	);

	const pickColor = (next: string) => {
		setColor(next);
		setImageIndex(0);
		setError("");
		const sizesOf = props.variants.filter((v) => v.color === next);
		if (sizesOf.some((v) => v.size === size() && v.available > 0)) return;
		if (singleSize) setSize(sizesOf[0].size);
		else setSize("");
	};

	const add = async () => {
		const v = chosen();
		if (!v) return;
		setError("");
		const message = await addToCart(v.id, 1);
		if (message) setError(message);
	};

	const toggleFavorite = async () => {
		if (!props.signedIn) {
			location.assign(`/autentificare?next=${encodeURIComponent(location.pathname)}`);
			return;
		}
		const { data, error: failure } = await actions.account.toggleFavorite({ productId: props.productId });
		if (data) setFavorite(data.favorite);
		else if (failure) setError(failure.message ?? "Nu am putut salva favoritul.");
	};

	const show = (index: number) => setImageIndex(index);

	return (
		<div class="grid gap-8 lg:grid-cols-[1.15fr_1fr] lg:gap-14">
			<div>
				<div class="photo aspect-4/5 rounded-md">
					<Show when={current()} fallback={<div class="flex size-full items-center justify-center text-muted">Fără fotografie</div>}>
						{(img) => (
							<button
								type="button"
								class="block size-full cursor-zoom-in"
								aria-label={`Mărește fotografia: ${props.name}`}
								onClick={() => zoom?.showModal()}
							>
								<img src={img().src} srcset={img().srcset || undefined} sizes="(min-width: 1024px) 52vw, 100vw" alt={img().alt} width={img().width} height={img().height} fetchpriority="high" />
							</button>
						)}
					</Show>
				</div>
				<Show when={gallery().length > 1}>
					<ul class="mt-3 grid grid-cols-5 gap-2 sm:grid-cols-6" aria-label="Fotografii">
						<For each={gallery()}>
							{(img, i) => (
								<li>
									<button
										type="button"
										class={["photo aspect-4/5 w-full cursor-pointer rounded-sm", { "ring-2 ring-ink ring-offset-2": Math.min(imageIndex(), gallery().length - 1) === i() }]}
										aria-label={`Fotografia ${i() + 1}`}
										aria-pressed={Math.min(imageIndex(), gallery().length - 1) === i()}
										onClick={() => {
											show(i());
										}}
									>
										<img src={img.src} srcset={img.srcset || undefined} sizes="120px" alt="" loading="lazy" width={img.width} height={img.height} />
									</button>
								</li>
							)}
						</For>
					</ul>
				</Show>
				<dialog ref={zoom} class="max-h-dvh max-w-[min(92vw,900px)] overflow-visible bg-transparent p-0 backdrop:bg-ink/70" aria-label={`Fotografie mărită: ${props.name}`} onClick={(e) => e.target === e.currentTarget && zoom?.close()}>
					<button type="button" class="btn-icon absolute -top-12 right-0 text-paper hover:bg-paper/15" aria-label="Închide fotografia" onClick={() => zoom?.close()}>
						<Icon name="x" />
					</button>
					<Show when={current()}>
						{(img) => <img src={img().src} alt={img().alt} class="max-h-[88dvh] w-auto rounded-sm bg-paper" />}
					</Show>
				</dialog>
			</div>

			<div class="lg:sticky lg:top-24 lg:self-start">
				<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<span class={["text-2xl", { "price-sale": priceShown().compareAt !== null }]}>{formatLei(priceShown().price)}</span>
					<Show when={priceShown().compareAt !== null}>
						<span class="price-old text-base">{formatLei(priceShown().compareAt ?? 0)}</span>
						<span class="badge bg-accent text-paper">-{Math.round((1 - priceShown().price / (priceShown().compareAt ?? 1)) * 100)}%</span>
					</Show>
				</div>
				<Show when={priceShown().compareAt !== null}>
					<p class="mt-1 text-xs text-muted">Prețul tăiat este cel mai mic preț practicat în cele 30 de zile dinaintea reducerii.</p>
				</Show>

				<Show when={colors().length > 0 && !(colors().length === 1 && colors()[0] === "")}>
					<fieldset class="mt-7">
						<legend class="label">
							Culoare: <span class="font-normal text-muted">{color() || "unică"}</span>
						</legend>
						<div class="flex flex-wrap gap-2">
							<For each={colors()}>
								{(name) => (
									<button
										type="button"
										class={["flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border px-3 text-sm font-medium", { "border-ink bg-ink text-paper": color() === name, "border-line-strong hover:border-ink": color() !== name }]}
										aria-pressed={color() === name}
										onClick={() => {
										pickColor(name);
									}}
									>
										<Show when={colorHex(name)}>
											{(hex) => <span class="size-3.5 rounded-full border border-current" ref={(el) => { el.style.backgroundColor = hex(); }} />}
										</Show>
										{name || "Unică"}
									</button>
								)}
							</For>
						</div>
					</fieldset>
				</Show>

				<fieldset class="mt-6">
					<legend class="label">
						Mărime <Show when={chosen()?.insoleMm}>{(mm) => <span class="font-normal text-muted">· talpă {((mm() ?? 0) / 10).toLocaleString("ro-RO")} cm</span>}</Show>
					</legend>
					<div class="flex flex-wrap gap-2">
						<For each={sizes()}>
							{(v) => (
								<button
									type="button"
									class={[
										"min-h-11 min-w-12 cursor-pointer rounded-sm border px-3 text-sm font-semibold",
										{
											"border-ink bg-ink text-paper": size() === v.size && v.available > 0,
											"border-line-strong hover:border-ink": size() !== v.size && v.available > 0,
											"cursor-not-allowed border-line text-muted line-through": v.available === 0,
										},
									]}
									disabled={v.available === 0}
									aria-pressed={size() === v.size && v.available > 0}
									aria-label={`Mărimea ${v.size}${v.available === 0 ? ", stoc epuizat" : ""}`}
									onClick={() => {
										setSize(v.size);
										setError("");
									}}
								>
									{v.size || "Unică"}
								</button>
							)}
						</For>
					</div>
					<Show when={hasChosen() && (chosen()?.available ?? 0) <= 3}>
						<p class="hint text-warning">Ultimele {chosen().available} {chosen().available === 1 ? "bucată" : "bucăți"} pe această mărime.</p>
					</Show>
					<Show when={!hasChosen()}>
						<p class="hint">
							{size() === "" ? "Alege mărimea." : otherColorsStock() > 0 ? "Mărimea nu este disponibilă la culoarea aleasă. Alege altă culoare sau altă mărime." : "Mărimea nu mai este în stoc."}
						</p>
					</Show>
				</fieldset>

				<Show when={error()}>
					<p class="alert alert-error mt-4" role="alert">{error()}</p>
				</Show>

				<div class="mt-7 hidden gap-2 lg:flex">
					<button type="button" class="btn btn-primary btn-lg flex-1" disabled={busy() || !hasChosen()} onClick={() => {
						add();
					}}>
						<Icon name="shopping-bag" />
						{addLabel()}
					</button>
					<button type="button" class="btn btn-secondary btn-lg px-4" aria-pressed={favorite()} aria-label={favorite() ? "Scoate din favorite" : "Adaugă la favorite"} onClick={() => {
						toggleFavorite();
					}}>
						<Icon name="heart" class={favorite() ? "fill-current" : ""} />
					</button>
				</div>
			</div>

			<div class="fixed inset-x-0 bottom-0 z-20 flex items-center gap-3 border-t border-line bg-paper px-4 py-3 lg:hidden">
				<div class="min-w-0">
					<span class={["price text-lg", { "price-sale": priceShown().compareAt !== null }]}>{formatLei(priceShown().price)}</span>
					<Show when={chosen()}>
						{(v) => <span class="block truncate text-xs text-muted">{[v().color, v().size && `Mărimea ${v().size}`].filter(Boolean).join(" · ")}</span>}
					</Show>
				</div>
				<button type="button" class="btn btn-primary flex-1" disabled={busy() || !hasChosen()} onClick={() => {
					add();
				}}>
					<Icon name="shopping-bag" class="size-4" />
					{addLabel()}
				</button>
			</div>
		</div>
	);
}
