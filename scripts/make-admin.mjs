/**
 * Gives an existing account the admin role.
 *   npm run make-admin -- email@exemplu.ro            local D1
 *   D1_DATABASE_ID=… npm run make-admin -- email@exemplu.ro --remote
 * The account must then enable two-factor authentication before /admin opens.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const LOCAL_DATABASE_ID = "d41c0000-0000-4000-8000-000000000001";
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function fail(message) {
	console.error(message);
	process.exit(1);
}

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const [email, ...extra] = args.filter((arg) => arg !== "--remote");
const address = email?.trim().toLowerCase();
if (!address || extra.length || !EMAIL.test(address)) fail("Folosire: npm run make-admin -- <email> [--remote]");

const databaseId = remote ? process.env.D1_DATABASE_ID : LOCAL_DATABASE_ID;
if (!databaseId) fail("Setează D1_DATABASE_ID cu ID-ul bazei de date (cf d1 list).");

// `cf d1 query` has no local equivalent; `raw` works both ways. The email is bound, never spliced into SQL.
const body = JSON.stringify({ sql: "UPDATE user SET role = 'admin' WHERE email = ? RETURNING id", params: [address] });
const output = execFileSync("npx", ["cf", "d1", "raw", databaseId, ...(remote ? [] : ["--local"]), "--body", body], {
	cwd: fileURLToPath(new URL("..", import.meta.url)),
	encoding: "utf8",
	stdio: ["ignore", "pipe", "inherit"],
});
const [result] = JSON.parse(output);
if (!result?.success) fail(`Comanda a eșuat:\n${output}`);
if (!result.results.rows.length) fail(`Nu există niciun cont cu adresa ${address}. Creează-l întâi pe /inregistrare.`);
console.log(`${address} este acum administrator. Activează autentificarea în doi pași din /cont/setari.`);
