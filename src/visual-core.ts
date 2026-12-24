/** Parte pura del riconoscimento dal disegno: preparazione dell'immagine e ricerca nell'indice. */
import type { Img } from "./vision";

export const SIDE = 224;
export interface Hit { row: number; sim: number }
export type Box = [number, number, number, number]; // sinistra, alto, destra, basso, in frazioni della carta

/** Pesi del filtro triangolare con antialias, identici a quelli di Pillow usati per costruire l'indice. */
function weights(from: number, to: number): { start: Int32Array; w: Float32Array[] } {
  const scale = from / to, support = Math.max(scale, 1), start = new Int32Array(to), w: Float32Array[] = [];
  for (let i = 0; i < to; i++) {
    const c = (i + 0.5) * scale, a = Math.max(0, Math.floor(c - support + 0.5)), b = Math.min(from, Math.floor(c + support + 0.5)), k = new Float32Array(b - a);
    let s = 0;
    for (let x = a; x < b; x++) { const v = Math.max(0, 1 - Math.abs((x + 0.5 - c) / support)); k[x - a] = v; s += v; }
    for (let x = 0; x < k.length; x++) k[x]! /= s;
    start[i] = a; w.push(k);
  }
  return { start, w };
}

/** Ritaglia la zona del disegno e la porta a 224 x 224, normalizzata come vuole DINOv2 (canali separati). */
export function prepare(img: Img, box: Box): Float32Array<ArrayBuffer> {
  const { width: W, height: H, data } = img, x0 = Math.round(box[0] * W), y0 = Math.round(box[1] * H), w = Math.round(box[2] * W) - x0, h = Math.round(box[3] * H) - y0;
  const wx = weights(w, SIDE), wy = weights(h, SIDE), out = new Float32Array(3 * SIDE * SIDE), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const tmp = new Float32Array(SIDE * h);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < SIDE; x++) {
      const k = wx.w[x]!, o = ((y0 + y) * W + x0 + wx.start[x]!) * 4 + c;
      let s = 0;
      for (let i = 0; i < k.length; i++) s += data[o + i * 4]! * k[i]!;
      tmp[y * SIDE + x] = s;
    }
    for (let y = 0; y < SIDE; y++) {
      const k = wy.w[y]!, a = wy.start[y]!;
      for (let x = 0; x < SIDE; x++) { let s = 0; for (let i = 0; i < k.length; i++) s += tmp[(a + i) * SIDE + x]! * k[i]!; out[(c * SIDE + y) * SIDE + x] = (Math.round(s) / 255 - mean[c]!) / std[c]!; }
    }
  }
  return out;
}

/** Indice: spostamento e matrice della proiezione, poi un vettore int8 per carta. */
export class Index {
  private readonly shift: Float32Array;
  private readonly matrix: Float32Array;
  private readonly rows: Int8Array;
  private readonly inv: Float32Array;
  readonly count: number;
  constructor(buf: ArrayBuffer, private readonly input: number, private readonly dim: number) {
    const f = 4 * input * (dim + 1);
    this.shift = new Float32Array(buf, 0, input); this.matrix = new Float32Array(buf, 4 * input, input * dim); this.rows = new Int8Array(buf, f);
    this.count = this.rows.length / dim;
    if (!Number.isInteger(this.count) || !this.count) throw new Error("indice visivo non valido");
    this.inv = new Float32Array(this.count);
    for (let r = 0; r < this.count; r++) { let s = 0; for (let i = r * dim, e = i + dim; i < e; i++) s += this.rows[i]! ** 2; this.inv[r] = 1 / Math.sqrt(s || 1); }
  }
  search(token: ArrayLike<number>, limit = 24): Hit[] {
    const { input, dim } = this, v = new Float32Array(input), q = new Float32Array(dim);
    let n = 0;
    for (let i = 0; i < input; i++) n += token[i]! ** 2;
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < input; i++) v[i] = token[i]! / n - this.shift[i]!;
    for (let i = 0; i < input; i++) for (let j = 0, o = i * dim; j < dim; j++) q[j]! += v[i]! * this.matrix[o + j]!;
    n = 0;
    for (let j = 0; j < dim; j++) n += q[j]! ** 2;
    n = Math.sqrt(n) || 1;
    const best: Hit[] = [];
    for (let r = 0; r < this.count; r++) {
      let s = 0;
      for (let j = 0, o = r * dim; j < dim; j++) s += q[j]! * this.rows[o + j]!;
      s *= this.inv[r]! / n;
      if (best.length < limit || s > best[best.length - 1]!.sim) {
        let k = best.length;
        while (k > 0 && best[k - 1]!.sim < s) k--;
        best.splice(k, 0, { row: r, sim: s });
        if (best.length > limit) best.pop();
      }
    }
    return best;
  }
}
