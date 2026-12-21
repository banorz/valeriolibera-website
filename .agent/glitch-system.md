# Glitch / Text Corruption System - Valerio Libera Website

## Concetto Chiave
La particolarità tecnica ed estetica del sito è la corruzione casuale del testo basata sul traffico reale del sito.
Più visite riceve il sito nell'ultima ora rispetto al massimo storico registrato, maggiore è la probabilità che il testo evidenziato si "corrompa" con caratteri casuali Unicode.

## Componenti del Sistema
1. **Servizio di Counter (`assets/js/counter.js`)**:
   - Usa CounterAPI: `counterURL = https://api.counterapi.dev/v1/valeriolibera/visits`. `counterPageHit()` fa `GET {counterURL}/up` (una volta per sessione, flag `hit_registered` in `sessionStorage`); `counterGetStats()` fa `GET {counterURL}/` (slash finale per evitare il 301 che perde gli header CORS).
   - Ai callback passa un oggetto con:
     - `total`: visite totali (il `count` reale di CounterAPI).
     - `last_hour`: **simulato** (valore casuale 1–2): CounterAPI non fornisce le visite dell'ultima ora.
     - `max_value`: **fisso a 20** (simulato): nessun picco storico disponibile.
   - Di conseguenza la probabilità "basata sul traffico" oggi è in pratica pseudo-casuale nell'intervallo ~0.017–0.033.
2. **Glitch Engine (`assets/js/corruption.js`)**:
   - Calcola la probabilità di corruzione come: `corruption = last_hour / max_value / 3`.
   - Limita questo valore tra `0.005` (minimo) e `0.33` (massimo) per evitare la completa illeggibilità del sito.
   - Per ogni elemento con classe `.corrupt-text`, viene impostato un timer (`setInterval`) che ogni 500ms valuta la probabilità. Se la condizione è soddisfatta, sostituisce un carattere a caso della stringa con un carattere Unicode casuale (`corrupt_randomChar()`: esclude controlli/spazio, `<`, `>`, `&`, 0x7F–0xA0 e surrogati, per non rompere l'HTML). Il testo originale viene catturato una sola volta per elemento (`element.corruptOriginalText`); per cambiare il contenuto di un `.corrupt-text` a runtime usare `corrupt_setText(element, html)`.
   - La probabilità calcolata è messa in cache in `localStorage` (`corruption`, `lastCorruptionCheck`) e ricalcolata allo scoccare dell'ora.
3. **Chaos & Order Control (easter egg da console)**:
   - Nessuna UI: il footer è solo un footer (nome, P.IVA/VAT, licenza CC BY 4.0, link social, switch lingua) e avvia il motore con `corrupt_checkProbability(); corrupt_init();`.
   - Da console del browser: `chaos()` forza **Chaos Mode** (probabilità 0.8 per tick), `order()` forza **Order** (probabilità 0, testo ripristinato), `auto()` torna al comportamento normale. Al caricamento `corruption.js` stampa in console `> chaos()  order()  auto()`.
   - Le tre funzioni chiamano `setForcedMode('chaos' | 'order' | null)`. La modalità forzata vive solo in memoria (`corrupt_forcedMode`) per la pagina corrente: non viene persistita e si azzera a ogni navigazione. All'avvio viene rimossa l'eventuale vecchia chiave `corrupt_forcedMode` da `localStorage` (versioni precedenti la salvavano).
4. **Evento `corruptionchange`**: a ogni cambio di probabilità/modalità `corrupt_notifyChange()` emette su `window` un `CustomEvent('corruptionchange', { detail: { probability, mode } })` (probabilità effettiva: 0 in order, 0.8 in chaos; `mode` = `chaos|order|auto`). La home lo ascolta per reinizializzare le particelle (deduplicato, con destroy dell'istanza precedente); `counterGetStats` è single-flight (richieste concorrenti condividono una sola `fetch`).
5. **Reduced motion**: `corrupt_reducedMotion()` (unico punto che legge `prefers-reduced-motion: reduce`). In AUTO la probabilità effettiva è 0; un `chaos()` esplicito esplicito resta rispettato. Particelle ferme e senza hover (salvo CHAOS), niente glitch avatar in info, uscita home immediata, CSS senza blink/transizioni.
