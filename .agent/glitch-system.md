# Glitch / Text Corruption System - Valerio Libera Website

## Concetto Chiave
La particolarità tecnica ed estetica del sito è la corruzione casuale del testo: gli elementi con classe `.corrupt-text` si "corrompono" ogni tanto con caratteri casuali Unicode.
In passato la probabilità dipendeva dalle visite (CounterAPI); il contatore visite è stato rimosso e oggi la probabilità in AUTO è fissa.

## Componenti del Sistema
1. **Glitch Engine (`assets/js/corruption.js`)**:
   - In AUTO la probabilità è fissa: `defaultCorruptionProbability = 0.035` (per tick, con clamp minimo 0.01 in `corrupt_text`). Nessuna chiamata di rete, nessuna cache: all'avvio vengono rimosse le vecchie chiavi `corruption` e `lastCorruptionCheck` da `localStorage`.
   - Per ogni elemento con classe `.corrupt-text`, viene impostato un timer (`setInterval`) che ogni 500ms valuta la probabilità. Se la condizione è soddisfatta, sostituisce un carattere a caso della stringa con un carattere Unicode casuale (`corrupt_randomChar()`: esclude controlli/spazio, `<`, `>`, `&`, 0x7F–0xA0 e surrogati, per non rompere l'HTML). Il testo originale viene catturato una sola volta per elemento (`element.corruptOriginalText`); per cambiare il contenuto di un `.corrupt-text` a runtime usare `corrupt_setText(element, html)`.
   - `corrupt_checkProbability(callback)` imposta la probabilità (0 in order, 0.8 in chaos, altrimenti il default), chiama `callback`, `corrupt_init()` ed emette `corruptionchange`, tutto in modo sincrono.
   - Il nome nella home (`h1.term-name`) **non** ha `.corrupt-text`: non glitcha. Al momento nessuna pagina usa `.corrupt-text`; la probabilità resta usata dalle particelle della home (via `corruptionchange`).
2. **Chaos & Order Control (easter egg da console)**:
   - Nessuna UI: il footer è solo un footer (nome, P.IVA/VAT, licenza CC BY 4.0, link social, switch lingua) e avvia il motore con `corrupt_checkProbability(); corrupt_init();`.
   - Da console del browser: `chaos()` forza **Chaos Mode** (probabilità 0.8 per tick), `order()` forza **Order** (probabilità 0, testo ripristinato), `auto()` torna al comportamento normale. Al caricamento `corruption.js` stampa in console `> chaos()  order()  auto()`.
   - Le tre funzioni chiamano `setForcedMode('chaos' | 'order' | null)`. La modalità forzata vive solo in memoria (`corrupt_forcedMode`) per la pagina corrente: non viene persistita e si azzera a ogni navigazione. All'avvio viene rimossa l'eventuale vecchia chiave `corrupt_forcedMode` da `localStorage` (versioni precedenti la salvavano).
3. **Evento `corruptionchange`**: a ogni cambio di probabilità/modalità `corrupt_notifyChange()` emette su `window` un `CustomEvent('corruptionchange', { detail: { probability, mode } })` (probabilità effettiva: 0 in order, 0.8 in chaos; `mode` = `chaos|order|auto`). La home lo ascolta per reinizializzare le particelle (deduplicato, con destroy dell'istanza precedente).
4. **Reduced motion**: `corrupt_reducedMotion()` (unico punto che legge `prefers-reduced-motion: reduce`). In AUTO la probabilità effettiva è 0; un `chaos()` esplicito esplicito resta rispettato. Particelle ferme e senza hover (salvo CHAOS), niente glitch avatar in info, uscita home immediata, CSS senza blink/transizioni.
