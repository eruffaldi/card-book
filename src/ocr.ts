/** Lettura del testo con Tesseract, interamente locale: motore, worker e lingua sono nell'HTML. */
import Tesseract from "tesseract.js";
import type { Img } from "./vision";
import { band, label, resize, strip, rotate180 } from "./vision";
import { engine } from "./engine";
import type { Catalog, Match, Reading } from "./catalog";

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
export interface Identified { reading: Reading; matches: Match[]; flipped: boolean }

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
async function attempt(l: Look, cat: Catalog): Promise<{ reading: Reading; matches: Match[] }> {
  const { card } = l;
  let { tag } = l, reading: Reading = { name: l.name, bottom: tag, tag }, matches = cat.identify(reading);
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
  matches = cat.identify(reading);
  if (matches[0]?.sure) return { reading, matches };
  const [wide, left] = await both((n) => read(strip(card, 0.04, 0.02, 0.97, 0.115, 1.6), "6", n), (n) => read(strip(card, 0.03, 0.905, 0.5, 0.985, 2.2), "6", n));
  reading = { name: `${reading.name} ${wide}`, bottom: `${reading.bottom} \n ${left}`, tag };
  matches = cat.identify(reading);
  if (matches[0]?.sure) return { reading, matches };
  // A destra sulle carte fino a Sole e Luna.
  const [name3, right] = await both((n) => read(band(card, 0.04, 0.02, 0.8, 0.12, 1.6, 0.5), "11", n), (n) => read(strip(card, 0.5, 0.905, 0.97, 0.985, 2.2), "6", n));
  reading = { name: `${reading.name} ${name3}`, bottom: `${reading.bottom} \n ${right}`, tag };
  matches = cat.identify(reading);
  if (!matches[0]?.sure) {
    reading = { ...reading, bottom: `${reading.bottom} \n ${await read(strip(card, 0.03, 0.92, 0.97, 0.98, 3), "11")}` };
    matches = cat.identify(reading);
  }
  return { reading, matches };
}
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
/** `photo`: foto intera, se contiene una sola carta. `found`: il bordo della carta è stato trovato. */
export async function identify(card: Img, cat: Catalog, photo?: Img | null, found = true, current?: Job): Promise<Identified> {
  job = current;
  const whole = photo && !found ? await readWhole(photo, cat) : null;
  if (whole?.matches[0]?.sure) return whole;
  const a = await fromCard(card, cat, found);
  // Col bordo trovato e il titolo letto, rileggere tutta la foto non aggiunge nulla: sono gli stessi pixel.
  if (a.matches[0]?.sure || !photo || (found && a.matches.length)) return a;
  const b = whole ?? (await readWhole(photo, cat));
  return b.matches[0]?.sure || (b.matches[0]?.score ?? 0) > (a.matches[0]?.score ?? 0) ? b : a;
}
async function fromCard(card: Img, cat: Catalog, found: boolean): Promise<Identified> {
  const { best: l, other } = await look(card, cat), none = { reading: { name: l.name, bottom: l.tag }, matches: [], flipped: false };
  if (!l.proof && !found) return none; // niente bordo, niente titolo, niente codice: non c'è altro da leggere
  let use = l, r = await attempt(l, cat);
  if (!r.matches.length && !l.proof && other) { const o = await attempt(other, cat); if (o.matches.length) { r = o; use = other; } }
  // Solo il titolo è chiaro: gli attacchi restringono le stampe possibili.
  if (r.matches[0]?.level === "name") {
    const reading = { ...r.reading, body: await read(strip(use.card, 0.05, 0.5, 0.95, 0.9, 1.4), "6") };
    r = { reading, matches: cat.identify(reading) };
  }
  return { ...r, flipped: use.flipped };
}
