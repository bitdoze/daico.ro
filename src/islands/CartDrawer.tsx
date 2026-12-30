import { createEffect, createSignal, Show } from "solid-js";
import { formatLei } from "../shared/format";
import { cart, drawerOpen, loadCart, setDrawerOpen } from "./cart-store";
import CartLines from "./CartLines";
import Icon from "./Icon";

/** Header cart button and the side drawer. */
export default function CartDrawer(props: { initialCount: number; freeThreshold: number | null }) {
	let dialog: HTMLDialogElement | undefined;
	const [loading, setLoading] = createSignal(false);
	const count = () => cart()?.count ?? props.initialCount;

	createEffect(
		() => drawerOpen(),
		(open) => {
			if (!dialog) return;
			if (open && !dialog.open) {
				dialog.showModal();
				setLoading(true);
				loadCart().finally(() => setLoading(false));
			}
			if (!open && dialog.open) dialog.close();
		},
		{ defer: true },
	);

	return (
		<>
			<button type="button" class="btn-icon relative" aria-label={`Coș, ${count()} produse`} onClick={() => setDrawerOpen(true)}>
				<Icon name="shopping-bag" />
				<Show when={count() > 0}>
					<span class="absolute top-1 right-0.5 min-w-4.5 rounded-full bg-ink px-1 text-center text-[0.6875rem] leading-4.5 font-bold text-paper tabular-nums">
						{count()}
					</span>
				</Show>
			</button>
			<dialog
				ref={dialog}
				class="m-0 ml-auto h-dvh max-h-dvh w-full max-w-md bg-paper p-0 open:flex open:flex-col"
				aria-label="Coșul tău"
				onClose={() => setDrawerOpen(false)}
				onClick={(event) => event.target === event.currentTarget && setDrawerOpen(false)}
			>
				<div class="flex items-center justify-between border-b border-line px-5 py-3">
					<h2 class="display text-xl">Coșul tău</h2>
					<button type="button" class="btn-icon" aria-label="Închide coșul" onClick={() => setDrawerOpen(false)}>
						<Icon name="x" />
					</button>
				</div>
				<Show
					when={cart()?.lines.length}
					fallback={
						<div class="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
							<p class="text-muted">{loading() ? "Se încarcă coșul…" : "Coșul este gol."}</p>
							<Show when={!loading()}>
								<a href="/noutati" class="btn btn-primary">Vezi noutățile</a>
							</Show>
						</div>
					}
				>
					<div class="flex-1 overflow-y-auto px-5">
						<CartLines lines={cart()!.lines} />
					</div>
					<div class="border-t border-line px-5 py-4">
						<Show when={props.freeThreshold !== null}>
							<p class="mb-1.5 text-sm">
								<Show when={cart()!.freeShippingMissing !== null} fallback={<strong>Ai livrare gratuită.</strong>}>
									Mai adaugă <strong>{formatLei(cart()!.freeShippingMissing ?? 0)}</strong> pentru livrare gratuită.
								</Show>
							</p>
							<progress
								class="free-progress mb-3"
								max={props.freeThreshold ?? 1}
								value={(props.freeThreshold ?? 0) - (cart()!.freeShippingMissing ?? 0)}
							/>
						</Show>
						<dl class="mb-3 space-y-1 text-sm tabular-nums">
							<div class="flex justify-between">
								<dt>Livrare</dt>
								<dd>{cart()!.shippingTotal ? formatLei(cart()!.shippingTotal) : "gratuită"}</dd>
							</div>
							<div class="flex justify-between text-base font-bold">
								<dt>Total</dt>
								<dd>{formatLei(cart()!.total)}</dd>
							</div>
						</dl>
						<a href="/comanda" class="btn btn-primary btn-lg w-full">Finalizează comanda</a>
						<a href="/cos" class="btn btn-ghost mt-2 w-full">Vezi coșul</a>
					</div>
				</Show>
			</dialog>
		</>
	);
}
