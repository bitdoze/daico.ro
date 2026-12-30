import { createSignal, Show } from "solid-js";
import { authClient } from "./client";
import { createCaptcha, createSubmit, ErrorNote, Field, formValues } from "./form";

/** Password step, then the second factor for accounts that enabled it. */
export default function SignIn(props: { next: string; siteKey: string }) {
	const [step, setStep] = createSignal<"password" | "totp" | "backup">("password");
	const form = createSubmit();
	const captcha = createCaptcha(props.siteKey);

	async function signIn(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const value = formValues(event);
		const result = await form.send(() =>
			authClient.signIn.email({
				email: value("email"),
				password: value("password"),
				// Also used by the confirmation link sent to unverified addresses.
				callbackURL: `/autentificare?verificat=1&next=${encodeURIComponent(props.next)}`,
				fetchOptions: captcha.fetchOptions(),
			}),
		);
		captcha.reset();
		if (!result) return;
		if (result.data && "twoFactorRedirect" in result.data && result.data.twoFactorRedirect) setStep("totp");
		else location.assign(props.next);
	}

	async function verify(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const code = formValues(event)("code").trim();
		const result = await form.send<{ error: { code?: string; status: number } | null }>(() =>
			step() === "backup"
				? authClient.twoFactor.verifyBackupCode({ code })
				: authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") }),
		);
		if (result) location.assign(props.next);
	}

	return (
		<>
			{/* The password form stays mounted so the Turnstile widget keeps its container. */}
			<form method="post" onSubmit={signIn} class={["space-y-4", { hidden: step() !== "password" }]}>
				<Field label="Email" name="email" type="email" autocomplete="email" />
				<Field label="Parolă" name="password" type="password" autocomplete="current-password" />
				<p class="text-sm">
					<a class="link" href="/parola-uitata">Ai uitat parola?</a>
				</p>
				<captcha.Widget />
				<ErrorNote message={step() === "password" ? form.error() : null} />
				<button class="btn btn-primary btn-lg w-full" disabled={form.disabled()}>
					{form.busy() ? "Se verifică…" : "Intră în cont"}
				</button>
			</form>
			<Show when={step() !== "password"}>
				<form method="post" onSubmit={verify} class="space-y-4">
					<p class="text-sm">
						{step() === "totp"
							? "Scrie codul de 6 cifre din aplicația de autentificare."
							: "Scrie unul dintre codurile de rezervă salvate la activare. Fiecare cod merge o singură dată."}
					</p>
					<Show
						when={step() === "totp"}
						fallback={<Field label="Cod de rezervă" name="code" autocomplete="one-time-code" maxlength={32} />}
					>
						<Field label="Cod de verificare" name="code" autocomplete="one-time-code" inputmode="numeric" maxlength={7} />
					</Show>
					<ErrorNote message={form.error()} />
					<button class="btn btn-primary btn-lg w-full" disabled={form.disabled()}>Confirmă</button>
					<button
						type="button"
						class="btn btn-ghost w-full"
						onClick={() => {
							form.setError(null);
							setStep(step() === "totp" ? "backup" : "totp");
						}}
					>
						{step() === "totp" ? "Folosește un cod de rezervă" : "Folosește codul din aplicație"}
					</button>
				</form>
			</Show>
		</>
	);
}
