/** Visione: trova le carte in un fotogramma, le raddrizza e ne misura nitidezza e impronta. */
export interface Img { data: Uint8ClampedArray; width: number; height: number }
export interface Pt { x: number; y: number }
export type Quad = [Pt, Pt, Pt, Pt]; // alto-sx, alto-dx, basso-dx, basso-sx
export interface Found { quad: Quad; score: number; area: number }

export const CARD_W = 744, CARD_H = 1039; // 63 x 88 mm a 300 dpi
const RATIO = 63 / 88;

export function gray(img: Img): Uint8ClampedArray {
  const n = img.width * img.height, g = new Uint8ClampedArray(n), d = img.data;
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (d[j]! * 77 + d[j + 1]! * 150 + d[j + 2]! * 29) >> 8;
  return g;
}

/** Media mobile separabile su finestra (2r+1). */
export function boxBlur(src: ArrayLike<number>, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), k = 2 * r + 1;
  const cl = (v: number, m: number) => (v < 0 ? 0 : v > m ? m : v);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[y * w + cl(i, w - 1)]!;
    const o = y * w, a = Math.min(r, w), b = Math.max(a, w - r - 1);
    for (let x = 0; x < a; x++) { tmp[o + x] = s / k; s += src[o + cl(x + r + 1, w - 1)]! - src[o]!; }
    for (let x = a; x < b; x++) { tmp[o + x] = s / k; s += src[o + x + r + 1]! - src[o + x - r]!; }
    for (let x = b; x < w; x++) { tmp[o + x] = s / k; s += src[o + w - 1]! - src[o + cl(x - r, w - 1)]!; }
  }
  // Colonne sommate riga per riga: molto più veloce che scendere colonna per colonna.
  const sum = new Float64Array(w);
  for (let i = -r; i <= r; i++) { const o = cl(i, h - 1) * w; for (let x = 0; x < w; x++) sum[x]! += tmp[o + x]!; }
  for (let y = 0; y < h; y++) {
    const o = y * w, a = cl(y + r + 1, h - 1) * w, b = cl(y - r, h - 1) * w;
    for (let x = 0; x < w; x++) { const v = sum[x]!; out[o + x] = v / k; sum[x] = v + tmp[a + x]! - tmp[b + x]!; }
  }
  return out;
}

/** Gradiente massimo fra i tre canali: vede anche bordi di pari luminosità ma colore diverso. */
export function edges(img: Img): Float32Array {
  const { width: w, height: h, data } = img, out = new Float32Array(w * h);
  for (let c = 0; c < 3; c++) {
    const ch = new Float32Array(w * h);
    for (let i = 0; i < ch.length; i++) ch[i] = data[i * 4 + c]!;
    const b = boxBlur(ch, w, h, 1);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = b[i - w + 1]! + 2 * b[i + 1]! + b[i + w + 1]! - b[i - w - 1]! - 2 * b[i - 1]! - b[i + w - 1]!;
      const gy = b[i + w - 1]! + 2 * b[i + w]! + b[i + w + 1]! - b[i - w - 1]! - 2 * b[i - w]! - b[i - w + 1]!;
      const m = Math.sqrt(gx * gx + gy * gy);
      if (m > out[i]!) out[i] = m;
    }
  }
  return out;
}

function hull(p: Pt[]): Pt[] {
  p.sort((a, b) => a.x - b.x || a.y - b.y);
  const cr = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (pts: Pt[]) => {
    const r: Pt[] = [];
    for (const q of pts) { while (r.length > 1 && cr(r[r.length - 2]!, r[r.length - 1]!, q) <= 0) r.pop(); r.push(q); }
    r.pop();
    return r;
  };
  return [...half(p), ...half([...p].reverse())];
}
export function polyArea(p: Pt[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i]!, b = p[(i + 1) % p.length]!; s += a.x * b.y - b.x * a.y; }
  return Math.abs(s) / 2;
}
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** Riduce l'inviluppo a 4 lati togliendo ogni volta il lato che aggiunge meno area: gli angoli tondi spariscono. */
export function toQuad(h: Pt[]): Pt[] | null {
  const p = [...h];
  while (p.length > 4) {
    let best = -1, bestA = Infinity, bestP: Pt | null = null;
    for (let i = 0; i < p.length; i++) {
      const a = p[(i - 1 + p.length) % p.length]!, b = p[i]!, c = p[(i + 1) % p.length]!, d = p[(i + 2) % p.length]!;
      const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: c.x - d.x, y: c.y - d.y }, den = r.x * s.y - r.y * s.x;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((d.x - a.x) * s.y - (d.y - a.y) * s.x) / den, u = ((d.x - a.x) * r.y - (d.y - a.y) * r.x) / den;
      if (t < 1 - 1e-9 || u < 1 - 1e-9) continue;
      const q = { x: a.x + r.x * t, y: a.y + r.y * t }, extra = polyArea([b, q, c]);
      if (extra < bestA) { bestA = extra; best = i; bestP = q; }
    }
    if (best < 0 || !bestP) return null;
    const j = (best + 1) % p.length;
    p[best] = bestP;
    p.splice(j, 1);
  }
  return p.length === 4 ? p : null;
}

/** Ordina i vertici in senso orario con il lato corto in alto. */
export function orient(p: Pt[]): Quad {
  const c = { x: p.reduce((s, q) => s + q.x, 0) / 4, y: p.reduce((s, q) => s + q.y, 0) / 4 };
  const s = [...p].sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
  const mid = (i: number) => (s[i]!.y + s[(i + 1) % 4]!.y) / 2, len = (i: number) => dist(s[i % 4]!, s[(i + 1) % 4]!);
  const k = len(0) + len(2) <= len(1) + len(3) ? 0 : 1;
  // Per una carta quasi coricata i due orientamenti sono equivalenti: decide poi la lettura.
  const start = mid(k) <= mid(k + 2) ? k : k + 2;
  return [0, 1, 2, 3].map((i) => s[(start + i) % 4]!) as Quad;
}

/** Sposta i lati sul bordo netto più esterno: toglie le ombre e gli arrotondamenti della soglia. */
function refine(e: Float32Array, w: number, h: number, q: Quad): Quad {
  const size = Math.sqrt(polyArea(q)), out = Math.max(2, size * 0.02), inn = Math.max(3, size * 0.035), N = 11;
  const lines = [0, 1, 2, 3].map((i) => {
    const a = q[i]!, b = q[(i + 1) % 4]!, L = dist(a, b), nx = (b.y - a.y) / L, ny = -(b.x - a.x) / L; // normale verso l'esterno
    const off = (k: number) => -out + ((out + inn) * k) / (N - 1), cand: { v: number; m: number; p: Pt; r: Pt }[] = [];
    for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const p = { x: a.x - nx * off(j), y: a.y - ny * off(j) }, r = { x: b.x - nx * off(k), y: b.y - ny * off(k) };
      let v = 0;
      for (let t = 0; t < 32; t++) {
        const u = 0.08 + (0.84 * t) / 31, x = Math.round(p.x + (r.x - p.x) * u), y = Math.round(p.y + (r.y - p.y) * u);
        if (x >= 0 && y >= 0 && x < w && y < h) v += Math.min(e[y * w + x]!, 400);
      }
      cand.push({ v, m: j + k, p, r });
    }
    const top = Math.max(...cand.map((c) => c.v)), good = cand.filter((c) => c.v >= top * 0.6), first = Math.min(...good.map((c) => c.m));
    return good.filter((c) => c.m <= first + 3).sort((x, y) => y.v - x.v)[0]!;
  });
  const cross = (l: { p: Pt; r: Pt }, m: { p: Pt; r: Pt }): Pt => {
    const r = { x: l.r.x - l.p.x, y: l.r.y - l.p.y }, s = { x: m.r.x - m.p.x, y: m.r.y - m.p.y }, t = ((m.p.x - l.p.x) * s.y - (m.p.y - l.p.y) * s.x) / (r.x * s.y - r.y * s.x);
    return { x: l.p.x + r.x * t, y: l.p.y + r.y * t };
  };
  const res = [0, 1, 2, 3].map((i) => cross(lines[(i + 3) % 4]!, lines[i]!)) as Quad;
  return res.every((p, i) => Number.isFinite(p.x) && dist(p, q[i]!) < size * 0.08) ? res : q;
}
/** Allarga il quadrilatero di d pixel per lato. */
function grow(q: Quad, d: number): Quad {
  const c = centre(q), s = Math.sqrt(polyArea(q)) / 2;
  return q.map((p) => ({ x: c.x + (p.x - c.x) * (1 + d / s), y: c.y + (p.y - c.y) * (1 + d / s) })) as Quad;
}

/** `radii`: raggi di erosione. Quelli maggiori di 2 separano le carte che quasi si toccano. */
function quadsAt(e: Float32Array, w: number, h: number, thr: number, radii: number[]): Found[] {
  const n = w * h, wall = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++)
    if (e[y * w + x]! > thr) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) wall[(y + dy) * w + x + dx] = 1;
  // Lo sfondo è ciò che si raggiunge dal margine senza attraversare un bordo.
  const lab = new Int32Array(n), st = new Int32Array(n);
  let sp = 0;
  const put = (i: number) => { if (!lab[i] && !wall[i]) { lab[i] = -1; st[sp++] = i; } };
  for (let x = 0; x < w; x++) { put(x); put(n - 1 - x); }
  for (let y = 0; y < h; y++) { put(y * w); put(y * w + w - 1); }
  while (sp) {
    const i = st[--sp]!, x = i % w;
    if (x) put(i - 1);
    if (x < w - 1) put(i + 1);
    if (i >= w) put(i - w);
    if (i < n - w) put(i + w);
  }
  return radii.flatMap((er) => components(lab, w, h, er));
}
function components(bg: Int32Array, w: number, h: number, er: number): Found[] {
  const n = w * h, lab = new Int32Array(n), st = new Int32Array(n);
  let sp = 0;
  // Erosione: annulla la dilatazione e stacca i ponti sottili fra una carta e l'altra.
  const hit = new Uint8Array(n), fg = new Uint8Array(n), col = new Int32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0, o = y * w, last = -1e9; x < w; x++) { // sfondo entro er pixel in orizzontale
    if (bg[o + x] === -1) { if (x - last > er) for (let k = Math.max(0, x - er); k < x; k++) hit[o + k] = 1; last = x; }
    if (x - last <= er) hit[o + x] = 1;
  }
  for (let y = 0; y < h; y++) { // e in verticale, contando le righe
    const add = y * w, del = (y - 2 * er - 1) * w, mid = (y - er) * w;
    for (let x = 0; x < w; x++) { col[x]! += hit[add + x]!; if (del >= 0) col[x]! -= hit[del + x]!; }
    if (y >= 2 * er) for (let x = er; x < w - er; x++) if (!col[x]) fg[mid + x] = 1;
  }
  const out: Found[] = [];
  let id = 0;
  for (let s = 0; s < n; s++) {
    if (!fg[s] || lab[s]! > 0) continue;
    id++;
    let area = 0;
    const lo = new Map<number, [number, number]>();
    lab[s] = id; st[sp++] = s;
    while (sp) {
      const i = st[--sp]!, x = i % w, y = (i - x) / w;
      area++;
      const r = lo.get(y);
      if (!r) lo.set(y, [x, x]); else { if (x < r[0]) r[0] = x; if (x > r[1]) r[1] = x; }
      for (const j of [i - 1, i + 1, i - w, i + w]) if (fg[j] && !(lab[j]! > 0)) { lab[j] = id; st[sp++] = j; }
    }
    if (area < n * 0.012) continue;
    const pts: Pt[] = [];
    for (const [y, [a, b]] of lo) pts.push({ x: a, y }, { x: b + 1, y }, { x: a, y: y + 1 }, { x: b + 1, y: y + 1 });
    const q = toQuad(hull(pts));
    if (!q) continue;
    const o = orient(q), qa = polyArea(o), fill = area / qa;
    const ww = (dist(o[0], o[1]) + dist(o[2], o[3])) / 2, hh = (dist(o[1], o[2]) + dist(o[3], o[0])) / 2, ratio = ww / hh;
    const skew = Math.min(dist(o[0], o[1]), dist(o[2], o[3])) / Math.max(dist(o[0], o[1]), dist(o[2], o[3]));
    if (fill < 0.86 || ratio < 0.56 || ratio > 0.88 || skew < 0.6 || qa > n * 0.97) continue;
    const full = er > 2 ? grow(o, er - 2) : o;
    out.push({ quad: full, area: polyArea(full) / n, score: fill * (1 - Math.abs(ratio - RATIO)) * skew });
  }
  return out;
}

const centre = (q: Quad): Pt => ({ x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 });

/** Cerca le carte a più soglie di contrasto e tiene, per ogni posizione, il quadrilatero migliore. */
export function detectCards(img: Img, e: Float32Array = edges(img)): Found[] {
  const { width: w, height: h } = img;
  const all: Found[] = [];
  for (const t of [28, 45, 70, 110, 170, 260]) all.push(...quadsAt(e, w, h, t, w < 500 ? [2] : [2, Math.round(w / 110)]));
  // A parità di forma vince il contorno più grande: evita di prendere il riquadro interno della carta.
  all.sort((a, b) => b.score + Math.min(b.area, 0.5) * 0.4 - (a.score + Math.min(a.area, 0.5) * 0.4));
  const keep: Found[] = [];
  for (const f of all) {
    const c = centre(f.quad);
    if (keep.every((k) => { const d = dist(centre(k.quad), c); return d > 0.5 * Math.sqrt(Math.max(k.area, f.area) * w * h * RATIO); })) keep.push(f);
  }
  const top = Math.max(0, ...keep.map((k) => k.area));
  return keep.filter((k) => k.area > top * 0.3).map((k) => ({ ...k, quad: refine(e, w, h, k.quad) })).sort((a, b) => { const p = centre(a.quad), q = centre(b.quad); return Math.abs(p.y - q.y) > h * 0.12 ? p.y - q.y : p.x - q.x; });
}

/** Omografia che porta il rettangolo w x h sul quadrilatero dato. */
export function homography(w: number, h: number, q: Quad): number[] {
  const src = [[0, 0], [w, 0], [w, h], [0, h]], a: number[][] = [];
  q.forEach((p, i) => {
    const [x, y] = src[i] as [number, number];
    a.push([x, y, 1, 0, 0, 0, -x * p.x, -y * p.x, p.x], [0, 0, 0, x, y, 1, -x * p.y, -y * p.y, p.y]);
  });
  for (let c = 0; c < 8; c++) {
    let m = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[m]![c]!)) m = r;
    [a[c], a[m]] = [a[m]!, a[c]!];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = a[r]![c]! / a[c]![c]!; for (let k = c; k < 9; k++) a[r]![k]! -= f * a[c]![k]!; }
  }
  return [...a.map((r, i) => r[8]! / r[i]!), 1];
}

export function warp(img: Img, q: Quad, w = CARD_W, h = CARD_H): Img {
  const m = homography(w, h, q), out = new Uint8ClampedArray(w * h * 4), { data: d, width: W, height: H } = img;
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    const z = m[6]! * x + m[7]! * y + 1;
    const u = Math.min(W - 1.001, Math.max(0, (m[0]! * x + m[1]! * y + m[2]!) / z)), v = Math.min(H - 1.001, Math.max(0, (m[3]! * x + m[4]! * y + m[5]!) / z));
    const ix = u | 0, iy = v | 0, fx = u - ix, fy = v - iy, i = (iy * W + ix) * 4, r = i + W * 4;
    for (let c = 0; c < 3; c++)
      out[o + c] = (d[i + c]! * (1 - fx) + d[i + 4 + c]! * fx) * (1 - fy) + (d[r + c]! * (1 - fx) + d[r + 4 + c]! * fx) * fy;
    out[o + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

export function rotate180(img: Img): Img {
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  const r = Uint32Array.from(s).reverse();
  return { data: new Uint8ClampedArray(r.buffer), width: img.width, height: img.height };
}

/** Ritaglio in coordinate relative, ingrandito e con l'illuminazione normalizzata, pronto per l'OCR. */
export function strip(img: Img, x0: number, y0: number, x1: number, y1: number, scale: number): Img {
  const { width: W, height: H } = img, X = Math.round(x0 * W), Y = Math.round(y0 * H), cw = Math.round(x1 * W) - X, ch = Math.round(y1 * H) - Y;
  const g = gray(img), w = Math.round(cw * scale), h = Math.round(ch * scale), f = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = Math.min(W - 1.001, X + x / scale), v = Math.min(H - 1.001, Y + y / scale), ix = u | 0, iy = v | 0, fx = u - ix, fy = v - iy, i = iy * W + ix;
    f[y * w + x] = (g[i]! * (1 - fx) + g[i + 1]! * fx) * (1 - fy) + (g[i + W]! * (1 - fx) + g[i + W + 1]! * fx) * fy;
  }
  const r = Math.round(h / 3), mean = boxBlur(f, w, h, r), dev = boxBlur(f.map((v, i) => Math.abs(v - mean[i]!)), w, h, r);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < f.length; i++) {
    const v = 150 + ((f[i]! - mean[i]!) / Math.max(8, dev[i]!)) * 45;
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

/** Contrasto uniformato su tutta la foto: il testo resta leggibile anche fra ombre e riflessi. */
export const flatRadius = (i: Img): number => Math.max(8, Math.round(Math.min(i.width, i.height) / 48));
export function flatten(img: Img): Img {
  const { width: w, height: h } = img, g = gray(img), r = flatRadius(img);
  const mean = boxBlur(g, w, h, r), diff = new Float32Array(g.length), out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < g.length; i++) diff[i] = Math.abs(g[i]! - mean[i]!);
  const dev = boxBlur(diff, w, h, r);
  for (let i = 0; i < g.length; i++) { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 150 + ((g[i]! - mean[i]!) / Math.max(8, dev[i]!)) * 45; out[i * 4 + 3] = 255; }
  return { data: out, width: w, height: h };
}

/** Varianza del laplaciano: più è alta, più l'immagine è nitida. */
export function sharpness(img: Img): number {
  const g = gray(img), { width: w, height: h } = img;
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) {
    const i = y * w + x, l = 4 * g[i]! - g[i - 1]! - g[i + 1]! - g[i - w]! - g[i + w]!;
    s += l; s2 += l * l; n++;
  }
  return s2 / n - (s / n) ** 2;
}

/** Impronta 16x8 bit della carta raddrizzata, per capire se è ancora la stessa. */
export function dHash(img: Img): Uint8Array {
  const g = gray(img), { width: w, height: h } = img, bw = w / 9, bh = h / 14, cell = new Float32Array(9 * 14), bits = new Uint8Array(8 * 14);
  for (let r = 0; r < 14; r++) for (let c = 0; c < 9; c++) {
    let s = 0, n = 0;
    for (let y = (r * bh) | 0; y < (r + 1) * bh && y < h; y += 2) for (let x = (c * bw) | 0; x < (c + 1) * bw && x < w; x += 2) { s += g[y * w + x]!; n++; }
    cell[r * 9 + c] = s / Math.max(1, n);
  }
  for (let r = 0; r < 14; r++) for (let c = 0; c < 8; c++) bits[r * 8 + c] = cell[r * 9 + c]! > cell[r * 9 + c + 1]! ? 1 : 0;
  return bits;
}
export const hamming = (a: Uint8Array, b: Uint8Array): number => a.reduce((s, v, i) => s + (v !== b[i] ? 1 : 0), 0);
