# SPEC: Raccoglitore carte

## Requisiti utente
- **UR-001** Catalogare carte Pokémon italiane inquadrandole, da foto o da video.
- **UR-002** Identificare ogni carta e poter correggere la proposta.
- **UR-003** Conservare la raccolta in un database locale.
- **UR-004** Consultare la raccolta, con i PS visibili su ogni carta e ordinabile per PS, e vedere cosa manca per espansione.
- **UR-006** Ritrovare la stessa raccolta su più dispositivi, anche per altri utenti, accedendo con Google.
- **UR-005** Usare l'app come singolo file HTML, senza installazione.

## Requisiti di sistema
- **SR-010** (UR-001) Rilevare e raddrizzare una o più carte in un'immagine.
- **SR-013** (UR-001) Con la fotocamera, usare lo scatto dal sensore a piena risoluzione dove il browser lo permette; se fallisce o esce mosso, usare il fotogramma video. Mostrare la risoluzione effettiva.
- **SR-014** (UR-001) Scattare da sola solo con carta ferma e a fuoco; ripetere una volta uno scatto sfocato, poi tenere il migliore dei due. Segnalare con lampo ed esito a schermo solo le carte entrate in coda.
- **SR-015** (UR-001) Mostrare per ogni carta, a scopo di debug, risoluzione, fuoco e tempi.
- **SR-011** (UR-001) Usare WebGPU per bordi, correzione delle ombre e raddrizzamento solo se, misurata sul dispositivo, è più veloce della CPU e dà lo stesso risultato; altrimenti CPU.
- **SR-012** (UR-001) Benchmark eseguibile dall'app, con risultati copiabili.
- **SR-020** (UR-002) Leggere nome e numero in locale e abbinarli al catalogo incorporato.
- **SR-021** (UR-002) Aggiungere da sola una carta solo se numero e totale concordano, insieme al nome o alla sigla dell'espansione, e non ci sono rivali.
- **SR-022** (UR-002) Proporre solo carte sostenute da indizi indipendenti concordi. Se è chiaro solo il nome, mostrarne le stampe senza preselezione; altrimenti dichiarare la carta non riconosciuta.
- **SR-023** (UR-002) Permettere di scartare, una per una o tutte insieme, le carte in attesa o in lettura; la lettura si ferma e lo scarto è annullabile.
- **SR-024** (UR-002) Stabilire il verso della carta da titolo e codice prima di ogni altra lettura; approfondire solo quelli e rileggere tutta la foto soltanto se il bordo non si trova o non si legge nulla.
- **SR-030** (UR-003) Persistenza dietro l'interfaccia `Store`, sostituibile senza toccare il resto.
- **SR-031** (UR-003) Backup, ripristino annullabile ed esportazione CSV.
- **SR-050** (UR-006) Salvare sempre prima in locale; sincronizzare con Supabase quando ci sono accesso e rete. Senza account l'app resta completa.
- **SR-051** (UR-006) Unire le modifiche senza perdere copie: differenze sulle quantità, valore più recente per le note.
- **SR-052** (UR-006) Isolare i dati di ogni utente, sul server e nel browser.
- **SR-040** (UR-005) Codice, catalogo, motore OCR e lingua in un solo HTML; estrazione differita dei blocchi pesanti.

## Tracciabilità (src/tests/app.test.ts)
| Sistema | Sottosistema | Contenuto |
|---|---|---|
| SR-010 | SSR-101 … SSR-107 | rilevamento, più carte, fondo vuoto, omografia, inviluppo, impronta, rotazione |
| SR-010 | SSR-109 … SSR-113 | media mobile veloce, regioni connesse, bordo esterno e non riquadro del disegno |
| SR-011, SR-012 | nessun test unitario | provati nel browser con adattatore WebGPU software, con GPU forzata e senza WebGPU |
| SR-010 | SSR-108 | riconoscimento del formato vero delle foto |
| SR-020 | SSR-201 … SSR-205, SSR-210, SSR-211, SSR-217 | numeri, somiglianza, abbinamento, recupero della barra, ricerca |
| SR-024 | SSR-220 | titolo dritto e capovolto |
| SR-022 | SSR-214 … SSR-216, SSR-218, SSR-219 | testo illeggibile, solo nome, alternative vicine |
| SR-021 | SSR-203, SSR-206 … SSR-209, SSR-212, SSR-213, SSR-221 | regole di certezza e assenza di certezze sbagliate sul campione |
| SR-030 | SSR-301 … SSR-303 | IndexedDB, memoria di riserva, doppioni |
| SR-030, SR-050 | SSR-306 | migrazione dalla prima versione |
| SR-050, SR-051 | SSR-401 … SSR-407 (sync.test.ts) | passaggio fra dispositivi, somme, cancellazioni, risposte perse, raccolte grandi |
| SR-052 | SSR-408 … SSR-410 (sync.test.ts) | regole di accesso sullo schema vero, limiti, rifiuto delle chiavi segrete |
| SR-031 | SSR-304, SSR-305 | backup, CSV |
| SR-040 | nessun test unitario | provato nel browser, da http e da file:// |

UR-004 è verificato a mano nel browser.

## Rischi e mitigazioni
| Rischio | Mitigazione |
|---|---|
| Carta attribuita male (SR-020) | certezza solo con tre conferme; altrimenti conferma manuale; "Correggi" annulla l'aggiunta |
| Riflessi, carte full art o foto sfocate illeggibili (SR-020) | lettura di tutta la foto con contrasto uniformato, attacchi e PS come indizi di riserva, ricerca a mano, richiesta facoltativa a Claude |
| Carte che si toccano viste come una sola (SR-010) | indicazione di lasciare spazio; limite noto |
| Doppioni contati per un tremolio (SR-010) | serve un'assenza di 1,5 s prima di ricontare la stessa carta |
| Il browser svuota i dati (SR-030) | richiesta di archiviazione persistente, backup, avviso se il database non è disponibile |
| Chiave segreta messa nella pagina (SR-052) | la build e l'app la rifiutano; la chiave pubblica da sola non legge nulla |
| Doppio conteggio al primo accesso (SR-051) | se l'account ha già carte, l'app chiede prima di sommare |
| Risposta persa e, prima del nuovo invio, scrittura di un altro dispositivo sulla stessa carta (SR-051) | caso residuo raro: la differenza può contare due volte; si corregge a mano |
| Progetto gratuito sospeso per inattività (SR-050) | l'app continua in locale e invia tutto alla riattivazione |
| Foto HEIC, anche con estensione .jpg, che il browser non apre (SR-010) | formato letto dal contenuto; decodificatore libheif incluso, estratto solo quando serve |
| Driver GPU difettosi o dispositivo perso (SR-011) | confronto con la CPU prima dell'uso, ritorno automatico alla CPU, interruttore nell'app |
| Lettura della foto intera sensibile a scala e grana (SR-020) | parametri scelti su 12 varianti della stessa foto reale (non inclusa nel repository), due scale di lettura |
| Flusso video poco definito, scatto lento o fuori fuoco (SR-013) | scatto dal sensore con limite di 5 s, confronto di nitidezza col video, riduzione filtrata prima del raddrizzamento |
| Carte senza totale lette male (SR-021) | numero accettato solo se almeno tre letture su quattro, con ritagli diversi, coincidono |
| Pagina bloccata all'avvio (SR-040) | blocchi in `text/plain`, estratti dopo il caricamento; l'OCR gira in un worker |
| Catalogo superato da nuove uscite (SR-020) | `make catalog` lo rigenera |
| Aggiornamento di Tesseract.js che annulla la correzione al worker | la build si ferma se il punto da correggere non è unico |
