/** Apertura delle foto: guarda il contenuto, non l'estensione, e prova più strade prima di arrendersi. */
import { unpack } from "./ocr";

export interface Photo { source: CanvasImageSource; width: number; height: number; close(): void }

export function sniff(b: Uint8Array): string {
  const t = String.fromCharCode(...b.subarray(0, 32));
  if (t.slice(4, 8) === "ftyp") { const brands = t.slice(8); return /avif|avis/.test(brands) ? "AVIF" : /hei[cxms]|hev[cxms]|mif1|msf1/.test(brands) ? "HEIC" : ""; }
  if (t.startsWith("\xff\xd8\xff")) return "JPEG";
  if (t.startsWith("\x89PNG")) return "PNG";
  if (t.startsWith("RIFF") && t.slice(8, 12) === "WEBP") return "WebP";
  return t.startsWith("GIF8") ? "GIF" : "";
}

interface HeifImage { get_width(): number; get_height(): number; is_primary?(): boolean; display(d: ImageData, cb: (d: ImageData | null) => void): void; free?(): void }
interface Heif { HeifDecoder: new () => { decode(b: Uint8Array): HeifImage[] } }
let heif: Promise<Heif> | undefined;
/** Estrae libheif solo alla prima foto HEIC che il browser non sa aprire. */
function loadHeif(): Promise<Heif> {
  return (heif ??= (async () => {
    const code = new TextDecoder().decode(await unpack("p-heif")), m = { exports: {} as unknown };
    const s = document.createElement("script"), w = window as unknown as { __heif?: unknown };
    w.__heif = m;
    s.textContent = `(function(module,exports){${code}\n})(window.__heif,window.__heif.exports);`;
    document.head.append(s); s.remove(); delete w.__heif;
    const lib = typeof m.exports === "function" ? (m.exports as () => Heif | Promise<Heif>)() : (m.exports as Heif);
    return { HeifDecoder: (await lib).HeifDecoder };
  })());
}
async function viaHeif(bytes: Uint8Array): Promise<Photo> {
  const all = new (await loadHeif()).HeifDecoder().decode(bytes), im = all.find((x) => x.is_primary?.()) ?? all[0];
  if (!im) throw new Error("HEIC vuoto");
  const width = im.get_width(), height = im.get_height(), c = document.createElement("canvas");
  c.width = width; c.height = height;
  const g = c.getContext("2d")!, data = await new Promise<ImageData>((ok, ko) => im.display(g.createImageData(width, height), (d) => (d ? ok(d) : ko(new Error("HEIC non decodificabile")))));
  g.putImageData(data, 0, 0);
  for (const x of all) x.free?.();
  return { source: c, width, height, close: () => { c.width = c.height = 0; } };
}
async function viaImage(b: Blob): Promise<Photo> {
  const url = URL.createObjectURL(b), im = new Image();
  try {
    await new Promise<void>((ok, ko) => { im.onload = () => ok(); im.onerror = () => ko(new Error("immagine non decodificabile")); im.src = url; });
    return { source: im, width: im.naturalWidth, height: im.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) { URL.revokeObjectURL(url); throw e; }
}
async function viaBitmap(b: Blob): Promise<Photo> {
  const m = await createImageBitmap(b, { imageOrientation: "from-image" });
  return { source: m, width: m.width, height: m.height, close: () => m.close() };
}
export async function decodePhoto(f: File): Promise<Photo> {
  // Subito in memoria: su Android il permesso di leggere il file può scadere.
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = new Uint8Array(await f.arrayBuffer()); } catch { throw new Error("il telefono non lascia leggere il file. Se è solo su Google Foto, scaricalo sul dispositivo e riprova"); }
  if (!bytes.length) throw new Error("il file è vuoto");
  const kind = sniff(bytes), blob = new Blob([bytes], { type: kind ? `image/${kind.toLowerCase()}` : f.type });
  for (const way of [() => viaImage(blob), () => viaBitmap(blob), ...(kind === "HEIC" ? [() => viaHeif(bytes)] : [])])
    try { return await way(); } catch (e) { console.warn(e); }
  throw new Error(`foto non leggibile (${kind || "formato sconosciuto"}, ${(bytes.length / 1e6).toFixed(1)} MB)`);
}
