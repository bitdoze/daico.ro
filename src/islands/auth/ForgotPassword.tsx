import { createSignal, Show } from "solid-js";
import { authClient } from "./client";
import { createCaptcha, createSubmit, ErrorNote, Field, formValues } from "./form";

export default function ForgotPassword(props: { siteKey: string }) {
	const [sent, setSent] = createSignal(false);
	const form = createSubmit();
	const captcha = createCaptcha(props.siteKey);

	async function request(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const value = formValues(event);
		const result = await form.send(() =>
			authClient.requestPasswordReset({
				email: value("email"),
				redirectTo: "/resetare-parola",
				fetchOptions: captcha.fetchOptions(),
			}),
		);
		captcha.reset();
		if (result) setSent(true);
	}

	return (
		<>
			<Show when={sent()}>
				<p class="alert alert-success" role="status">
					Dacă există un cont cu această adresă, ai primit un email cu linkul de resetare. Verifică și folderul de spam.
				</p>
			</Show>
			<form method="post" onSubmit={request} class={["space-y-4", { hidden: sent() }]}>
				<Field label="Email" name="email" type="email" autocomplete="email" />
				<captcha.Widget />
				<ErrorNote message={form.error()} />
				<button class="btn btn-primary btn-lg w-full" disabled={form.disabled()}>
					{form.busy() ? "Se trimite…" : "Trimite linkul"}
				</button>
			</form>
		</>
	);
}
