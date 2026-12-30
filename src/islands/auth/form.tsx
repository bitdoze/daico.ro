/** Shared pieces of the auth forms: fields, submit state and Turnstile. */
import { createSignal, createUniqueId, onSettled, Show } from "solid-js";
import { authError } from "./client";

export function Field(props: {
	label: string;
	name: string;
	type?: string;
	autocomplete?: "name" | "email" | "tel" | "current-password" | "new-password" | "one-time-code";
	inputmode?: "numeric";
	minlength?: number;
	maxlength?: number;
	hint?: string;
	optional?: boolean;
}) {
	const id = createUniqueId();
	return (
		<div>
			<label class="label" for={id}>
				{props.label}
				<Show when={props.optional}>
					<span class="font-normal text-muted"> (opțional)</span>
				</Show>
			</label>
			<input
				class="input"
				id={id}
				name={props.name}
				type={props.type ?? "text"}
				autocomplete={props.autocomplete}
				inputmode={props.inputmode}
				minlength={props.minlength}
				maxlength={props.maxlength}
				required={!props.optional}
				aria-describedby={props.hint ? `${id}-hint` : undefined}
			/>
			<Show when={props.hint}>
				<p class="hint" id={`${id}-hint`}>{props.hint}</p>
			</Show>
		</div>
	);
}

export function ErrorNote(props: { message: string | null }) {
	return (
		<div role="alert">
			<Show when={props.message}>
				<p class="alert alert-error">{props.message}</p>
			</Show>
		</div>
	);
}

type AuthResult = { error: { code?: string; status: number } | null };

/**
 * Submit state of one form. Buttons stay disabled until hydrated, so passwords
 * are never sent by a native form submit.
 */
export function createSubmit() {
	const [ready, setReady] = createSignal(false);
	const [busy, setBusy] = createSignal(false);
	const [error, setError] = createSignal<string | null>(null);
	onSettled(() => {
		setReady(true);
	});

	/** Runs one request; returns its result only on success. */
	async function send<T extends AuthResult>(request: () => Promise<T>): Promise<T | null> {
		setBusy(true);
		setError(null);
		try {
			const result = await request();
			if (!result.error) return result;
			setError(authError(result.error));
		} catch {
			setError("Nu am putut contacta serverul. Verifică conexiunea și încearcă din nou.");
		} finally {
			setBusy(false);
		}
		return null;
	}

	return { disabled: () => !ready() || busy(), busy, error, setError, send };
}

/** Form values of a submit event, as strings. */
export function formValues(event: SubmitEvent & { currentTarget: HTMLFormElement }): (name: string) => string {
	event.preventDefault();
	const data = new FormData(event.currentTarget);
	return (name) => String(data.get(name) ?? "");
}

type Turnstile = {
	render: (el: HTMLElement, options: Record<string, unknown>) => string;
	reset: (id: string) => void;
	remove: (id: string) => void;
};
declare global {
	interface Window {
		turnstile?: Turnstile;
	}
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Turnstile widget plus the header Better Auth expects; does nothing without a site key. */
export function createCaptcha(siteKey: string) {
	let container: HTMLDivElement | undefined;
	let widget: string | undefined;
	let token = "";

	onSettled(() => {
		if (!siteKey || !container) return;
		const render = () => {
			widget = window.turnstile!.render(container!, {
				sitekey: siteKey,
				language: "ro",
				size: "flexible",
				callback: (value: string) => (token = value),
				"expired-callback": () => (token = ""),
			});
		};
		let script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`);
		if (window.turnstile) render();
		else {
			if (!script) {
				script = document.createElement("script");
				script.src = SCRIPT;
				document.head.appendChild(script);
			}
			script.addEventListener("load", render, { once: true });
		}
		return () => {
			script?.removeEventListener("load", render);
			if (widget) window.turnstile?.remove(widget);
		};
	});

	return {
		Widget: () => (
			<Show when={siteKey}>
				<div ref={(el) => (container = el)} />
			</Show>
		),
		fetchOptions: () => ({ headers: token ? { "x-captcha-response": token } : {} }),
		/** A token works once. */
		reset() {
			token = "";
			if (widget) window.turnstile?.reset(widget);
		},
	};
}
