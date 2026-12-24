"""Builds the visual index of the card catalogue: one DINOv2-small vector per card.

Steps: download the official images (once, slowly, into a cache), choose the method that best finds
a card from a simulated photo, and write the index. The images themselves are never published.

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


VIEWS = {"card": (0, 0, 1, 1), "art": (0.07, 0.09, 0.93, 0.52)}  # left, top, right, bottom


def levels(im):
    """Stretches each channel between its 2nd and 98th percentile, to cancel dim or coloured light."""
    a = np.asarray(im, np.float32)
    lo, hi = np.percentile(a, (2, 98), axis=(0, 1))
    return Image.fromarray(((a - lo) / np.maximum(hi - lo, 24) * 255).clip(0, 255).astype(np.uint8))


def prepare(im, view, norm):
    """One view of the card squeezed to 224 x 224: the app must do exactly the same."""
    x0, y0, x1, y1 = VIEWS[view]
    w, h = im.size
    im = im.crop((round(x0 * w), round(y0 * h), round(x1 * w), round(y1 * h))).resize((SIDE, SIDE), Image.Resampling.BILINEAR)
    return levels(im) if norm else im


def tensor(images):
    a = np.stack([np.asarray(i, np.float32) for i in images]) / 255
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
        return unit(h[:, 0])  # CLS token


def photo(im, rng, hard):
    """A plausible phone photo of a card, after the app has straightened it. `hard` adds glare, shadow, dim light and strong blur."""
    w, h = im.size
    e = 0.025 if hard else 0.012
    j = lambda s: rng.uniform(-e, e) * s
    big = im.resize((w * 2, h * 2), Image.Resampling.BICUBIC)
    W, H = big.size
    im = big.transform((w, h), Image.Transform.QUAD, (j(W), j(H), j(W), H + j(H), W + j(W), H + j(H), W + j(W), j(H)), Image.Resampling.BILINEAR, fillcolor=(90, 65, 45))
    im = ImageEnhance.Brightness(im).enhance(rng.uniform(0.45, 1.25) if hard else rng.uniform(0.65, 1.1))
    im = ImageEnhance.Contrast(im).enhance(rng.uniform(0.7, 1.15))
    im = ImageEnhance.Color(im).enhance(rng.uniform(0.6, 1.2))
    warm = rng.uniform(-0.15, 0.2)
    r, g, b = im.split()
    im = Image.merge("RGB", (r.point(lambda v: min(255, int(v * (1 + warm)))), g, b.point(lambda v: int(min(255, v * (1 - warm))))))
    if hard and rng.random() < 0.6:  # glare
        m, d = Image.new("L", im.size), rng.uniform(0.15, 0.4) * w
        cx, cy = rng.uniform(0, w), rng.uniform(0, h * 0.7)
        ImageDraw.Draw(m).ellipse((cx - d, cy - d * 0.7, cx + d, cy + d * 0.7), fill=rng.randint(120, 230))
        im = Image.composite(Image.new("RGB", im.size, (255, 255, 250)), im, m.filter(ImageFilter.GaussianBlur(d / 3)))
    if hard and rng.random() < 0.4:  # shadow over one side
        m = Image.new("L", im.size)
        x = rng.uniform(0.3, 0.8) * w
        ImageDraw.Draw(m).polygon([(x, 0), (w, 0), (w, h), (x + rng.uniform(-60, 60), h)], fill=rng.randint(80, 170))
        im = Image.composite(Image.new("RGB", im.size), im, m.filter(ImageFilter.GaussianBlur(12)))
    im = im.filter(ImageFilter.GaussianBlur(rng.uniform(0, 1.6 if hard else 0.8)))
    a = np.asarray(im).astype(np.int16)
    a = a + np.random.default_rng(rng.randrange(1 << 30)).normal(0, rng.uniform(1, 9 if hard else 5), a.shape)
    out = io.BytesIO()
    Image.fromarray(a.clip(0, 255).astype(np.uint8)).save(out, "JPEG", quality=rng.randint(55 if hard else 75, 92))
    return Image.open(out).convert("RGB")


class Projection:
    """Within-class whitening: learns how a photo moves the vector of its card and shrinks those directions."""

    def __init__(self, clean, shots, strength, dim):
        diff = shots - clean
        self.shift, self.mean = diff.mean(0), clean.mean(0)
        cov = np.cov((diff - self.shift).T)
        val, vec = np.linalg.eigh(cov + strength * np.trace(cov) / len(cov) * np.eye(len(cov)))
        white = vec @ np.diag(val ** -0.5) @ vec.T
        z = unit((clean - self.mean) @ white)
        axes = np.linalg.eigh(z.T @ z)[1][:, ::-1][:, :dim]
        self.matrix = (white @ axes).astype(np.float32)
        self.matrix /= np.abs(self.matrix).max()

    def index(self, v):
        return unit((v - self.mean) @ self.matrix)

    def query(self, v):
        return unit((v - self.mean - self.shift) @ self.matrix)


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
    p.add_argument("--gallery", type=int, default=5000)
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
    full, small = Model(Path(a.models) / "model.onnx"), Model(Path(a.models) / "model_quantized.onnx")
    rng = random.Random(7)
    rng.shuffle(have)
    n = min(len(have) // 3, a.queries)
    asked, train = have[:n], have[n:n + min(4 * n, (len(have) - n) // 2)]
    trial = have[:max(a.gallery, n + len(train))]
    settings = [(v, k) for v in VIEWS for k in (False, True)]

    def embed(model, images, what):
        parts, t = [], time.time()
        for i in range(0, len(images), 16):
            parts.append(model(images[i:i + 16]))
            if i % 3200 == 0:
                print(what, i, f"{time.time() - t:.0f}s", flush=True)
        return np.concatenate(parts)

    def score(index, query, truth, names, asked_names):
        sim = np.concatenate([query[i:i + 200] @ index.T for i in range(0, len(query), 200)])
        order = np.argsort(-sim, 1)[:, :10]
        hit = order == truth[:, None]
        return {"top1": hit[:, 0].mean(), "top5": hit[:, :5].any(1).mean(), "top10": hit.any(1).mean(), "name1": (names[order[:, 0]] == asked_names).mean()}

    # 1. Choose the method on a part of the catalogue. Tuning cards and test cards never overlap.
    shots = {h: [photo(load(d.file(c)), random.Random(f"{c['id']}{h}"), h) for c in asked] for h in (False, True)}
    learn = [photo(load(d.file(c)), random.Random(c["id"] + "train"), k % 2 == 0) for k, c in enumerate(train)]
    clean, moved, query = {}, {}, {}
    for v, k in settings:
        name = f"{v}{'+levels' if k else ''}"
        clean[v, k] = embed(full, [prepare(load(d.file(c)), v, k) for c in trial], name)
        moved[v, k] = embed(small, [prepare(x, v, k) for x in learn], name + " train")
        for h in shots:
            query[v, k, h] = embed(small, [prepare(x, v, k) for x in shots[h]], name + " photos")
    span = slice(n, n + len(train))
    names, truth = np.array([c["name"] for c in trial]), np.arange(n)
    half = n // 2  # first half chooses, second half reports
    rows = []

    def test(label, parts, strength, dim):
        x, y = [], {h: [] for h in shots}
        for v, k in parts:
            if strength is None:
                x.append(clean[v, k])
                for h in shots: y[h].append(query[v, k, h])
            else:
                p = Projection(clean[v, k][span], moved[v, k], strength, dim)
                x.append(p.index(clean[v, k]))
                for h in shots: y[h].append(p.query(query[v, k, h]))
        index = unit(quantise(unit(np.concatenate(x, 1))).astype(np.float32))
        r = {"label": label, "parts": parts, "strength": strength, "dim": dim}
        for h in shots:
            q = unit(np.concatenate(y[h], 1))
            r[h] = [score(index, q[s], truth[s], names, names[:n][s]) for s in (slice(0, half), slice(half, n))]
        r["choice"] = r[False][0]["top1"] + r[True][0]["top1"]
        rows.append(r)

    for k in (False, True):
        tail = ", levels" if k else ""
        for label, parts in (("card", [("card", k)]), ("art", [("art", k)]), ("card and art", [("card", k), ("art", k)])):
            test(label + tail, parts, None, 384)
            for strength in (0.03, 0.3, 1.0):
                for dim in (128, 384):
                    test(f"{label}{tail}, whitened {strength}, {dim}", parts, strength, dim)
    best = max(rows, key=lambda r: r["choice"])
    print("chosen:", best["label"], flush=True)

    # 2. Full index with the chosen method.
    ok, parts = have, []
    projections = []
    for v, k in best["parts"]:
        done = {c["id"]: x for c, x in zip(trial, clean[v, k])}
        rest = [c for c in ok if c["id"] not in done]
        vec = []
        for i in range(0, len(rest), 512):
            vec.append(embed(full, [prepare(load(d.file(c)), v, k) for c in rest[i:i + 512]], f"full {v} {i}"))
        for c, x in zip(rest, np.concatenate(vec) if vec else []):
            done[c["id"]] = x
        x = np.stack([done[c["id"]] for c in ok])
        if best["strength"] is not None:
            p = Projection(clean[v, k][span], moved[v, k], best["strength"], best["dim"])
            projections.append(p)
            x = p.index(x)
        parts.append(x)
    vectors = quantise(unit(np.concatenate(parts, 1)))
    index = unit(vectors.astype(np.float32))
    allnames = np.array([c["name"] for c in ok])
    final = {}
    for h in shots:
        q = unit(np.concatenate([(projections[i].query(query[v, k, h]) if projections else query[v, k, h]) for i, (v, k) in enumerate(best["parts"])], 1))
        final[h] = score(index, q[half:n], truth[half:n], allnames, allnames[half:n])

    (out / "embeddings.bin").write_bytes(vectors.tobytes())
    with open(out / "projection.bin", "wb") as f:  # per view: mean + shift, then the matrix by rows, float32
        for p in projections:
            f.write((p.mean + p.shift).astype("<f4").tobytes()); f.write(p.matrix.astype("<f4").tobytes())
    model = Path(a.models) / "model_quantized.onnx"
    meta = {"v": 2, "model": "onnx-community/dinov2-small model_quantized.onnx", "sha256": hashlib.sha256(model.read_bytes()).hexdigest(),
            "date": time.strftime("%Y-%m-%d"), "count": len(ok), "dim": int(vectors.shape[1]), "side": SIDE, "method": best["label"],
            "views": [{"box": VIEWS[v], "levels": k} for v, k in best["parts"]], "projection": [384, best["dim"]] if projections else None,
            "ids": [c["id"] for c in ok]}
    (out / "embeddings.json").write_text(json.dumps(meta, separators=(",", ":")))
    got = {c["id"] for c in ok}
    (out / "missing.txt").write_text("\n".join(c["id"] for c in cards if c["id"] not in got))
    pct = lambda r: f"{r['top1']:.1%} | {r['top5']:.1%} | {r['top10']:.1%} | {r['name1']:.1%}"
    lines = [f"## Visual index: {len(ok)} of {len(cards)} cards", "", f"Method: **{best['label']}**. {vectors.nbytes / 1e6:.1f} MB, {vectors.shape[1]} values per card. Images: {d.stats}", "",
             f"Simulated photos of {n - half} cards never used for tuning, searched in the full catalogue:", "", "| Photos | Exact card first | In first 5 | In first 10 | Right name first |", "|---|---|---|---|---|",
             f"| Ordinary | {pct(final[False])} |", f"| Hard (glare, shadow, dim, blur) | {pct(final[True])} |", "",
             f"Methods compared on {len(trial)} cards:", "", "| Method | Ordinary: first | first 5 | first 10 | name | Hard: first | first 5 | first 10 | name |", "|---|---|---|---|---|---|---|---|---|"]
    lines += [f"| {r['label']} | {pct(r[False][1])} | {pct(r[True][1])} |" for r in sorted(rows, key=lambda r: -r["choice"])]
    (out / "report.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
