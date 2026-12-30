import { authClient } from "./client";
import { createSubmit, ErrorNote, Field, formValues } from "./form";

export default function ChangePassword() {
	const form = createSubmit();

	async function change(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
		const value = formValues(event);
		if (value("password") !== value("repeat")) return form.setError("Parolele noi nu coincid.");
		const result = await form.send(() =>
			authClient.changePassword({ currentPassword: value("current"), newPassword: value("password"), revokeOtherSessions: true }),
		);
		if (result) location.assign(`/cont/setari?ok=${encodeURIComponent("Parola a fost schimbată.")}`);
	}

	return (
		<form method="post" onSubmit={change} class="max-w-sm space-y-4">
			<Field label="Parola actuală" name="current" type="password" autocomplete="current-password" />
			<Field
				label="Parola nouă"
				name="password"
				type="password"
				autocomplete="new-password"
				minlength={10}
				maxlength={128}
				hint="Cel puțin 10 caractere. Celelalte dispozitive vor fi deconectate."
			/>
			<Field label="Repetă parola nouă" name="repeat" type="password" autocomplete="new-password" minlength={10} maxlength={128} />
			<ErrorNote message={form.error()} />
			<button class="btn btn-secondary" disabled={form.disabled()}>Schimbă parola</button>
		</form>
	);
}
