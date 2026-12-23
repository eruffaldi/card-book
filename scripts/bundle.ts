/** Compone dist/index.html: codice, catalogo, motore OCR e lingua in un solo file (Base64 su gzip). */
import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { readConfig } from "../src/cloud";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const at = (p: string) => new URL(`../${p}`, import.meta.url);
// Numero di versione: cresce da solo a ogni pubblicazione su GitHub. Con data e inizio del commit è visibile nell'app.
const number = process.env.APP_VERSION ?? (process.env.GITHUB_RUN_NUMBER ? `1.${process.env.GITHUB_RUN_NUMBER}` : "locale"), sha = (process.env.GITHUB_SHA ?? "").slice(0, 7);
const stamp = `${number}, ${new Date().toLocaleString("it", { timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "short" })}${sha ? ` (${sha})` : ""}`;
const r = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, define: { __BUILD__: JSON.stringify(stamp), __VERSION__: JSON.stringify(number) }, format: "iife", target: "es2022", charset: "utf8", legalComments: "inline" });
// Il motore precede il worker nello stesso Blob: definisce TesseractCore ed evita ogni download.
const core = readFileSync(at("node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js"), "utf8"), worker = readFileSync(at("node_modules/tesseract.js/dist/worker.min.js"), "utf8");
// Tesseract.js 7.0.0: con una lingua passata in memoria usa i dati al posto del nome. Correzione puntuale e verificata.
const bug = '"string"==typeof t?t:t.data})).join("+")';
if (worker.split(bug).length !== 2) throw new Error("Worker Tesseract cambiato: rivedere la correzione della lingua in memoria");
const fixed = worker.replace(bug, '"string"==typeof t?t:t.code})).join("+")');
const parts: Record<string, string> = {
  APP: r.outputFiles[0]!.text.replace(/<\/script/gi, "<\\/script"),
  CATALOG: readFileSync(at("src/assets/catalog.json.gz")).toString("base64"),
  ITA: readFileSync(at("node_modules/@tesseract.js-data/ita/4.0.0_best_int/ita.traineddata.gz")).toString("base64"),
  HEIF: gzipSync(readFileSync(at("node_modules/libheif-js/libheif-wasm/libheif-bundle.js")), { level: 9 }).toString("base64"),
  TESSERACT: gzipSync(`${core}\n;self.TesseractCore=TesseractCore;\n${fixed}`, { level: 9 }).toString("base64"),
};
const { SUPABASE_URL: url, SUPABASE_KEY: key } = process.env;
let shell = readFileSync(at("src/index.html"), "utf8");
if (url || key) {
  const cfg = JSON.stringify({ url: url ?? "", key: key ?? "" });
  readConfig(cfg); // ferma la build con una chiave segreta o un indirizzo sbagliato
  shell = shell.replace(/(<script id="cloud-config"[^>]*>)[^<]*/, (_, t: string) => t + cfg.replace(/</g, "\\u003c"));
}
const html = shell.replace(/%%([A-Z]+)%%/g, (_, k: string) => parts[k]!);
mkdirSync(at("dist"), { recursive: true });
writeFileSync(at("dist/index.html"), html);
console.log(`dist/index.html: ${(html.length / 1e6).toFixed(2)} MB`);
