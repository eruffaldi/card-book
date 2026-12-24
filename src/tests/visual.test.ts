import test from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { Catalog, type Seen } from "../catalog";
import { Index, SIDE, prepare } from "../visual-core";

const cat = new Catalog(JSON.parse(gunzipSync(readFileSync(new URL("../assets/catalog.json.gz", import.meta.url))).toString()));
const see = (...l: [string, number][]): Seen[] => l.map(([id, sim]) => ({ card: cat.byId.get(id)!, sim }));
const run = (name: string, tag: string, seen: Seen[], indexed?: () => boolean) => { const r = { name, bottom: tag, tag }; return cat.fuse(cat.identify(r), r, seen, indexed); };
const braixen = see(["me04-012", 0.8], ["sv03.5-006", 0.3], ["sv03.5-007", 0.28]);

test("SSR-226 ritaglio e ridimensionamento della zona del disegno", () => {
  const w = 640, h = 900, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([(x / w) * 255, (y / h) * 255, 128, 255], (y * w + x) * 4);
  const t = prepare({ data, width: w, height: h }, [0.1, 0.1, 0.9, 0.5]), un = (c: number, y: number, x: number) => t[(c * SIDE + y) * SIDE + x]! * [0.229, 0.224, 0.225][c]! + [0.485, 0.456, 0.406][c]!;
  assert.equal(t.length, 3 * SIDE * SIDE);
  assert.ok(Math.abs(un(0, 100, 0) - 0.1) < 0.01); assert.ok(Math.abs(un(0, 100, 223) - 0.9) < 0.01);
  assert.ok(Math.abs(un(1, 0, 50) - 0.1) < 0.01); assert.ok(Math.abs(un(1, 223, 50) - 0.5) < 0.01); assert.ok(Math.abs(un(2, 9, 9) - 128 / 255) < 0.003);
});
test("SSR-227 l'indice restituisce i vicini in ordine di somiglianza", () => {
  const buf = new ArrayBuffer(4 * (3 + 6) + 4 * 2);
  new Float32Array(buf, 0, 9).set([0, 0, 0, 1, 0, 0, 1, 0, 0]); new Int8Array(buf, 36).set([100, 0, 0, 100, 70, 70, -100, 0]);
  const hits = new Index(buf, 3, 2).search([5, 1, 0], 3);
  assert.deepEqual(hits.map((x) => x.row), [0, 2, 1]); assert.ok(Math.abs(hits[0]!.sim - 5 / Math.sqrt(26)) < 1e-5);
});
test("SSR-228 il disegno da solo non dà certezza, con numero e totale sì", () => {
  const alone = run("", "", braixen); assert.equal(alone[0]?.card.id, "me04-012"); assert.equal(alone[0]?.sure, false);
  const c = cat.byId.get("me04-012")!, m = run("", `${c.num}/${String(c.set.official).padStart(3, "0")}`, braixen);
  assert.equal(m[0]?.card, c); assert.ok(m[0]?.sure);
});
test("SSR-229 una somiglianza media vale solo se il nome letto è d'accordo", () => {
  const mid = see(["me04-012", 0.6], ["sv03.5-006", 0.4]);
  assert.equal(run("", "", mid).length, 0);
  assert.equal(run("Braixen", "", mid)[0]?.card.id, "me04-012"); assert.equal(run("Braixen", "", mid)[0]?.sure, false);
  const v = cat.cards.find((c) => c.name === "Beedrill V")!;
  assert.ok(!run("Beedrill", "", [{ card: v, sim: 0.6 }]).some((m) => m.card === v));
  assert.equal(run("Braixen", "", see(["sv03.5-006", 0.4]))[0]?.level, cat.identify({ name: "Braixen", bottom: "" })[0]?.level); // sotto soglia: resta il testo
});
test("SSR-230 un'energia non viene proposta dal solo disegno", () => { const e = cat.cards.find((c) => c.kind === "Energia")!; assert.equal(run("", "", [{ card: e, sim: 0.95 }]).length, 0); });
test("SSR-231 un disegno chiaro e diverso toglie la certezza al testo", () => {
  const c = cat.byId.get("sv03.5-007")!, tag = `${c.num}/${c.set.official}`;
  assert.ok(cat.identify({ name: c.name, bottom: tag, tag })[0]?.sure);
  assert.equal(run(c.name, tag, see(["me04-012", 0.8], ["sv03.5-006", 0.3]))[0]?.sure, false);
  assert.ok(run(c.name, tag, see(["me04-012", 0.8], ["sv03.5-006", 0.3]), () => false)[0]?.sure); // senza immagine nell'indice il disegno non può smentire
});
