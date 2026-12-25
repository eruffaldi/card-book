import { Catalog, imageUrl, type Card, type Match } from "./catalog";
import { LocalStore, csvCell, entryId, merge, parseBackup, type Entry } from "./store";
import { Cloud, readConfig, syncStore } from "./cloud";
import { cardSize, dHash, focus, hamming, quadWidth, resize, rotate180, sharpness, warp, type Img, type Quad } from "./vision";
import { engine } from "./engine";
import { benchmark, scene } from "./bench";
import { Visual } from "./visual";
import { Discarded, WHOLE, identify, readCorner, type Identified, ocrReady, unpack, type Job } from "./ocr";
import { decodePhoto, type Photo } from "./photo";

interface Claude { use(n: "downloads"): Promise<{ save(o: { filename: string; data: Blob }): Promise<unknown> } | null>; use(n: "sample"): Promise<Sample | null> }
interface Sample { json(p: string, o: { images: Blob[]; modelTier: string; signal?: AbortSignal }): Promise<unknown>; limits(): Promise<{ images?: boolean }> }
declare const __BUILD__: string, __VERSION__: string;
declare global { interface Window { claude?: Claude } }

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
type Kid = Node | string | null | false | undefined;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Omit<HTMLElementTagNameMap[K], "style">> & { style?: string } = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag), { style, ...rest } = props;
  Object.assign(e, rest);
  if (style) e.setAttribute("style", style);
  for (const k of kids) if (k) e.append(k);
  return e;
}
const VARIANTS = ["Normale", "Holo", "Reverse holo", "1ª edizione", "Promo"], CONDS: [string, string][] = [["MT", "Mint"], ["NM", "Quasi perfetta"], ["EX", "Eccellente"], ["GD", "Buona"], ["PL", "Giocata"], ["PO", "Rovinata"]];
const TINT: Record<string, string> = { Erba: "#8fcf7a", Fuoco: "#f59a62", Acqua: "#7cc0ec", Lampo: "#f8e06a", Psico: "#c99be0", Lotta: "#d99a6c", Oscurità: "#8d93a1", Metallo: "#c3cbd0", Drago: "#d8bf62", Folletto: "#f2a8cd", Incolore: "#ddd8cc" };

let eye: Visual;
let cat: Catalog, store: LocalStore, sample: Sample | null = null;
const coll = new Map<string, Entry>();

/* ---------- Pezzi comuni ---------- */
function face(c: Card, thumb = "", hi = false): HTMLElement {
  const f = el("div", { className: "face", style: `--t:${TINT[c.types[0] ?? ""] ?? "#cfc8ba"}` }, el("b", {}, c.name), el("span", {}, `${c.num}/${c.set.official}`));
  if (thumb) f.append(el("img", { src: thumb, alt: "" }));
  const i = el("img", { alt: "", loading: "lazy", decoding: "async" });
  i.onerror = () => i.remove(); // offline o immagine assente: resta la foto o la carta disegnata
  i.src = imageUrl(c, hi ? "high" : "low");
  f.append(i);
  return f;
}
const label = (c: Card) => `${c.set.name} ${c.num}/${c.set.official}`;
let toastT = 0;
function toast(msg: string, action?: string, fn?: () => void) {
  const t = $("toast"), b = t.querySelector("button")!;
  t.querySelector("span")!.textContent = msg;
  b.textContent = action ?? "Ok";
  b.onclick = () => { t.hidden = true; fn?.(); };
  t.hidden = false;
  clearTimeout(toastT);
  toastT = window.setTimeout(() => (t.hidden = true), action ? 8000 : 4000);
}
async function guard(fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { console.error(e); toast(`Non riuscito: ${e instanceof Error ? e.message : String(e)}`); }
}
async function save(e: Entry) { await store.put(e); coll.set(e.id, e); refresh(); }
async function drop(id: string) { await store.remove(id); coll.delete(id); refresh(); }
function owned(): Map<string, number> { const m = new Map<string, number>(); for (const e of coll.values()) m.set(e.card, (m.get(e.card) ?? 0) + e.qty); return m; }
async function add(card: Card, variant: string, cond: string, qty: number, thumb: string): Promise<() => Promise<void>> {
  const id = entryId(card.id, variant, cond);
  await save(merge(coll.get(id), { id, card: card.id, variant, cond, qty, note: "", thumb, added: new Date().toISOString() }));
  return async () => { const e = coll.get(id); if (e) await (e.qty > qty ? save({ ...e, qty: e.qty - qty }) : drop(id)); };
}
const guessVariant = (c: Card) => (c.rarity === "Promo" ? "Promo" : /^(Comune|Non comune|Rara|Senza rarità)$/.test(c.rarity) ? "Normale" : "Holo");

/* ---------- Immagini ---------- */
function toCanvas(img: Img): HTMLCanvasElement {
  const c = el("canvas", { width: img.width, height: img.height });
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}
function grab(src: CanvasImageSource, w: number, h: number, max: number): Img {
  const k = Math.min(1, max / Math.max(w, h)), c = el("canvas", { width: Math.round(w * k), height: Math.round(h * k) }), g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  g.drawImage(src, 0, 0, c.width, c.height);
  return g.getImageData(0, 0, c.width, c.height);
}
const scaleQuad = (q: Quad, k: number) => q.map((p) => ({ x: p.x * k, y: p.y * k })) as Quad;
/** Riquadro guida al centro: usato quando il bordo della carta non si distingue dal fondo. */
function guide(w: number, h: number, fill = 0.8): Quad {
  const H = Math.min(h * fill, (w * fill * 88) / 63), W = (H * 63) / 88, x = (w - W) / 2, y = (h - H) / 2;
  return [{ x, y }, { x: x + W, y }, { x: x + W, y: y + H }, { x, y: y + H }];
}
const jpeg = (img: Img, w: number, q: number) => { const s = toCanvas(img), c = el("canvas", { width: w, height: Math.round((w * img.height) / img.width) }); const g = c.getContext("2d")!; g.imageSmoothingQuality = "high"; g.drawImage(s, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", q); };

/* ---------- Coda di riconoscimento ---------- */
/** Dati di debug: da dove viene la foto, quanto è grande la carta al suo interno, quanto è costata. */
interface Meta { from: string; w: number; h: number; card: number; shot?: number; prep: number; focus: number }
interface Item { corner: boolean; ready?: Match[]; id: number; meta: Meta | null; took: number; seen: string; img: Img | null; photo: Img | null; found: boolean; thumb: string; state: "wait" | "read" | "done" | "added" | "asking"; matches: Match[]; pick: Card | null; sure: boolean; read: string; hint: string; variant: string; cond: string; qty: number; node: HTMLElement; undo?: () => Promise<void>; job: Job; abort?: AbortController }
let items: Item[] = [], seq = 0, busy = false, videoNote = "", videoStop = false;
const direct = () => $<HTMLInputElement>("direct").checked;

/** `photo` è la foto intera, solo quando contiene una carta sola. */
function enqueue(img: Img, photo: Img | null = null, found = true, meta: Meta | null = null, corner = false, ready?: Match[]) {
  const it: Item = { corner, ready, id: ++seq, meta, took: 0, seen: "", img, photo, found, thumb: jpeg(img, 300, 0.8), state: "wait", matches: [], pick: null, sure: false, read: "", hint: "", variant: "Normale", cond: "NM", qty: 1, node: el("article", { className: "item" }), job: { off: false } };
  items.unshift(it);
  $("queue").prepend(it.node);
  if (!corner) void eye.start();
  draw(it);
  status(); void pump();
}
/** Riconoscimento dal solo codice stampato: nome, disegno e bordo della carta non servono. */
async function fromCorner(img: Img, job: Job): Promise<Identified> { const t = await readCorner(img, cat, job); return { reading: { name: "", bottom: t.join(" ") }, matches: cat.byCode(t), flipped: false, corner: true }; }
let live: Promise<unknown> = Promise.resolve(); // lettura dal vivo in corso: usa gli stessi lettori della coda
async function pump() {
  if (busy) return;
  busy = true;
  await live;
  for (let it; (it = [...items].reverse().find((x) => x.state === "wait")); ) {
    const job = it.job;
    it.state = "read"; it.took = 0;
    const t0 = performance.now();
    draw(it); status();
    try {
      const r = it.ready ? { matches: it.ready, reading: { name: "", bottom: it.ready[0]!.why[0]! }, flipped: false } as Identified : it.corner ? await fromCorner(it.img!, job) : await identify(it.img!, cat, it.photo, it.found, job, eye);
      if (r.corner) { it.corner = true; it.thumb = jpeg(it.photo ?? it.img!, 300, 0.8); }
      if (r.seen?.[0]) it.seen = `disegno ${r.seen[0].card.name} ${Math.round(r.seen[0].sim * 100)}% in ${secs(r.seenMs ?? 0)}`;
      if (job.off) continue; // scartata mentre si leggeva
      it.took = performance.now() - t0;
      if (r.flipped) { it.img = rotate180(it.img!); it.thumb = jpeg(it.img, 300, 0.8); }
      it.read = [r.reading.name, r.reading.bottom].join(" ").replace(/\s+/g, " ").trim();
      it.hint = cat.hint(`${r.reading.bottom} ${r.reading.name}`);
      take(it, r.matches);
      it.state = "done";
      if (it.sure && direct() && items.includes(it)) {
        await confirm(it);
        if (job.off) { await it.undo?.(); continue; } // scartata mentre si salvava
      }
    } catch (e) {
      if (e instanceof Discarded || job.off) continue;
      console.error(e); it.state = "done"; it.read = "Lettura non riuscita";
    }
    draw(it);
    const added = (it as Item).state === "added";
    if (stream) outcome(added ? `${it.pick!.name} aggiunta` : it.pick ? `${it.pick.name}: da confermare` : it.matches.length ? `${it.corner ? "Numero letto" : it.matches[0]!.card.name}: scegli quale` : "Non riconosciuta", added);
  }
  busy = false;
  status();
  // Una volta per dispositivo, a coda vuota: sceglie dove conviene la GPU.
  if (engine.gpu && !engine.tuned && !stream) setTimeout(() => { if (!busy && !stream && !engine.tuned) { const t = scene(); void engine.tune(t.photo, t.small, t.quad, 1).catch(console.warn); } }, 1500);
}
/** Precompila la scelta solo se gli indizi bastano; se è chiaro solo il nome, sceglie l'utente. */
function take(it: Item, m: Match[]) { it.matches = m; const t = m[0]; if (t?.level === "likely") choose(it, t.card, t.sure); else choose(it, null, false); }
function choose(it: Item, c: Card | null, sure: boolean) { it.pick = c; it.sure = sure; if (c) it.variant = guessVariant(c); }
async function confirm(it: Item) {
  if (!it.pick || it.state === "added") return;
  it.undo = await add(it.pick, it.variant, it.cond, it.qty, it.corner ? "" : it.thumb); // la foto di un angolo non rappresenta la carta
  it.state = "added"; it.img = it.photo = null;
}
function removeItem(it: Item) { items = items.filter((x) => x !== it); it.node.remove(); status(); }
const waiting = (i: Item) => i.state === "wait" || i.state === "read" || i.state === "asking";
/** Scarta carte non ancora riconosciute, fermando la lettura. Si può annullare: tornano al loro posto. */
function discard(list: Item[]) {
  const before = [...items], redo = list.map((i) => ({ i, state: i.state === "asking" ? ("done" as const) : ("wait" as const) }));
  for (const i of list) { i.job.off = true; i.abort?.abort(); removeItem(i); }
  toast(list.length === 1 ? "Carta scartata" : `${list.length} carte scartate`, "Annulla", () => {
    for (const { i, state } of redo) Object.assign(i, { state, job: { off: false }, sure: false });
    const known = new Set(before);
    items = [...items.filter((i) => !known.has(i)), ...before.filter((i) => items.includes(i) || list.includes(i))];
    for (const { i } of redo) draw(i);
    $("queue").replaceChildren(...items.map((i) => i.node));
    status(); void pump();
  });
}
function status() {
  const w = items.filter((i) => i.state === "wait" || i.state === "read").length, open = items.filter((i) => i.state === "done"), ok = open.filter((i) => i.pick), unsure = open.filter((i) => !i.sure);
  $("progress").textContent = videoNote ? videoNote : w ? `Lettura in corso, ${w === 1 ? "resta una carta" : `restano ${w} carte`}` : !items.length ? "Qui compaiono le carte appena inquadrate, con la proposta di riconoscimento da confermare." : open.length ? `${open.length === 1 ? "Una carta" : `${open.length} carte`} da confermare` : "Tutte le carte sono nella raccolta";
  const a = $("addall"), k = $("askall"), d = $("dropall"), late = items.filter(waiting);
  d.hidden = !videoNote && late.length < 2; d.textContent = videoNote ? "Interrompi il video" : `Scarta in attesa (${late.length})`;
  a.hidden = ok.length < 2; a.textContent = `Aggiungi tutte (${ok.length})`;
  k.hidden = !sample || unsure.length < 2; k.textContent = `Chiedi a Claude (${unsure.length})`;
}
const select = (opts: [string, string][], v: string, name: string, on: (v: string) => void) => { const s = el("select", { ariaLabel: name, onchange: () => on(s.value) }, ...opts.map(([a, b]) => el("option", { value: a }, b))); s.value = v; return s; };

const secs = (v: number) => (v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1).replace(".", ",")} s`);
function debugLine(it: Item): string {
  const m = it.meta!;
  return [`${m.from} ${m.w} × ${m.h}`, it.corner ? "solo codice" : it.found ? `carta larga ${Math.round(m.card)} px` : "bordo non trovato", m.shot ? `scatto ${secs(m.shot)}` : "", it.corner ? "" : `fuoco ${Math.round(m.focus * 100)}%`, `preparazione ${secs(m.prep)}`, it.took ? `lettura ${secs(it.took)}` : "", it.seen].filter(Boolean).join(", ");
}
function draw(it: Item) {
  const shot = el("img", { className: it.corner ? "shot corner" : "shot", src: it.thumb, alt: "Foto scattata" }), b = el("div");
  if (it.state === "wait" || it.state === "read" || it.state === "asking") b.append(el("p", { className: "state" }, it.state === "wait" ? "In attesa" : it.state === "read" ? "Leggo la carta…" : "Claude guarda la foto…"), el("div", { className: "row", style: "margin-top:8px" }, el("button", { onclick: () => discard([it]) }, "Scarta")));
  else if (it.state === "added") b.append(el("h3", {}, it.pick!.name), el("p", {}, label(it.pick!)), el("p", { className: "state ok" }, `Nella raccolta: ${it.qty} × ${it.variant}`),
    el("div", { className: "row", style: "margin-top:8px" }, el("button", { onclick: () => guard(async () => { await it.undo?.(); it.state = "done"; it.sure = false; draw(it); status(); }) }, "Correggi"), el("button", { onclick: () => removeItem(it) }, "Togli dall'elenco")));
  else {
    const p = it.pick;
    if (p) b.append(el("h3", {}, p.name), el("p", {}, `${label(p)}, ${p.rarity.toLowerCase()}`), el("p", { className: `state ${it.sure ? "ok" : "warn"}` }, it.sure ? "Riconosciuta" : "Controlla che sia lei"));
    else if (it.matches.length && it.corner) b.append(el("h3", {}, "Quale di queste?"), el("p", { className: "state warn" }, "Il numero si legge, ma vale per più espansioni. Tocca la carta giusta."));
    else if (it.matches.length) b.append(el("h3", {}, `${it.matches[0]!.card.name}: quale?`), el("p", { className: "state warn" }, "Il nome si legge, il numero no. Tocca la carta giusta."));
    else b.append(el("h3", {}, "Non riconosciuta"), el("p", { className: "soft" }, it.corner ? "Rifai la foto con sigla e numero nitidi, ben dritti e senza riflessi, oppure cercala a mano." : "Cercala a mano, rifai la foto più da vicino senza riflessi, oppure prova Codice, in alto."));
    if (it.read && !it.sure) b.append(el("p", { className: "small soft", style: "overflow-wrap:anywhere" }, `Testo letto: ${it.read.slice(0, 90)}`));
    const opts = it.matches.map((m) => m.card);
    if (p && !opts.includes(p)) opts.unshift(p);
    if (opts.length > 1 || (!p && opts.length)) b.append(el("div", { className: "alts" }, ...opts.map((c) => { const x = el("button", { title: `${c.name}, ${label(c)}`, onclick: () => { choose(it, c, true); draw(it); status(); } }, face(c), `${c.set.name} ${c.num}`); x.setAttribute("aria-pressed", String(c === p)); return x; })));
    if (p) b.append(el("div", { className: "fields" }, select(VARIANTS.map((v) => [v, v]), it.variant, "Versione", (v) => (it.variant = v)), select(CONDS, it.cond, "Stato", (v) => (it.cond = v)),
      el("input", { type: "number", min: "1", max: "999", value: String(it.qty), ariaLabel: "Quantità", oninput: (e) => (it.qty = Math.max(1, Math.min(999, Math.round(+(e.target as HTMLInputElement).value) || 1))) })));
    b.append(el("div", { className: "row" }, p && el("button", { className: "main", onclick: () => guard(async () => { await confirm(it); draw(it); status(); }) }, "Aggiungi"),
      el("button", { onclick: () => openFinder((c) => { choose(it, c, true); draw(it); status(); }, p?.name ?? it.matches[0]?.card.name ?? it.hint) }, "Cerca"),
      sample && !it.sure && el("button", { onclick: () => guard(() => ask(it)) }, "Chiedi a Claude"), el("button", { onclick: () => removeItem(it) }, "Scarta")));
  }
  if (it.meta) b.append(el("p", { className: "small soft debug" }, debugLine(it)));
  it.node.replaceChildren(shot, b);
}

/** Aiuto facoltativo, solo su clic: Claude legge la foto, ma la carta si cerca sempre nel catalogo locale. */
async function ask(it: Item) {
  if (!sample || !it.img) return;
  const job = it.job, abort = (it.abort = new AbortController());
  it.state = "asking"; draw(it); status();
  try {
    const blob = await (await new Promise<Blob>((ok, ko) => toCanvas((it.found ? null : it.photo) ?? it.img!).toBlob((x) => (x ? ok(x) : ko(new Error("immagine"))), "image/jpeg", 0.88)));
    const r = (await sample.json('Leggi questa carta Pokémon in italiano. Rispondi solo con JSON {"nome": string, "numero": string, "ps": number, "sigla": string, "attacchi": string[]}. "numero" è il numero da collezione stampato in basso, es. "025/165" o "SWSH123"; "sigla" è il codice dell\'espansione vicino al numero, se c\'è. Usa "" per ciò che non si legge, non indovinare.', { images: [blob], modelTier: "default", signal: abort.signal })) as Record<string, unknown>;
    if (job.off) return;
    const s = (k: string) => (typeof r?.[k] === "string" || typeof r?.[k] === "number" ? String(r[k]) : "");
    const m = cat.identify({ name: `${s("nome")} ${s("ps")}`, bottom: `${s("sigla")} ${s("numero")}`, body: Array.isArray(r?.attacchi) ? r.attacchi.join(" ") : "" });
    if (m.length) take(it, m); else toast("Neanche Claude ha trovato la carta");
    it.read = `${s("nome")} ${s("numero")}`.trim();
  } catch (e) { if (!job.off) throw e; } finally { if (!job.off) { it.state = "done"; draw(it); status(); } }
}

/**
 * Ritaglia e raddrizza le carte dalla sorgente originale. La foto si riduce prima con il filtro del browser,
 * quanto basta: raddrizzare direttamente un originale molto più grande creerebbe seghettature nel testo piccolo.
 */
async function cut(src: CanvasImageSource, w: number, h: number, quads: Quad[], quadsWidth: number): Promise<Img[]> {
  const k = w / quadsWidth, narrow = Math.min(...quads.map((q) => quadWidth(q) * k)), [cw, ch] = cardSize(narrow);
  const fit = (cw * 1.15) / narrow, full = grab(src, w, h, Math.min(4096, fit < 0.8 ? Math.ceil(Math.max(w, h) * fit) : Infinity)), out: Img[] = [];
  for (const q of quads) out.push(await engine.warp(full, scaleQuad(q, full.width / quadsWidth), cw, ch));
  return out;
}

/** Fuoco misurato sempre alla stessa scala, prima e dopo lo scatto: altrimenti le soglie non sono confrontabili. */
const FOCUS_W = 496;
const sharp = (card: Img) => focus(resize(card, FOCUS_W));

/* ---------- Fotocamera ---------- */
/** Tarate su foto vere sfocate apposta: sopra CRISP si scatta subito, sotto BLURRY il numero in basso di solito non si legge. */
const CRISP = 0.74, BLURRY = 0.6, POOR = 0.5;
/** Esito dell'ultima carta, mostrato sopra l'inquadratura: la coda sul telefono è fuori schermo. */
let outcomeT = 0;
function outcome(t: string, ok = false) {
  const o = $("outcome");
  o.textContent = t; o.className = ok ? "ok" : ""; o.hidden = !t || !stream;
  clearTimeout(outcomeT); outcomeT = window.setTimeout(() => (o.hidden = true), 5000);
}
/** Scatto vero dal sensore. Il flusso video dei browser è molto meno definito della foto. */
interface StillCamera { takePhoto(o?: Record<string, unknown>): Promise<Blob>; getPhotoCapabilities(): Promise<{ imageWidth?: { max: number }; imageHeight?: { max: number }; fillLightMode?: string[] }> }
const Still = (window as unknown as { ImageCapture?: (new (t: MediaStreamTrack) => StillCamera) & { prototype: object } }).ImageCapture;
const canStill = !!Still && "takePhoto" in Still.prototype;
let still: StillCamera | null = null, stillOpts: Record<string, unknown> = {}, stillFails = 0;
async function openStill(t: MediaStreamTrack) {
  still = null; stillOpts = {}; stillFails = 0;
  if (!canStill) return;
  const c = new Still!(t);
  try {
    const p = await c.getPhotoCapabilities();
    if (p.imageWidth?.max && p.imageHeight?.max) stillOpts = { imageWidth: p.imageWidth.max, imageHeight: p.imageHeight.max };
    if (p.fillLightMode?.includes("off")) stillOpts.fillLightMode = "off"; // il flash da vicino copre il testo
  } catch { /* si usano i valori del telefono */ }
  still = c;
}
async function takeStill(): Promise<Photo | null> {
  if (!still || stillFails > 1) return null;
  const c = still, limit = <T,>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, ko) => setTimeout(() => ko(new Error("scatto troppo lento")), 5000))]);
  try {
    let b: Blob;
    try { b = await limit(c.takePhoto(stillOpts)); } catch (e) { if (!Object.keys(stillOpts).length) throw e; stillOpts = {}; b = await limit(c.takePhoto()); }
    const p = await decodePhoto(new File([b], "scatto.jpg", { type: b.type }));
    stillFails = 0;
    return p;
  } catch (e) { console.warn("scatto dal sensore non riuscito", e); stillFails++; return null; }
}
const camInfo = (t: string) => { $("caminfo").textContent = t; $("caminfo").hidden = !t; };
let stream: MediaStream | null = null, loopT = 0;
const cam = $<HTMLVideoElement>("cam"), over = $<HTMLCanvasElement>("overlay");
const track = { quad: null as Quad | null, still: 0, last: null as Uint8Array | null, seen: 0, best: 0, spare: null as { focus: number; keep: () => void } | null };

/* Obiettivo e fuoco. Sui telefoni con più obiettivi Chrome può aprire il grandangolare, che spesso non ha autofocus. */
interface CamCaps { focusMode?: string[]; focusDistance?: { min: number; max: number; step: number }; zoom?: { min: number; max: number } }
const LENS = "raccoglitore-carte-obiettivo";
let lenses: MediaDeviceInfo[] = [];
const caps = (t?: MediaStreamTrack): CamCaps => { try { return (t?.getCapabilities?.() ?? {}) as CamCaps; } catch { return {}; } };
const camTrack = () => stream?.getVideoTracks()[0];
const openLens = (id?: string) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...(id ? { deviceId: { exact: id } } : { facingMode: { ideal: "environment" } }), width: { ideal: canStill ? 2560 : 4096 }, height: { ideal: canStill ? 1920 : 3072 } } });
/** Apre l'obiettivo scelto dall'utente o, la prima volta, quello principale fra i posteriori con autofocus. */
async function bestLens(id: string): Promise<MediaStream> {
  let s: MediaStream;
  try { s = await openLens(id); } catch (e) { if (!id) throw e; mem.set(LENS, ""); id = ""; s = await openLens(); }
  lenses = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && /back|rear|environment|poster/i.test(d.label));
  if (id || lenses.length < 2) return s;
  const auto = (x: MediaStream) => !!caps(x.getVideoTracks()[0]).focusMode?.includes("continuous"), now = () => s.getVideoTracks()[0]!.getSettings().deviceId;
  // Su Android il numero 0 è l'obiettivo principale.
  const first = [...lenses].sort((a, b) => Number(!/\b0\b/.test(a.label)) - Number(!/\b0\b/.test(b.label))), start = now();
  if (auto(s) && first[0]!.deviceId === start) return s;
  for (const d of first) {
    if (d.deviceId !== now()) { s.getTracks().forEach((t) => t.stop()); try { s = await openLens(d.deviceId); } catch { continue; } }
    if (auto(s)) return s;
  }
  if (s.getVideoTracks()[0]!.readyState === "live" && now() === start) return s;
  s.getTracks().forEach((t) => t.stop());
  return openLens(start);
}
/** `near`: 0..1 da lontano a vicino, null = automatico. `spot`: punto toccato, 0..1 nel fotogramma. */
const aim = { near: null as number | null, spot: null as { x: number; y: number } | null, timer: 0 };
/** Zoom e fuoco insieme: ogni richiesta alla fotocamera sostituisce la precedente, e una alla volta si annullerebbero. */
async function tuneCam() {
  const t = camTrack(), c = caps(t), want: Record<string, unknown> = {};
  if (!t) return;
  if (c.zoom) want.zoom = Math.min(c.zoom.max, Math.max(c.zoom.min, 1)); // resta 1× anche se il telefono parte da un altro valore
  if (aim.near !== null && c.focusDistance && c.focusMode?.includes("manual")) {
    const d = nearRange(c.focusDistance);
    want.focusMode = "manual"; want.focusDistance = 1 / (1 / d.far + aim.near * (1 / d.near - 1 / d.far)); // lineare in diottrie, come la ghiera di un obiettivo
  } else if (aim.spot && c.focusMode?.includes("single-shot")) { want.focusMode = "single-shot"; want.pointsOfInterest = [aim.spot]; }
  else if (c.focusMode?.includes("continuous")) want.focusMode = "continuous";
  if (Object.keys(want).length) await t.applyConstraints({ advanced: [want as MediaTrackConstraintSet] }).catch((e: unknown) => console.warn("regolazione fotocamera", e));
}
const nearRange = (r: { min: number; max: number }) => ({ near: Math.max(r.min, 0.04), far: Math.min(Math.max(r.max, 0.05), 0.6) });
function focusUi() {
  const c = caps(camTrack()), n = lenses.findIndex((d) => d.deviceId === camTrack()?.getSettings().deviceId);
  $("focusbar").hidden = !(c.focusDistance && c.focusMode?.includes("manual"));
  $("focusauto").setAttribute("aria-pressed", String(aim.near === null));
  $("lens").hidden = lenses.length < 2; $("lens").textContent = `Obiettivo ${n + 1}/${lenses.length}`;
}
/** Cosa concede il telefono: serve anche per capire a distanza perché una foto non va a fuoco. */
function camDetails(): string {
  const c = caps(camTrack()), cm = (m: number) => `${Math.round(m * 100)} cm`;
  return `Video ${cam.videoWidth} × ${cam.videoHeight}. ${c.focusMode?.includes("continuous") ? "Autofocus attivo" : c.focusMode ? "Obiettivo senza autofocus continuo" : "Il browser non comanda il fuoco"}${c.focusDistance ? `, da ${cm(c.focusDistance.min)}` : ""}${c.zoom ? `, zoom fino a ${Math.round(c.zoom.max)}×` : ""}. Se non mette a fuoco cambia obiettivo, oppure chiudi e usa l'app Fotocamera.`;
}
async function nextLens() {
  const n = lenses.findIndex((d) => d.deviceId === camTrack()?.getSettings().deviceId), d = lenses[(n + 1) % lenses.length];
  if (!d) return;
  mem.set(LENS, d.deviceId); stopCam();
  await startCam(d.deviceId);
}
/** Tocco sull'inquadratura: mette a fuoco lì, poi torna automatico. */
function tapFocus(e: MouseEvent) {
  if (!stream || !cam.videoWidth || (e.target as HTMLElement).closest("#live")) return;
  const b = cam.getBoundingClientRect(), k = Math.max(b.width / cam.videoWidth, b.height / cam.videoHeight), x = 0.5 + (e.clientX - b.left - b.width / 2) / (cam.videoWidth * k), y = 0.5 + (e.clientY - b.top - b.height / 2) / (cam.videoHeight * k);
  if (!caps(camTrack()).focusMode?.includes("single-shot")) return;
  const r = $("focusring");
  r.style.left = `${e.clientX - b.left}px`; r.style.top = `${e.clientY - b.top}px`; r.hidden = false;
  aim.near = null; aim.spot = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }; focusUi(); void tuneCam();
  clearTimeout(aim.timer); aim.timer = window.setTimeout(() => { r.hidden = true; aim.spot = null; void tuneCam(); }, 4000);
}
async function startCam(lens = "") {
  try { stream = await bestLens(lens || mem.get(LENS)); } catch (e) {
    const n = e instanceof Error ? e.name : "";
    toast(n === "NotFoundError" ? "Nessuna fotocamera trovata: usa Foto o Video" : "Fotocamera non disponibile qui: usa l'app Fotocamera o Foto");
    return;
  }
  cam.srcObject = stream;
  cam.hidden = over.hidden = $("live").hidden = $("hint").hidden = false;
  $("idle").hidden = true;
  await cam.play();
  const mine = stream;
  await openStill(stream.getVideoTracks()[0]!);
  if (stream !== mine) return;
  aim.near = null; aim.spot = null;
  await tuneCam();
  if (stream !== mine) return;
  focusUi();
  camInfo(camDetails());
  closeAway(); // si è già scorso via mentre si apriva
  Object.assign(track, { quad: null, still: 0, last: null, seen: 0, best: 0, spare: null });
  void ocrReady().catch(console.error);
  void eye.start();
  await engine.open();
  void loop();
}
/** L'anteprima è uscita dallo schermo: la fotocamera si spegne, dopo un attimo e mai a metà di uno scatto. */
let away = false, awayT = 0, shots = 0;
function closeAway() {
  clearTimeout(awayT);
  if (away && stream) awayT = window.setTimeout(() => { if (!away || !stream) return; if (shots) closeAway(); else stopCam(); }, 400);
}
function stopCam() {
  clearTimeout(loopT);
  const spare = track.spare;
  track.spare = null; spare?.keep(); // scatto in attesa di un secondo tentativo: non va perso
  stream?.getTracks().forEach((t) => t.stop());
  stream = null; still = null; cam.srcObject = null;
  camInfo("");
  cam.hidden = over.hidden = $("live").hidden = $("hint").hidden = $("outcome").hidden = $("focusring").hidden = true;
  clearTimeout(aim.timer);
  $("idle").hidden = false;
}
const hint = (t: string) => { if ($("hint").textContent !== t) $("hint").textContent = t; };
function paint(q: Quad | null, w: number, h: number, ok: boolean) {
  over.width = w; over.height = h;
  const g = over.getContext("2d")!, p = q ?? guide(w, h);
  g.lineWidth = w / 90; g.lineJoin = "round"; g.strokeStyle = q ? (ok ? "#63d294" : "#ffd21f") : "#ffffff88";
  if (!q) g.setLineDash([w / 30, w / 40]);
  g.beginPath(); p.forEach((a, i) => (i ? g.lineTo(a.x, a.y) : g.moveTo(a.x, a.y))); g.closePath(); g.stroke();
}
async function biggest(img: Img): Promise<Quad | null> { return (await engine.detect(img)).sort((a, b) => b.area - a.area)[0]?.quad ?? null; }
async function tick() {
  const mine = stream;
  if (!mine) return;
  if (cam.videoWidth && mode === "code") { await tickCode(mine); return; }
  if (cam.videoWidth) {
    const img = grab(cam, cam.videoWidth, cam.videoHeight, 420), q = await biggest(img), auto = $<HTMLInputElement>("auto").checked;
    if (stream !== mine) return; // chiusa durante il calcolo
    if (q) {
      const move = track.quad ? Math.max(...q.map((p, i) => Math.hypot(p.x - track.quad![i]!.x, p.y - track.quad![i]!.y))) : 99;
      if (move >= img.width * 0.018 || !track.still) { track.still = performance.now(); track.best = 0; } // da quando è ferma
      // Un doppione si conta solo se la carta è sparita per almeno un secondo e mezzo: evita conteggi per un tremolio.
      if (performance.now() - track.seen > 1500) track.last = track.spare = null;
      track.seen = performance.now();
      const h = dHash(warp(img, q, 126, 176)), same = !!track.last && hamming(track.last, h) < 16;
      hint(same ? "Presa. Passa alla prossima" : auto ? "Tienila ferma" : "Carta trovata: scatta");
      paint(q, img.width, img.height, same);
      const held = performance.now() - track.still;
      if (auto && !same && held > 350 && (await inFocus(q, img.width, held))) {
        track.last = h;
        if (!(await shoot(true))) { track.last = null; track.still = 0; }
      }
    } else { track.still = 0; hint("Inquadra una carta nel riquadro"); paint(null, img.width, img.height, false); }
    track.quad = q;
  }
}
/** Riquadro da leggere in "Solo codice", dentro la parte visibile del video. */
function codeBox(w: number, h: number): Quad {
  const box = over.getBoundingClientRect(), k = Math.max(box.width / w, box.height / h) || 1, W = Math.min(w, box.width / k) * 0.86, H = Math.min(W * 0.36, h * 0.5), x = (w - W) / 2, y = (h - H) / 2;
  return [{ x, y }, { x: x + W, y }, { x: x + W, y: y + H }, { x, y: y + H }];
}
/** Ritaglio del riquadro alla risoluzione piena del video, con un po' di margine. */
function codeCrop(): Img {
  const q = codeBox(cam.videoWidth, cam.videoHeight), W = q[1].x - q[0].x, H = q[2].y - q[0].y, mx = W * 0.05, my = H * 0.15, w = W + 2 * mx, h = H + 2 * my, k = Math.min(1, 1500 / w), c = el("canvas", { width: Math.round(w * k), height: Math.round(h * k) }), g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high"; g.drawImage(cam, q[0].x - mx, q[0].y - my, w, h, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height);
  return { data: d.data, width: d.width, height: d.height };
}
const code = { frames: [] as string[][], last: "", seen: 0 };
/** Legge di continuo il riquadro, come un lettore di codici: la carta entra quando fotogrammi diversi concordano. */
async function tickCode(mine: MediaStream) {
  const w = cam.videoWidth, h = cam.videoHeight;
  over.width = w; over.height = h;
  const g = over.getContext("2d")!, q = codeBox(w, h);
  g.fillStyle = "#0008"; g.fillRect(0, 0, w, h); g.clearRect(q[0].x, q[0].y, q[1].x - q[0].x, q[2].y - q[0].y);
  g.lineWidth = w / 120; g.strokeStyle = code.last ? "#63d294" : "#ffd21f"; g.strokeRect(q[0].x, q[0].y, q[1].x - q[0].x, q[2].y - q[0].y);
  if (busy || !$<HTMLInputElement>("auto").checked) { if (!busy) hint("Metti sigla e numero nel riquadro, poi scatta"); return; }
  const img = codeCrop(), job: Job = { off: false }, reading = readCorner(img, cat, job);
  live = reading.catch(() => undefined);
  const t = await reading;
  if (stream !== mine || mode !== "code") return;
  const now = performance.now(), alone = cat.byCode([...t, ...t]); // cosa si vede in questo fotogramma
  if (alone.length) code.frames = [...code.frames, t].slice(-4); else if (now - code.seen > 1500) { code.frames = []; code.last = ""; }
  const key = (m: Match[]) => m.map((x) => x.card.id).join();
  if (alone.length && key(alone) === code.last) { code.seen = now; hint("Presa. Passa alla prossima"); return; }
  if (alone.length) code.seen = now;
  const m = code.frames.length > 1 ? cat.byCode(code.frames.flat()) : [];
  // Un solo fotogramma può leggere male una cifra: la stessa carta non va contata due volte.
  if (m.length && key(m) === code.last) { code.frames = []; hint("Presa. Passa alla prossima"); return; }
  if (!m.length || (!m[0]!.sure && code.frames.length < 4)) { hint(alone.length ? "Ci sono, tienila ferma" : "Metti sigla e numero nel riquadro, da vicino"); return; }
  code.last = key(m); code.frames = []; code.seen = now;
  keepCode(img, m);
}
function keepCode(img: Img, ready?: Match[]) {
  enqueue(img, null, false, { from: "Fotogramma", w: cam.videoWidth, h: cam.videoHeight, card: 0, prep: 0, focus: 0 }, true, ready);
  const f = $("flash"); f.classList.remove("on"); void f.offsetWidth; f.classList.add("on");
  try { navigator.vibrate?.(40); } catch { /* non disponibile */ }
  outcome("Presa");
}
type Mode = "card" | "code";
let mode: Mode = "card";
function setMode(m: Mode) {
  mode = m;
  for (const b of document.querySelectorAll<HTMLElement>("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === m));
  $("how").textContent = m === "code" ? "Inquadra solo l'angolo in basso a sinistra, con sigla e numero, per esempio POR IT 053/088." : "Appoggia la carta su un fondo di colore diverso, con il numero in basso ben leggibile.";
  $("tip").textContent = m === "code" ? "Basta il codice: il resto della carta può restare fuori. Sulle carte vecchie, dove il numero è a destra, inquadra quello." : "In una foto possono stare più carte: lascia un dito di spazio fra l'una e l'altra. Nel video mostrale una alla volta, ferme per un secondo.";
  Object.assign(code, { frames: [], last: "", seen: 0 }); Object.assign(track, { quad: null, still: 0, last: null, seen: 0, best: 0, spare: null });
  void tuneCam();
}
/** Un errore in un fotogramma non deve fermare la fotocamera. */
async function loop() {
  const mine = stream;
  await guard(tick);
  if (stream === mine && mine) loopT = window.setTimeout(() => void loop(), 90);
}
/** Prima di scattare aspetta che la fotocamera abbia messo a fuoco: nitida, o al meglio che riesce dopo un po'. */
async function inFocus(q: Quad, width: number, held: number): Promise<boolean> {
  const m = grab(cam, cam.videoWidth, cam.videoHeight, 1400), f = focus(await engine.warp(m, scaleQuad(q, m.width / width), FOCUS_W, 693));
  const peak = f >= track.best * 0.95;
  track.best = Math.max(track.best, f);
  if (f >= CRISP && peak) return true;
  if (held > 2000 && f >= POOR && peak) return true;
  hint(held > 2500 || track.spare ? "Non è a fuoco: allontanala un po' o cerca più luce" : "Metto a fuoco…");
  return false;
}
/** Con `auto`, uno scatto sfocato si scarta subito e non entra in coda. Dice se la foto è stata tenuta. */
async function shoot(auto = false): Promise<boolean> { shots++; try { return await takeCard(auto); } finally { shots--; } }
async function takeCard(auto: boolean): Promise<boolean> {
  if (mode === "code") { keepCode(codeCrop()); return true; }
  const w = cam.videoWidth, h = cam.videoHeight, frame = el("canvas", { width: w, height: h });
  frame.getContext("2d")!.drawImage(cam, 0, 0);
  if (still && stillFails < 2) hint("Scatto, tienila ferma");
  const look = async (src: CanvasImageSource, w: number, h: number, side: number) => { const small = grab(src, w, h, side), q = await biggest(small); return { q, width: small.width }; };
  const t0 = performance.now(), a = await look(frame, w, h, 420), t1 = performance.now(), photo = await takeStill(), shot = photo ? performance.now() - t1 : 0;
  let src: CanvasImageSource = frame, sw = w, sh = h, at = a, ready: Img | null = null;
  if (photo) {
    const b = await look(photo.source, photo.width, photo.height, 900);
    let good = !!b.q || !a.q;
    // Se lo scatto è uscito mosso o fuori fuoco, meglio il fotogramma che era già nitido.
    if (b.q) {
      ready = (await cut(photo.source, photo.width, photo.height, [b.q], b.width))[0]!;
      const fp = sharp(ready);
      if (a.q && fp < BLURRY) {
        const alt = (await cut(frame, w, h, [a.q], a.width))[0]!;
        if (sharp(alt) > fp) { good = false; ready = alt; }
      }
    }
    if (good) { src = photo.source; sw = photo.width; sh = photo.height; at = b; }
    camInfo(`Foto ${photo.width} × ${photo.height}${good ? "" : ", sfocata: uso il video"}. Video ${w} × ${h}.`);
  }
  const card = ready && at.q ? ready : at.q ? (await cut(src, sw, sh, [at.q], at.width))[0]! : (await cut(src, sw, sh, [guide(sw, sh)], sw))[0]!;
  const f0 = sharp(card), whole = forReading(src, sw, sh);
  const meta: Meta = { from: src === frame ? "Fotogramma" : "Scatto", w: sw, h: sh, card: at.q ? (quadWidth(at.q) * sw) / at.width : 0, shot, prep: performance.now() - t0 - shot, focus: f0 };
  photo?.close();
  const keep = () => {
    enqueue(card, whole, !!at.q, meta);
    // Lampo e vibrazione solo quando la carta entra davvero in coda.
    const f = $("flash"); f.classList.remove("on"); void f.offsetWidth; f.classList.add("on");
    try { navigator.vibrate?.(40); } catch { /* non disponibile */ }
    outcome("Presa, la leggo…");
  };
  const spare = track.spare;
  track.spare = null;
  if (auto && f0 < BLURRY && !spare) {
    // Un solo secondo tentativo: poi si tiene comunque la migliore delle due, e decide la lettura.
    track.spare = { focus: f0, keep };
    outcome(`Sfocata (${Math.round(f0 * 100)}%), riprovo`);
    return false;
  }
  if (auto && spare && spare.focus > f0) spare.keep(); else keep();
  if (!auto && f0 < BLURRY) toast("Foto sfocata: se non la riconosce, rifalla un po' più da lontano");
  return true;
}

/** Foto intera a una misura adatta alla lettura del testo piccolo. */
const forReading = (src: CanvasImageSource, w: number, h: number) => grab(src, w, h, Math.round(WHOLE * Math.max(1, Math.max(w, h) / Math.min(w, h))));

/* ---------- Foto e video da file ---------- */
async function photos(files: File[]) {
  await engine.open();
  let n = 0;
  for (const f of files) {
    const t0 = performance.now();
    let im: Awaited<ReturnType<typeof decodePhoto>>;
    try { im = await decodePhoto(f); } catch (e) { console.error(e); toast(`${f.name}: ${e instanceof Error ? e.message : String(e)}`); continue; }
    if (mode === "code") {
      const img = grab(im.source, im.width, im.height, 3200), m = { from: "Foto", w: im.width, h: im.height, card: 0, prep: performance.now() - t0, focus: 0 };
      im.close(); enqueue(img, null, false, m, true); n++;
      continue;
    }
    const small = grab(im.source, im.width, im.height, 900);
    const found = await engine.detect(small), whole = found.length < 2 ? forReading(im.source, im.width, im.height) : null;
    const cards = await cut(im.source, im.width, im.height, found.length ? found.map((c) => c.quad) : [guide(small.width, small.height, Math.abs(im.width / im.height - 63 / 88) < 0.06 ? 1 : 0.92)], small.width);
    im.close();
    const prep = performance.now() - t0;
    cards.forEach((c, n) => enqueue(c, whole, found.length > 0, { from: "Foto", w: im.width, h: im.height, card: found[n] ? (quadWidth(found[n].quad) * im.width) / small.width : 0, prep, focus: sharp(c) }));
    n += Math.max(1, found.length);
    await new Promise((r) => setTimeout(r));
  }
  if (n > 1) toast(`Trovate ${n} carte`);
}
/** Scorre il video, raggruppa i fotogrammi della stessa carta e tiene il più nitido di ogni gruppo. */
async function videoFile(f: File) {
  const v = el("video", { muted: true, playsInline: true, preload: "auto" }), url = URL.createObjectURL(f);
  try {
    await engine.open();
    await new Promise<void>((ok, ko) => { v.onloadeddata = () => ok(); v.onerror = () => ko(new Error("formato video non leggibile dal browser")); v.src = url; });
    if (!Number.isFinite(v.duration)) { v.currentTime = 1e7; await new Promise((r) => (v.onseeked = r)); }
    const dur = v.duration, step = Math.max(0.25, dur / 1200);
    let best: { img: Img; s: number; h: Uint8Array; n: number; card: number } | null = null, gap = 0, n = 0;
    const flush = () => { if (best && best.n >= 2) { const b: { img: Img; card: number } = best; enqueue(b.img, null, true, { from: "Video", w: v.videoWidth, h: v.videoHeight, card: b.card, prep: 0, focus: sharp(b.img) }); n++; } best = null; };
    videoStop = false;
    for (let t = 0.05; t < dur && !videoStop; t += step) {
      v.currentTime = t;
      await new Promise((r) => (v.onseeked = r));
      videoNote = `Analisi del video ${Math.round((t / dur) * 100)}%, carte trovate: ${n + (best ? 1 : 0)}`;
      status();
      const small = grab(v, v.videoWidth, v.videoHeight, 420), q = await biggest(small);
      if (!q) { if (++gap > 1) flush(); continue; }
      gap = 0;
      const mini = warp(small, q, 126, 176), h = dHash(mini);
      if (best && hamming((best as { h: Uint8Array }).h, h) >= 24) flush();
      const full = grab(v, v.videoWidth, v.videoHeight, 2600), img = await engine.warp(full, scaleQuad(q, full.width / small.width)), s = sharpness(img);
      const b = best as { img: Img; s: number; h: Uint8Array; n: number; card: number } | null;
      const card = (quadWidth(q) * v.videoWidth) / small.width;
      best = !b ? { img, s, h, n: 1, card } : s > b.s ? { img, s, h, n: b.n + 1, card } : { ...b, n: b.n + 1 };
    }
    flush();
    toast(n ? `Dal video: ${n === 1 ? "una carta" : `${n} carte`}` : "Nessuna carta trovata: inquadrale una alla volta, ferme per un secondo");
  } finally { videoNote = ""; URL.revokeObjectURL(url); status(); }
}

/* ---------- Raccolta ---------- */
let shown = 120;
function options(id: string, first: string, vals: [string, string][]) {
  const s = $<HTMLSelectElement>(id), v = s.value;
  s.replaceChildren(el("option", { value: "" }, first), ...vals.map(([a, b]) => el("option", { value: a }, b)));
  s.value = vals.some((x) => x[0] === v) ? v : "";
}
function pocket(c: Card, qty: number, thumb: string, sub: string): HTMLElement {
  return el("button", { className: `pocket${qty ? "" : " missing"}`, onclick: () => openDetail(c) }, face(c, thumb), qty > 1 && el("span", { className: "qty" }, `×${qty}`), el("p", {}, el("b", {}, c.name), c.hp > 0 && el("span", { className: "hp" }, `PS ${c.hp}`), sub));
}
/** Una carta a caso del raccoglitore, diversa a ogni avvio. Cambia durante l'uso solo se esce dalla raccolta. */
const DAILY = "raccoglitore-carte-in-vetrina";
let daily = "";
function showDaily(own: { card: Card; thumb: string }[]) {
  const b = $("daily");
  if (!own.some((g) => g.card.id === daily)) {
    const last = mem.get(DAILY), pool = own.length > 1 ? own.filter((g) => g.card.id !== last) : own;
    daily = pool[Math.floor(Math.random() * pool.length)]?.card.id ?? "";
    if (daily) mem.set(DAILY, daily);
  }
  const g = own.find((x) => x.card.id === daily);
  b.hidden = !g;
  if (!g) { b.replaceChildren(); delete b.dataset.card; return; }
  if (b.dataset.card === daily) return;
  b.dataset.card = daily; b.title = g.card.name; b.setAttribute("aria-label", `Dalla tua raccolta: ${g.card.name}`);
  b.replaceChildren(face(g.card, g.thumb)); b.onclick = () => openDetail(g.card);
}
function refresh() {
  const q = $<HTMLInputElement>("q").value, val = (i: string) => $<HTMLSelectElement>(i).value, n = [...coll.values()].reduce((s, e) => s + e.qty, 0);
  const group = new Map<string, { card: Card; qty: number; thumb: string; added: string }>();
  for (const e of coll.values()) {
    const card = cat.byId.get(e.card);
    if (!card) continue;
    const g = group.get(e.card) ?? { card, qty: 0, thumb: "", added: "" };
    g.qty += e.qty; g.thumb ||= e.thumb; if (e.added > g.added) g.added = e.added;
    group.set(e.card, g);
  }
  $("total").textContent = n ? `${n} ${n === 1 ? "carta" : "carte"}, ${group.size} ${group.size === 1 ? "diversa" : "diverse"}` : "Nessuna carta";
  showDaily([...group.values()]);
  const cards = [...group.values()], uniq = (f: (c: Card) => string[]) => [...new Set(cards.flatMap((g) => f(g.card)))].sort((a, b) => a.localeCompare(b, "it")).map((x) => [x, x] as [string, string]);
  options("fset", "Tutte le espansioni", cat.sets.filter((s) => cards.some((g) => g.card.set === s)).map((s) => [s.id, s.name]));
  options("ftype", "Tutti i tipi", uniq((c) => (c.types.length ? c.types : [c.kind])));
  options("frar", "Tutte le rarità", uniq((c) => [c.rarity]));
  const hit = q.trim() ? new Set(cat.search(q, 1e5).map((c) => c.id)) : null, by = val("sort");
  const list = cards.filter(({ card: c }) => (!hit || hit.has(c.id)) && (!val("fset") || c.set.id === val("fset")) && (!val("ftype") || c.types.includes(val("ftype")) || c.kind === val("ftype")) && (!val("frar") || c.rarity === val("frar")));
  const num = (c: Card) => c.set.cards.indexOf(c);
  list.sort((a, b) => (by === "name" ? a.card.name.localeCompare(b.card.name, "it") : by === "qty" ? b.qty - a.qty : by === "hp" ? b.card.hp - a.card.hp || a.card.name.localeCompare(b.card.name, "it") : by === "set" ? b.card.set.date.localeCompare(a.card.set.date) || a.card.set.id.localeCompare(b.card.set.id) || num(a.card) - num(b.card) : b.added.localeCompare(a.added)));
  $("count").textContent = list.length && list.length !== cards.length ? `${list.length} su ${cards.length}` : "";
  $("cards").replaceChildren(...list.slice(0, shown).map((g) => pocket(g.card, g.qty, g.thumb, label(g.card))));
  $("more").hidden = list.length <= shown;
  const none = $("none");
  none.hidden = !!list.length;
  none.replaceChildren(el("p", {}, cards.length ? "Nessuna carta con questi filtri." : "Il raccoglitore è vuoto."), el("button", { className: "main", onclick: () => { if (cards.length) { for (const i of ["q", "fset", "ftype", "frar"]) $<HTMLInputElement>(i).value = ""; refresh(); } else tab("scan"); } }, cards.length ? "Togli i filtri" : "Scansiona la prima carta"));
  drawSets();
}

/* ---------- Espansioni ---------- */
let openSet = "";
function drawSets() {
  const own = owned(), q = $<HTMLInputElement>("qs").value.toLowerCase(), mine = $<HTMLInputElement>("onlymine").checked;
  const rows = [...cat.sets].reverse().map((s) => ({ s, n: s.cards.filter((c) => own.has(c.id)).length })).filter((r) => r.s.name.toLowerCase().includes(q) && (!mine || r.n));
  $("setrows").replaceChildren(...(rows.length ? rows.map(({ s, n }) => el("button", { className: "set", onclick: () => { openSet = s.id; drawSets(); scrollTo(0, 0); } }, el("span", {}, el("b", {}, s.name), el("span", { className: "small soft" }, `${s.serieName}, ${s.date.slice(0, 4)}`)), el("span", { className: "bar" }, el("i", { style: `width:${(n / s.cards.length) * 100}%` })), el("span", {}, `${n} su ${s.cards.length}`)))
    : [el("div", { className: "empty" }, el("p", {}, mine ? "Nessuna espansione iniziata." : "Nessuna espansione con questo nome."), mine && el("button", { onclick: () => { $<HTMLInputElement>("onlymine").checked = false; drawSets(); } }, "Mostra tutte"))]));
  const s = cat.sets.find((x) => x.id === openSet);
  $("setlist").hidden = !!s; $("setpage").hidden = !s;
  if (!s) return;
  const n = s.cards.filter((c) => own.has(c.id)).length, thumbs = new Map([...coll.values()].map((e) => [e.card, e.thumb]));
  $("setname").textContent = s.name;
  $("setinfo").textContent = `${n} carte su ${s.cards.length}, ne mancano ${s.cards.length - n}${s.english ? ". Nomi in inglese: il catalogo non ha ancora quelli italiani" : ""}`;
  $("setcards").replaceChildren(...s.cards.filter((c) => !$<HTMLInputElement>("onlymissing").checked || !own.has(c.id)).map((c) => pocket(c, own.get(c.id) ?? 0, thumbs.get(c.id) ?? "", `${c.num}/${s.official}`)));
}

/* ---------- Scheda e ricerca ---------- */
function openDetail(c: Card) {
  const es = [...coll.values()].filter((e) => e.card === c.id), d = $<HTMLDialogElement>("detail"), again = () => openDetail(c);
  const info: [string, string][] = [["Espansione", c.set.name], ["Numero", `${c.num}/${c.set.official}`], ["Rarità", c.rarity], ["Tipo", c.types.join(", ") || c.kind], ["PS", c.hp ? String(c.hp) : ""], ["Illustratore", c.illustrator]];
  const right = el("div", {}, el("h2", {}, c.name), el("dl", {}, ...info.filter((x) => x[1]).flatMap(([a, b]) => [el("dt", {}, a), el("dd", {}, b)])),
    el("a", { href: `https://www.cardmarket.com/it/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`, target: "_blank", rel: "noopener", style: "color:inherit" }, "Cerca il prezzo su Cardmarket"), el("div", { style: "height:14px" }));
  for (const e of es) {
    const rekey = (v: string, k: string) => guard(async () => { const id = entryId(c.id, v, k); await store.remove(e.id); coll.delete(e.id); await save(merge(coll.get(id), { ...e, id, variant: v, cond: k })); again(); });
    const qty = (n: number) => guard(async () => { if (n > 0) await save({ ...e, qty: n }); else { await drop(e.id); toast(`${c.name} tolta dalla raccolta`, "Annulla", () => guard(async () => { await save(e); if (d.open) again(); })); } again(); });
    right.append(el("div", { className: "copy" }, el("div", { className: "row" }, el("div", { className: "step" }, el("button", { ariaLabel: "Una in meno", onclick: () => qty(e.qty - 1) }, "−"), el("output", {}, String(e.qty)), el("button", { ariaLabel: "Una in più", onclick: () => qty(e.qty + 1) }, "+")), el("button", { onclick: () => qty(0) }, "Togli")),
      el("div", { className: "row", style: "flex-wrap:nowrap" }, select([...new Set([...VARIANTS, e.variant])].map((v) => [v, v]), e.variant, "Versione", (v) => rekey(v, e.cond)), select(CONDS, e.cond, "Stato", (v) => rekey(e.variant, v))),
      el("input", { value: e.note, placeholder: "Nota, es. comprata a Lucca", ariaLabel: "Nota", onchange: (x) => guard(() => save({ ...(coll.get(e.id) ?? e), note: (x.target as HTMLInputElement).value })) })));
  }
  right.append(el("button", { className: es.length ? "" : "main", onclick: () => guard(async () => { const v = VARIANTS.find((x) => !es.some((e) => e.variant === x)) ?? "Normale"; await add(c, es.length ? v : guessVariant(c), "NM", 1, ""); again(); }) }, es.length ? "Aggiungi un'altra versione" : "Aggiungi alla raccolta"));
  $("dbody").replaceChildren(face(c, es.find((e) => e.thumb)?.thumb, true), right);
  if (!d.open) d.showModal();
}
let onFind: (c: Card) => void = openDetail;
function openFinder(fn: (c: Card) => void, q = "") {
  onFind = fn;
  $<HTMLInputElement>("fq").value = q;
  find();
  $<HTMLDialogElement>("finder").showModal();
  $<HTMLInputElement>("fq").select();
}
function find() {
  const q = $<HTMLInputElement>("fq").value, r = cat.search(q, 60);
  $("results").replaceChildren(...(r.length ? r.map((c) => el("button", { className: "pocket", onclick: () => { $<HTMLDialogElement>("finder").close(); onFind(c); } }, face(c), el("p", {}, el("b", {}, c.name), label(c)))) : [el("p", { className: "soft", style: "grid-column:1/-1" }, q.trim() ? "Nessuna carta trovata." : "Scrivi un nome, un numero o un'espansione.")]));
}

/* ---------- Dati ---------- */
async function download(name: string, blob: Blob) {
  if (window.claude) {
    const d = await window.claude.use("downloads");
    if (!d) throw new Error("i download non sono disponibili in questa finestra");
    await d.save({ filename: name, data: blob });
    return;
  }
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1e4);
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function exportCsv() {
  const head = ["Nome", "Espansione", "Numero", "Totale", "Rarità", "Tipo", "Versione", "Stato", "Quantità", "Nota", "Aggiunta", "Codice"];
  const rows = [...coll.values()].filter((e) => cat.byId.has(e.card)).map((e) => { const c = cat.byId.get(e.card)!; return [c.name, c.set.name, c.num, c.set.official, c.rarity, c.types.join("/") || c.kind, e.variant, e.cond, e.qty, e.note, e.added.slice(0, 10), c.id]; });
  return download(`carte-${today()}.csv`, new Blob(["\ufeff" + [head, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n")], { type: "text/csv" }));
}
async function restore(f: File) {
  const { entries, skipped } = parseBackup(await f.text(), (id) => cat.byId.has(id)), before = [...coll.values()];
  const set = async (es: Entry[]) => { await store.replace(es); await reload(); };
  await set(entries);
  toast(`Ripristinate ${entries.length} voci${skipped ? `, ${skipped} non valide saltate` : ""}`, "Annulla", () => guard(() => set(before)));
}

/* ---------- Account e sincronizzazione ---------- */
const LOCAL = "raccoglitore-carte", LAST = "raccoglitore-carte-utente";
const mem = { get: (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } }, set: (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* facoltativo */ } } };
let cloud: Cloud | null = null, cloudOff = "", syncing: Promise<void> | null = null, again = false, syncT = 0, lastSync = "", syncErr = "", pending = 0, asked = false;
const bus = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(LOCAL);

/** Domanda dentro la pagina: restituisce l'indice del pulsante, -1 se chiusa. */
function askUser(title: string, text: string, buttons: string[]): Promise<number> {
  return new Promise((ok) => {
    const d = el("dialog", { ariaLabel: title }, el("div", { className: "dlg" }, el("h2", {}, title), el("p", {}, text), el("div", { className: "row" }, ...buttons.map((b, i) => el("button", { className: i ? "" : "main", onclick: () => { d.returnValue = String(i); d.close(String(i)); } }, b)))));
    d.onclose = () => { d.remove(); ok(d.returnValue === "" ? -1 : +d.returnValue); };
    document.body.append(d); d.showModal();
  });
}
async function reload() { const es = await store.all(); coll.clear(); for (const e of es) coll.set(e.id, e); refresh(); }
/** Ogni utente ha il suo database nel browser: le raccolte non si mescolano su un PC condiviso. */
async function useStore(uid: string) {
  const s = await LocalStore.open(uid ? `${LOCAL}-${uid}` : LOCAL);
  s.onchange = () => { bus?.postMessage(s.name); schedule(1500); };
  store = s; mem.set(LAST, uid); lastSync = syncErr = ""; asked = false;
  await reload(); await account();
}
function schedule(ms: number) { clearTimeout(syncT); if (cloud?.user) { syncT = window.setTimeout(() => void sync(), ms); void account(); } }
function sync(): Promise<void> {
  if (syncing) { again = true; return syncing; }
  if (!cloud?.user) return Promise.resolve();
  const s = store, c = cloud, uid = c.user!.id;
  if (s.name !== `${LOCAL}-${uid}`) return Promise.resolve();
  return (syncing = (async () => {
    await null; // `syncing` va assegnato prima che un errore immediato lo azzeri
    void account();
    try {
      if (!navigator.onLine) throw new Error("network");
      const changed = await syncStore(s, c);
      syncErr = ""; lastSync = new Date().toLocaleTimeString("it", { hour: "2-digit", minute: "2-digit" });
      if (changed && store === s) { await reload(); bus?.postMessage(s.name); }
      if (store === s) setTimeout(() => void guard(() => offerLocal(s)));
    } catch (e) { console.error(e); syncErr = !navigator.onLine || /fetch|network|load failed/i.test(String(e)) ? "Senza connessione" : `Non riuscita: ${e instanceof Error ? e.message : String(e)}`; }
    finally { syncing = null; void account(); if (again) { again = false; schedule(200); } }
  })());
}
/** Al primo accesso le carte già presenti nel browser passano all'account; se l'account ne ha già, decide l'utente. */
async function offerLocal(s: LocalStore) {
  const skip = `${LAST}-no-${s.name}`;
  if (asked || mem.get(skip)) return;
  asked = true;
  const guest = await LocalStore.open(LOCAL), es = await guest.all();
  if (!es.length || !guest.durable) return;
  const n = es.reduce((t, e) => t + e.qty, 0);
  const pick = !(await s.all()).length ? 1 : await askUser("Carte già in questo browser", `Qui ${n === 1 ? "c'è una carta aggiunta" : `ci sono ${n} carte aggiunte`} senza account, e il tuo account ne contiene già altre. Se sono le stesse, sommandole le conteresti due volte.`, ["Lasciale fuori", "Sommale all'account"]);
  if (pick === 0) mem.set(skip, "1");
  if (pick !== 1) return;
  if (store !== s) return;
  await s.absorb(es); await guest.clear(); await reload(); void sync();
  toast(`${n === 1 ? "Una carta passata" : `${n} carte passate`} al tuo account`);
}
async function logout() {
  await sync();
  if (await store.pendingCount() && (await askUser("Modifiche non ancora inviate", "Restano salvate in questo browser e partiranno al prossimo accesso con lo stesso account.", ["Esci lo stesso", "Annulla"])) !== 0) return;
  await cloud!.signOut(); await useStore("");
}
async function wipe() {
  if ((await askUser("Eliminare la raccolta online?", "Le carte vengono cancellate dal server ma restano in questo browser, senza account.", ["Annulla", "Elimina dal server"])) !== 1) return;
  await syncing;
  const s = store, es = await s.all();
  await cloud!.wipe();
  await (await LocalStore.open(LOCAL)).absorb(es); await s.clear();
  await cloud!.signOut(); await useStore("");
  toast("Raccolta online eliminata");
}
/** Accesso nascosto per ora: per riattivarlo basta true. Chi è già entrato vede comunque il suo account, per poter uscire. */
const SHOW_LOGIN: boolean = false;
async function account() {
  const s = store, u = cloud?.user, away = !u && !!mem.get(LAST), box = $("account"), top = $("acct");
  pending = u || away ? await s.pendingCount() : 0;
  if (s !== store) return;
  const state = syncing ? "Sincronizzo…" : syncErr ? `${syncErr}${pending ? `, ${pending === 1 ? "una modifica" : `${pending} modifiche`} da inviare` : ""}` : pending ? "Modifiche da inviare" : lastSync ? `Sincronizzata alle ${lastSync}` : "";
  const login = () => guard(() => cloud!.signIn());
  box.hidden = !SHOW_LOGIN && !u && !away;
  top.hidden = !cloud || box.hidden;
  top.textContent = u ? (syncErr ? "Da sincronizzare" : syncing || pending || !lastSync ? "Sincronizzo…" : "Sincronizzata") : "Accedi";
  top.onclick = () => (u ? tab("data") : void login());
  box.replaceChildren(el("h2", {}, "Account"), ...(!cloud ? [el("p", {}, cloudOff)]
    : u ? [el("p", { style: "overflow-wrap:anywhere" }, `Accesso come ${u.email ?? "utente Google"}. La raccolta è la stessa su tutti i dispositivi in cui entri.`), el("p", { className: `state${syncErr ? " warn" : ""}`, style: "margin-top:8px" }, state), el("p", { className: "small soft", style: "margin-top:8px" }, "Le foto scattate restano su questo dispositivo."),
      el("div", { className: "row" }, el("button", { className: "main", disabled: !!syncing, onclick: () => void sync() }, "Sincronizza ora"), el("button", { onclick: () => guard(logout) }, "Esci"), el("button", { onclick: () => guard(wipe) }, "Elimina dal server"))]
    : [el("p", {}, away ? "La sessione è scaduta. Le carte sono al sicuro in questo browser: accedi di nuovo per sincronizzarle." : "Accedi per ritrovare la raccolta su telefono e computer. Senza account l'app funziona lo stesso, solo in questo browser."), el("div", { className: "row" }, el("button", { className: "main", onclick: login }, "Accedi con Google"), away && el("button", { onclick: () => guard(() => useStore("")) }, "Continua senza account"))]));
  $("where").textContent = !s.durable ? "Questo browser non permette di salvare: la raccolta si perde chiudendo la pagina. Salva un backup prima di uscire." : u ? "La raccolta è salvata in questo browser e nel tuo account. Il backup contiene anche le foto." : "La raccolta è salvata solo in questo browser. Salva ogni tanto un backup: serve anche per spostarla su un altro dispositivo.";
}
async function startCloud() {
  try {
    const cfg = readConfig($("cloud-config").textContent ?? "");
    if (window.claude) cloudOff = "L'accesso con Google funziona nella versione messa sul tuo sito, non dentro Claude.";
    else if (!cfg) cloudOff = "La sincronizzazione fra dispositivi non è ancora attiva in questa copia dell'app.";
    else if (!/^https?:$/.test(location.protocol)) cloudOff = "L'accesso con Google richiede la versione online: un file aperto dal computer non può usarlo.";
    else cloud = new Cloud(cfg);
  } catch (e) { cloudOff = `Configurazione errata: ${e instanceof Error ? e.message : String(e)}.`; }
  if (!cloud) { if (mem.get(LAST)) await useStore(""); else await account(); return; }
  const back = new URLSearchParams(location.search), failed = back.get("error_description") ?? back.get("error");
  const enter = async (id: string | undefined) => { if (id && store.name !== `${LOCAL}-${id}`) await useStore(id); else await account(); void sync(); };
  const u = await cloud.start((x) => void guard(() => enter(x?.id)));
  if (failed) { toast(`Accesso non riuscito: ${failed}`); history.replaceState(null, "", location.pathname); }
  await enter(u?.id);
  addEventListener("online", () => schedule(300));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) schedule(300); });
  setInterval(() => { if (!document.hidden) schedule(0); }, 60000);
}

/* ---------- Riconoscimento dal disegno ---------- */
function visualUi() {
  const mb = (n: number) => `${Math.round(n / 1e6)} MB`, s = eye.state;
  const t = { off: "Spento: le carte si riconoscono solo da titolo e codice.", idle: "Si scarica alla prima scansione, circa 30 MB, poi resta su questo dispositivo.", loading: `Preparo: ${eye.progress}%${eye.size ? ` di ${mb(eye.size)}` : ""}. Intanto le carte si riconoscono dal testo.`, ready: "Pronto. Aiuta quando titolo o codice non si leggono bene.", absent: "Non disponibile in questa copia dell'app.", failed: `Non riuscito: ${eye.error}. Le carte si riconoscono dal testo.` }[s];
  $("eyeinfo").textContent = t;
  const c = $<HTMLInputElement>("eyeon"), b = $("eyeretry"), n = $("eyenote");
  c.checked = s !== "off"; c.disabled = s === "absent"; b.hidden = s !== "failed" && s !== "idle"; b.textContent = s === "idle" ? "Scarica ora" : "Riprova";
  n.hidden = s !== "loading"; n.textContent = `Preparo il riconoscimento dal disegno: ${eye.progress}%`;
}

/* ---------- Velocità ---------- */
const OP: Record<string, string> = { edges: "Ricerca dei bordi", flatten: "Correzione ombre", warp: "Raddrizzamento", detect: "Trovare la carta", ocr: "Lettura del testo", total: "Una foto, tutto compreso" };
const msec = (v: number | null) => (v === null ? "–" : `${v < 10 ? v.toFixed(1).replace(".", ",") : Math.round(v)} ms`);
async function speed() {
  await engine.open();
  const c = $<HTMLInputElement>("gpuon");
  $("gpuinfo").textContent = engine.gpu ? `Scheda grafica: ${engine.gpu.label}. L'app la usa solo dove è più veloce del processore.` : "Questo browser non offre WebGPU: si usa il processore.";
  c.parentElement!.hidden = !engine.gpu; c.checked = !engine.off; c.onchange = () => engine.setOff(!c.checked);
}
async function runBench() {
  const b = $<HTMLButtonElement>("bench"), box = $("benchout");
  if (busy || videoNote || stream) { toast("Aspetta che finisca la scansione"); return; }
  b.disabled = true; busy = true; // la coda attende: le misure non si disturbano
  try {
    const res = await benchmark(cat, (t) => { b.textContent = t; });
    const cell = (t: string, p = {}) => el("td", p, t);
    box.replaceChildren(el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Operazione"), el("th", {}, "CPU"), el("th", {}, "GPU"))), el("tbody", {}, ...res.rows.map((r) => el("tr", {}, cell(OP[r.op] ?? r.op), cell(msec(r.cpu), { className: r.used === "cpu" ? "best" : "" }), cell(msec(r.gpu), { className: r.used === "gpu" ? "best" : "" }))))),
      el("p", { className: "small soft", style: "margin:8px 0" }, `In grassetto quello che l'app usa. Carta di prova ${res.ok ? "riconosciuta" : "non riconosciuta"}. Lettori di testo in parallelo: ${res.readers}.`),
      el("button", { onclick: () => guard(async () => { await navigator.clipboard.writeText([`Versione ${__BUILD__}`, navigator.userAgent, `GPU: ${engine.gpu?.label ?? "assente"}${engine.off ? " (disattivata)" : ""}`, `Lettori: ${res.readers}`, ...res.rows.map((r) => `${OP[r.op]}: CPU ${msec(r.cpu)}, GPU ${msec(r.gpu)}, usa ${r.used.toUpperCase()}`)].join("\n")); toast("Risultati copiati"); }) }, "Copia risultati"));
  } finally { b.disabled = false; b.textContent = "Ripeti il benchmark"; busy = false; void pump(); }
}

/* ---------- Avvio ---------- */
function tab(t: string) {
  for (const b of document.querySelectorAll<HTMLElement>("[data-tab]")) { const on = b.dataset.tab === t; b.setAttribute("aria-selected", String(on)); $(b.dataset.tab!).hidden = !on; }
  if (t !== "scan" && stream) stopCam();
  scrollTo(0, 0);
}
function files(id: string, fn: (f: File[]) => Promise<unknown>) {
  const i = $<HTMLInputElement>(id);
  i.onchange = () => { const f = [...(i.files ?? [])]; if (f.length) void guard(() => fn(f)).finally(() => { i.value = ""; }); }; // svuotato solo dopo: su Android i file possono diventare illeggibili
  i.parentElement!.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); i.click(); } };
}
async function boot() {
  cat = new Catalog(JSON.parse(new TextDecoder().decode(await unpack("p-catalog"))));
  void navigator.storage?.persist?.().catch(() => false);
  await useStore(mem.get(LAST));
  if (bus) bus.onmessage = (e) => { if (e.data === store.name) void reload(); };
  $("vnum").textContent = `v${__VERSION__}`;
  $("ver").textContent = `Versione dell'app: ${__BUILD__}`;
  const it = cat.sets.filter((s) => !s.english);
  $("catinfo").textContent = `${cat.cards.length.toLocaleString("it")} carte in ${cat.sets.length} espansioni, aggiornato al ${cat.date.split("-").reverse().join("/")}. ${it.length} espansioni hanno i nomi in italiano; per le altre, soprattutto dal 1999 al 2011, il nome è in inglese.`;
  for (const b of document.querySelectorAll<HTMLElement>("[data-tab]")) b.onclick = () => tab(b.dataset.tab!);
  for (const b of document.querySelectorAll<HTMLElement>("[data-close]")) b.onclick = () => b.closest("dialog")!.close();
  $("start").onclick = () => void startCam(); $("stop").onclick = stopCam; $("lens").onclick = () => void guard(nextLens);
  new IntersectionObserver((e) => { away = !e[e.length - 1]!.isIntersecting; closeAway(); }).observe($("stage"));
  $("stage").addEventListener("click", tapFocus);
  $("focusauto").onclick = () => { aim.near = null; focusUi(); void tuneCam(); };
  $("focusdist").oninput = () => { aim.near = +$<HTMLInputElement>("focusdist").value / 100; aim.spot = null; focusUi(); void tuneCam(); };
  $("shoot").onclick = () => void guard(() => shoot());
  for (const b of document.querySelectorAll<HTMLElement>("[data-mode]")) b.onclick = () => setMode(b.dataset.mode as Mode);
  setMode("card");
  $("manual").onclick = () => openFinder(openDetail);
  files("photo", photos); files("native", photos); files("video", (f) => videoFile(f[0]!)); files("imp", (f) => restore(f[0]!));
  $("addall").onclick = () => guard(async () => { for (const i of items.filter((x) => x.state === "done" && x.pick)) { await confirm(i); draw(i); } status(); });
  $("askall").onclick = () => guard(async () => { for (const i of items.filter((x) => x.state === "done" && !x.sure)) if (items.includes(i)) await ask(i); });
  $("dropall").onclick = () => { if (videoNote) videoStop = true; else discard(items.filter(waiting)); };
  for (const i of ["q", "fset", "ftype", "frar", "sort"]) $(i).oninput = () => { shown = 120; refresh(); };
  $("more").onclick = () => { shown += 120; refresh(); };
  for (const i of ["qs", "onlymine", "onlymissing"]) $(i).oninput = drawSets;
  $("back").onclick = () => { openSet = ""; drawSets(); };
  $("fq").oninput = find;
  $("exp").onclick = () => guard(() => download(`backup-carte-${today()}.json`, new Blob([JSON.stringify({ app: "raccoglitore-carte", v: 1, entries: [...coll.values()] })], { type: "application/json" })));
  $("csv").onclick = () => guard(exportCsv);
  eye = new Visual(cat); eye.onchange = visualUi; visualUi(); void eye.resume();
  $("eyeon").onchange = () => eye.setOn($<HTMLInputElement>("eyeon").checked);
  $("eyeretry").onclick = () => void eye.start(true);
  $("bench").onclick = () => guard(runBench);
  addEventListener("beforeunload", (e) => { if (items.some((i) => i.state !== "added")) e.preventDefault(); });
  document.addEventListener("visibilitychange", () => { if (document.hidden && stream) stopCam(); });
  refresh(); status();
  document.documentElement.dataset.ready = "1";
  void guard(startCloud);
  void guard(speed);
  void window.claude?.use("sample").then(async (s) => { if (s && (await s.limits()).images) { sample = s; items.forEach(draw); status(); } }).catch(() => undefined);
}
addEventListener("DOMContentLoaded", () => void boot().catch((e) => { console.error(e); toast(`Avvio non riuscito: ${String(e)}`); }));
