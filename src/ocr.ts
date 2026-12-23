/** Lettura del testo con Tesseract, interamente locale: motore, worker e lingua sono nell'HTML. */
import Tesseract from "tesseract.js";
import type { Img } from "./vision";
import { resize, strip, rotate180 } from "./vision";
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
export async function read(img: Img, psm: string, reader = 0): Promise<string> {
  const ws = await ocrReady(), w = ws[reader % ws.length]!;
  await w.setParameters({ tessedit_pageseg_mode: psm as Tesseract.PSM });
  return (await w.recognize(pgm(img) as never)).data.text.replace(/\s+/g, " ").trim();
}
export interface Identified { reading: Reading; matches: Match[]; flipped: boolean }

async function attempt(card: Img, cat: Catalog): Promise<{ reading: Reading; matches: Match[] }> {
  const first = read(strip(card, 0.04, 0.02, 0.97, 0.115, 1.6), "6");
  // Numero in basso a sinistra sulle carte recenti, a destra su quelle fino a Sole e Luna.
  const [name, left] = (await ocrReady()).length > 1 ? await Promise.all([first, read(strip(card, 0.03, 0.905, 0.5, 0.985, 2.2), "6", 1)]) : [await first, await read(strip(card, 0.03, 0.905, 0.5, 0.985, 2.2), "6")];
  let reading: Reading = { name, bottom: left }, matches = cat.identify(reading);
  if (!matches[0]?.sure) {
    const right = await read(strip(card, 0.5, 0.905, 0.97, 0.985, 2.2), "6");
    reading = { name, bottom: `${left} \n ${right}` };
    matches = cat.identify(reading);
  }
  if (!matches[0]?.sure && (matches[0]?.score ?? 0) > 0.3) {
    // Il nome si legge ma il numero no: seconda lettura della fascia bassa, più grande e a testo sparso.
    const again = await read(strip(card, 0.03, 0.92, 0.97, 0.98, 3), "11");
    reading = { name, bottom: `${reading.bottom} \n ${again}` };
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
  if (two) { [a, b] = await Promise.all([at(WHOLE, 0), at(second, 1)]); } else { a = await at(WHOLE, 0); b = ""; }
  const first = judge(a);
  if (first.matches[0]?.sure) return first;
  if (!two) b = await at(second, 0);
  const other = judge(b);
  if (other.matches[0]?.sure) return other;
  return [judge(`${a} ${b}`), first, other].sort((x, y) => Number(y.matches[0]?.sure ?? false) - Number(x.matches[0]?.sure ?? false) || (y.matches[0]?.score ?? 0) - (x.matches[0]?.score ?? 0))[0]!;
}
/** `photo`: foto intera, se contiene una sola carta. `found`: il bordo della carta è stato trovato. */
export async function identify(card: Img, cat: Catalog, photo?: Img | null, found = true): Promise<Identified> {
  const whole = photo && !found ? await readWhole(photo, cat) : null;
  if (whole?.matches[0]?.sure) return whole;
  const a = await fromCard(card, cat);
  if (a.matches[0]?.sure || !photo) return a;
  const b = whole ?? (await readWhole(photo, cat));
  return b.matches[0]?.sure || (b.matches[0]?.score ?? 0) > (a.matches[0]?.score ?? 0) ? b : a;
}
async function fromCard(card: Img, cat: Catalog): Promise<Identified> {
  const a = await attempt(card, cat);
  if (a.matches[0]?.sure) return { ...a, flipped: false };
  let best = a, img = card, flipped = false;
  if ((a.matches[0]?.score ?? 0) < 0.42) {
    const r = rotate180(card), b = await attempt(r, cat);
    if ((b.matches[0]?.score ?? 0) > (a.matches[0]?.score ?? 0) + 0.05) { best = b; img = r; flipped = true; }
  }
  if (!best.matches[0]?.sure) {
    const body = await read(strip(img, 0.05, 0.5, 0.95, 0.9, 1.4), "6");
    const reading = { ...best.reading, body };
    best = { reading, matches: cat.identify(reading) };
  }
  return { ...best, flipped };
}
