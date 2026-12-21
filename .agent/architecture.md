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
- `assets/` - Asset statici, font `Supply`, script javascript custom e librerie, immagini dei progetti. Logo in SVG: `assets/images/logo.svg` (pieno), `logo-thin.svg` (sottile, usato nella home), `favicon.svg` (quadrato, chiaro/scuro via `prefers-color-scheme`); i PNG (`logo-white.png` per `og:image`, `icon.png` come ripiego) restano.
- `css/main.css` - File CSS principale contenente l'intero design system e gli stili della home a terminale.
- `index.html` - Home page del sito in stile terminale: colonna singola con nome (glitch), tagline, breve descrizione (`home.intro`), riga di link testuali (cv · github · linkedin · email) e menu numerato (link reali, tasti 1–4).
- `info.html` - Pagina "Info / About me".
- `work.html` - Pagina del portfolio dei progetti.
- `contact.html` - Pagina per i contatti: form che apre il client di posta (`send()` → `mailto:`), recapiti con etichette testuali (`tel`/`mail`/`loc`) e pulsanti `[ copia ]`, link social testuali.
- `counter.html` - Pagina delle statistiche con griglia digitale.

## Data Flow
1. Il client richiede una pagina.
2. Jekyll compila le pagine iniettando le traduzioni appropriate a seconda del prefisso locale (es. `/it/info/` o `/info/` per l'inglese).
3. All'avvio, la pagina registra un hit su CounterAPI (`https://api.counterapi.dev/v1/valeriolibera/visits`, una volta per sessione) via `fetch` (`assets/js/counter.js`) e recupera il conteggio visite (le statistiche orarie sono simulate, vedi `glitch-system.md`).
4. L'engine di corruzione (`corruption.js`) altera dinamicamente i testi evidenziati con la classe `.corrupt-text` in base a tali statistiche.

## Script in `<head>` (ordine)
`_includes/head.html` carica, in quest'ordine e senza `defer` (gli script inline delle pagine chiamano `corrupt_*` in modo sincrono):
1. **Lingua del dispositivo** (inline, emesso solo sulle pagine inglesi, `site.lang == "en"`): se `localStorage['vl-lang'] === 'it'`, oppure se non c'è preferenza e `navigator.languages[0] || navigator.language` inizia per `it`, fa `location.replace('/it' + page.url + search + hash)`. Le pagine italiane non hanno lo script, quindi niente loop.
2. **Tema anti-flash** (inline, prima del CSS): `localStorage['vl-theme']` (`dark`/`light`), altrimenti `prefers-color-scheme`; imposta `data-theme` su `<html>`. Default `light`.
3. `counter.js`, `corruption.js`, `site.js`, poi `css/main.css`.

Più i `<link rel="alternate" hreflang>` (en, it, x-default → en) costruiti con `site.url`.

## Tema chiaro/scuro
- Tutti i colori di `css/main.css` passano da variabili in `:root`; il blocco `[data-theme="dark"]` le ridefinisce. Fuori dalle definizioni restano solo i `#000` delle `mask-image` delle particelle (contano solo come alfa). Niente colori fissi negli stili inline delle pagine.
- In tema scuro `.term-logo` è invertito con `filter: invert(1)`; foto dei lavori e avatar no.
- Selettore nel footer (`LIGHT / DARK`, it `CHIARO / SCURO`): due `<button data-set-theme>` con `aria-pressed`; l'opzione attiva è evidenziata via CSS da `html[data-theme]`, quindi è corretta anche prima che giri il JS.
- `assets/js/site.js`: unico posto per la logica UI globale — click sul selettore tema (salva `vl-theme`), click sui link lingua `a[data-lang]` del footer (salva `vl-lang`, così la scelta esplicita vince sulla lingua del browser), e segue i cambi di `prefers-color-scheme` finché non c'è una scelta salvata. Usa event delegation perché è caricato in `<head>`.

## Accessibilità
Ogni layout ha come primo elemento del body un link "salta al contenuto" (`.skip-link`, visibile solo al focus) verso `#main-content` (`default`, `fullwidthdefault`) o `#main-home` (home).

