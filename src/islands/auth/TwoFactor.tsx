import { createSignal, For, Show } from "solid-js";
import { encode } from "uqr";
import { authClient } from "./client";
import { createSubmit, ErrorNote, Field, formValues } from "./form";

type Setup = { uri: string; secret: string; backupCodes: string[] };

/** One SVG path for the dark modules, so no style attributes are needed (CSP). */
function QrCode(props: { value: string }) {
	const code = () => encode(props.value, { border: 2 });
	const path = () =>
		code()
			.data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")))
			.join("");
	return (
		<svg
			viewBox={`0 0 ${code().size} ${code().size}`}
			class="size-52 max-w-full rounded-md border border-line bg-paper text-ink"
			shape-rendering="crispEdges"
			role="img"
			aria-label="Cod QR pentru aplicația de autentificare"
		>
			<path fill="currentColor" d={path()} />
		</svg>
	);
}

export default function TwoFactor(props: { enabled: boolean }) {
	const [setup, setSetup] = createSignal<Setup | null>(null);
	const form = createSubmit();

	async function enable(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const password = formValues(event)("password");
		const result = await form.send(() => authClient.twoFactor.enable({ password }));
		const data = result?.data;
		if (data && "totpURI" in data) {
			setSetup({
				uri: data.totpURI,
				secret: new URL(data.totpURI).searchParams.get("secret") ?? "",
				backupCodes: data.backupCodes,
			});
		}
	}

	async function confirm(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const code = formValues(event)("code").replace(/\s/g, "");
		const result = await form.send(() => authClient.twoFactor.verifyTotp({ code }));
		if (result) location.assign(`/cont/setari?ok=${encodeURIComponent("Autentificarea în doi pași este activă.")}`);
	}

	async function disable(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const password = formValues(event)("password");
		const result = await form.send(() => authClient.twoFactor.disable({ password }));
		if (result) location.assign(`/cont/setari?ok=${encodeURIComponent("Autentificarea în doi pași a fost dezactivată.")}`);
	}

	return (
		<Show
			when={setup()}
			fallback={
				<form method="post" onSubmit={props.enabled ? disable : enable} class="max-w-sm space-y-4">
					<Field label="Parola contului" name="password" type="password" autocomplete="current-password" />
					<ErrorNote message={form.error()} />
					<button class={["btn", props.enabled ? "btn-danger" : "btn-primary"]} disabled={form.disabled()}>
						{props.enabled ? "Dezactivează" : "Activează"}
					</button>
				</form>
			}
		>
			{(data) => (
				<div class="space-y-6">
					<div class="space-y-3">
						<p>1. Scanează codul cu o aplicație de autentificare (Google Authenticator, Microsoft Authenticator, 1Password).</p>
						<QrCode value={data().uri} />
						<p class="text-sm">
							Nu poți scana? Introdu manual cheia: <code class="font-mono break-all">{data().secret}</code>
						</p>
					</div>
					<div class="space-y-3">
						<p>2. Salvează codurile de rezervă într-un loc sigur. Le folosești dacă pierzi telefonul și nu le mai afișăm.</p>
						<ul class="grid max-w-sm grid-cols-2 gap-x-6 gap-y-1 rounded-md bg-surface p-4 font-mono text-sm">
							<For each={data().backupCodes}>{(code) => <li>{code}</li>}</For>
						</ul>
					</div>
					<form method="post" onSubmit={confirm} class="max-w-sm space-y-4">
						<Field label="3. Scrie codul de 6 cifre din aplicație" name="code" autocomplete="one-time-code" inputmode="numeric" maxlength={7} />
						<ErrorNote message={form.error()} />
						<button class="btn btn-primary" disabled={form.disabled()}>Confirmă activarea</button>
					</form>
				</div>
			)}
		</Show>
	);
}
