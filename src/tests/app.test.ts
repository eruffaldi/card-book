import test from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import "fake-indexeddb/auto";
import { Catalog, normNum, parseNumbers, partial, plain } from "../catalog";
import { IdbDb, LocalStore, MemoryDb, csvCell, entryId, merge, parseBackup, type Entry } from "../store";
import { sniff } from "../photo";
import { boxBlur, detectCards, dHash, focus, hamming, homography, label, rotate180, runs, sharpness, toQuad, warp, type Img, type Quad } from "../vision";

const cat = new Catalog(JSON.parse(gunzipSync(readFileSync(new URL("../assets/catalog.json.gz", import.meta.url))).toString()));
const entry = (o: Partial<Entry> = {}): Entry => ({ id: "x|Normale|NM", card: "x", variant: "Normale", cond: "NM", qty: 1, note: "", thumb: "", added: "2026-01-01", ...o });
/** Disegna quadrilateri pieni con bordo chiaro e interno a scacchi. */
function scene(w: number, h: number, quads: Quad[]): Img {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) data.set([70, 50, 40], i * 4);
  for (const q of quads) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = q.every((a, i) => { const b = q[(i + 1) % 4]!; return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0; });
    if (inside) data.set([230, 200, 60], (y * w + x) * 4);
  }
  return { data, width: w, height: h };
}
const rect = (cx: number, cy: number, s: number, deg: number): Quad => { const r = (deg * Math.PI) / 180; return [[-31.5, -44], [31.5, -44], [31.5, 44], [-31.5, 44]].map(([x, y]) => ({ x: cx + s * (x! * Math.cos(r) - y! * Math.sin(r)), y: cy + s * (x! * Math.sin(r) + y! * Math.cos(r)) })) as Quad; };
const err = (a: Quad, b: Quad) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i]!.x, p.y - b[i]!.y)));

test("SSR-101 trova una carta inclinata con errore sotto 4 px", () => { const q = rect(200, 150, 2.4, 12), f = detectCards(scene(400, 300, [q])); assert.equal(f.length, 1); assert.ok(err(f[0]!.quad, q) < 4, String(err(f[0]!.quad, q))); });
test("SSR-102 separa più carte vicine", () => { const f = detectCards(scene(640, 480, [100, 243, 386, 529].map((x) => rect(x, 240, 2.1, 0)))); assert.equal(f.length, 4); });
test("SSR-103 non inventa carte su un fondo vuoto", () => assert.equal(detectCards(scene(300, 200, [])).length, 0));
test("SSR-104 l'omografia porta gli angoli sugli angoli", () => { const q = rect(90, 80, 1, 20), m = homography(63, 88, q), z = m[6]! * 63 + m[7]! * 88 + 1; assert.ok(Math.abs((m[0]! * 63 + m[1]! * 88 + m[2]!) / z - q[2].x) < 1e-6); });
test("SSR-105 inviluppo ridotto a quattro lati", () => assert.equal(toQuad([{ x: 1, y: 0 }, { x: 9, y: 0 }, { x: 10, y: 1 }, { x: 10, y: 9 }, { x: 9, y: 10 }, { x: 1, y: 10 }, { x: 0, y: 9 }, { x: 0, y: 1 }])?.length, 4));
test("SSR-106 impronta stabile e diversa fra immagini diverse", () => { const a = scene(126, 176, [rect(40, 60, 0.6, 0)]), b = scene(126, 176, [rect(90, 120, 0.6, 0)]); assert.equal(hamming(dHash(a), dHash(a)), 0); assert.ok(hamming(dHash(a), dHash(b)) > 4); assert.ok(sharpness(a) > 0); });
test("SSR-107 doppia rotazione e raddrizzamento conservano l'immagine", () => { const a = scene(60, 80, [rect(20, 30, 0.3, 0)]); assert.deepEqual(rotate180(rotate180(a)).data, a.data); assert.equal(warp(a, rect(30, 40, 0.5, 0), 63, 88).width, 63); });

test("SSR-108 il formato si legge dal contenuto, non dal nome", () => { const b = (t: string) => Uint8Array.from(t, (c) => c.charCodeAt(0)); assert.equal(sniff(b("\0\0\0\x18ftypheic\0\0\0\0")), "HEIC"); assert.equal(sniff(b("\0\0\0\x18ftypmif1\0\0\0\0heic")), "HEIC"); assert.equal(sniff(b("\0\0\0\x18ftypavif\0\0\0\0")), "AVIF"); assert.equal(sniff(b("\xff\xd8\xff\xe0")), "JPEG"); assert.equal(sniff(b("ciao")), ""); });

test("SSR-109 la media mobile veloce coincide con il calcolo diretto", () => {
  const w = 23, h = 17, src = Float32Array.from({ length: w * h }, (_, i) => (i * 7919) % 256), c = (v: number, m: number) => Math.min(m, Math.max(0, v));
  for (const r of [1, 5, 12, 30]) { const b = boxBlur(src, w, h, r); for (const [x, y] of [[0, 0], [22, 16], [11, 8], [3, 15], [20, 1]] as const) { let s = 0; for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) s += src[c(y + j, h - 1) * w + c(x + i, w - 1)]!; assert.ok(Math.abs(b[y * w + x]! - s / (2 * r + 1) ** 2) < 0.01, `r=${r} ${x},${y}`); } }
});

test("SSR-110 regioni connesse: forme a U, a contatto in diagonale, separate", () => {
  const m = ["1010011", "1010011", "1110000", "0001000"], w = 7, r = runs(Uint8Array.from(m.join(""), Number), w, 4);
  assert.equal(new Set(Array.from(r.root.subarray(0, r.n))).size, 3);
});

test("SSR-111 su fondo quasi uguale al bordo trova la carta, non il riquadro del disegno", () => {
  const card = rect(450, 340, 5.6, 3), s = scene(900, 675, []), r = (3 * Math.PI) / 180, pt = (x: number, y: number) => ({ x: 450 + 5.6 * (x * Math.cos(r) - y * Math.sin(r)), y: 340 + 5.6 * (x * Math.sin(r) + y * Math.cos(r)) }), art = [pt(-26, -33), pt(26, -33), pt(26, 2), pt(-26, 2)] as Quad;
  const inside = (q: Quad, x: number, y: number) => q.every((a, i) => { const b = q[(i + 1) % 4]!; return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0; });
  for (let y = 0; y < 675; y++) for (let x = 0; x < 900; x++) s.data.set(inside(art, x, y) ? [40, 60, 80] : inside(card, x, y) ? [217, 221, 224] : [244, 244, 242], (y * 900 + x) * 4);
  const f = detectCards(s); assert.equal(f.length, 1); assert.ok(err(f[0]!.quad, card) < 6, JSON.stringify(f));
});

test("SSR-201 legge i numeri anche con errori tipici", () => {
  assert.deepEqual(parseNumbers("MEW IT 006/165"), [{ num: "6", total: "165" }]);
  assert.deepEqual(parseNumbers("O25 / l65"), [{ num: "25", total: "165" }]);
  assert.deepEqual(parseNumbers("TG05/TG30"), [{ num: "TG5", total: "TG30" }]);
  assert.deepEqual(parseNumbers("SWSH 123"), [{ num: "SWSH123", total: "" }]);
  assert.ok(parseNumbers("11102").some((n) => n.num === "1" && n.total === "102" && n.guess));
  assert.equal(normNum("006"), "6"); assert.equal(plain("Pokémon-ex"), "pokemon ex");
});
test("SSR-202 somiglianza tollerante ma non cieca", () => { assert.equal(partial("pikachu", "base pikachu ps 60"), 1); assert.ok(partial("pikachu", "p1kachu") > 0.8); assert.ok(partial("pikachu", "bulbasaur") < 0.5); assert.ok(partial("mew", "mewtwo") < 1); });
test("SSR-203 riconosce con certezza numero, totale e nome", () => { const m = cat.identify({ name: "Charizard-ex PS 330", bottom: "MEW IT 006/165" })[0]!; assert.equal(m.card.id, "sv03.5-006"); assert.ok(m.sure); });
test("SSR-204 distingue espansioni con lo stesso totale grazie al nome", () => { const m = cat.identify({ name: "Alakazam PS 80", bottom: "1/102" })[0]!; assert.equal(m.card.id, "base1-1"); });
test("SSR-205 barra illeggibile: recupera la carta dal totale noto", () => assert.equal(cat.identify({ name: "l'Alakazam Ps 80", bottom: "SS E 11102 sei" })[0]!.card.id, "base1-1"));
test("SSR-206 il solo nome non basta per la certezza", () => assert.ok(!cat.identify({ name: "Pikachu PS 60", bottom: "" })[0]!.sure));
test("SSR-207 numero e nome in disaccordo non danno certezza", () => assert.ok(cat.identify({ name: "Bulbasaur", bottom: "006/165" }).every((m) => !m.sure)));
test("SSR-208 testo senza senso non propone carte sicure", () => assert.ok(cat.identify({ name: "zz qq", bottom: "" }).every((m) => !m.sure)));
test("SSR-209 su un campione di 646 carte italiane la lettura corretta non dà una certezza sbagliata", () => {
  const all = cat.cards.filter((c) => !c.set.english); let sure = 0, n = 0;
  for (let i = 0; i < all.length; i += 23) { const c = all[i]!, m = cat.identify({ name: `${c.name} PS ${c.hp}`, bottom: `${c.num}/${c.set.official}` })[0]; n++; if (m?.sure) { sure++; assert.equal(m.card.id, c.id, `${c.id} ${c.name} → ${m.card.id}`); } }
  console.log(`certe e corrette: ${sure}/${n}`); assert.ok(sure / n > 0.9);
});
test("SSR-210 ricerca manuale per nome, numero ed espansione", () => { assert.ok(cat.search("pikachu 25/165").some((c) => c.id === "sv03.5-025")); assert.ok(cat.search("fiamme oscure charizard").length > 0); assert.equal(cat.search("  ").length, 0); });

const local = (n = "m") => new LocalStore(new MemoryDb(), n), idb = async (n: string) => new LocalStore(await IdbDb.open(n), n);
const CLUTTER = "VEDI dl ATI vili il #92) WI i ASE;] FI Braixen LA 100 @ E SN o ir ia N e un i Lanciafiamme 807 és: Scarta un'Energia da questo Pokémon, resistenza ritirata. AHL Toigo Kasai";
test("SSR-211 riconosce la carta dal testo di tutta la foto, pieno di rumore", () => { const t = `${CLUTTER} ta: Rin) 012/086 ®`, m = cat.identify({ name: t, bottom: t, body: t })[0]!; assert.equal(m.card.id, "me04-012"); assert.ok(m.sure); });
test("SSR-212 sigla, numero e totale bastano anche senza nome", () => { const m = cat.identify({ name: "", bottom: "J CRI IT 012/086" })[0]!; assert.equal(m.card.id, "me04-012"); assert.ok(m.sure); assert.equal(cat.identify({ name: "", bottom: "012/086" }).length, 0); assert.equal(cat.hint("xx 012/086"), "12/86"); });
test("SSR-213 nomi di una lettera e anni non creano certezze dal rumore", () => { assert.ok(cat.identify({ name: CLUTTER, bottom: "©2026 N 021/030", body: "" }).every((m) => !m.sure || m.card.name !== "N")); assert.equal(parseNumbers("©2026").length, 0); });
test("SSR-214 testo illeggibile: nessuna proposta, nemmeno con numeri casuali", () => {
  let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n, bits = ["il", "Ii", "di", "REA", "ie", "|", "un", "HH}", "pa", "N", "ti", "sa", "lon", "Ma", "ge", "to", "NO", "AN", "aci", "ro", "que", "vol"];
  const word = () => bits[rnd(bits.length)]!, noise = (n: number) => Array.from({ length: n }, word).join(" "), bad: string[] = [];
  for (let i = 0; i < 150; i++) {
    const num = `${1 + rnd(180)}/${[86, 102, 131, 142, 165, 18][rnd(6)]}`, long = `${noise(60)} ${num} ${noise(10)}`;
    for (const x of [{ name: noise(5), bottom: `${noise(4)} ${num}` }, { name: long, bottom: long, body: long }]) for (const m of cat.identify(x).slice(0, 1)) bad.push(`${m.card.name} ${m.card.id} ${m.why.join()}`);
  }
  assert.ok(bad.length <= 3, `${bad.length}: ${bad.slice(0, 8).join("; ")}`);
});
test("SSR-215 solo il nome: stampe di quel nome, nessuna preselezionata", () => { const m = cat.identify({ name: "Braixen PS 100", bottom: "" }); assert.ok(m.length > 0 && m.every((x) => x.card.name === "Braixen" && x.level === "name" && x.card.hp === 100)); });
test("SSR-219 una parola uguale a una sigla ma lontana dal numero non conta", () => assert.ok(cat.identify({ name: "narola hacia", bottom: " 001 \n i PRE AGO RE 9 A", tag: "001" }).every((m) => m.level !== "likely")));
test("SSR-218 un nome corto senza altri indizi non si propone", () => assert.equal(cat.identify({ name: "PEPE I EN o IRE RO", bottom: "" }).length, 0));
test("SSR-216 le alternative restano vicine alla proposta", () => { const m = cat.identify({ name: "Charizard-ex PS 330", bottom: "006/165" }); assert.ok(m[0]!.sure && m.every((x) => /charizard/i.test(x.card.name)), m.map((x) => x.card.name).join()); });
test("SSR-217 energia senza totale: bastano sigla e numero", () => { const m = cat.identify({ name: "Energia base ENERGIA", bottom: "SVE 001", tag: "001" }); assert.equal(m[0]!.card.id, "sve-001"); assert.ok(m[0]!.sure); assert.equal(cat.identify({ name: "Energia base", bottom: "001", tag: "001" }).filter((x) => x.sure).length, 0); assert.equal(cat.knownCode("SVEI T"), "SVE"); });
test("SSR-112 il ritaglio della scritta cancella cornici e pezzi sul margine", () => {
  const s: Img = { data: new Uint8ClampedArray(100 * 40 * 4).fill(210), width: 100, height: 40 }, box = (x: number, y: number, w: number, h: number) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) s.data.set([20, 20, 20], (j * 100 + i) * 4); };
  box(0, 5, 6, 30); box(20, 12, 4, 14); box(30, 12, 4, 14); box(10, 34, 85, 2);
  const l = label(s, 0, 0, 1, 1, 1), dark = (x: number, y: number) => l.data[((y + 24) * l.width + x + 24) * 4]! < 100;
  assert.ok(dark(22, 18) && dark(32, 18)); assert.ok(!dark(2, 18) && !dark(50, 34));
});
test("SSR-113 il fuoco cala con la sfocatura, non con la luce, e vede il mosso", () => {
  const w = 744, h = 500, make = (rx: number, ry: number, gain: number): Img => {
    let f = Float32Array.from({ length: w * h }, (_, i) => (((i % w) >> 5) + (((i / w) | 0) >> 5)) % 2 ? 220 : 40);
    const line = (n: number, step: number) => { if (!n) return; const o = new Float32Array(f.length); for (let i = 0; i < f.length; i++) { let s = 0; for (let k = -n; k <= n; k++) s += f[Math.min(f.length - 1, Math.max(0, i + k * step))]!; o[i] = s / (2 * n + 1); } f = o; };
    line(rx, 1); line(ry, w);
    const d = new Uint8ClampedArray(w * h * 4); f.forEach((v, i) => d.fill(v * gain, i * 4, i * 4 + 3)); return { data: d, width: w, height: h };
  };
  const sharp = focus(make(0, 0, 1)), dark = focus(make(0, 0, 0.45)), soft = focus(make(4, 4, 1)), moved = focus(make(4, 0, 1));
  assert.ok(sharp > 0.9 && Math.abs(sharp - dark) < 0.05, `${sharp} ${dark}`); assert.ok(soft < 0.45, String(soft)); assert.ok(moved < 0.45, String(moved));
});
test("SSR-220 il titolo dritto è un nome del catalogo, quello capovolto no", () => { assert.ok(cat.nameFit("/Braixen AA") >= 0.85); assert.ok(cat.nameFit("Montaone Tempestose .") >= 0.85); assert.ok(cat.nameFit("uax!ejg ©9Z0Z VW") < 0.85); assert.equal(cat.nameFit("il"), 0); });
test("SSR-221 se il titolo perde il suffisso (-ex, V, GX…) non nasce mai una certezza sbagliata, su tutto il catalogo", () => {
  const bad: string[] = []; let n = 0;
  for (const c of cat.cards) {
    const cut = c.name.replace(/[-\s]?(ex|EX|GX|V|VMAX|VSTAR|V-ASTRO|BREAK|LV\.X)$/, "");
    if (cut === c.name || !/^\d+$/.test(c.num)) continue;
    n++;
    const m = cat.identify({ name: cut, bottom: `${c.num}/${c.set.official}` })[0];
    if (m?.sure && m.card !== c && m.card.name !== c.name) bad.push(`${c.id} ${c.name} → ${m.card.id} ${m.card.name}`);
  }
  assert.ok(n > 500); assert.deepEqual(bad, []);
  assert.equal(cat.identify({ name: "Charizard", bottom: "006/165" })[0]?.sure, false);
  assert.ok(cat.identify({ name: "Charizard-ex PS 330", bottom: "006/165" })[0]!.sure);
});
test("SSR-301 il database conserva, aggiorna e cancella", async () => { const s = await idb("t1"); await s.put(entry()); await s.put(entry({ qty: 3 })); assert.equal((await s.all())[0]!.qty, 3); await s.remove("x|Normale|NM"); assert.equal((await s.all()).length, 0); await s.replace([entry({ id: "a" }), entry({ id: "b" })]); assert.equal((await (await idb("t1")).all()).length, 2); });
test("SSR-302 memoria di riserva con la stessa interfaccia", async () => { const s = local(); await s.put(entry()); assert.equal((await s.all()).length, 1); assert.equal(s.durable, false); });
test("SSR-306 una raccolta della prima versione si apre e risulta da inviare", async () => {
  await new Promise<void>((ok) => { const r = indexedDB.open("vecchio", 1); r.onupgradeneeded = () => r.result.createObjectStore("entries", { keyPath: "id" }); r.onsuccess = () => { const t = r.result.transaction("entries", "readwrite"); t.objectStore("entries").put(entry({ qty: 2 })); t.oncomplete = () => { r.result.close(); ok(); }; }; });
  const s = await idb("vecchio"); assert.deepEqual(await s.all(), [entry({ qty: 2 })]); assert.equal(await s.pendingCount(), 1);
});
test("SSR-303 i doppioni sommano la quantità", () => assert.equal(merge(entry({ qty: 2 }), entry()).qty, 3));
test("SSR-304 il backup torna identico e scarta le voci non valide", () => {
  const id = "sv03.5-006", e = entry({ id: entryId(id, "Holo", "NM"), card: id, variant: "Holo" }), t = (x: unknown) => JSON.stringify({ app: "raccoglitore-carte", entries: x });
  assert.deepEqual(parseBackup(t([e]), (c) => cat.byId.has(c)).entries, [e]);
  assert.equal(parseBackup(t([{ card: "boh", qty: 1 }, { card: id, qty: -2 }, null]), (c) => cat.byId.has(c)).skipped, 3);
  assert.equal(parseBackup(t([{ ...e, thumb: "javascript:alert(1)" }]), () => true).entries[0]!.thumb, "");
  assert.throws(() => parseBackup("{}", () => true));
});
test("SSR-305 celle CSV sicure", () => { assert.equal(csvCell('a;"b"'), '"a;""b"""'); assert.equal(csvCell("=1+1"), "'=1+1"); });
