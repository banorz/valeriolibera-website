# Worker del form contatti

Riceve il POST JSON del form (`contact.html` + `assets/js/contact.js`) su `https://www.valeriolibera.it/api/contact`, lo controlla e ti avvisa su Telegram, l'unico canale necessario. Non salva niente, a meno che tu non attivi l'archivio facoltativo, e nei log non finiscono nomi, indirizzi o messaggi. I record MX su Aruba non si toccano.

Senza archivio, un messaggio troppo lungo per Telegram arriva per intero in più parti, numerate dalla seconda in poi: `(2/3)`, `(3/3)`. Con l'archivio arriva sempre un solo messaggio, con i primi 1024 caratteri e il link per leggere il resto.

## Messa in funzione (una volta sola)

Tutti i comandi `wrangler` vanno lanciati da `worker/contact/`.

1. **Bot**: su Telegram scrivi a `@BotFather`, comando `/newbot`. Ti dà il token: è un segreto, non va scritto in nessun file.
2. **Chat id**: apri la chat con il nuovo bot, premi *Avvia* e mandagli un messaggio (un bot non può scriverti per primo). Poi apri nel browser `https://api.telegram.org/bot<TOKEN>/getUpdates` e copia il numero in `message.chat.id`.
3. Imposta il numero come segreto: `npx wrangler secret put TELEGRAM_CHAT_ID` (non va scritto in `wrangler.toml`, il repository è pubblico).
4. Accedi a Cloudflare e imposta il segreto:
   ```bash
   npx wrangler login
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   ```
   Il Worker non esiste ancora: se wrangler chiede di crearlo, rispondi sì.
5. Pubblica il Worker:
   ```bash
   npx wrangler deploy
   ```
6. Prova prima di toccare il sito (ti deve arrivare un messaggio su Telegram):
   ```bash
   curl -i https://www.valeriolibera.it/api/contact -H 'content-type: application/json' \
     -d '{"type":"other","name":"Prova","email":"prova@example.com","message":"Test"}'
   ```
7. In `_config.yml` metti `contact_endpoint: "/api/contact"` e rilascia il sito (`.agent/deploy.md`).

Se cambi `wrangler.toml` o il codice, rilancia `npx wrangler deploy`; i segreti restano.

### Extra facoltativo: anche per e-mail, con Brevo

Non serve per far funzionare il form: se non lo configuri resta spento. Se un giorno lo vuoi, puoi usare l'account Brevo che hai già per un altro progetto, meglio con una chiave API dedicata; gli invii contano nel piano di quell'account.

1. In Brevo aggiungi e verifica il mittente o il dominio `valeriolibera.it`. Se chiede record DNS, si aggiungono in Cloudflare; gli MX restano come sono.
2. Compila `MAIL_FROM` (il mittente verificato) e `MAIL_TO` in `wrangler.toml`.
3. `npx wrangler secret put BREVO_API_KEY`, poi `npx wrangler deploy`.

Rispondendo all'e-mail scrivi direttamente a chi ha compilato il form. Con entrambi i canali attivi, basta che uno funzioni perché chi scrive veda "Messaggio inviato".

## Archivio (facoltativo)

Salva una copia di ogni richiesta valida in un database Cloudflare D1, anche se poi la notifica non parte. Se il database non risponde, la richiesta arriva comunque su Telegram, per intero.

1. Crea il database (se wrangler propone di aggiungerlo alla configurazione, rispondi no):
   ```bash
   npx wrangler d1 create valeriolibera-contact
   ```
2. In `wrangler.toml` togli il commento al blocco `[[d1_databases]]` e incolla il `database_id` che ti ha stampato.
3. Crea la tabella e pubblica:
   ```bash
   npx wrangler d1 execute valeriolibera-contact --remote --file=./schema.sql
   npx wrangler deploy
   ```

`schema.sql` serve per un database nuovo. Se il database esiste già ma è di prima dei limiti antispam (manca la colonna `ip_hash`), applica invece, una volta sola e prima del deploy:

```bash
npx wrangler d1 execute valeriolibera-contact --remote --file=./migrations/002_limits.sql
```

**Link di lettura.** Ogni notifica contiene un link a una pagina con la richiesta completa. Il link è privato solo perché è impossibile da indovinare: chiunque lo abbia può leggere quel messaggio, senza password. Quindi non inoltrarlo. Cancellando la riga dal database il link smette di funzionare.

**Leggere tutto.** Nella dashboard di Cloudflare apri *D1 SQL database* → `valeriolibera-contact`: in *Tables* c'è la tabella `messages`, in *Console* puoi lanciare le query. Richieste per cui non è partita nessuna notifica (`notified = 0`):

```sql
SELECT id, created_at, type, name, email, phone, message FROM messages WHERE notified = 0 ORDER BY id DESC;
```

**Pulizia.** Sono dati personali di chi ti ha scritto: tienili solo finché servono. Per cancellare le richieste più vecchie di 12 mesi (e i loro link):

```sql
DELETE FROM messages WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-12 months');
```

**Costi.** D1 è compreso nel piano gratuito di Workers: 100.000 righe scritte e 5 milioni lette al giorno, 500 MB per database (limiti letti nella documentazione a dicembre 2026). Oltre i limiti D1 dà errore: l'archivio si ferma, le notifiche no.

## Limiti antispam

| Limite | Valore | Dove si cambia in `wrangler.toml` |
|---|---|---|
| Invii ravvicinati, per IP | 5 al minuto | `RATE_LIMIT` |
| Messaggi accettati, per IP | 5 al giorno (UTC) | `LIMIT_IP_DAY` |
| Messaggi accettati, in totale | 10 nell'ultima ora | `LIMIT_HOUR` |
| Messaggi accettati, in totale | 30 nelle ultime 24 ore | `LIMIT_DAY` |
| Aperture dei link di lettura, per IP | 30 al minuto | `READ_LIMIT` |

Dopo una modifica serve `npx wrangler deploy`. I tre `LIMIT_*` contano le righe dell'archivio, quindi senza D1 non valgono. I limiti al minuto sono approssimativi: Cloudflare li conta separatamente in ogni sua sede.

**Che cosa succede.** Oltre un limite la richiesta viene rifiutata: non viene salvata, non ti arriva, e chi scrive legge di riprovare più tardi o di usare l'e-mail. Se scatta un limite totale ricevi un avviso su Telegram, al massimo uno al giorno (UTC); per i limiti per IP nessun avviso. In più, chi compila il campo nascosto o invia entro 2,5 secondi dall'apertura della pagina è trattato come un bot: vede "Messaggio inviato", ma non arriva niente.

**IP.** L'indirizzo non viene salvato: nell'archivio c'è solo un'impronta (`ip_hash`) che cambia ogni giorno, quindi non permette di riconoscere la stessa persona in giorni diversi. Perché non si possa risalire all'IP per tentativi, imposta un segreto lungo e casuale:

```bash
openssl rand -hex 32 | npx wrangler secret put IP_HASH_SALT
```

**Se il controllo si guasta** (`limit check failed` nei log) il messaggio passa: meglio uno spam in più che un cliente perso.

**Piano gratuito.** Superare le quote di Cloudflare blocca le richieste: oltre 100.000 richieste al giorno il Worker risponde con un errore, e oltre 100.000 righe scritte o 5 milioni lette al giorno D1 rifiuta le query. La documentazione prevede addebiti per consumo solo sul piano a pagamento (verificato a dicembre 2026).

## Se non arriva niente

`npx wrangler tail` mostra gli errori in diretta, per esempio `contact: telegram failed (HTTP 401)`:

- Telegram 401 o 404: token sbagliato. 400 o 403: chat id sbagliato, o non hai premuto *Avvia*.
- Brevo (solo se lo usi) 401: chiave sbagliata, o blocco degli IP non autorizzati attivo in Brevo. 400: mittente non verificato.
- `archive failed`: l'archivio non ha risposto o manca la tabella (`schema.sql`); la notifica parte lo stesso.
- `limit check failed`: conteggio dei limiti non riuscito, di solito perché manca `ip_hash` (`migrations/002_limits.sql`).
- `no channel configured`: manca il token o `TELEGRAM_CHAT_ID`.

## Prova in locale

Serve solo Node 22, dalla radice del repo.

```bash
node --test worker/contact/test/*.test.mjs
```

Server di prova con canali simulati, che non invia niente:

```bash
FAKE_CHANNELS=1 TELEGRAM_BOT_TOKEN=finto TELEGRAM_CHAT_ID=1 \
ALLOWED_ORIGINS=http://localhost:4000 FAKE_DB=1 node worker/contact/dev-server.mjs
```

Con `FAKE_DB=1` c'è anche un archivio in memoria: il terminale stampa il link della pagina di lettura. Toglilo per provare senza archivio.

Anche i limiti al minuto sono simulati. Per provare quelli totali aggiungi per esempio `LIMIT_HOUR=2`; con curl puoi fingerti visitatori diversi con `-H 'cf-connecting-ip: 192.0.2.1'`.

Senza `FAKE_CHANNELS=1` e con token e chat id veri invia davvero. La porta si cambia con `PORT` (default 8787).

Per usarlo dal form vero, avvia l'anteprima con l'endpoint puntato al server di prova (prima `docker compose down`, se la porta 4000 è occupata) e apri `http://localhost:4000/it/contact/`:

```bash
docker compose run --rm -p 4000:4000 jekyll sh -c '
  echo "contact_endpoint: http://127.0.0.1:8787/api/contact" > /tmp/local.yml
  bundle install --quiet && bundle exec jekyll serve --force_polling -H 0.0.0.0 -P 4000 \
    -d /tmp/site --config _config.yml,_config_dev.yml,/tmp/local.yml'
```

Non mettere `contact_endpoint` in `_config_dev.yml`: quel file entra anche nella build di produzione.

## Tornare indietro

Rimetti `contact_endpoint: ""` in `_config.yml` e rilascia il sito: il form torna ad aprire il programma di posta. Il Worker può restare dov'è; per toglierlo, `npx wrangler delete`.
