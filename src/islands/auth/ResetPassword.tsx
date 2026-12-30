import { authClient } from "./client";
import { createSubmit, ErrorNote, Field, formValues } from "./form";

export default function ResetPassword(props: { token: string }) {
	const form = createSubmit();

	async function reset(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const value = formValues(event);
		if (value("password") !== value("repeat")) return form.setError("Parolele nu coincid.");
		const result = await form.send(() => authClient.resetPassword({ newPassword: value("password"), token: props.token }));
		if (result) location.assign("/autentificare?resetata=1");
	}

	return (
		<form method="post" onSubmit={reset} class="space-y-4">
			<Field
				label="Parola nouă"
				name="password"
				type="password"
				autocomplete="new-password"
				minlength={10}
				maxlength={128}
				hint="Cel puțin 10 caractere."
			/>
			<Field label="Repetă parola nouă" name="repeat" type="password" autocomplete="new-password" minlength={10} maxlength={128} />
			<ErrorNote message={form.error()} />
			<button class="btn btn-primary btn-lg w-full" disabled={form.disabled()}>Schimbă parola</button>
		</form>
	);
}
