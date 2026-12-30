import { onSettled, Show } from "solid-js";
import { formatLei } from "../shared/format";
import type { CartView } from "../shared/cart";
import { cart, setCart } from "./cart-store";
import CartLines from "./CartLines";
import Icon from "./Icon";

/** Cart page body; reuses the line list and store of the header drawer. */
export default function CartPage(props: { initial: CartView; freeThreshold: number | null }) {
	onSettled(() => {
		setCart(() => props.initial);
	});
	const view = () => cart() ?? props.initial;
	return (
		<div class="grid gap-10 lg:grid-cols-[1fr_380px]">
			<div>
				<Show when={view().lines.length > 0} fallback={
					<div class="rounded-lg border border-dashed border-line-strong px-6 py-16 text-center">
						<Icon name="shopping-bag" class="size-8 text-muted" />
						<p class="display mt-4 text-xl">Coșul este gol.</p>
						<p class="mt-2 text-sm text-muted">Alege ceva din noutăți sau din reduceri.</p>
						<div class="mt-5 flex justify-center gap-2">
							<a href="/noutati" class="btn btn-primary">Vezi noutățile</a>
							<a href="/reduceri" class="btn btn-secondary">Vezi reducerile</a>
						</div>
					</div>
				}>
					<CartLines lines={view().lines} />
				</Show>
			</div>
			<Show when={view().lines.length > 0}>
				<aside class="h-fit rounded-lg border border-line bg-surface/50 p-5 lg:sticky lg:top-24" aria-label="Sumar comandă">
					<h2 class="text-lg font-semibold">Sumar</h2>
					<dl class="mt-4 space-y-2 text-sm tabular-nums">
						<div class="flex justify-between"><dt>Produse</dt><dd>{formatLei(view().itemsTotal)}</dd></div>
						<Show when={view().discountTotal > 0}>
							<div class="flex justify-between text-accent"><dt>Reducere</dt><dd>-{formatLei(view().discountTotal)}</dd></div>
						</Show>
						<div class="flex justify-between"><dt>Livrare</dt><dd>{view().shippingTotal ? formatLei(view().shippingTotal) : "gratuită"}</dd></div>
						<Show when={props.freeThreshold !== null && view().freeShippingMissing !== null}>
							<div class="pt-1 text-[0.8125rem] text-muted">Mai adaugă <strong class="text-ink">{formatLei(view().freeShippingMissing ?? 0)}</strong> pentru livrare gratuită.</div>
							<progress class="free-progress" max={props.freeThreshold ?? 1} value={(props.freeThreshold ?? 0) - (view().freeShippingMissing ?? 0)} />
						</Show>
						<div class="flex justify-between border-t border-line-strong pt-3 text-base font-bold">
							<dt>Total</dt><dd>{formatLei(view().total)}</dd>
						</div>
						<Show when={view().vatTotal > 0}>
							<div class="text-[0.8125rem] font-normal text-muted">din care TVA {formatLei(view().vatTotal)}</div>
						</Show>
					</dl>
					<a href="/comanda" class="btn btn-primary btn-lg mt-5 w-full">Contină la comandă</a>
					<a href="/noutati" class="btn btn-ghost mt-2 w-full">Continuă cumpărăturile</a>
				</aside>
			</Show>
		</div>
	);
}
