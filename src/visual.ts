/** Scarica una volta sola modello e indice, li tiene nella cache del browser e risponde alle ricerche. */
import type { Box, Hit } from "./visual-core";
import type { Card, Catalog, Seen } from "./catalog";
import type { Img } from "./vision";

interface Manifest { v: number; hash: string; input: number; dim: number; box: Box; ids: string[]; files: Record<"worker" | "wasm" | "model" | "index", { name: string; size: number; gzip: boolean }> }
export type VisualState = "off" | "idle" | "loading" | "ready" | "absent" | "failed";
const KEY = "raccoglitore-carte-disegno", HOME = "https://eruffaldi.github.io/card-book/visual/";

export class Visual {
  state: VisualState = "idle";
  progress = 0;
  error = "";
  size = 0;
  onchange: () => void = () => undefined;
  private worker: Worker | undefined;
  private cards: (Card | undefined)[] = [];
  private indexed = new Set<Card>();
  private loading: Promise<void> | undefined;
  private readonly calls = new Map<number, { ok: (v: never) => void; ko: (e: Error) => void }>();
  private seq = 0;
  constructor(private readonly cat: Catalog) { try { if (localStorage.getItem(KEY) === "no") this.state = "off"; } catch { /* facoltativo */ } }

  setOn(on: boolean) {
    try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, "no"); } catch { /* facoltativo */ }
    if (on) { this.set(this.worker ? "ready" : this.loading ? "loading" : "idle"); if (!this.worker) void this.start(true); } else this.set("off");
  }
  private set(s: VisualState, error = "") { this.state = s; this.error = error; this.onchange(); }
  has(c: Card) { return this.indexed.has(c); }

  /** Comincia a scaricare. Non blocca: finché non è pronto si riconosce dal solo testo. */
  start(asked = false): Promise<void> {
    if (this.state === "off" || this.state === "absent" || this.worker) return Promise.resolve();
    if (!asked && (this.state === "failed" || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData)) return Promise.resolve(); // risparmio dati: decide l'utente
    return (this.loading ??= this.load().catch((e: unknown) => { console.warn("disegno", e); this.worker?.terminate(); this.worker = undefined; this.loading = undefined; if (this.state !== "off") this.set("failed", e instanceof Error ? e.message : String(e)); }));
  }
  /** All'avvio solo se è già sul dispositivo: chi guarda la raccolta non scarica niente. */
  async resume() { if (typeof caches !== "undefined" && (await caches.keys().catch(() => [])).some((k) => /^card-visual-(?!manifest$)/.test(k))) await this.start(true); }
  private async load() {
    this.progress = 0; this.set("loading");
    const base = location.protocol === "file:" ? HOME : new URL("visual/", location.href).href;
    let m: Manifest;
    const cacheName = (h: string) => `card-visual-${h}`, store = typeof caches === "undefined" ? null : caches;
    try {
      const r = await fetch(`${base}manifest.json`, { cache: "no-cache" });
      if (!r.ok || !/json/.test(r.headers.get("content-type") ?? "json")) { this.set("absent"); this.loading = undefined; return; }
      m = (await r.clone().json()) as Manifest;
      await store?.open("card-visual-manifest").then((c) => c.put(`${base}manifest.json`, r)).catch(() => undefined);
    } catch (e) { // senza rete: l'ultima versione già scaricata
      const old = await store?.match(`${base}manifest.json`).catch(() => undefined);
      if (!old) throw e;
      m = (await old.json()) as Manifest;
    }
    const files = Object.values(m.files);
    this.size = files.reduce((s, f) => s + f.size, 0);
    const cache = await store?.open(cacheName(m.hash)).catch(() => undefined);
    let got = 0;
    const get = async (f: { name: string; size: number; gzip: boolean }): Promise<ArrayBuffer> => {
      const url = `${base}${f.name}?v=${m.hash}`;
      let r = await cache?.match(url), fresh = false;
      if (!r) { r = await fetch(url); fresh = true; if (!r.ok) throw new Error(`${f.name}: errore ${r.status}`); }
      const parts: Uint8Array<ArrayBuffer>[] = [], rd = r.body!.getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; const p = Math.min(99, Math.floor((got / this.size) * 100)); if (p !== this.progress) { this.progress = p; this.onchange(); } }
      const blob = new Blob(parts);
      if (blob.size !== f.size) throw new Error(`${f.name}: scaricamento incompleto`);
      if (fresh) await cache?.put(url, new Response(blob)).catch(() => undefined); // spazio esaurito: si riscarica la prossima volta
      return f.gzip ? new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer() : blob.arrayBuffer();
    };
    const [code, wasm, model, index] = await Promise.all([get(m.files.worker), get(m.files.wasm), get(m.files.model), get(m.files.index)]);
    for (const k of (await store?.keys().catch(() => [])) ?? []) if (/^card-visual-(?!manifest$)/.test(k) && k !== cacheName(m.hash)) void store!.delete(k);
    const w = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })), { type: "module" });
    w.onmessage = (e: MessageEvent<{ id: number; ok?: never; error?: string }>) => { const c = this.calls.get(e.data.id); this.calls.delete(e.data.id); if (e.data.error !== undefined) c?.ko(new Error(e.data.error)); else c?.ok(e.data.ok as never); };
    w.onerror = (e) => { for (const c of this.calls.values()) c.ko(new Error(e.message || "worker non avviato")); this.calls.clear(); };
    const count = await this.call<number>(w, { init: { wasm, model, index, input: m.input, dim: m.dim, box: m.box } }, [wasm, model, index]);
    if (count !== m.ids.length) throw new Error("indice e catalogo non corrispondono");
    this.cards = m.ids.map((id) => this.cat.byId.get(id));
    this.indexed = new Set(this.cards.filter((c) => c !== undefined));
    this.worker = w;
    if ((this.state as VisualState) !== "off") this.set("ready");
  }
  private call<T>(w: Worker, body: object, move: Transferable[]): Promise<T> {
    return new Promise((ok, ko) => { const id = ++this.seq; this.calls.set(id, { ok: ok as never, ko }); w.postMessage({ id, ...body }, move); });
  }
  /** Carte con il disegno più simile, o null se il riconoscimento non è disponibile. */
  async search(img: Img): Promise<Seen[] | null> {
    if (this.state !== "ready" || !this.worker) return null;
    const data = new Uint8ClampedArray(img.data);
    try {
      const hits = await this.call<Hit[]>(this.worker, { img: { data, width: img.width, height: img.height } }, [data.buffer]);
      return hits.flatMap((h) => { const card = this.cards[h.row]; return card ? [{ card, sim: h.sim }] : []; });
    } catch (e) { console.warn("disegno", e); return null; }
  }
}
