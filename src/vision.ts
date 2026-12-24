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

/** Tratti orizzontali di una maschera, uniti in regioni connesse (4 vicini) con union-find: un solo passaggio, senza pila. */
interface Runs { n: number; y: Int32Array; a: Int32Array; b: Int32Array; root: Int32Array }
export function runs(mask: Uint8Array, w: number, h: number): Runs {
  let cap = 4096, n = 0, y = new Int32Array(cap), a = new Int32Array(cap), b = new Int32Array(cap), up = new Int32Array(cap);
  const grow = (v: Int32Array) => { const t = new Int32Array(cap); t.set(v); return t; };
  const find = (i: number) => { while (up[i] !== i) { up[i] = up[up[i]!]!; i = up[i]!; } return i; };
  let from = 0, to = 0; // tratti della riga precedente
  for (let r = 0; r < h; r++) {
    const o = r * w, first = n;
    let p = from, x = 0;
    while (x < w) {
      while (x < w && !mask[o + x]) x++;
      if (x >= w) break;
      const s = x;
      while (x < w && mask[o + x]) x++;
      if (n === cap) { cap *= 2; y = grow(y); a = grow(a); b = grow(b); up = grow(up); }
      y[n] = r; a[n] = s; b[n] = x; up[n] = n;
      while (p < to && b[p]! <= s) p++;
      for (let k = p; k < to && a[k]! < x; k++) { const i = find(k), j = find(n); if (i < j) up[j] = i; else if (j < i) up[i] = j; }
      n++;
    }
    from = first; to = n;
  }
  for (let i = 0; i < n; i++) up[i] = find(i);
  return { n, y, a, b, root: up };
}

/** `radii`: raggi di erosione. Quelli maggiori di 2 separano le carte che quasi si toccano. `loose`: resta una zona grande che non è una carta. */
function quadsAt(e: Float32Array, w: number, h: number, thr: number, radii: number[]): { found: Found[]; loose: number } {
  const n = w * h, open = new Uint8Array(n).fill(1);
  for (let y = 1; y < h - 1; y++) for (let i = y * w + 1, end = y * w + w - 1; i < end; i++)
    if (e[i]! > thr) { open[i - w - 1] = open[i - w] = open[i - w + 1] = open[i - 1] = open[i] = open[i + 1] = open[i + w - 1] = open[i + w] = open[i + w + 1] = 0; }
  // Lo sfondo è ciò che si raggiunge dal margine senza attraversare un bordo.
  const r = runs(open, w, h), out = new Uint8Array(r.n), bg = new Uint8Array(n);
  for (let i = 0; i < r.n; i++) if (r.y[i] === 0 || r.y[i] === h - 1 || r.a[i] === 0 || r.b[i] === w) out[r.root[i]!] = 1;
  for (let i = 0; i < r.n; i++) if (out[r.root[i]!]) { const o = r.y[i]! * w; bg.fill(1, o + r.a[i]!, o + r.b[i]!); }
  const res = radii.map((er) => components(bg, w, h, er));
  return { found: res.flatMap((x) => x.found), loose: Math.min(...res.map((x) => x.loose)) };
}
function components(bg: Uint8Array, w: number, h: number, er: number): { found: Found[]; loose: number } {
  const n = w * h, hit = new Uint8Array(n), fg = new Uint8Array(n), col = new Int32Array(w);
  // Erosione: annulla la dilatazione e stacca i ponti sottili fra una carta e l'altra.
  for (let y = 0; y < h; y++) for (let x = 0, o = y * w, last = -1e9; x < w; x++) { // sfondo entro er pixel in orizzontale
    if (bg[o + x]) { if (x - last > er) hit.fill(1, o + Math.max(0, x - er), o + x); last = x; }
    if (x - last <= er) hit[o + x] = 1;
  }
  for (let y = 0; y < h; y++) { // e in verticale, contando le righe
    const add = y * w, del = (y - 2 * er - 1) * w, mid = (y - er) * w;
    if (del >= 0) for (let x = 0; x < w; x++) col[x]! += hit[add + x]! - hit[del + x]!; else for (let x = 0; x < w; x++) col[x]! += hit[add + x]!;
    if (y >= 2 * er) for (let x = er; x < w - er; x++) if (!col[x]) fg[mid + x] = 1;
  }
  const r = runs(fg, w, h), area = new Int32Array(r.n), pts = new Map<number, Pt[]>();
  for (let i = 0; i < r.n; i++) area[r.root[i]!]! += r.b[i]! - r.a[i]!;
  for (let i = 0; i < r.n; i++) {
    const k = r.root[i]!;
    if (area[k]! < n * 0.012) continue;
    const y = r.y[i]!, a = r.a[i]!, b = r.b[i]!;
    let p = pts.get(k);
    if (!p) pts.set(k, (p = []));
    p.push({ x: a, y }, { x: b, y }, { x: a, y: y + 1 }, { x: b, y: y + 1 });
  }
  const found: Found[] = [];
  let loose = 0;
  for (const [k, p] of pts) {
    const f = asCard(p, area[k]!, w, h, er);
    if (f) found.push(f); else loose = Math.max(loose, area[k]! / n);
  }
  return { found, loose };
}
function asCard(pts: Pt[], area: number, w: number, h: number, er: number): Found | null {
  const n = w * h, q = toQuad(hull(pts));
  if (!q) return null;
  const o = orient(q), qa = polyArea(o), fill = area / qa;
  const ww = (dist(o[0], o[1]) + dist(o[2], o[3])) / 2, hh = (dist(o[1], o[2]) + dist(o[3], o[0])) / 2, ratio = ww / hh;
  const skew = Math.min(dist(o[0], o[1]), dist(o[2], o[3])) / Math.max(dist(o[0], o[1]), dist(o[2], o[3]));
  if (fill < 0.86 || ratio < 0.56 || ratio > 0.88 || skew < 0.6 || qa > n * 0.97) return null;
  const full = er > 2 ? grow(o, er - 2) : o;
  return { quad: full, area: polyArea(full) / n, score: fill * (1 - Math.abs(ratio - RATIO)) * skew };
}

const centre = (q: Quad): Pt => ({ x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 });

/** Per ogni posizione tiene il quadrilatero migliore. */
function distinct(list: Found[], w: number, h: number): Found[] {
  const all = [...list];
  // A parità di forma vince il contorno più grande: evita di prendere il riquadro interno della carta.
  all.sort((a, b) => b.score + Math.min(b.area, 0.5) * 0.4 - (a.score + Math.min(a.area, 0.5) * 0.4));
  const keep: Found[] = [];
  for (const f of all) {
    const c = centre(f.quad);
    if (keep.every((k) => { const d = dist(centre(k.quad), c); return d > 0.5 * Math.sqrt(Math.max(k.area, f.area) * w * h * RATIO); })) keep.push(f);
  }
  return keep;
}

/** Cerca le carte a più soglie di contrasto e tiene, per ogni posizione, il quadrilatero migliore. */
export function detectCards(img: Img, e: Float32Array = edges(img)): Found[] {
  const { width: w, height: h } = img;
  const all: Found[] = [];
  // Prima le soglie basse, che vedono il contorno più esterno e non il riquadro del disegno. Ci si ferma quando due danno le stesse carte, ben formate, e non resta altro di grande.
  const radii = w < 500 ? [2] : [2, Math.round(w / 110)];
  let before: Found[] | null = null;
  for (const t of [28, 45, 70, 110, 170, 260]) {
    const { found, loose } = quadsAt(e, w, h, t, radii), best = distinct(found, w, h), top = Math.max(0, ...best.map((f) => f.area));
    all.push(...found);
    const clean = best.length > 0 && best.every((f) => f.score > 0.85) && loose < top * 0.25;
    if (clean && before && before.length === best.length && best.every((f) => before!.some((g) => dist(centre(f.quad), centre(g.quad)) < w * 0.02 && Math.abs(f.area / g.area - 1) < 0.08))) break;
    before = clean ? best : null;
  }
  const keep = distinct(all, w, h);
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

/** Misura della carta raddrizzata: 450 dpi quando la foto ha abbastanza dettaglio, altrimenti 300. */
export const cardSize = (widthInPhoto: number): [number, number] => (widthInPhoto >= 950 ? [Math.round(CARD_W * 1.5), Math.round(CARD_H * 1.5)] : [CARD_W, CARD_H]);
export const quadWidth = (q: Quad): number => (dist(q[0], q[1]) + dist(q[2], q[3])) / 2;

/** Ritaglio in coordinate relative, ingrandito e con l'illuminazione normalizzata, pronto per l'OCR. */
export function strip(img: Img, x0: number, y0: number, x1: number, y1: number, zoom: number): Img {
  const scale = (zoom * CARD_W) / img.width; // ingrandimento riferito alla carta a 300 dpi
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

/**
 * Contrasto uniformato su tutta la foto: il testo resta leggibile anche fra ombre e riflessi.
 * La grana si attenua prima con una media 3x3, e il limite FLAT_FLOOR evita di amplificare stoffa e rumore.
 */
export const FLAT_FLOOR = 16;
export const flatRadius = (i: Img): number => Math.max(8, Math.round(Math.min(i.width, i.height) / 48));
export function flatten(img: Img): Img {
  const { width: w, height: h } = img, g = boxBlur(gray(img), w, h, 1), r = flatRadius(img);
  const mean = boxBlur(g, w, h, r), diff = new Float32Array(g.length), out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < g.length; i++) diff[i] = Math.abs(g[i]! - mean[i]!);
  const dev = boxBlur(diff, w, h, r);
  for (let i = 0; i < g.length; i++) { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 150 + ((g[i]! - mean[i]!) / Math.max(FLAT_FLOOR, dev[i]!)) * 45; out[i * 4 + 3] = 255; }
  return { data: out, width: w, height: h };
}

/** Riduce un'immagine alla larghezza data (bilineare: pensata per riduzioni sotto il 2x). */
export function resize(img: Img, w: number): Img {
  const { width: W, height: H, data: d } = img;
  if (w >= W) return img;
  const h = Math.round((H * w) / W), out = new Uint8ClampedArray(w * h * 4), kx = W / w, ky = H / h;
  for (let y = 0, o = 0; y < h; y++) {
    const v = Math.min(H - 1.001, Math.max(0, (y + 0.5) * ky - 0.5)), iy = v | 0, fy = v - iy;
    for (let x = 0; x < w; x++, o += 4) {
      const u = Math.min(W - 1.001, Math.max(0, (x + 0.5) * kx - 0.5)), ix = u | 0, fx = u - ix, i = (iy * W + ix) * 4, r = i + W * 4;
      for (let c = 0; c < 4; c++) out[o + c] = (d[i + c]! * (1 - fx) + d[i + 4 + c]! * fx) * (1 - fy) + (d[r + c]! * (1 - fx) + d[r + 4 + c]! * fx) * fy;
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * Ritaglio stretto attorno a una scritta piccola in posizione nota (numero o sigla dell'espansione).
 * Toglie la sfumatura riga per riga, cancella cornici e pezzi che toccano il margine, aggiunge un bordo bianco.
 */
export function label(img: Img, x0: number, y0: number, x1: number, y1: number, zoom: number, negative = false): Img {
  const scale = img.width >= CARD_W ? (zoom * CARD_W) / img.width : zoom;
  const { width: W, height: H, data } = img, X = Math.round(x0 * W), Y = Math.round(y0 * H), wide = negative ? scale * 1.5 : scale /* la sigla è in un carattere molto stretto */, w = Math.round((x1 - x0) * W * wide), h = Math.round((y1 - y0) * H * scale), f = new Float32Array(w * h);
  const at = (x: number, y: number) => { const i = (y * W + x) * 4; return data[i]! * 0.3 + data[i + 1]! * 0.59 + data[i + 2]! * 0.11; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = Math.min(W - 1.001, X + x / wide), v = Math.min(H - 1.001, Y + y / scale), ix = u | 0, iy = v | 0, a = u - ix, b = v - iy;
    f[y * w + x] = (at(ix, iy) * (1 - a) + at(ix + 1, iy) * a) * (1 - b) + (at(ix, iy + 1) * (1 - a) + at(ix + 1, iy + 1) * a) * b;
  }
  if (!negative) for (let y = 0; y < h; y++) { // le barre metalliche sfumano in verticale: ogni riga ha il suo fondo
    const row = f.subarray(y * w, (y + 1) * w), paper = Math.max(20, Float32Array.from(row).sort()[Math.floor(w * 0.8)]!);
    for (let x = 0; x < w; x++) row[x] = (row[x]! / paper) * 200;
  }
  const q = Float32Array.from(f).sort(), lo = q[Math.floor(q.length * 0.03)]!, hi = q[Math.floor(q.length * 0.97)]!, dark = new Uint8Array(w * h);
  for (let i = 0; i < f.length; i++) { const v = Math.max(0, Math.min(255, ((f[i]! - lo) / Math.max(24, hi - lo)) * 255)); f[i] = negative ? 255 - v : v; dark[i] = f[i]! < 140 ? 1 : 0; }
  // Le lettere non toccano il margine e non sono larghe quasi quanto il ritaglio: il resto è cornice.
  const r = runs(dark, w, h), x2 = new Int32Array(r.n).fill(-1), x1s = new Int32Array(r.n).fill(w), edge = new Uint8Array(r.n);
  for (let i = 0; i < r.n; i++) { const k = r.root[i]!; x1s[k] = Math.min(x1s[k]!, r.a[i]!); x2[k] = Math.max(x2[k]!, r.b[i]!); if (r.a[i] === 0 || r.b[i] === w || r.y[i] === 0 || r.y[i] === h - 1) edge[k] = 1; }
  for (let i = 0; i < r.n; i++) { const k = r.root[i]!; if (edge[k] || x2[k]! - x1s[k]! > w * 0.55) f.fill(255, Math.max(0, r.y[i]! * w + r.a[i]! - 2), r.y[i]! * w + r.b[i]! + 2); }
  if (negative) { // sigla in un riquadro: restano solo le lettere grandi e scure, non la cornice né il piccolo "IT"
    const top = new Int32Array(r.n).fill(h), end = new Int32Array(r.n), min = new Float32Array(r.n).fill(255);
    for (let i = 0; i < r.n; i++) { const k = r.root[i]!; top[k] = Math.min(top[k]!, r.y[i]!); end[k] = Math.max(end[k]!, r.y[i]! + 1); for (let x = r.a[i]!; x < r.b[i]!; x++) min[k] = Math.min(min[k]!, f[r.y[i]! * w + x]!); }
    const ok = (k: number) => !edge[k] && x2[k]! - x1s[k]! <= w * 0.55 && min[k]! < 70, tall = (k: number) => end[k]! - top[k]!;
    let max = 0;
    for (let i = 0; i < r.n; i++) if (r.root[i] === i && ok(i)) max = Math.max(max, tall(i));
    const g = f.slice(); f.fill(255);
    for (let i = 0; i < r.n; i++) { const k = r.root[i]!; if (ok(k) && tall(k) > max * 0.8) for (let y = Math.max(0, r.y[i]! - 2); y <= Math.min(h - 1, r.y[i]! + 2); y++) for (let x = Math.max(0, r.a[i]! - 2); x < Math.min(w, r.b[i]! + 2); x++) f[y * w + x] = Math.min(f[y * w + x]!, g[y * w + x]!); }
  }
  const P = 24, ow = w + 2 * P, out = new Uint8ClampedArray(ow * (h + 2 * P) * 4).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = ((y + P) * ow + x + P) * 4; out[o] = out[o + 1] = out[o + 2] = f[y * w + x]!; }
  return { data: out, width: ow, height: h + 2 * P };
}

/** Fascia col contrasto uniformato e la grana attenuata: seconda via per il nome, quando la prima si perde nel fondo. */
export function band(img: Img, x0: number, y0: number, x1: number, y1: number, zoom: number, reach: number): Img {
  const { width: W, data } = img, X = Math.round(x0 * W), Y = Math.round(y0 * img.height), w = Math.round((x1 - x0) * W), h = Math.round((y1 - y0) * img.height), d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) d.set(data.subarray(((Y + y) * W + X) * 4, ((Y + y) * W + X + w) * 4), y * w * 4);
  const g = boxBlur(gray({ data: d, width: w, height: h }), w, h, 1), r = Math.round(h * reach), mean = boxBlur(g, w, h, r), dev = boxBlur(g.map((v, i) => Math.abs(v - mean[i]!)), w, h, r);
  const v = g.map((x, i) => 150 + ((x - mean[i]!) / Math.max(FLAT_FLOOR, dev[i]!)) * 45), k = (zoom * CARD_W) / W, ow = Math.round(w * k), oh = Math.round(h * k), out = new Uint8ClampedArray(ow * oh * 4);
  for (let y = 0, o = 0; y < oh; y++) for (let x = 0; x < ow; x++, o += 4) {
    const a = Math.min(w - 1.01, x / k), b = Math.min(h - 1.01, y / k), ix = a | 0, iy = b | 0, i = iy * w + ix, fx = a - ix, fy = b - iy;
    out[o] = out[o + 1] = out[o + 2] = (v[i]! * (1 - fx) + v[i + 1]! * fx) * (1 - fy) + (v[i + w]! * (1 - fx) + v[i + w + 1]! * fx) * fy; out[o + 3] = 255;
  }
  return { data: out, width: ow, height: oh };
}

/**
 * Messa a fuoco da 0 a 1: quanto sono ripidi i bordi più netti rispetto al loro salto di luminosità.
 * A differenza del laplaciano non dipende dal disegno né dalla luce. Vale la direzione peggiore, così si vede anche il mosso.
 */
export function focus(card: Img): number {
  const g = gray(card), w = card.width, h = card.height, R = 6, MIN = 40;
  const axis = (lines: number, len: number, across: number, along: number) => {
    const s: number[] = [];
    for (let j = 2; j < lines - 2; j += 3) for (let i = R, o = j * across + R * along; i < len - R; i++, o += along) {
      const d = Math.abs(g[o + along]! - g[o - along]!);
      if (d < 8 || d < Math.abs(g[o + 2 * along]! - g[o]!) || d <= Math.abs(g[o]! - g[o - 2 * along]!)) continue; // solo il centro del bordo
      let lo = 255, hi = 0;
      for (let k = -R; k <= R; k++) { const v = g[o + k * along]!; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo >= MIN) s.push(d / (hi - lo));
    }
    return s.length < 80 ? 0 : s.sort((a, b) => a - b)[Math.floor(s.length * 0.9)]!;
  };
  return Math.min(axis(h, w, w, 1), axis(w, h, 1, w));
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

/** Riga di caratteri: estremi del centro, altezza dei caratteri, quanto sono uniformi (0 = identici). */
export interface TextLine { a: Quad[0]; b: Quad[0]; h: number; n: number; spread: number }
/**
 * Cerca righe corte di caratteri alti uguali e allineati, come "053/088", senza leggerle.
 * Sostituisce l'analisi di pagina del lettore, che su pietra, legno o stoffa si perde nella grana.
 */
export function findLines(img: Img): TextLine[] {
  // Foto scure: i grigi si allargano prima di cercare il contrasto.
  const g = gray(img), seen = new Uint32Array(256);
  for (let i = 0; i < g.length; i += 7) seen[g[i]!]!++;
  let top = 255, n = 0;
  while (top > 40 && (n += seen[top]!) < g.length / 7 / 50) top--;
  const k = top < 170 ? 200 / top : 1, G = k > 1 ? g.map((v) => v * k) : g;
  return [...linesOf(img, G, 11, 23, 9, k > 2), ...linesOf(img, G, 20, 46, 17, true)].sort((p, q) => p.spread - q.spread);
}
/** La finestra del contrasto è circa mezza cifra: più larga, l'alone bianco attorno alle cifre delle olografiche le cancella. */
function linesOf(img: Img, G: Uint8ClampedArray, min: number, max: number, r: number, smooth: boolean): TextLine[] {
  const { width: w, height: h } = img, g = smooth ? boxBlur(G, w, h, 1) : G, mean = boxBlur(g, w, h, r), out: TextLine[] = [];
  for (const sign of [1, -1]) {
    const on = new Uint8Array(w * h);
    for (let i = 0; i < on.length; i++) on[i] = (mean[i]! - g[i]!) * sign > 14 ? 1 : 0;
    const c = runs(on, w, h), x0 = new Int32Array(c.n).fill(w), x1 = new Int32Array(c.n), y0 = new Int32Array(c.n).fill(h), y1 = new Int32Array(c.n), area = new Int32Array(c.n);
    for (let i = 0; i < c.n; i++) { const k = c.root[i]!; x0[k] = Math.min(x0[k]!, c.a[i]!); x1[k] = Math.max(x1[k]!, c.b[i]!); y0[k] = Math.min(y0[k]!, c.y[i]!); y1[k] = Math.max(y1[k]!, c.y[i]! + 1); area[k]! += c.b[i]! - c.a[i]!; }
    interface Glyph { x: number; X: number; y: number; h: number; next: number; used: boolean }
    const gl: Glyph[] = [];
    for (let k = 0; k < c.n; k++) if (c.root[k] === k) {
      const H = y1[k]! - y0[k]!, W = x1[k]! - x0[k]!, fill = area[k]! / (H * W);
      if (H >= min && H <= max && W >= H * 0.12 && W <= H * 2.4 && fill > 0.16 && (fill < 0.92 || W < H * 0.55)) gl.push({ x: x0[k]!, X: x1[k]!, y: (y0[k]! + y1[k]!) / 2, h: H, next: -1, used: false });
    }
    gl.sort((p, q) => p.x - q.x);
    for (let i = 0; i < gl.length; i++) {
      const p = gl[i]!;
      let best = Infinity;
      for (let j = i + 1; j < gl.length && gl[j]!.x - p.X < p.h * 0.75; j++) {
        const q = gl[j]!, gap = q.x - p.X;
        if (gap < -p.h * 0.45 || q.h > p.h * 1.45 || q.h < p.h * 0.69 || Math.abs(q.y - p.y) > p.h * 0.3) continue;
        const d = Math.abs(gap) + 2 * Math.abs(q.y - p.y) + Math.abs(q.h - p.h);
        if (d < best) { best = d; p.next = j; }
      }
    }
    for (let i = 0; i < gl.length; i++) {
      if (gl[i]!.used) continue;
      const chain: Glyph[] = [];
      for (let j = i; j >= 0 && !gl[j]!.used; j = gl[j]!.next) { gl[j]!.used = true; chain.push(gl[j]!); }
      if (chain.length < 3) continue;
      const hs = chain.map((p) => p.h).sort((p, q) => p - q), H = hs[hs.length >> 1]!, first = chain[0]!, last = chain[chain.length - 1]!, len = last.X - first.x;
      if (len < H * (chain.length > 3 ? 2.6 : 1.5) || len > H * 16) continue;
      // Retta ai minimi quadrati per i centri: serve a raddrizzare la riga.
      const cx = chain.map((p) => (p.x + p.X) / 2), mx = cx.reduce((s, v) => s + v, 0) / cx.length, my = chain.reduce((s, p) => s + p.y, 0) / chain.length;
      let sxy = 0, sxx = 0;
      chain.forEach((p, k) => { sxy += (cx[k]! - mx) * (p.y - my); sxx += (cx[k]! - mx) ** 2; });
      const m = sxx ? sxy / sxx : 0, off = Math.sqrt(chain.reduce((s, p, k) => s + (p.y - my - m * (cx[k]! - mx)) ** 2, 0) / chain.length);
      const spread = (hs.reduce((s, v) => s + Math.abs(v - H), 0) / hs.length + off) / H;
      if (spread > 0.2) continue;
      out.push({ a: { x: first.x, y: my + m * (first.x - mx) }, b: { x: last.X, y: my + m * (last.X - mx) }, h: H, n: chain.length, spread });
    }
  }
  return out;
}
/** Quadrilatero attorno a una riga, allargato di `l`, `r`, `v` altezze di carattere. */
export function lineQuad(t: TextLine, l: number, r: number, v: number): Quad {
  const d = Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y) || 1, ux = (t.b.x - t.a.x) / d, uy = (t.b.y - t.a.y) / d, k = (0.5 + v) * t.h, A = { x: t.a.x - ux * l * t.h, y: t.a.y - uy * l * t.h }, B = { x: t.b.x + ux * r * t.h, y: t.b.y + uy * r * t.h };
  return [{ x: A.x + uy * k, y: A.y - ux * k }, { x: B.x + uy * k, y: B.y - ux * k }, { x: B.x - uy * k, y: B.y + ux * k }, { x: A.x - uy * k, y: A.y + ux * k }];
}
