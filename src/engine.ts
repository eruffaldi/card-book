/** Sceglie CPU o GPU per ogni operazione, misurando su questo dispositivo. Un errore della GPU riporta sempre alla CPU. */
import { Gpu } from "./gpu";
import { CARD_H, CARD_W, detectCards, edges, flatRadius, flatten, warp, type Found, type Img, type Quad } from "./vision";

export type Op = "edges" | "flatten" | "warp";
export interface Timing { op: Op; cpu: number; gpu: number | null; same: boolean }
const KEY = "raccoglitore-carte-gpu", OPS: Op[] = ["edges", "flatten", "warp"];
interface Saved { gpu: string; use: Op[]; off?: boolean }

export class Engine {
  gpu: Gpu | null = null;
  use = new Set<Op>();
  off = false;
  tuned = false;
  private opening: Promise<void> | undefined;
  open(): Promise<void> {
    return (this.opening ??= (async () => {
      let s: Partial<Saved> = {};
      try { s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Saved>; } catch { /* facoltativo */ }
      this.off = !!s.off;
      this.gpu = await Gpu.open();
      if (this.gpu && s.gpu === this.gpu.label && Array.isArray(s.use)) { this.use = new Set(OPS.filter((o) => s.use!.includes(o))); this.tuned = true; }
    })());
  }
  setOff(off: boolean) { this.off = off; this.save(); }
  private save() { try { localStorage.setItem(KEY, JSON.stringify({ gpu: this.tuned ? this.gpu?.label ?? "" : "", use: [...this.use], off: this.off } satisfies Saved)); } catch { /* facoltativo */ } }
  private async pick<T>(op: Op, g: (x: Gpu) => Promise<T>, c: () => T): Promise<T> {
    if (this.gpu && !this.gpu.lost && !this.off && this.use.has(op)) try { return await g(this.gpu); } catch (e) { console.warn("GPU esclusa per", op, e); this.use.delete(op); }
    return c();
  }
  async detect(img: Img): Promise<Found[]> { return detectCards(img, await this.pick("edges", (g) => g.edges(img), () => edges(img))); }
  flatten(img: Img): Promise<Img> { return this.pick("flatten", (g) => g.flatten(img, flatRadius(img)), () => flatten(img)); }
  warp(img: Img, q: Quad, w = CARD_W, h = CARD_H): Promise<Img> { return this.pick("warp", (g) => g.warp(img, q, w, h), () => warp(img, q, w, h)); }

  /** Confronta CPU e GPU su una foto di prova; usa la GPU solo dove è più veloce e dà lo stesso risultato. */
  async tune(photo: Img, small: Img, q: Quad, runs = 3): Promise<Timing[]> {
    await this.open();
    const clock = async (f: () => unknown) => { const t: number[] = []; for (let i = 0; i < runs; i++) { const a = performance.now(); await f(); t.push(performance.now() - a); await new Promise((r) => setTimeout(r)); } return t.sort((a, b) => a - b)[runs >> 1]!; };
    const near = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0, n = 0; for (let i = 0; i < a.length; i += 7) { s += Math.abs(a[i]! - b[i]!); n++; } return a.length === b.length && s / n < 1.5; };
    const jobs: Record<Op, [() => ArrayLike<number>, (g: Gpu) => Promise<ArrayLike<number>>]> = {
      edges: [() => edges(small), (g) => g.edges(small)],
      flatten: [() => flatten(photo).data, async (g) => (await g.flatten(photo, flatRadius(photo))).data],
      warp: [() => warp(photo, q).data, async (g) => (await g.warp(photo, q, CARD_W, CARD_H)).data],
    };
    const out: Timing[] = [];
    this.use.clear();
    for (const op of OPS) {
      const [c, g] = jobs[op], ref = c(), cpu = await clock(c);
      let gpu: number | null = null, same = false;
      if (this.gpu && !this.gpu.lost) try { same = near(ref, await g(this.gpu)); gpu = await clock(() => g(this.gpu!)); } catch (e) { console.warn(e); }
      if (gpu !== null && same && gpu < cpu * 0.9) this.use.add(op);
      out.push({ op, cpu, gpu, same });
    }
    this.tuned = true; this.save();
    return out;
  }
}
export const engine = new Engine();
