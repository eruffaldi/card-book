"""Builds the visual index of the card catalogue: one DINOv2-small vector per card.

Steps: download the official images (once, slowly, into a cache), embed them, measure how well
simulated photos find their card, and write the index. The images themselves are never published.

Usage: python embeddings/extract.py --models DIR --images DIR --out DIR [--limit N] [--offline]
"""
import argparse, gzip, hashlib, io, json, os, random, sys, threading, time
import urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

SIDE = 224
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
AGENT = "card-book-indexer/1.0 (+https://github.com/eruffaldi/card-book)"
RATE = 15  # requests per second over all threads: TCGdex is free and asks to be considerate


def catalogue(path):
    raw = json.loads(gzip.decompress(Path(path).read_bytes()))
    for s in raw["sets"]:
        for c in s["c"]:
            yield {"id": f"{s['i']}-{c[0]}", "name": raw["names"][c[1]], "langs": ["en"] if s["e"] else ["it", "en"],
                   "path": f"{s['s']}/{s['i']}/{urllib.request.quote(c[0], safe='')}"}


class Downloader:
    def __init__(self, folder):
        self.folder, self.lock, self.next = Path(folder), threading.Lock(), 0.0
        self.stats = {"cached": 0, "it": 0, "en": 0, "missing": 0, "failed": 0}
        self.stop = False

    def wait(self):
        with self.lock:
            at = max(self.next, time.monotonic())
            self.next = at + 1 / RATE
        time.sleep(max(0, at - time.monotonic()))

    def fetch(self, url):
        """Bytes, or None when the image does not exist. Raises after repeated temporary errors."""
        for attempt in range(5):
            self.wait()
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": AGENT}), timeout=30) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code in (404, 410):
                    return None
                pause = int(e.headers.get("Retry-After") or 0) if str(e.headers.get("Retry-After") or "").isdigit() else 0
                if e.code in (401, 403):
                    raise
                time.sleep(max(pause, 2 ** attempt))
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                time.sleep(2 ** attempt)
        raise RuntimeError(f"giving up on {url}")

    def file(self, card):
        return self.folder / (card["id"].replace("/", "_") + ".webp")

    def get(self, card):
        f = self.file(card)
        if f.exists():
            return self.count("cached" if f.stat().st_size else "missing")
        if self.stop:
            return
        try:
            for lang in card["langs"]:
                data = self.fetch(f"https://assets.tcgdex.net/{lang}/{card['path']}/low.webp")
                if data:
                    Image.open(io.BytesIO(data)).verify()
                    tmp = f.with_suffix(".tmp")
                    tmp.write_bytes(data)
                    tmp.rename(f)
                    return self.count(lang)
            self.count("missing")
        except Exception as e:
            self.count("failed")
            if self.stats["failed"] <= 10:
                print("failed:", card["id"], e, flush=True)

    def count(self, k):
        with self.lock:
            self.stats[k] += 1
            s = self.stats
            done = sum(s.values())
            # Stop early instead of insisting on a server that refuses us.
            if s["failed"] >= 50 and s["failed"] > 0.2 * (done - s["cached"]):
                self.stop = True
            if done % 1000 == 0:
                print("images", done, s, flush=True)


def load(path):
    im = Image.open(path).convert("RGBA")
    bg = Image.new("RGBA", im.size, (128, 128, 128, 255))  # rounded corners are transparent
    return Image.alpha_composite(bg, im).convert("RGB")


def tensor(images):
    """The whole card squeezed to 224 x 224: the app must do exactly the same."""
    a = np.stack([np.asarray(i.resize((SIDE, SIDE), Image.Resampling.BILINEAR), np.float32) for i in images]) / 255
    return ((a - MEAN) / STD).transpose(0, 3, 1, 2)


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


class Model:
    def __init__(self, path):
        self.sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        i = self.sess.get_inputs()[0]
        self.input, self.dtype = i.name, np.float16 if "float16" in i.type else np.float32
        self.output = next((o.name for o in self.sess.get_outputs() if o.name == "last_hidden_state"), self.sess.get_outputs()[0].name)

    def __call__(self, images):
        h = self.sess.run([self.output], {self.input: tensor(images).astype(self.dtype)})[0].astype(np.float32)
        return unit(h[:, 0]), unit(h[:, 1:].mean(1))  # CLS token, mean of the patches


def photo(im, rng):
    """A plausible phone photo of a card, after the app has straightened it."""
    w, h = im.size
    j = lambda s: rng.uniform(-0.025, 0.025) * s
    big = im.resize((w * 2, h * 2), Image.Resampling.BICUBIC)
    W, H = big.size
    im = big.transform((w, h), Image.Transform.QUAD, (j(W), j(H), j(W), H + j(H), W + j(W), H + j(H), W + j(W), j(H)), Image.Resampling.BILINEAR, fillcolor=(90, 65, 45))
    im = ImageEnhance.Brightness(im).enhance(rng.uniform(0.45, 1.25))
    im = ImageEnhance.Contrast(im).enhance(rng.uniform(0.7, 1.15))
    im = ImageEnhance.Color(im).enhance(rng.uniform(0.6, 1.2))
    warm = rng.uniform(-0.15, 0.2)
    r, g, b = im.split()
    im = Image.merge("RGB", (r.point(lambda v: min(255, int(v * (1 + warm)))), g, b.point(lambda v: int(min(255, v * (1 - warm))))))
    if rng.random() < 0.5:  # glare
        m, d = Image.new("L", im.size), rng.uniform(0.15, 0.4) * w
        cx, cy = rng.uniform(0, w), rng.uniform(0, h * 0.7)
        ImageDraw.Draw(m).ellipse((cx - d, cy - d * 0.7, cx + d, cy + d * 0.7), fill=rng.randint(120, 230))
        im = Image.composite(Image.new("RGB", im.size, (255, 255, 250)), im, m.filter(ImageFilter.GaussianBlur(d / 3)))
    if rng.random() < 0.3:  # shadow over one side
        m = Image.new("L", im.size)
        x = rng.uniform(0.3, 0.8) * w
        ImageDraw.Draw(m).polygon([(x, 0), (w, 0), (w, h), (x + rng.uniform(-60, 60), h)], fill=rng.randint(80, 170))
        im = Image.composite(Image.new("RGB", im.size), im, m.filter(ImageFilter.GaussianBlur(12)))
    im = im.filter(ImageFilter.GaussianBlur(rng.uniform(0, 1.6)))
    a = np.asarray(im).astype(np.int16)
    a = a + np.random.default_rng(rng.randrange(1 << 30)).normal(0, rng.uniform(1, 9), a.shape)
    out = io.BytesIO()
    Image.fromarray(a.clip(0, 255).astype(np.uint8)).save(out, "JPEG", quality=rng.randint(55, 92))
    return Image.open(out).convert("RGB")


def quantise(v):
    return np.round(v / np.abs(v).max(1, keepdims=True) * 127).astype(np.int8)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--catalog", default="src/assets/catalog.json.gz")
    p.add_argument("--models", required=True)
    p.add_argument("--images", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--limit", type=int, default=0)
    p.add_argument("--queries", type=int, default=600)
    p.add_argument("--offline", action="store_true")
    a = p.parse_args()
    out, images = Path(a.out), Path(a.images)
    out.mkdir(parents=True, exist_ok=True)
    images.mkdir(parents=True, exist_ok=True)
    cards = list(catalogue(a.catalog))
    if a.limit and a.limit < len(cards):
        cards = random.Random(1).sample(cards, a.limit)
    d = Downloader(images)
    if not a.offline:
        t = time.time()
        with ThreadPoolExecutor(6) as ex:
            list(ex.map(d.get, cards))
        print(f"download: {d.stats} in {time.time() - t:.0f}s", flush=True)
        if d.stop:
            sys.exit("The image server is refusing requests: stopped. Images fetched so far stay in the cache.")
    have = [c for c in cards if d.file(c).exists()]
    if not have:
        sys.exit("No images")
    ref = Model(Path(a.models) / "model.onnx")
    cls, mean, ok, t = [], [], [], time.time()
    for i in range(0, len(have), 16):
        batch = []
        for c in have[i:i + 16]:
            try:
                batch.append(load(d.file(c)))
                ok.append(c)
            except Exception as e:
                print("unreadable:", c["id"], e)
        if batch:
            x, y = ref(batch)
            cls.append(x); mean.append(y)
        if i % 1600 == 0:
            print("embedded", len(ok), f"{time.time() - t:.0f}s", flush=True)
    cls, mean = np.concatenate(cls), np.concatenate(mean)

    # Which representation and which model size recognise a photo best?
    rng = random.Random(7)
    pick = rng.sample(range(len(ok)), min(a.queries, len(ok)))
    shots = [photo(load(d.file(ok[i])), rng) for i in pick]
    spaces = {"cls": lambda c, m: c, "cls+mean": lambda c, m: np.concatenate([c, m], 1)}
    names = np.array([c["name"] for c in ok])
    results = []
    for f in sorted(Path(a.models).glob("*.onnx")):
        try:
            model, t = Model(f), time.time()
            q = [model([s]) for s in shots]
            ms = (time.time() - t) / len(shots) * 1000
        except Exception as e:
            print("skipped", f.name, str(e)[:200]); continue
        qc, qm = np.concatenate([x[0] for x in q]), np.concatenate([x[1] for x in q])
        for space, fn in spaces.items():
            base, query = fn(cls, mean), fn(qc, qm)
            for centred in (False, True):
                mu = base.mean(0) if centred else 0
                idx = unit(quantise(unit(base - mu)).astype(np.float32))
                sim = unit(query - mu) @ idx.T
                order = np.argsort(-sim, 1)[:, :10]
                hit = order == np.array(pick)[:, None]
                top = np.take_along_axis(sim, order, 1)
                results.append({"model": f.name, "mb": round(f.stat().st_size / 1e6, 1), "space": space, "centred": centred,
                                "top1": float(hit[:, 0].mean()), "top5": float(hit[:, :5].any(1).mean()), "top10": float(hit.any(1).mean()),
                                "name1": float((names[order[:, 0]] == names[pick]).mean()), "ms": round(ms, 1),
                                "sim_right": float(np.median(sim[np.arange(len(pick)), pick])), "sim_top": float(np.median(top[:, 0]))})
    mu = cls.mean(0)
    vectors = quantise(unit(cls - mu))
    (out / "embeddings.bin").write_bytes(vectors.tobytes())
    have_ids = {c["id"] for c in ok}
    meta = {"v": 1, "model": "onnx-community/dinov2-small", "sha256": hashlib.sha256((Path(a.models) / "model.onnx").read_bytes()).hexdigest(),
            "date": time.strftime("%Y-%m-%d"), "dim": int(vectors.shape[1]), "count": len(ok), "side": SIDE, "token": "cls",
            "bytes": hashlib.sha256(vectors.tobytes()).hexdigest(), "mean": [round(float(x), 7) for x in mu], "ids": [c["id"] for c in ok]}
    (out / "embeddings.json").write_text(json.dumps(meta, separators=(",", ":")))
    np.savez_compressed(out / "raw.npz", cls=cls.astype(np.float16), mean=mean.astype(np.float16), ids=np.array(meta["ids"]))
    (out / "missing.txt").write_text("\n".join(c["id"] for c in cards if c["id"] not in have_ids))
    lines = [f"## Visual index: {len(ok)} of {len(cards)} cards", "", f"`{vectors.nbytes / 1e6:.1f} MB`, {vectors.shape[1]} values per card. Images: {d.stats}", "",
             f"{len(shots)} simulated photos (tilt, light, glare, shadow, blur, noise):", "",
             "| Model | MB | Vector | Centred | Exact card first | In first 5 | In first 10 | Right name first | ms (CPU) |", "|---|---|---|---|---|---|---|---|---|"]
    lines += [f"| {r['model']} | {r['mb']} | {r['space']} | {'yes' if r['centred'] else 'no'} | {r['top1']:.1%} | {r['top5']:.1%} | {r['top10']:.1%} | {r['name1']:.1%} | {r['ms']} |" for r in results]
    (out / "report.md").write_text("\n".join(lines) + "\n")
    (out / "results.json").write_text(json.dumps(results, indent=1))
    print("\n".join(lines))


if __name__ == "__main__":
    main()
