/** Benchmark nell'app: una carta inventata disegnata al volo, sempre uguale, per confrontare i dispositivi. */
import type { Catalog } from "./catalog";
import { engine } from "./engine";
import { identify, ocrReady, read } from "./ocr";
import { detectCards, strip, type Img, type Quad } from "./vision";

export interface Row { op: string; cpu: number | null; gpu: number | null; used: "cpu" | "gpu" }
const pixels = (c: HTMLCanvasElement): Img => c.getContext("2d")!.getImageData(0, 0, c.width, c.height);

/** Foto di prova da 1500 x 2000: carta inclinata su un tavolo, con un'ombra e un riflesso. */
export function scene(): { photo: Img; small: Img; quad: Quad } {
  const c = document.createElement("canvas"), W = (c.width = 1500), H = (c.height = 2000), g = c.getContext("2d", { willReadFrequently: true })!, w = 1000, h = Math.round((w * 88) / 63), a = 0.06;
  g.fillStyle = "#5b3d28"; g.fillRect(0, 0, W, H);
  g.fillStyle = "#64452e"; for (let x = 0; x < W; x += 170) g.fillRect(x, 0, 70, H);
  g.save(); g.translate(W / 2, H / 2); g.rotate(a); g.translate(-w / 2, -h / 2);
  g.fillStyle = "#d9dde0"; g.beginPath(); g.roundRect(0, 0, w, h, 46); g.fill();
  g.fillStyle = "#f3cf3c"; g.fillRect(42, 42, w - 84, h - 84);
  const art = g.createLinearGradient(0, 180, w, 760); art.addColorStop(0, "#4fa3d8"); art.addColorStop(1, "#7b4fa8");
  g.fillStyle = art; g.fillRect(80, 180, w - 160, 540);
  g.fillStyle = "#2f7d4a"; g.beginPath(); g.moveTo(80, 720); g.lineTo(380, 380); g.lineTo(560, 560); g.lineTo(720, 420); g.lineTo(w - 80, 720); g.fill();
  g.fillStyle = "#1d1a16"; g.textBaseline = "alphabetic";
  const t = (s: string, x: number, y: number, px: number, b = "bold ") => { g.font = `${b}${px}px Arial, Helvetica, sans-serif`; g.fillText(s, x, y); };
  t("Pikachu", 80, 140, 68); t("PS", 750, 138, 32); t("60", 800, 140, 62); t("Codacolpo", 90, 860, 54); t("20", 850, 860, 54);
  t("Questo testo serve solo a misurare la velocità di lettura.", 90, 930, 29, ""); t("MEW IT 025/165", 70, h - 62, 32);
  g.restore();
  const sh = g.createLinearGradient(W * 0.6, 0, W, H); sh.addColorStop(0, "#0000"); sh.addColorStop(1, "#000a"); g.fillStyle = sh; g.fillRect(0, 0, W, H);
  const fl = g.createRadialGradient(560, 760, 20, 560, 760, 420); fl.addColorStop(0, "#fffb"); fl.addColorStop(1, "#fff0"); g.fillStyle = fl; g.fillRect(0, 0, W, H);
  const s = document.createElement("canvas"); s.width = 675; s.height = 900; s.getContext("2d")!.drawImage(c, 0, 0, 675, 900);
  const quad = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => ({ x: W / 2 + x! * Math.cos(a) - y! * Math.sin(a), y: H / 2 + x! * Math.sin(a) + y! * Math.cos(a) })) as Quad;
  return { photo: pixels(c), small: pixels(s), quad };
}
async function median(n: number, f: () => unknown): Promise<number> {
  const t: number[] = [];
  for (let i = 0; i < n; i++) { const a = performance.now(); await f(); t.push(performance.now() - a); await new Promise((r) => setTimeout(r)); }
  return t.sort((a, b) => a - b)[n >> 1]!;
}
export async function benchmark(cat: Catalog, say: (t: string) => void): Promise<{ rows: Row[]; ok: boolean; readers: number }> {
  say("Preparo la prova…");
  const s = scene(), readers = (await ocrReady()).length, off = engine.off, rows: Row[] = [];
  say("Misuro CPU e GPU…");
  for (const t of await engine.tune(s.photo, s.small, s.quad, 5)) rows.push({ op: t.op, cpu: t.cpu, gpu: t.same ? t.gpu : null, used: engine.use.has(t.op) && !off ? "gpu" : "cpu" });
  const all = async () => { const q = (await engine.detect(s.small))[0]?.quad.map((p) => ({ x: (p.x * 1500) / 675, y: (p.y * 1500) / 675 })) as Quad | undefined, card = await engine.warp(s.photo, q ?? s.quad); await engine.flatten(s.photo); return identify(card, cat); };
  try {
    detectCards(s.small);
    engine.off = true;
    const cpuDetect = await median(3, () => engine.detect(s.small));
    say("Leggo il testo…");
    const card = await engine.warp(s.photo, s.quad), line = strip(card, 0.04, 0.02, 0.97, 0.115, 1.6);
    await read(line, "6");
    const text = await median(3, () => read(line, "6"));
    say("Provo una foto intera…");
    let last = await all();
    const cpuAll = await median(3, async () => { last = await all(); });
    let gpuDetect: number | null = null, gpuAll: number | null = null;
    if (engine.gpu && !engine.gpu.lost && engine.use.size) { engine.off = false; gpuDetect = engine.use.has("edges") ? await median(3, () => engine.detect(s.small)) : null; gpuAll = await median(3, async () => { last = await all(); }); }
    const on = !off && engine.use.size > 0;
    rows.push({ op: "detect", cpu: cpuDetect, gpu: gpuDetect, used: on && gpuDetect !== null ? "gpu" : "cpu" }, { op: "ocr", cpu: text, gpu: null, used: "cpu" }, { op: "total", cpu: cpuAll, gpu: gpuAll, used: on ? "gpu" : "cpu" });
    return { rows, ok: last.matches[0]?.card.id === "sv03.5-025", readers };
  } finally { engine.off = off; }
}
