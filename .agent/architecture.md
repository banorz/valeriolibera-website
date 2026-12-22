# Architecture - Valerio Libera Website

## Tech Stack
- **Static Site Generator**: Jekyll (Ruby-based)
- **Styling**: Vanilla CSS (`css/main.css`)
- **Interactive Scripts**: Vanilla JS (niente jQuery/Modernizr) + Particles.js
- **Multilingual Support**: `jekyll-multiple-languages-plugin`

## Repo Layout & Directory Structure
- `_config.yml` - Configurazione globale, lingue abilitate (`it`, `en`), plugin registrati.
- `_i18n/` - File di traduzione YAML (`it.yml`, `en.yml`).
- `_includes/` - Frammenti HTML riutilizzabili (`head.html`, `header.html`, `footer.html`, `works.html`).
- `_layouts/` - Layout di pagina (`default.html`, `home.html`, `fullwidthdefault.html`).
- `_works/` - Collezione Jekyll dei progetti/esperienze lavorative (ogni progetto ha un file markdown).
- `assets/` - Asset statici, font `Supply`, script javascript custom e librerie, immagini dei progetti. Logo in SVG: `assets/images/logo.svg` (usato nella home), `favicon.svg` (quadrato, chiaro/scuro via `prefers-color-scheme`); i PNG (`logo-white.png` per `og:image`, `icon.png` come ripiego) restano.
- `css/main.css` - File CSS principale contenente l'intero design system e gli stili della home a terminale.
- `index.html` - Home page del sito in stile terminale: colonna singola con nome (statico, senza glitch), tagline, breve descrizione (`home.intro`), riga di link testuali (cv · github · linkedin · email) e menu numerato (link reali, tasti 1–4).
- **Navigazione** (stesso ordine nel menu della home e nella command bar di `_includes/header.html`): 01 INFO `/info/` · 02 PROGETTI `/projects/` · 03 LAVORI `/work/` · 04 CONTATTO `/contact/`. La musica non è nel menu: link discreto `kloaka records ↗` nel footer (gruppo sinistro) e una riga in fondo al box "about" di `info.html` (`info.music`).
- `info.html` - Pagina "Info / About me".
- `projects.html` - Prodotti propri, open source e musica. Dati in `_data/projects.yml` (nell'ordine di pubblicazione: name, status `live`/`dev`/`request` → etichette `projects.status_*`, stack, desc_it/desc_en; facoltativi `url`, `cta: contact` per il link alla pagina contatti, `image` in `assets/images/projects/` con `image_width`/`image_height`), `_data/opensource.yml` (name, url, lang, desc_it/desc_en) e `_data/music.yml` (name, url, role_it/role_en, desc_it/desc_en): per aggiungere un elemento basta una voce. La lingua si sceglie con `site.lang`.
- `work.html` - Lavori per clienti: tag tecnologie + collezione `_works` (`_includes/works.html`, testi in `_i18n` sotto `works:`, ordine con `order_number`). Lo screenshot è il campo `image` del front matter (nome file in `assets/images/works/`); senza `image` la card mostra un riquadro tratteggiato con `works.private_preview`. `image_position: left` (anche in `projects.yml`) tiene il lato sinistro quando l'immagine viene ritagliata. Se c'è `link`, in fondo alla card esce `visita ↗`.
- `contact.html` - Form guidato + recapiti (`tel`/`mail`/`loc` con pulsanti `[ copia ]`, script inline) e link social. Il form (`assets/js/contact.js`, caricato solo qui con `?v=`): scelta del tipo di richiesta (radio `project`/`consulting`/`team`/`other`) che mostra/abilita solo il gruppo `.form-cond[data-when]` corrispondente (gli altri sono `hidden` + `disabled`, quindi fuori da validazione e invio; i `required` dei campi condizionali li mette il JS da `data-required`, così senza JS tutti i gruppi restano visibili e non obbligatori), campi comuni, honeypot `website`. Invio: se `data-endpoint` (da `site.contact_endpoint` in `_config.yml`) è vuoto apre un `mailto:` con oggetto `[Tipo] Nome` e corpo compilato; altrimenti fa POST JSON `{type, name, email, phone, message, details, lang, hp}` e mostra l'esito nella regione `aria-live`. `buildMailto`/`buildPayload` sono funzioni pure esportate con `module.exports` per i test in Node.

## Backend del form contatti
`worker/contact/` contiene il Cloudflare Worker (senza dipendenze, escluso dalla build Jekyll) che riceve il POST del form su `www.valeriolibera.it/api/contact`, lo valida e notifica via Telegram e, se configurato, via e-mail con Brevo. Con il database D1 facoltativo (`schema.sql`, binding `DB`) archivia ogni richiesta e manda su Telegram un'anteprima con il link alla pagina `/api/contact/m/<token>`, servita dallo stesso Worker. Limiti antispam: raffiche per IP (binding `RATE_LIMIT`/`READ_LIMIT`), tetti per IP, orari e giornalieri contati su D1 (`LIMIT_*` in `wrangler.toml`) e scarto silenzioso degli invii sotto i 2,5 secondi (`elapsed`); oltre un limite il Worker risponde 429 e il form mostra `contact.limited`. Si attiva con `contact_endpoint: "/api/contact"` in `_config.yml`, solo dopo il deploy del Worker. Etichette dei campi e limiti di lunghezza stanno sia in `contact.html` sia in `src/index.js`: se cambi il form aggiorna entrambi (un test controlla le etichette). Messa in funzione, prove locali e rollback: `worker/contact/README.md`.

## Data Flow
1. Il client richiede una pagina.
2. Jekyll compila le pagine iniettando le traduzioni appropriate a seconda del prefisso locale (es. `/it/info/` o `/info/` per l'inglese).
3. L'engine di corruzione (`corruption.js`) altera dinamicamente i testi evidenziati con la classe `.corrupt-text` con una probabilità fissa (nessun contatore visite, nessuna chiamata di rete; vedi `glitch-system.md`).

## Script in `<head>` (ordine)
`_includes/head.html` carica, in quest'ordine e senza `defer` (gli script inline delle pagine chiamano `corrupt_*` in modo sincrono):
1. **Lingua del dispositivo** (inline, emesso solo sulle pagine inglesi, `site.lang == "en"`): se `localStorage['vl-lang'] === 'it'`, oppure se non c'è preferenza e `navigator.languages[0] || navigator.language` inizia per `it`, fa `location.replace('/it' + page.url + search + hash)`. Le pagine italiane non hanno lo script, quindi niente loop.
2. **Tema anti-flash** (inline, prima del CSS): `localStorage['vl-theme']` (`dark`/`light`), altrimenti `prefers-color-scheme`; imposta `data-theme` su `<html>`. Default `light`.
3. `corruption.js`, `site.js`, poi `css/main.css`.

Più i `<link rel="alternate" hreflang>` (en, it, x-default → en) costruiti con `site.url`.

## Tema chiaro/scuro
- Tutti i colori di `css/main.css` passano da variabili in `:root`; il blocco `[data-theme="dark"]` le ridefinisce. Fuori dalle definizioni restano solo i `#000` delle `mask-image` delle particelle (contano solo come alfa). Niente colori fissi negli stili inline delle pagine.
- In tema scuro `.term-logo` è invertito con `filter: invert(1)`; foto dei lavori e avatar no.
- Selettore nel footer (`LIGHT / DARK`, it `CHIARO / SCURO`): due `<button data-set-theme>` con `aria-pressed`; l'opzione attiva è evidenziata via CSS da `html[data-theme]`, quindi è corretta anche prima che giri il JS.
- `assets/js/site.js`: unico posto per la logica UI globale — click sul selettore tema (salva `vl-theme`), click sui link lingua `a[data-lang]` del footer (salva `vl-lang`, così la scelta esplicita vince sulla lingua del browser), e segue i cambi di `prefers-color-scheme` finché non c'è una scelta salvata. Usa event delegation perché è caricato in `<head>`.

## Accessibilità
Ogni layout ha come primo elemento del body un link "salta al contenuto" (`.skip-link`, visibile solo al focus) verso `#main-content` (`default`, `fullwidthdefault`) o `#main-home` (home).

