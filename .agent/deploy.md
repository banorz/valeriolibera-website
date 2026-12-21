# Deployment & Local Dev - Valerio Libera Website

## Sviluppo Locale con Docker
Il sito è configurato per essere eseguito localmente tramite Docker Compose per evitare conflitti con le versioni locali di Ruby e Jekyll.

### Requisiti
- Docker Desktop attivo sulla macchina host.

### Comandi
- Avvio del server locale:
  ```bash
  docker compose up -d
  ```
- Visualizzazione dei log di compilazione/esecuzione:
  ```bash
  docker compose logs -f
  ```
  *Nota*: se si modifica `_config.yml`, è necessario riavviare il container poiché le configurazioni globali vengono caricate all'avvio:
  ```bash
  docker compose restart jekyll
  ```
- Spegnimento dell'ambiente:
  ```bash
  docker compose down
  ```

### Gotchas di Sviluppo Locale
1. **Caching di Jekyll**: a volte le traduzioni non vengono aggiornate all'istante a causa del caching di Jekyll. In tal caso, si può cancellare manualmente la directory `.jekyll-cache` o riavviare il container.
2. **File CNAME**: il file `CNAME` alla root indica a GitHub Pages il dominio personalizzato `www.valeriolibera.it`. Non deve essere rimosso o alterato.

## Deployment in Produzione
GitHub Pages serve il ramo `gh-pages` (dominio `www.valeriolibera.it`, dietro Cloudflare). Dal 2026-12-21 il rilascio si fa con build locale:

1. Build di produzione in una cartella fuori dal repo (stessa immagine del dev server, URL di produzione perché si usa `build` e non `serve`):
   ```bash
   docker compose run --rm -T -v /percorso/out:/out -e JEKYLL_ENV=production jekyll \
     sh -c "bundle install --quiet && bundle exec jekyll build --disable-disk-cache --config _config.yml,_config_dev.yml -d /out"
   ```
   `_config_dev.yml` serve anche qui: disattiva `jekyll-minifier`, che richiede un runtime JS assente nell'immagine.
2. Copiare il contenuto su un checkout di `gh-pages` **conservando `CNAME` e `.nojekyll`** (`rsync -a --delete --exclude .git --exclude CNAME --exclude .nojekyll`), commit e push.

### Gotchas
- **Non pubblicare tramite push su `master`**: il workflow `.github/workflows/build-jekyll.yml` presente su `master` sovrascrive `gh-pages` con `cname: 'scalastic.io'` e romperebbe il dominio. Va corretto prima di riusarlo.
- `master` è divergente da `feature/reorganize-site` (ha workflow, CNAME e un Gemfile diversi) e non contiene il sito pubblicato.
- Cloudflare fa tenere CSS/JS in cache ai browser per 4 ore: per questo gli URL in `_includes/head.html` hanno `?v=<data di build>`.
