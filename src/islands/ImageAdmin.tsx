import { actions } from "astro:actions";
import { createSignal, For, Show } from "solid-js";
import Icon from "./Icon";

type ManagedImage = { id: number; src: string; alt: string; color: string | null };

/** Product photos: upload, alt text, colour link, order and delete. */
export default function ImageAdmin(props: { productId: number; images: ManagedImage[]; colors: string[] }) {
	const [uploading, setUploading] = createSignal(false);
	const [message, setMessage] = createSignal("");
	const [uploadColor, setUploadColor] = createSignal("");
	const [drafts, setDrafts] = createSignal<Record<number, { alt: string; color: string }>>(
		Object.fromEntries(props.images.map((i) => [i.id, { alt: i.alt, color: i.color ?? "" }])),
	);
	const [order, setOrder] = createSignal(props.images.map((i) => i.id));

	const byId = (id: number) => props.images.find((i) => i.id === id);
	const update = (id: number, patch: Partial<{ alt: string; color: string }>) =>
		setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

	const upload = async (input: HTMLInputElement) => {
		const files = input.files;
		if (!files || !files.length) return;
		setUploading(true);
		setMessage("");
		const form = new FormData();
		form.set("productId", String(props.productId));
		if (uploadColor()) form.set("color", uploadColor());
		for (const f of files) form.append("file", f);
		try {
			const response = await fetch("/api/admin/upload", { method: "POST", body: form });
			const data = (await response.json()) as { error?: string };
			if (!response.ok) setMessage(data.error ?? "Încărcarea a eșuat.");
			else location.reload();
		} catch {
			setMessage("Încărcarea a eșuat. Verifică conexiunea.");
		} finally {
			setUploading(false);
		}
	};

	const save = async (id: number) => {
		const draft = drafts()[id];
		const { error } = await actions.adminCatalog.updateImage({ id, alt: draft.alt, color: draft.color || null });
		setMessage(error ? error.message : "Detaliile imaginii au fost salvate.");
	};

	const remove = async (id: number) => {
		if (!confirm("Ștergi imaginea?")) return;
		const { error } = await actions.adminCatalog.deleteImage({ id });
		if (error) setMessage(error.message);
		else location.reload();
	};

	const move = async (id: number, direction: -1 | 1) => {
		const list = [...order()];
		const i = list.indexOf(id);
		const j = i + direction;
		if (i < 0 || j < 0 || j >= list.length) return;
		[list[i], list[j]] = [list[j], list[i]];
		setOrder(list);
		const { error } = await actions.adminCatalog.reorderImages({ productId: props.productId, ids: list });
		if (error) setMessage(error.message);
	};

	return (
		<div>
			<div class="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-dashed border-line-strong bg-paper p-4">
				<label class="block text-sm">
					<span class="label">Fotografii noi (JPEG, PNG, WebP sau AVIF, max. 12 MB)</span>
					<input type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple disabled={uploading()} onChange={(e) => upload(e.currentTarget)} class="block text-sm file:mr-3 file:cursor-pointer file:rounded-sm file:border-0 file:bg-ink file:px-3 file:py-2 file:text-sm file:font-semibold file:text-paper" />
				</label>
				<label class="block text-sm">
					<span class="label">Culoarea fotografiei (opțional)</span>
					<select class="input min-h-10 py-1.5 text-sm" value={uploadColor()} onChange={(e) => setUploadColor(e.currentTarget.value)}>
						<option value="">Tuturor culorilor</option>
						<For each={props.colors}>{(c) => <option value={c}>{c}</option>}</For>
					</select>
				</label>
				<Show when={uploading()}>
					<span class="pb-2 text-sm text-muted">Se încarcă…</span>
				</Show>
			</div>
			<Show when={message()}>
				<p class="alert mb-3 text-sm" role="status">{message()}</p>
			</Show>

			<Show when={props.images.length > 0} fallback={<p class="text-sm text-muted">Nu sunt fotografii. Fără cel puțin una produsul nu poate fi publicat.</p>}>
				<ul class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
					<For each={order().map(byId).filter((i): i is ManagedImage => i !== undefined)}>
						{(img, i) => (
							<li class="rounded-lg border border-line bg-paper p-3">
								<div class="photo aspect-4/5 rounded-sm">
									<img src={img.src} alt="" width="400" height="500" loading="lazy" />
								</div>
								<div class="mt-3 space-y-2 text-sm">
									<label class="block">
										<span class="label">Text alternativ</span>
										<input class="input min-h-9 py-1 text-sm" value={drafts()[img.id]?.alt ?? ""} onInput={(e) => update(img.id, { alt: e.currentTarget.value })} maxlength={200} />
									</label>
									<label class="block">
										<span class="label">Culoare</span>
										<select class="input min-h-9 py-1 text-sm" value={drafts()[img.id]?.color ?? ""} onChange={(e) => update(img.id, { color: e.currentTarget.value })}>
											<option value="">Toate culorile</option>
											<For each={props.colors}>{(c) => <option value={c}>{c}</option>}</For>
										</select>
									</label>
								</div>
								<div class="mt-3 flex flex-wrap items-center gap-1.5">
									<button type="button" class="btn btn-secondary btn-sm" onClick={() => save(img.id)}>Salvează</button>
									<button type="button" class="btn-icon size-9" aria-label="Mută mai sus" disabled={i() === 0} onClick={() => move(img.id, -1)}><Icon name="arrow-up" class="size-4" /></button>
									<button type="button" class="btn-icon size-9" aria-label="Mută mai jos" disabled={i() === order().length - 1} onClick={() => move(img.id, 1)}><Icon name="arrow-down" class="size-4" /></button>
									<button type="button" class="btn-icon ml-auto size-9 text-accent" aria-label="Șterge fotografia" onClick={() => remove(img.id)}><Icon name="trash-2" class="size-4" /></button>
								</div>
							</li>
						)}
					</For>
				</ul>
			</Show>
		</div>
	);
}
