import test from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { Catalog } from "../catalog";
import { findLines, type Img } from "../vision";

const cat = new Catalog(JSON.parse(gunzipSync(readFileSync(new URL("../assets/catalog.json.gz", import.meta.url))).toString()));
/** Sette barrette alte uguali, come cifre, su una riga inclinata, sopra un fondo con un po' di grana. */
function row(deg: number, ink: number, paper: number): Img {
  const w = 400, h = 200, data = new Uint8ClampedArray(w * h * 4), a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = (x - 200) * c + (y - 100) * s, v = -(x - 200) * s + (y - 100) * c, k = Math.floor((u + 98) / 28), on = Math.abs(v) < 14 && k >= 0 && k < 7 && (u + 98) - k * 28 < 14;
    data.set([1, 1, 1].map(() => (on ? ink : paper) + ((x * 7 + y * 13) % 5)).concat(255), (y * w + x) * 4);
  }
  return { data, width: w, height: h };
}
test("SSR-233 trova la riga del codice, anche storta e nei due contrasti", () => {
  for (const deg of [0, 5, -9]) for (const [ink, paper] of [[30, 200], [220, 40]] as const) {
    const l = findLines(row(deg, ink, paper)).find((x) => x.n === 7);
    assert.ok(l, `${deg}° ${ink}`); assert.ok(Math.abs(l.h - 28) < 6);
    assert.ok(Math.abs((Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x) * 180) / Math.PI - deg) < 1.5);
  }
});
test("SSR-234 dal solo codice la certezza richiede letture concordi", () => {
  const m = cat.byCode(["053/088)", "053/0881", "0537/088]", "POR"]);
  assert.equal(m[0]?.card.name, "Yveltal-ex"); assert.ok(m[0]?.sure);
  assert.equal(cat.byCode(["053/088", "053/088", "POR"])[0]?.sure, false);
  assert.equal(cat.byCode(["053/088", "053/088", "053/088"])[0]?.sure, false);
  assert.ok(cat.byCode(["053/088", "053/088", "053/088", "053/088"])[0]?.sure);
  assert.equal(cat.byCode(["053/088", "053/088", "053/088", "058/088", "058/088", "POR"])[0]?.sure, false);
});
test("SSR-235 letture isolate o discordi non propongono nulla, più espansioni si scelgono", () => {
  assert.deepEqual(cat.byCode(["053/088"]), []); assert.deepEqual(cat.byCode(["053/088", "058/088"]), []); assert.deepEqual(cat.byCode(["", "©2026 Pokémon", "Ill. 5ban"]), []);
  const m = cat.byCode(["012/086", "012/086", "012/086", "012/086"]); // Caos Nascente, Luce Nera, Fuoco Bianco
  assert.ok(m.length > 1); assert.ok(m.every((x) => !x.sure && x.level === "name"));
  assert.equal(cat.byCode(["012/086", "012/086", "012/086", "CRI"])[0]?.card.id, "me04-012");
});
test("SSR-236 senza totale il numero vale solo accanto a una sigla", () => {
  assert.deepEqual(cat.byCode(["001", "001", "001", "001"]), []);
  const m = cat.byCode(["SVE 001", "SVE 001", "SVE 001"]); assert.equal(m[0]?.card.id, "sve-001"); assert.ok(m[0]?.sure);
});
