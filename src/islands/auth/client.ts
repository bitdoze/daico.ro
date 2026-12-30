/** Better Auth in the browser, with Romanian messages for its error codes. */
import { createAuthClient } from "better-auth/client";
import { twoFactorClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({ plugins: [twoFactorClient()] });

const MESSAGES: Record<string, string> = {
	INVALID_EMAIL_OR_PASSWORD: "Email sau parolă greșite.",
	EMAIL_NOT_VERIFIED: "Adresa de email nu este confirmată. Ți-am trimis un nou link de confirmare, verifică inboxul și spamul.",
	INVALID_EMAIL: "Adresa de email nu este validă.",
	INVALID_PASSWORD: "Parola nu este corectă.",
	PASSWORD_TOO_SHORT: "Parola trebuie să aibă cel puțin 10 caractere.",
	PASSWORD_TOO_LONG: "Parola este prea lungă.",
	INVALID_TOKEN: "Linkul a expirat sau a fost deja folosit.",
	INVALID_CODE: "Codul nu este corect.",
	INVALID_BACKUP_CODE: "Codul de rezervă nu este corect sau a fost deja folosit.",
	INVALID_TWO_FACTOR_COOKIE: "Sesiunea de verificare a expirat. Reîncarcă pagina și autentifică-te din nou.",
	TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Prea multe coduri greșite. Reîncarcă pagina și autentifică-te din nou.",
	ACCOUNT_TEMPORARILY_LOCKED: "Prea multe încercări greșite. Încearcă din nou mai târziu.",
	MISSING_RESPONSE: "Confirmă verificarea anti-robot și încearcă din nou.",
	VERIFICATION_FAILED: "Verificarea anti-robot nu a trecut. Încearcă din nou.",
};

export function authError(error: { code?: string; status: number }): string {
	if (error.status === 429) return "Prea multe încercări. Așteaptă puțin și încearcă din nou.";
	return MESSAGES[error.code ?? ""] ?? "Nu am putut trimite cererea. Încearcă din nou.";
}
