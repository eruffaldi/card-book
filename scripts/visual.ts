/**
 * Prepara dist/visual/ dai file della release "embeddings": tiene la sola vista del disegno, a 192 valori.
 * Le colonne della proiezione sono in ordine di importanza, quindi accorciare i vettori non richiede ricalcoli.
 * Uso: tsx scripts/visual.ts <cartella-release>
 */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const from = process.argv[2] ?? "visual-src", DIM = 192, out = new URL("../dist/visual/", import.meta.url);
if (!existsSync(join(from, "embeddings.json"))) { console.log("Indice visivo assente: l'app userà solo il testo."); process.exit(0); }
const meta = JSON.parse(readFileSync(join(from, "embeddings.json"), "utf8")) as { v: number; sha256: string; count: number; dim: number; views: { box: number[]; levels: boolean }[]; projection: [number, number]; ids: string[] };
const [input, full] = meta.projection, view = meta.views.findIndex((v) => v.box[3]! < 1);
if (meta.v !== 2 || view < 0 || meta.views[view]!.levels || full < DIM) throw new Error("Formato dell'indice visivo cambiato");
const model = readFileSync(join(from, "dinov2-small-int8.onnx"));
if (createHash("sha256").update(model).digest("hex") !== meta.sha256) throw new Error("Il modello non è quello usato per l'indice");
const vec = readFileSync(join(from, "embeddings.bin")), raw = readFileSync(join(from, "projection.bin"));
if (vec.length !== meta.count * meta.dim || meta.ids.length !== meta.count) throw new Error("Indice visivo incompleto");
const proj = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), at = view * input * (full + 1);
const index = Buffer.alloc(4 * input * (DIM + 1) + meta.count * DIM), head = new Float32Array(input * (DIM + 1));
head.set(proj.subarray(at, at + input));
for (let i = 0; i < input; i++) head.set(proj.subarray(at + input + i * full, at + input + i * full + DIM), input + i * DIM);
Buffer.from(head.buffer).copy(index);
for (let r = 0; r < meta.count; r++) vec.copy(index, head.byteLength + r * DIM, r * meta.dim + view * full, r * meta.dim + view * full + DIM);
const js = await build({ entryPoints: ["src/visual-worker.ts"], bundle: true, write: false, format: "esm", target: "es2022", minify: true, legalComments: "none" });
const gz = (b: Uint8Array) => gzipSync(b, { level: 9 });
const files = {
  worker: { name: "worker.bin", data: gz(js.outputFiles[0]!.contents) },
  wasm: { name: "runtime.bin", data: gz(readFileSync(new URL("../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", import.meta.url))) },
  model: { name: "model.bin", data: gz(model) },
  index: { name: "index.bin", data: gz(index) },
};
mkdirSync(out, { recursive: true });
const hash = createHash("sha256");
for (const f of Object.values(files)) { writeFileSync(new URL(f.name, out), f.data); hash.update(f.data); }
const list = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, { name: f.name, size: f.data.length, gzip: true }]));
writeFileSync(new URL("manifest.json", out), JSON.stringify({ v: 1, hash: hash.digest("hex").slice(0, 12), input, dim: DIM, box: meta.views[view]!.box, ids: meta.ids, files: list }));
console.log("dist/visual:", Object.values(files).map((f) => `${f.name} ${(f.data.length / 1e6).toFixed(1)} MB`).join(", "));
