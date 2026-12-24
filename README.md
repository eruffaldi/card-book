# Raccoglitore carte

App personale in un singolo HTML per catalogare carte Pokémon italiane da fotocamera, foto o video. Il riconoscimento è tutto nel browser: rilevamento della carta, lettura di nome e numero, abbinamento al catalogo incorporato.

Codifica scelta: Base64 su gzip, estratta dopo il caricamento della pagina.

## Uso
- `make dev`: sviluppo su http://localhost:3000
- `make test`: controllo dei tipi e test
- `make build`: produce `dist/index.html`; si ferma se un test fallisce
- `make catalog DB=/percorso/cards-database`: aggiorna il catalogo da un clone di TCGdex

La fotocamera richiede https, localhost o un file aperto da un browser desktop. Altrove si usano Foto e Video.

## Velocità
`src/engine.ts` sceglie CPU o WebGPU per ogni operazione, misurandole sul dispositivo. La lettura del testo (Tesseract) resta su CPU, con due lettori in parallelo quando ci sono almeno 4 core. Benchmark: sezione **Dati > Velocità**.

Due percorsi di riconoscimento, da scegliere in alto nella schermata: **Carta** (carta intera) e **Codice** (solo sigla e numero in basso, letti di continuo dal video come un codice a barre).

## Indice visivo
Il workflow **Embeddings** scarica una volta sola le immagini ufficiali da TCGdex, calcola un vettore DINOv2-small per carta e salva `embeddings.bin` e `embeddings.json` nella release `embeddings`. Le immagini non vengono pubblicate. A ogni pubblicazione `scripts/visual.ts` ne ricava `dist/visual/` (27 MB: modello, indice, motore), che l'app scarica alla prima scansione e conserva nella cache del browser. Il disegno indica i candidati, il testo conferma: senza `visual/` l'app riconosce le carte dal solo testo. Per provarlo in locale: file della release in `visual-src/`, poi `npm run build && npm run visual`.

## Pubblicazione
A ogni push su `main` il workflow **Pubblica** esegue i test, costruisce l'app e la mette su GitHub Pages. Va attivato una volta: **Settings > Pages > Source: GitHub Actions**.

## Persistenza
`src/store.ts` salva in IndexedDB e tiene traccia delle modifiche da inviare. `src/cloud.ts` le sincronizza con Supabase dopo l'accesso con Google. Per attivarla: [SUPABASE.md](SUPABASE.md). Le foto non vengono inviate.

## Attribuzioni
- **TCGdex cards-database**, dati delle carte, MIT, © 2021 TCGdex, https://github.com/tcgdex/cards-database. Le immagini ufficiali si caricano da assets.tcgdex.net quando c'è rete.
- **Tesseract.js 7** e **tesseract.js-core**, Apache 2.0, https://github.com/naptha/tesseract.js (worker modificato in un punto da `scripts/bundle.ts`)
- **ONNX Runtime Web**, MIT, https://github.com/microsoft/onnxruntime
- **DINOv2-small** (Meta AI), Apache 2.0, https://github.com/facebookresearch/dinov2
- **Modello italiano di Tesseract** (`@tesseract.js-data/ita`), Apache 2.0, https://github.com/tesseract-ocr/tessdata_best
- **supabase-js 2**, MIT, https://github.com/supabase/supabase-js
- **libheif** tramite `libheif-js`, LGPL 3.0, https://github.com/catdad-experiments/libheif-js e https://github.com/strukturag/libheif (incluso senza modifiche, come blocco separato `p-heif`)
- **DINOv2-small** di Meta, versione ONNX di `onnx-community/dinov2-small`, Apache 2.0, usato per l'indice visivo
- **PGlite**, solo nei test, Apache 2.0, https://github.com/electric-sql/pglite
- **Lexend**, SIL Open Font License 1.1, da Google Fonts quando c'è rete

### Licenza MIT di TCGdex
MIT License

Copyright (c) 2021 TCGdex

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Pokémon e i nomi delle carte appartengono ai rispettivi titolari. App non affiliata a Nintendo o The Pokémon Company.
