import { createSignal, For, Show } from "solid-js";
import { formatLei } from "../shared/format";
import type { CartLine } from "../shared/cart";
import { busy, setCartQty } from "./cart-store";
import Icon from "./Icon";

/** Line list shared by the drawer and the cart page. */
export default function CartLines(props: { lines: CartLine[] }) {
	const [error, setError] = createSignal("");
	const change = async (variantId: number, qty: number) => setError((await setCartQty(variantId, qty)) ?? "");
	return (
		<>
			<Show when={error()}>
				<p class="alert alert-error mb-3" role="alert">{error()}</p>
			</Show>
			<ul class="divide-y divide-line">
				<For each={props.lines} keyed={(line) => line.variantId}>
					{(line) => (
						<li class="flex gap-4 py-4">
							<a href={line().href} class="photo aspect-4/5 w-20 shrink-0">
								<Show when={line().image}>
									{(image) => <img src={image().src} alt={image().alt} width="80" height="100" loading="lazy" />}
								</Show>
							</a>
							<div class="flex min-w-0 flex-1 flex-col">
								<div class="flex justify-between gap-3">
									<a href={line().href} class="font-semibold hover:underline">{line().name}</a>
									<span class={["price shrink-0", { "price-sale": line().compareAt !== null }]}>
										{formatLei(line().unitPrice * line().qty)}
									</span>
								</div>
								<p class="text-sm text-muted">
									{[line().brand, line().color, line().size && `Mărimea ${line().size}`].filter(Boolean).join(" · ")}
								</p>
								<Show when={line().available === 0}>
									<p class="field-error">Nu mai este în stoc. Scoate-l din coș ca să continui.</p>
								</Show>
								<Show when={line().available > 0 && line().qty > line().available}>
									<p class="field-error">Mai avem doar {line().available} buc.</p>
								</Show>
								<div class="mt-auto flex items-center justify-between pt-2">
									<div class="inline-flex items-center rounded-md border border-line-strong">
										<button
											type="button"
											class="btn-icon size-9"
											aria-label={`Scade cantitatea pentru ${line().name}`}
											disabled={busy() || line().qty <= 1}
											onClick={() => change(line().variantId, line().qty - 1)}
										>
											<Icon name="minus" class="size-4" />
										</button>
										<span class="w-7 text-center text-sm font-semibold tabular-nums">{line().qty}</span>
										<button
											type="button"
											class="btn-icon size-9"
											aria-label={`Crește cantitatea pentru ${line().name}`}
											disabled={busy() || line().qty >= Math.min(line().available, 10)}
											onClick={() => change(line().variantId, line().qty + 1)}
										>
											<Icon name="plus" class="size-4" />
										</button>
									</div>
									<button type="button" class="link cursor-pointer text-sm text-muted" disabled={busy()} onClick={() => change(line().variantId, 0)}>
										Șterge
									</button>
								</div>
							</div>
						</li>
					)}
				</For>
			</ul>
		</>
	);
}
