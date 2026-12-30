# daico.ro

Magazin online de haine, pantofi și genți. Planul complet (cerințe, decizii, riscuri) este în `../PLAN.md`; stadiul implementării (făcut / rămas) în [`IMPLEMENTATION.md`](IMPLEMENTATION.md).

## Stack

- **Astro SSR** pe un singur **Cloudflare Worker** (`@astrojs/cloudflare`, CLI `cf`; configurarea resurselor este în `cloudflare.config.ts`)
- **Solid 2** doar pentru insulele interactive (coș, alegere variantă, favorite, galerie admin, upload)
- **D1 + Drizzle** (produse, variante, stoc, comenzi, retururi, conturi, sesiuni), **R2** public pentru fotografii (`img.daico.ro`) și privat pentru originale/facturi, **Cloudflare Images** pentru redimensionare, **Cloudflare Email** trimis prin coadă (outbox + cron)
- **Better Auth** (email + parolă, verificare email, resetare, 2FA TOTP); adminul cere rol `admin`, 2FA activ și sesiune recentă
- **Tailwind CSS 4** cu tokens proprii (`src/styles/global.css`), font Archivo Variable
- Pagini text și blogul în **MDX / Markdown** (`src/content/`); produsele și prețurile vin mereu din D1

## Structura

```
src/
  actions/         acțiuni Astro (checkout, cont, admin catalog, admin comenzi, contact, retragere)
  components/      componente Astro (antet, subsol, card produs, listing, câmpuri formular, admin)
  content/         pagini MDX (termeni, livrare, retur, ghid mărimi, confidențialitate, cookies, despre) + blog
  islands/         insule Solid 2 (CartDrawer, CartPage, ProductPurchase, ImageAdmin, auth)
  layouts/         Base, Shop, Account, Admin
  lib/             iconițe Lucide, imagini pentru categorii/colecții
  pages/           rute: magazin, produs, coș, comandă, retragere, cont, admin, feed-uri, sitemap, api
  server/          env, middleware helpers, auth, emailuri, servicii (orders, returns, stripe, cart, pricing, stock, ...)
  shared/          tipuri și funcții comune client/server (bani, etichete, media, coș)
scripts/
  seed.mjs, seed-data.mjs   catalog demo (28 produse, variante, colecții, reduceri) + fotografii
  make-admin.mjs            acordă rolul de administrator unui cont existent
migrations/        migrări Drizzle aplicate în D1
tests/             teste pentru serviciile critice (stoc, comenzi, retururi, concurență) pe Miniflare
```

Regulă de bază: **o singură cale de date** — pagină/acțiune → serviciu (`src/server/services/*`) → D1. Insulele și codul din browser nu importă niciodată din `src/server/` (build-ul pică dacă se întâmplă).

## Pornire locală

```sh
npm install
cp .dev.vars.example .dev.vars   # dacă nu există: pune BETTER_AUTH_SECRET=<șir aleator lung>
npm run db:migrate               # creează/actualizează baza D1 locală (.cloudflare/state)
npx astro dev                    # http://localhost:4321 (sau: npx astro dev --background)
npm run seed -- --fresh          # catalog demo (fără fotografii)
```

Pentru fotografii în catalogul demo: autentifică-te ca admin, copiază cookie-ul de sesiune din browser (DevTools → Network → orice cerere `/admin` → antetul `Cookie`, doar `better-auth.session_token=...`) și rulează:

```sh
SEED_COOKIE="better-auth.session_token=..." npm run seed -- --fresh
```

Fotografiile demo sunt imagini Unsplash folosite ca stand-in (lista în `scripts/seed-data.mjs`) — înlocuiește-le cu fotografii reale înainte de lansare. Datele firmei din setările seed-ului sunt clar marcate ca demo.

### Cont de administrator

1. Creează un cont pe `/inregistrare` și confirmă emailul (în dezvoltare, linkul apare în `npx astro dev logs`).
2. `npm run make-admin -- adresa@exemplu.ro`
3. Intră în cont și activează autentificarea în doi pași din `/cont/setari` (obligatorie pentru `/admin`).

### Comenzi de rulat

| Comandă | Rol |
| --- | --- |
| `npm run dev` / `npx astro dev` | server de dezvoltare |
| `npm run db:migrate` | aplică migrările pe D1 local |
| `npm run seed -- [--fresh] [--no-images]` | catalog demo (vezi mai sus) |
| `npm run make-admin -- <email>` | rol de admin pentru un cont existent |
| `npm test` | testele serviciilor (vitest + Miniflare) |
| `npm run check` | verificare de tipuri Astro |
| `npm run build` | build pentru Worker (`.cloudflare/output`) |
| `npm run db:generate` | generează o migrare Drizzle după modificarea schemei |

## Fluxuri implementate

- **Magazin**: prima pagină (hero, categorii, noutăți, colecții, reduceri, blog), listări cu filtre fără JS (mărime, culoare, brand, pentru cine, preț), sortare, paginare, căutare pe `search_text`, pagină produs cu galerie, culori/mărimi, măsurători și lungime talpă, produse similare, JSON-LD, redirectări 301 și 410 pentru adrese mutate/eliminate
- **Coș și comanda**: coș pe cookie (sau pe cont, cu unire la autentificare), checkout într-o pagină fără cont obligatoriu (PF/PJ, adresă de facturare separată, ramburs / transfer bancar / card când Stripe este configurat), coduri de reducere, confirmare pe link privat, descărcare factură
- **Retragere din contract** (funcția online, și fără cont): căutare comandă → alegere produse/cantități → confirmare cu data și ora trimi­să pe email
- **Stripe**: sesiune Checkout, webhook semnat (`/api/stripe`), rambursări cu cardul idempotente
- **Cont client**: comenzi, facturi, adrese, favorite, date personale, schimbare parolă, 2FA TOTP, dispozitive conectate, export date, ștergere cont
- **Admin**: panou, comenzi (pregătire, expediere cu AWB, livrare, refuz, anulare, marcare plată, modificare comandă, schimb de mărime, notă internă, listă de ambalare), retururi (recepție, verificare, respingere, rambursări), deconturi curier + import borderou, clienți, emailuri eșuate, setări (firmă, livrare, checkout, prima pagină), produse/variante/fotografii, stoc cu istoric și import/export CSV, categorii, colecții, furnizori, coduri de reducere

## Secrete și resurse Cloudflare

- `cloudflare.config.ts` creează D1, R2 (media/private/backups) și trimiterea de email pentru fiecare mediu (`dev`, `staging`, `production`). ID-uri se pot da prin variabile de mediu (`D1_DATABASE_ID`, `SITE_URL`, `ADMIN_EMAIL`, `EMAIL_ALLOWLIST`, `TURNSTILE_SITE_KEY`).
- Secrete: `BETTER_AUTH_SECRET` (obligatoriu), `TURNSTILE_SECRET_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STAGING_PASSWORD`.
- Cron-uri în Worker: la 5 minute (notificări, expirare rezervări, reluare emailuri, verificare sesiuni Stripe), zilnic la 01:20 (backup D1), duminică (mentenanță).
- Staging-ul este protejat cu parolă (Basic Auth) și nu este indexat; emailurile pleacă doar către `EMAIL_ALLOWLIST`.
- În producție, fotografiile optimizate se servesc din bucket-ul R2 prin `img.daico.ro` (de configurat ca domeniu public al bucket-ului); în dezvoltare sunt servite de ruta `/media/[...key]`.

## De verificat înainte de lansare

- Datele firmei (denumire, CUI, Reg. Com., sediu, telefon, IBAN) în `/admin/setari` — cele din seed sunt punctuale, de demo.
- Termenii, confidențialitatea și șabloanele legale trebuie confirmate de un avocat/contabil; datele reale ale curierului, ale producătorilor și fotografiile reale ale produselor.
- Cheile Turnstile și Stripe, domeniul `img.daico.ro`, accesul la trimiterea de email (`comenzi@daico.ro`) și testarea pe staging.
