/** Lettura del testo con Tesseract, interamente locale: motore, worker e lingua sono nell'HTML. */
import Tesseract from "tesseract.js";
import type { Img } from "./vision";
import { CARD_W, band, findLines, label, lineQuad, resize, strip, rotate180, warp, type TextLine } from "./vision";
import { engine } from "./engine";
import type { Card, Catalog, Match, Reading, Seen } from "./catalog";

export async function unpack(id: string, gz = true): Promise<Uint8Array<ArrayBuffer>> {
  const el = document.getElementById(id)!, bin = atob(el.textContent!.trim());
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  el.remove();
  if (!gz) return u;
  return new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
/** Due lettori se il dispositivo regge: nome e numero si leggono insieme. */
const READERS = (navigator.hardwareConcurrency ?? 2) >= 4 && ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) >= 4 ? 2 : 1;
let ready: Promise<Tesseract.Worker[]> | undefined;
export function ocrReady(): Promise<Tesseract.Worker[]> {
  return (ready ??= (async () => {
    const [code, lang] = await Promise.all([unpack("p-tesseract"), unpack("p-ita")]);
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    return Promise.all(Array.from({ length: READERS }, async () => {
    const w = await Tesseract.createWorker([{ code: "ita", data: lang }] as never, 1, { workerPath: url, workerBlobURL: false, corePath: "incluso.js", cacheMethod: "none", gzip: false, errorHandler: (e: unknown) => console.error(e) });
    await w.setParameters({ preserve_interword_spaces: "1", user_defined_dpi: "300" });
    return w;
    }));
  })());
}
/** Immagine grigia in PGM: evita la compressione PNG, che da sola costava più della preparazione. */
export function pgm(img: Img): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${img.width} ${img.height}\n255\n`), n = img.width * img.height, out = new Uint8Array(head.length + n);
  out.set(head);
  for (let i = 0, j = head.length; i < n; i++, j++) out[j] = img.data[i * 4]!;
  return out;
}
/** Lettura annullabile: ci si ferma prima del prossimo passo, mai a metà di uno, così i lettori restano in ordine. */
export interface Job { off: boolean }
export class Discarded extends Error {}
let job: Job | undefined;
export async function read(img: Img, psm: string, reader = 0): Promise<string> {
  if (job?.off) throw new Discarded("scartata");
  const ws = await ocrReady(), w = ws[reader % ws.length]!;
  await w.setParameters({ tessedit_pageseg_mode: psm as Tesseract.PSM });
  return (await w.recognize(pgm(img) as never)).data.text.replace(/\s+/g, " ").trim();
}
export interface Identified { reading: Reading; matches: Match[]; flipped: boolean; seen?: Seen[]; seenMs?: number; corner?: boolean }
/** Ricerca dal disegno: null quando non è disponibile. */
export interface Eye { search(img: Img): Promise<Seen[] | null>; has(c: Card): boolean }

const readName = (card: Img, n = 0) => read(band(card, 0.15, 0.025, 0.75, 0.085, 1.8, 0.6), "7", n);
const readTag = (card: Img, n = 0) => read(label(card, 0.13, 0.937, 0.315, 0.974, 4), "7", n);
/** Allenatori ed Energie hanno il titolo una riga più in basso. */
const readLowName = (card: Img, n = 0) => read(band(card, 0.05, 0.075, 0.75, 0.125, 1.8, 0.6), "7", n);
/** Due letture insieme se ci sono due lettori, altrimenti in fila. */
async function both(a: (n: number) => Promise<string>, b: (n: number) => Promise<string>): Promise<[string, string]> {
  return (await ocrReady()).length > 1 ? Promise.all([a(0), b(1)]) : [await a(0), await b(0)];
}

interface Look { card: Img; flipped: boolean; name: string; low?: string; tag: string; proof: number }
/** Quanto due letture brevi dimostrano che la carta è dritta: codice con un totale vero, o un nome del catalogo. */
const proof = (name: string, tag: string, cat: Catalog) => (cat.hint(tag) ? 2 : /^\D*\d{3}\D*$/.test(tag) ? 0.5 : 0) + (cat.nameFit(name) >= 0.85 ? 1 : 0);
/** Primo passo: titolo in alto e codice in basso. Solo se non convincono si guardano gli stessi due punti a carta capovolta. */
async function look(card: Img, cat: Catalog): Promise<{ best: Look; other?: Look }> {
  const at = async (c: Img, flipped: boolean): Promise<Look> => { const [name, tag] = await both((n) => readName(c, n), (n) => readTag(c, n)); return { card: c, flipped, name, tag, proof: proof(name, tag, cat) }; };
  const up = await at(card, false);
  if (up.proof >= 1) return { best: up };
  const down = await at(rotate180(card), true);
  if (down.proof < 1) {
    const [a, b] = await both((n) => readLowName(up.card, n), (n) => readLowName(down.card, n));
    for (const [l, low] of [[up, a], [down, b]] as const) { l.low = low; if (/energ|allenat/i.test(low) || cat.nameFit(low) >= 0.85) l.proof += 1; }
  }
  return down.proof > up.proof ? { best: down, other: up } : { best: up, other: down };
}

/** Approfondisce titolo e codice, un passo alla volta, fermandosi appena la carta è certa. */
async function attempt(l: Look, judge: (r: Reading) => Match[], cat: Catalog, clear = false): Promise<{ reading: Reading; matches: Match[] }> {
  const { card } = l;
  let { tag } = l, reading: Reading = { name: l.name, bottom: tag, tag }, matches = judge(reading);
  if (matches[0]?.sure) return { reading, matches };
  // L'altra posizione del titolo e la sigla nel riquadro.
  const readCode = (n: number) => read(label(card, 0.085, 0.934, 0.168, 0.972, 4, true), "7", n);
  const [low, code] = l.low === undefined ? await both((n) => readLowName(card, n), readCode) : [l.low, await readCode(0)];
  const known = cat.knownCode(code) || cat.knownCode(tag);
  if (known && !tag.includes("/")) {
    // Senza totale non c'è controprova: il numero vale solo se almeno tre letture su quattro, con ritagli diversi, coincidono.
    const twins = await both((n) => read(label(card, 0.157, 0.935, 0.25, 0.976, 3.5), "7", n), (n) => read(label(card, 0.153, 0.94, 0.3, 0.972, 3), "7", n));
    const last = await read(label(card, 0.155, 0.936, 0.27, 0.975, 3), "7");
    const all = [tag, ...twins, last].map((t) => /[\dO]{3}(?![\dA-Z/])/.exec(t.toUpperCase())?.[0].replace(/O/g, "0") ?? "");
    tag = all.find((d) => d && all.filter((x) => x === d).length > 2) ?? "";
  }
  reading = { name: `${l.name} ${low}`, bottom: `${known} ${tag}`, tag };
  matches = judge(reading);
  if (matches[0]?.sure) return { reading, matches };
  const [wide, left] = await both((n) => read(strip(card, 0.04, 0.02, 0.97, 0.115, 1.6), "6", n), (n) => read(strip(card, 0.03, 0.905, 0.5, 0.985, 2.2), "6", n));
  reading = { name: `${reading.name} ${wide}`, bottom: `${reading.bottom} \n ${left}`, tag };
  matches = judge(reading);
  if (matches[0]?.sure) return { reading, matches };
  if (clear) return { reading, matches }; // il disegno ha già la risposta: altre letture costano secondi e aggiungono poco
  // A destra sulle carte fino a Sole e Luna.
  const [name3, right] = await both((n) => read(band(card, 0.04, 0.02, 0.8, 0.12, 1.6, 0.5), "11", n), (n) => read(strip(card, 0.5, 0.905, 0.97, 0.985, 2.2), "6", n));
  reading = { name: `${reading.name} ${name3}`, bottom: `${reading.bottom} \n ${right}`, tag };
  matches = judge(reading);
  if (!matches[0]?.sure) {
    reading = { ...reading, bottom: `${reading.bottom} \n ${await read(strip(card, 0.03, 0.92, 0.97, 0.98, 3), "11")}` };
    matches = judge(reading);
  }
  return { reading, matches };
}
/** Un numero da collezione, anche con la barra letta male: "053/088", "TG05/TG30", "SWSH123". */
const CODE = /[A-Z]{0,2}\d{1,3}\s*[/|]\s*[A-Z]{0,2}\d{2,3}|[A-Z]{2,4}\s?\d{2,3}(?!\d)/i;
/**
 * Legge solo il codice stampato in basso, senza vedere la carta. Prima trova le righe che hanno la forma di un codice,
 * poi ne legge poche, raddrizzate; quella giusta si rilegge con ritagli e contrasti diversi, così le letture sono indipendenti.
 */
export async function readCorner(img: Img, cat: Catalog, current?: Job): Promise<string[]> {
  job = current;
  const lines: { t: TextLine; src: Img }[] = findLines(img).map((t) => ({ t, src: img }));
  if (Math.min(img.width, img.height) > 700) { const half = resize(img, img.width >> 1); lines.push(...findLines(half).filter((t) => t.h > 22).map((t) => ({ t, src: half }))); } // cifre molto grandi
  const cut = ({ t, src }: { t: TextLine; src: Img }, l: number, r: number, v: number, px: number) => {
    const q = lineQuad(t, l, r, v), k = px / t.h, w = Math.round(Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y) * k), h = Math.round(Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y) * k);
    return warp(src, q, w, h);
  };
  const flat = (i: Img) => strip(i, 0, 0, 1, 1, i.width / CARD_W), texts: string[] = [];
  // La sigla sta in un riquadro a sinistra del numero, mezza cifra più in alto: bianca su nero o nera su bianco.
  const readBox = async (h: { t: TextLine; src: Img }): Promise<string[]> => {
    const at = (k: number) => ({ x: h.t.a.x - k * dirX(h.t) + 0.5 * dirY(h.t), y: h.t.a.y - k * dirY(h.t) - 0.5 * dirX(h.t) }), out: string[] = [];
    for (const [px, psm] of [[48, "8"], [34, "7"]] as const) {
      const tag = cut({ ...h, t: { ...h.t, a: at(5), b: at(0.4) } }, 0, 0, 0.75, px);
      out.push(...(await both((n) => read(label(tag, 0, 0, 1, 1, 1, true), psm, n), (n) => read(label(invert(tag), 0, 0, 1, 1, 1, true), psm, n))));
      if (out.some((t) => cat.knownCode(t))) break;
    }
    return out;
  };
  const best = lines.sort((a, b) => a.t.spread - b.t.spread).slice(0, 24);
  let hit: (typeof best)[number] | undefined;
  const bare: { l: (typeof best)[number]; num: string }[] = [];
  for (let i = 0; i < best.length && !hit; i += 2) {
    const a = best[i]!, b = best[i + 1], [x, y] = await both((n) => read(flat(cut(a, 0.5, 0.5, 0.45, 38)), "7", n), (n) => (b ? read(flat(cut(b, 0.5, 0.5, 0.45, 38)), "7", n) : Promise.resolve("")));
    for (const [t, l] of [[x, a], [y, b]] as const) {
      if (l && !hit && CODE.test(t) && cat.byCode([t, t], 99).length) { hit = l; texts.push(t); }
      const only = /^\D*(\d{3})\D*$/.exec(t);
      if (l && only) bare.push({ l, num: only[1]! });
    }
  }
  // Energie e promo recenti: tre cifre senza totale, che valgono solo accanto a una sigla vera.
  if (!hit) for (const { l } of bare.slice(0, 4)) {
    const code = (await readBox(l)).map((t) => cat.knownCode(t)).find(Boolean);
    if (!code) continue;
    const more = [...(await both((n) => read(cut(l, 0.4, 0.4, 0.35, 46), "7", n), (n) => read(flat(cut(l, 0.5, 0.5, 0.45, 38)), "7", n))), ...(await both((n) => read(flat(cut(l, 0.3, 0.3, 0.6, 30)), "7", n), (n) => read(cut(l, 0.6, 0.6, 0.5, 56), "7", n)))];
    return more.flatMap((t) => { const d = /^\D*(\d{3})\D*$/.exec(t); return d ? [`${code} ${d[1]}`] : []; });
  }
  if (!hit) return texts;
  const h = hit;
  texts.push(...(await both((n) => read(cut(h, 0.4, 0.4, 0.35, 46), "7", n), (n) => read(flat(cut(h, 0.8, 0.3, 0.6, 30)), "7", n))), ...(await readBox(h)));
  if (!cat.byCode(texts)[0]?.sure) texts.push(...(await both((n) => read(cut(h, 0.3, 0.6, 0.5, 34), "7", n), (n) => read(flat(cut(h, 0.5, 0.2, 0.4, 52)), "7", n))));
  return texts;
}
/** Un'altezza di carattere nel verso della riga. */
const dirX = (t: TextLine) => ((t.b.x - t.a.x) / Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y)) * t.h, dirY = (t: TextLine) => ((t.b.y - t.a.y) / Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y)) * t.h;
const invert = (img: Img): Img => { const d = new Uint8ClampedArray(img.data); for (let i = 0; i < d.length; i++) if (i % 4 < 3) d[i] = 255 - d[i]!; return { ...img, data: d }; };

/** Lato corto della foto per la lettura intera: due scale, perché una scritta che sfugge a una esce spesso nell'altra. */
export const WHOLE = 1280;
const WHOLE_2 = 1000;
/** Legge tutta la foto, senza sapere dov'è la carta: serve quando il bordo è tagliato, in ombra o confuso col fondo. */
async function readWhole(photo: Img, cat: Catalog): Promise<Identified> {
  const { width: w, height: h } = photo, k = Math.min(w, h);
  const at = async (side: number, reader: number) => read(await engine.flatten(side < k ? resize(photo, Math.round((w * side) / k)) : photo), "11", reader);
  const judge = (text: string): Identified => { const reading = { name: text, bottom: text, body: text }; return { reading, matches: cat.identify(reading), flipped: false }; };
  const second = k > WHOLE_2 ? WHOLE_2 : Math.round(k * 0.8), two = (await ocrReady()).length > 1;
  let a: string, b: string;
  if (two) {
    // La prima delle due scale che dà una certezza basta: l'altra finisce per conto suo.
    const pa = at(WHOLE, 0), pb = at(second, 1), quick = await Promise.race([pa, pb].map((p) => p.then((t) => judge(t))));
    if (quick.matches[0]?.sure) { void Promise.allSettled([pa, pb]); return quick; }
    [a, b] = await Promise.all([pa, pb]);
  } else { a = await at(WHOLE, 0); b = ""; }
  const first = judge(a);
  if (first.matches[0]?.sure) return first;
  if (!two) b = await at(second, 0);
  const other = judge(b);
  if (other.matches[0]?.sure) return other;
  return [judge(`${a} ${b}`), first, other].sort((x, y) => Number(y.matches[0]?.sure ?? false) - Number(x.matches[0]?.sure ?? false) || (y.matches[0]?.score ?? 0) - (x.matches[0]?.score ?? 0))[0]!;
}
/**
 * `photo`: foto intera, se contiene una sola carta. `found`: il bordo della carta è stato trovato.
 * Ordine: titolo e codice; se non bastano il disegno; poi letture più approfondite; per ultima tutta la foto.
 */
export async function identify(card: Img, cat: Catalog, photo?: Img | null, found = true, current?: Job, eye?: Eye): Promise<Identified> {
  job = current;
  let corner: Identified | undefined;
  if (!found && photo) { // forse è solo l'angolo col codice, o la carta si confonde col fondo: il codice si trova anche da solo
    const texts = await readCorner(photo, cat, current);
    corner = { reading: { name: "", bottom: texts.join(" ") }, matches: cat.byCode(texts), flipped: false, corner: true };
    if (corner.matches[0]?.sure) return corner;
  }
  const a = await fromCard(card, cat, found, eye);
  if (a.matches[0]?.sure || !photo || (found ? a.matches.length || cat.clear(a.seen) : a.matches.length && cat.clear(a.seen))) return a;
  if (corner?.matches.length && !a.matches.length) return { ...corner, seen: a.seen, seenMs: a.seenMs };
  const w = await readWhole(photo, cat), b = { ...w, matches: cat.fuse(w.matches, w.reading, a.seen, eye?.has.bind(eye)) };
  const best = b.matches[0]?.sure || (b.matches[0]?.score ?? 0) > (a.matches[0]?.score ?? 0) ? b : a;
  return { ...best, seen: a.seen, seenMs: a.seenMs };
}
async function fromCard(card: Img, cat: Catalog, found: boolean, eye?: Eye): Promise<Identified> {
  const { best, other } = await look(card, cat);
  let use = best, seen: Seen[] | null = null, seenMs = 0;
  const first: Reading = { name: use.name, bottom: use.tag, tag: use.tag }, quick = cat.identify(first);
  if (quick[0]?.sure) return { reading: first, matches: quick, flipped: use.flipped };
  if (eye) {
    if (job?.off) throw new Discarded("scartata");
    const t = performance.now();
    seen = await eye.search(use.card);
    if (seen && !use.proof && other && !cat.clear(seen)) { const s = await eye.search(other.card); if (s && (s[0]?.sim ?? 0) > (seen[0]?.sim ?? 0)) { seen = s; use = other; } } // il verso lo decide il disegno
    seenMs = performance.now() - t;
  }
  const extra = seen ? { seen, seenMs } : {}, clear = cat.clear(seen);
  if (!use.proof && !found && !clear) return { reading: { name: use.name, bottom: use.tag }, matches: [], flipped: false, ...extra };
  const judge = (r: Reading) => cat.fuse(cat.identify(r), r, seen, eye?.has.bind(eye));
  let r = await attempt(use, judge, cat, clear);
  if (!r.matches.length && !use.proof && other && !clear) { const back = use === other ? best : other, o = await attempt(back, judge, cat); if (o.matches.length) { r = o; use = back; } }
  // Solo il titolo è chiaro: gli attacchi restringono le stampe possibili.
  if (r.matches[0]?.level === "name" && !clear) {
    const reading = { ...r.reading, body: await read(strip(use.card, 0.05, 0.5, 0.95, 0.9, 1.4), "6") };
    r = { reading, matches: judge(reading) };
  }
  return { ...r, flipped: use.flipped, ...extra };
}
