# daico.ro — stadiu implementare

Ultima actualizare: 2026-12-30. Planul de referință: [`../PLAN.md`](../PLAN.md).

Legendă: `[x]` gata și verificat · `[~]` parțial / necesită înlocuire înainte de lansare · `[ ]` rămas de făcut.

## Stare curentă

- `npx astro check` — 0 erori (165 fișiere)
- `npm test` — 16/16 ([`tests/orders.test.ts`](tests/orders.test.ts), [`tests/pricing.test.ts`](tests/pricing.test.ts), pe Miniflare + D1 local)
- `npx astro build` — complet (Worker + assets)
- Fluxuri testate în Chromium real: coș → comandă → confirmare → retragere, autentificare + favorite, ciclu admin comandă → expediere → livrare → retur → verificare → rambursare → stornare, capturi 1440/390 fără erori de consolă și fără overflow orizontal
- Catalog demo în D1 local: 3 categorii, 28 produse, 152 variante, 3 colecții, 2 furnizori, 3 coduri de reducere, 56 fotografii (stand-in Unsplash)

---

## Făcut

### Faza 0 — Fundație `[x]`

- [x] Astro SSR pe un singur Cloudflare Worker (`src/worker.ts`), configurare resurse în `cloudflare.config.ts` (`dev` / `staging` / `production`)
- [x] Solid 2 (`solid-js` 2.0.6, `@solidjs/web`, `@astrojs/solid-js` 8.0.1) doar pentru insule: `CartDrawer`, `CartPage`, `CartLines`, `ProductPurchase`, `ImageAdmin`, formulare auth
- [x] D1 + Drizzle (`src/server/db/schema.ts`, `migrations/0000_init.sql`), R2 public (`MEDIA`) + privat (`PRIVATE`, `BACKUPS`), Cloudflare Images (`IMAGES`) pentru redimensionare la încărcare, Email write-up
- [x] Política de securitate a conținutului (CSP) în `middleware.ts`, fără `style=` inline; verificat în preview de producție cu hidratare Solid 2 funcțională
- [x] Staging privat: Basic Auth (`STAGING_PASSWORD`) + `X-Robots-Tag: noindex` (`src/middleware.ts:13-28`)
- [x] Pagini de eroare 404/500 (`src/pages/404.astro`, `500.astro`)
- [x] Script seed cu date demo și încărcare reală de imagini (`scripts/seed.mjs`, `scripts/seed-data.mjs`)

### Faza 1 — Date, auth, email `[x]`

- [x] Schemă completă: catalog, variante, stoc, coșuri, comenzi, articole, plăți, retururi/retrageri, rambursări, schimburi, facturi, deconturi, clienți, outbox email, setări, redirectări, sesiuni
- [x] Better Auth (email + parolă): verificare email, resetare parolă, schimbare parolă, sesiuni, 2FA TOTP, limitare cereri, Turnstile opțional (`src/server/auth/`)
- [x] Admin protejat: rol `admin` + 2FA activă + sesiune recentă (`src/server/auth/guards.ts`)
- [x] Coadă de emailuri în D1 (`email_statements`/`flushOutbox`, reîncercări 1 min → 6 h, max 8 încercări), pagină `/admin/emailuri` cu reîncercare manuală, alertă pentru confirmări de retragere întârziate peste 30 min
- [x] Staging: emailurile către destinatari din afara listei `EMAIL_ALLOWLIST` sunt blocate (`isAllowed`)
- [x] Script `scripts/make-admin.mjs`

### Faza 2 — Admin produse `[~]`

- [x] Categorii (arbore, editare, ștergere protejată), colecții (produse, ordine, imagine), furnizori, coduri de reducere (`/admin/categorii`, `/colectii`, `/furnizori`, `/reduceri`)
- [x] Produse: adăugare, editare, duplicare, ciornă, activare, arhivare; câmpuri SEO, `search_text`, `returnNote`, `noReturnAfterUnsealing`
- [x] Generator de variante din mărimi × culori, SKU unic, editare rapidă preț/stoc/`active`
- [x] Fotografii: încărcare multiplă (JPEG/PNG/WebP/AVIF, max 12 MB, tip verificat din conținut), redimensionare WebP 400/800/1200/1600 fără upscalare, original privat, WebP în bucket public, legare culoare, text alternativ, ștergere, reordonare cu butoane sus/jos
- [x] Stoc: tabel cu prudență `fizic / rezervat / indisponibil / disponibil`, corecții ca diferență (`+3`, `-1`) cu istoric (`/admin/stoc`), alertă de prag mic (setare)
- [x] Import/export CSV **pentru stoc**: previzualizare, erori pe rând, SKU-uri duplicate, diferențe față de stocul curent, aplicare care anulează rândurile modificate între timp
- [x] Galerie admin cu insulă Solid (`ImageAdmin`)
- [ ] Export/import CSV **pentru produse** (planul cere produse + stoc; există doar stocul)
- [ ] Reordonare fotografii prin tragere (există doar butoane sus/jos) — opțional, UX

### Faza 3 — Magazin și SEO pe pagină `[~]`

- [x] Prima pagină: hero (imagini editabile din admin, preîncărcare cu `fetchpriority`), categorii, noutăți, colecții promovate, reduceri, blog, bandă de beneficii
- [x] Listări `/haine`, `/pantofi`, `/genti`, `/[categorie]/[subcategorie]`, `/collectii/[slug]`, `/noutati`, `/reduceri`, `/cauta` cu filtre în URL (mărime, culoare, brand, pentru cine, preț), sortare, paginare — funcționează fără JavaScript
- [x] Pagină produs: galerie + zoom (dialog), alegere culoare/mărime, stoc real pe mărime, mărimea trebuie aleasă explicit (sau `?varianta=SKU`), preț de referință 30 de zile, măsurători și lungime talpă pentru pantofi, compoziție, producător (GPSR), estimare livrare, notă de retur/excepție sigilate, produse similare
- [x] Mobil: bară fixă „Adaugă în coș” fără a acoperi opțiunile
- [x] Variante: linkul `?varianta=SKU` preselectează culoarea și mărimea în SSR, inclusiv variante epuizate
- [x] Blog Markdown în `src/content/blog/` (validare Zod, ciorne fără rută, `relatedSkus` cu preț/stoc live din D1, 3 articole + 1 ciornă)
- [x] SEO: canonical, JSON-LD produs, sitemap, robots, feed-uri Google/Meta, redirectări 301 și 410 pentru URL-uri mutate/eliminate
- [x] Reduceri legale: prețul tăiat = cel mai mic preț practicat în 30 de zile (`price_history`)
- [ ] Glisare (swipe) între fotografii pe mobil — există miniaturi, butoane și zoom; gestul nativ nu este implementat
- [ ] Verificări reale cu date de producție: rich results, Merchant Center, Search Console

### Faza 4 — Coș și comandă `[x]`

- [x] Coș în D1: cookie de vizitator, cont de client, unire la autentificare, curățare după 30 de zile (cron)
- [x] Coș lateral și `/cos`, prag livrare gratuită după reduceri cu același calcul ca la checkout, modificare cantitate, ștergere
- [x] Checkout pe o pagină fără cont: PF/PJ (CUI), adresă separată de facturare, județ/localitate, livrare, metodă (ramburs / transfer / card doar dacă Stripe e configurat), cod reducere, notă
- [x] Buton „Comandă cu obligație de plată”, termeni și condiții cu versiune salvată pe comandă, confirmare pe link privat `/comanda/confirmare/[token]`
- [x] Rezervări de stoc cu expirare (cron), eliberare la respingere/anulare, ultima bucată comandabilă o singură dată (loturi atomice, testat)
- [x] Emailuri: confirmare comandă (cu textul termenilor aplicabili), anulare, modificare, expediere cu AWB, plată încasată, retragere, schimb, ramburs
- [x] Facturi/storno încărcate în admin și descărcate de client din cont sau din link privat de comandă

### Faza 5 — Comenzi și cont `[x]`

- [x] Cont client: `/cont`, comenzi, detaliu comandă cu AWB/factură, anulare directă cât e `noua`/`asteapta_plata`, adrese, favorite, setări (profil, parolă, 2FA TOTP, dispozitive, export date, ștergere cont)
- [x] Comenzile făcute ca vizitator apar în cont doar după confirmarea emailului (legare pe email verificat)
- [x] Admin comenzi: filtre, schimbare stare, AWB, notă internă, anulare cu eliberare rezervare, listă de împachetat, marcare plată (inclusiv plată tardivă → se salvează `plata_tarzie`, se inițiază rambursare cu cardul și se notifică adminul), refuz/retur livrare
- [x] Modificare comandă înainte de expediere: altă mărime/adresă/produs scos, rezervări și total recalculate atomic, istoric, email client; scădere la comandă plătită → rambursare parțială; sesiune Stripe în curs nu se modifică
- [x] Schimb de mărime: comandă nouă legată, rezervare cu termen (expiră automat), piesa veche revine la vânzare doar după verificare
- [x] Retururi și retrageri: recepție, verificare (acceptat/respins pe linie), respingere motivată, rambursări parțiale/totale cu plafon pe cantitățile cumpărate și suma încasată, idempotente prin cheie de operație, istorice separate
- [x] Retragere online `/retragere`: număr comandă + email → alegere produse/cantități → confirmare cu dată/oră trimisă pe email; merge fără cont; motiv opțional; IBAN opțional
- [x] Ramburs la COD: transfer cu referință bancară înainte de confirmare; cu cardul prin Stripe idempotent
- [x] Deconturi curier: plăți nedecontate/decontate, import borderou cu potrivire și diferențe de sumă, marcare decontare (`/admin/deconturi`)
- [x] Clienți (listă + detaliu cu comenzi), dashboard (de procesat, vânzări 7/30, stoc mic, retururi deschise, rambursări nedecontate, emailuri eșuate)
- [x] Setări magazin: date firmă, livrare, checkout, prima pagină (colecții, banner mobil, mesaj)

### Faza 6 — Pregătire lansare `[~]`

- [x] Pagini MDX: termeni, confidențialitate, cookies, livrare, retur, ghid mărimi, despre; contact funcțional cu salvare în D1 și limitare cereri
- [x] Subsol: date firmă, link ANPC, pictogramă SAL 250×50, notificare armonizată garanție 2 ani (fără linkul vechi SOL/ODR)
- [x] Mențiunea funcției de retragere în termeni/retur; excepția pentru produse sigilate afișată pe pagina produsului înainte de comandă
- [x] Fără analytics/pixel → nu se încarcă cookie-uri care necesită consimțământ; doar cookie-uri esențiale (coș, sesiune)
- [~] Textele legale (`src/content/pagini/*.mdx`) sunt șablon și trebuie revizuite de jurist/contabil; datele firmei din seed sunt marcate „(date demo)”
- [~] Termenii aplicabili se trimit ca text în emailul de confirmare (suport durabil) — juristul să confirme dacă e suficient sau se dorește PDF
- [~] Accesibilitate: verificat contrast, etichete, focus pe ecranele testate; lipsește audit complet Legea 232/2022 și testare cu cititor de ecran

### Faza 8 — Stripe `[~]` (cod gata, netestat live)

- [x] Stripe Checkout (sesiune expiră după 35 min), comanda se creează `asteapta_plata` cu stoc rezervat
- [x] Doar webhook-ul semnat (`/api/stripe`, `handleStripeWebhook`) marchează comanda plătită; evenimentele se salvează după ID (fără efect dublu)
- [x] Sweep periodic (`sweepStripeSessions` la 5 min) pentru sesiuni fără webhook: întreabă Stripe, expirează, eliberează stocul
- [x] Plată tardivă pe comandă anulată → `plata_tarzie`, rambursare automată cu cardul, notificare admin
- [x] Rambursare totală/parțială cu cardul din admin (`executeCardRefund`, idempotent)
- [ ] Teste reale Stripe pe staging: plată reușită, refuzată, 3D Secure, abandonată, webhook dublat, rambursare (secțiunea 13.7 din plan) — necesită chei de test
- [ ] Chei live doar în producție; comisia de 1,5% + 1 leu de confirmat cu Stripe

### Operare `[~]`

- [x] Cron la 5 min: expirare rezervări, sweep Stripe, reluare emailuri, log pentru confirmări de retragere întârziate
- [x] Cron zilnic 01:20: curățare coșuri, digest stoc mic, copiere fișiere noi în bucket-ul de backup
- [x] Cron săptămânal: export D1 în R2 (`backups/`)
- [ ] Exercițiu real de restaurare din backup (nu a fost rulat)
- [ ] Alerte externe (Cloudflare Workers alerting/email pe `cron_failed`, `withdrawal_confirmation_late`, erori worker)

---

## Ce necesită acțiune înainte de lansare

### Date și conținut (de la tine)

- [ ] Datele firmei: denumire, CUI, Reg. Com., sediu, telefon, email; plătitor de TVA sau nu — introduse în `/admin/setari`
- [ ] Catalog real: SKU, preț, culori, mărimi, măsurători, stoc, compoziție, producător + contact (GPSR), brand, GTIN/EAN sau MPN, furnizor și cost
- [ ] **Fotografii reale** — 56 de imagini Unsplash sunt stand-in (`scripts/seed-data.mjs`); se înlocuiesc din `/admin/produse/[id]`
- [ ] Curierul contractat și tarifele reale de livrare / pragul de livrare gratuită / costul rambursului (să nu depășească costul real)
- [ ] Textele legale revizuite de jurist; adresa de retur; cine primește reclamațiile; procedura de retragere produs din motive de siguranță
- [ ] Termenele de păstrare a datelor confirmate de contabil/jurist (conturi, comenzi, IBAN, emailuri, loguri, backupuri)
- [ ] Programul de facturare (SmartBill sau Oblio) și fluxul e-Factura (5 zile lucrătoare pentru persoane fizice)
- [ ] Verificarea numelui „daico” la OSIM și EUIPO
- [ ] Cu contabilul: cod CAEN, încasarea rambursului, obligațiile pentru ambalaje, TVA 21% dacă e cazul
- [ ] Acordurile DPA semnate/salvate (Cloudflare, Stripe, program facturare, curier) — PDF-uri și lista de date păstrată
- [ ] Acces DNS (Search Console) și cont Merchant Center

### Infrastructură și configurare

- [ ] Creare resurse Cloudflare `staging` și `production` cu `cloudflare.config.ts` (`cf` CLI): D1, R2 (media/privat/backups), Email
- [ ] Secrete în producție și staging: `BETTER_AUTH_SECRET`, `STAGING_PASSWORD`, `TURNSTILE_SECRET_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (test pe staging, live doar în producție)
- [ ] Domeniu public R2 `img.daico.ro` către bucket-ul media (producție); `MEDIA_BASE_URL` corespunzător
- [ ] Verificarea domeniului de expediere `daico.ro` pentru Cloudflare Email și adresa `comenzi@daico.ro`
- [ ] Turnstile configurat (`TURNSTILE_SITE_KEY` în config + secret)
- [ ] Deploy pe staging și parcurgerea listei complete: înregistrare + email real de verificare + resetare, comandă ramburs, retragere fără cont, admin, CSP activ, `noindex`, Basic Auth
- [ ] Restaurări testate din backup (D1 săptămânal + fișiere) pe un mediu separat
- [ ] Alerte Cloudflare configurate pe erori cron și worker
- [ ] Domeniul `daico.ro` în producție, HTTPS, Search Console (sitemap trimis, URL-uri inspectate), Merchant Center (livrare, retururi, import feed), Meta Commerce (feed)
- [ ] O comandă reală cu ramburs pe daico.ro, dusă până la livrare și decont
- [ ] Audit final accesibilitate + testare pe dispozitive reale (iOS/Android), inclusiv adminul pe telefon

### Funcționalități rămase (mici, din fazele 0–7)

- [ ] Export/import CSV pentru **produse** (există doar pentru stoc)
- [ ] Reordonare fotografii din admin prin tragere (sau rămâne sus/jos)
- [ ] Glisare între fotografii pe mobil (opțional)

---

## Amânate (faza 9 / după lansare)

- [ ] Facturare automată prin API (SmartBill/Oblio) și e-Factura — la lansare: PDF încărcat manual în admin
- [ ] AWB automat prin API curier, lockere (easybox, FANbox) — la lansare: număr AWB introdus manual, decont prin import borderou
- [ ] Rapoarte: marjă brută, valoarea stocului, vânzări pe mărime, rată de retur/refuz (cu evidențierea produselor fără cost)
- [ ] Favorite fără cont, produse vizualizate recent, căutare instant cu poze
- [ ] „Anunță-mă când revine mărimea mea”
- [ ] Recenzii doar de la clienți care au cumpărat
- [ ] Newsletter și email pentru coș abandonat (cu acord)
- [ ] Google Analytics și Meta Pixel — **numai** cu banner de consimțământ înainte de încărcare
- [ ] Integrare directă ANAF (nu se face; programul de facturare trimite în e-Factura)

---

## Verificare rapidă

```sh
cd daico-web
npm install
npm run db:migrate
npx astro dev            # http://localhost:4321
npm test                 # servicii (stoc, comenzi, retururi, prețuri)
npm run check            # astro check
npm run build            # Worker
```

Contul admin local din seed: `admin@daico.ro`; parola locală nu este păstrată în documentație. Pentru un cont propriu: înregistrare → verificare din `npx astro dev logs` → `npm run make-admin -- adresa@exemplu.ro` → activare 2FA din `/cont/setari`.

Unelte externe de configurat înainte de lansare, neincluse în cod: Cloudflare (resurse, secrete, domenii, alerte), Stripe (produs, webhook `/api/stripe`, chei), Turnstile, SmartBill/Oblio, curier, Search Console, Merchant Center.
