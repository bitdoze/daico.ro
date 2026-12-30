import { createSignal, Show } from "solid-js";
import { authClient } from "./client";
import { createCaptcha, createSubmit, ErrorNote, Field, formValues } from "./form";

export default function SignUp(props: { next: string; siteKey: string }) {
	const [sentTo, setSentTo] = createSignal<string | null>(null);
	const form = createSubmit();
	const captcha = createCaptcha(props.siteKey);

	async function signUp(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const value = formValues(event);
		const email = value("email");
		const phone = value("phone").trim();
		const result = await form.send(() =>
			authClient.signUp.email({
				name: value("name").trim(),
				email,
				password: value("password"),
				...(phone && { phone }),
				callbackURL: `/autentificare?verificat=1&next=${encodeURIComponent(props.next)}`,
				fetchOptions: captcha.fetchOptions(),
			}),
		);
		captcha.reset();
		if (result) setSentTo(email);
	}

	return (
		<>
			<Show when={sentTo()}>
				<div class="alert alert-success" role="status">
					<p class="font-semibold">Verifică emailul</p>
					<p>
						Dacă {sentTo()} nu are deja un cont, am trimis acolo un link de confirmare. Dacă ai deja cont, autentifică-te sau
						resetează parola.
					</p>
				</div>
			</Show>
			<form method="post" onSubmit={signUp} class={["space-y-4", { hidden: sentTo() !== null }]}>
				<Field label="Nume și prenume" name="name" autocomplete="name" maxlength={100} />
				<Field label="Email" name="email" type="email" autocomplete="email" />
				<Field label="Telefon" name="phone" type="tel" autocomplete="tel" maxlength={20} optional />
				<Field
					label="Parolă"
					name="password"
					type="password"
					autocomplete="new-password"
					minlength={10}
					maxlength={128}
					hint="Cel puțin 10 caractere."
				/>
				<p class="text-sm text-muted">
					Datele contului sunt prelucrate conform <a class="link" href="/confidentialitate">politicii de confidențialitate</a>.
				</p>
				<captcha.Widget />
				<ErrorNote message={form.error()} />
				<button class="btn btn-primary btn-lg w-full" disabled={form.disabled()}>
					{form.busy() ? "Se creează…" : "Creează cont"}
				</button>
			</form>
		</>
	);
}
