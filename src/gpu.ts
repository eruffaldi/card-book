/** Le tre operazioni più pesanti sulle immagini, in WebGPU. Stessi risultati della versione CPU, a meno di arrotondamenti. */
import { FLAT_FLOOR, homography, type Img, type Quad } from "./vision";

const PARAMS = "struct P { w: u32, h: u32, r: u32, sw: u32, sh: u32, a: u32, b: u32, c: u32, m0: vec4f, m1: vec4f, m2: vec4f }\n@group(0) @binding(0) var<uniform> p: P;\n";
const buf = (i: number, n: string, t: string, rw = false) => `@group(0) @binding(${i}) var<storage, ${rw ? "read_write" : "read"}> ${n}: array<${t}>;\n`;
const PIX = "@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {\n if (id.x >= p.w || id.y >= p.h) { return; }\n let i = id.y * p.w + id.x;\n";
/** Media mobile: ogni invocazione percorre una riga (o colonna) intera, quindi il costo non dipende dal raggio. */
const blur = (line: string, len: string, at: string) => `${PARAMS}${buf(1, "s", "f32")}${buf(2, "d", "f32", true)}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
 let l = id.x; if (l >= ${line}) { return; }
 let e = i32(${len}) - 1; let r = i32(p.r); let k = f32(2 * r + 1); var t = 0.0;
 for (var i = -r; i <= r; i++) { let q = u32(clamp(i, 0, e)); t += s[${at}]; }
 for (var x = 0; x <= e; x++) {
  { let q = u32(x); d[${at}] = t / k; }
  { let q = u32(min(x + r + 1, e)); t += s[${at}]; }
  { let q = u32(max(x - r, 0)); t -= s[${at}]; }
 }
}`;
const SHADERS = {
gray: `${PARAMS}${buf(1, "s", "u32")}${buf(2, "d", "f32", true)}${PIX} var t = 0u;
 for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
  let c = s[u32(clamp(i32(id.y) + y, 0, i32(p.h) - 1)) * p.w + u32(clamp(i32(id.x) + x, 0, i32(p.w) - 1))];
  t += ((c & 255u) * 77u + ((c >> 8u) & 255u) * 150u + ((c >> 16u) & 255u) * 29u) >> 8u; } }
 d[i] = f32(t) / 9.0;\n}`,
  rows: blur("p.h", "p.w", "l * p.w + q"),
  cols: blur("p.w", "p.h", "q * p.w + l"),
  dev: `${PARAMS}${buf(1, "g", "f32")}${buf(2, "m", "f32")}${buf(3, "d", "f32", true)}${PIX} d[i] = abs(g[i] - m[i]);\n}`,
  pack: `${PARAMS}${buf(1, "g", "f32")}${buf(2, "m", "f32")}${buf(3, "v", "f32")}${buf(4, "d", "u32", true)}${PIX} let c = u32(clamp(round(150.0 + (g[i] - m[i]) / max(${FLAT_FLOOR}.0, v[i]) * 45.0), 0.0, 255.0)); d[i] = c | (c << 8u) | (c << 16u) | 0xff000000u;\n}`,
  soft: `${PARAMS}${buf(1, "s", "u32")}${buf(2, "d", "vec4f", true)}${PIX} var t = vec3f(0.0);
 for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
  let c = s[u32(clamp(i32(id.y) + y, 0, i32(p.h) - 1)) * p.w + u32(clamp(i32(id.x) + x, 0, i32(p.w) - 1))];
  t += vec3f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u)); } }
 d[i] = vec4f(t / 9.0, 0.0);\n}`,
  sobel: `${PARAMS}${buf(1, "b", "vec4f")}${buf(2, "d", "f32", true)}${PIX} if (id.x == 0u || id.y == 0u || id.x + 1u >= p.w || id.y + 1u >= p.h) { d[i] = 0.0; return; }
 let w = p.w; let nw = b[i - w - 1u].xyz; let ne = b[i - w + 1u].xyz; let sw = b[i + w - 1u].xyz; let se = b[i + w + 1u].xyz;
 let gx = ne + 2.0 * b[i + 1u].xyz + se - nw - 2.0 * b[i - 1u].xyz - sw; let gy = sw + 2.0 * b[i + w].xyz + se - nw - 2.0 * b[i - w].xyz - ne;
 let g = sqrt(gx * gx + gy * gy); d[i] = max(g.x, max(g.y, g.z));\n}`,
  warp: `${PARAMS}@group(0) @binding(1) var t: texture_2d<f32>;\n@group(0) @binding(2) var s: sampler;\n${buf(3, "d", "u32", true)}${PIX} let q = vec3f(f32(id.x), f32(id.y), 1.0); let z = dot(p.m2.xyz, q);
 let u = clamp(vec2f(dot(p.m0.xyz, q), dot(p.m1.xyz, q)) / z, vec2f(0.0), vec2f(f32(p.sw), f32(p.sh)) - 1.001);
 d[i] = pack4x8unorm(vec4f(textureSampleLevel(t, s, (u + 0.5) / vec2f(f32(p.sw), f32(p.sh)), 0.0).xyz, 1.0));\n}`,
};
type Name = keyof typeof SHADERS;

export class Gpu {
  lost = false;
  private readonly pipes = new Map<Name, Promise<GPUComputePipeline>>();
  private constructor(private readonly dev: GPUDevice, readonly label: string) { void dev.lost.then(() => { this.lost = true; }); }
  static async open(): Promise<Gpu | null> {
    try {
      const a = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
      if (!a) return null;
      const i = a.info, dev = await a.requestDevice();
      return new Gpu(dev, [i?.vendor, i?.architecture, i?.description || i?.device].filter(Boolean).join(" ") || "WebGPU");
    } catch (e) { console.warn(e); return null; }
  }
  private pipe(n: Name) {
    let p = this.pipes.get(n);
    if (!p) this.pipes.set(n, (p = this.dev.createComputePipelineAsync({ layout: "auto", compute: { module: this.dev.createShaderModule({ code: SHADERS[n] }), entryPoint: "main" } })));
    return p;
  }
  /** Esegue una sequenza di passi e riporta in memoria l'ultimo buffer. */
  private async run(w: number, h: number, bytes: number, body: (t: { mem(size: number): GPUBuffer; upload(d: Uint8ClampedArray): GPUBuffer; own<T extends { destroy(): void }>(x: T): T; step(n: Name, rest: GPUBindingResource[], x: number, y?: number): Promise<void> }) => Promise<GPUBuffer>, extra: { r?: number; sw?: number; sh?: number; m?: number[] } = {}): Promise<ArrayBuffer> {
    const { dev } = this, mine: { destroy(): void }[] = [], own = <T extends { destroy(): void }>(x: T) => { mine.push(x); return x; };
    dev.pushErrorScope("out-of-memory"); dev.pushErrorScope("validation");
    let popped = false;
    try {
      const u = new ArrayBuffer(80), m = extra.m ?? [];
      new Uint32Array(u, 0, 5).set([w, h, extra.r ?? 0, extra.sw ?? 0, extra.sh ?? 0]);
      new Float32Array(u, 32).set([m[0] ?? 0, m[1] ?? 0, m[2] ?? 0, 0, m[3] ?? 0, m[4] ?? 0, m[5] ?? 0, 0, m[6] ?? 0, m[7] ?? 0, 1, 0]);
      const ub = own(dev.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
      dev.queue.writeBuffer(ub, 0, u);
      const enc = dev.createCommandEncoder(), mem = (size: number) => own(dev.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }));
      const last = await body({
        mem, own,
        upload: (d) => { const b = mem(d.byteLength); dev.queue.writeBuffer(b, 0, d as Uint8ClampedArray<ArrayBuffer>); return b; },
        step: async (n, rest, x, y = 1) => {
          const pl = await this.pipe(n), pass = enc.beginComputePass();
          pass.setPipeline(pl);
          pass.setBindGroup(0, dev.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: [{ buffer: ub } as GPUBindingResource, ...rest].map((resource, binding) => ({ binding, resource })) }));
          pass.dispatchWorkgroups(x, y); pass.end();
        },
      });
      const out = own(dev.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
      enc.copyBufferToBuffer(last, 0, out, 0, bytes);
      dev.queue.submit([enc.finish()]);
      popped = true;
      const errs = Promise.all([dev.popErrorScope(), dev.popErrorScope()]);
      await out.mapAsync(GPUMapMode.READ);
      const err = (await errs).find(Boolean);
      if (err) throw new Error(err.message);
      return out.getMappedRange().slice(0);
    } finally {
      if (!popped) void Promise.all([dev.popErrorScope(), dev.popErrorScope()]).catch(() => undefined);
      for (const x of mine) x.destroy();
    }
  }
  async flatten(img: Img, r: number): Promise<Img> {
    const { width: w, height: h } = img, n = w * h * 4, X = Math.ceil(w / 8), Y = Math.ceil(h / 8), R = Math.ceil(h / 64), C = Math.ceil(w / 64), b = (buffer: GPUBuffer) => ({ buffer });
    const res = await this.run(w, h, n, async (t) => {
      const src = t.upload(img.data), g = t.mem(n), tmp = t.mem(n), mean = t.mem(n), d = t.mem(n), dev = t.mem(n), out = t.mem(n);
      await t.step("gray", [b(src), b(g)], X, Y);
      await t.step("rows", [b(g), b(tmp)], R); await t.step("cols", [b(tmp), b(mean)], C);
      await t.step("dev", [b(g), b(mean), b(d)], X, Y);
      await t.step("rows", [b(d), b(tmp)], R); await t.step("cols", [b(tmp), b(dev)], C);
      await t.step("pack", [b(g), b(mean), b(dev), b(out)], X, Y);
      return out;
    }, { r });
    return { data: new Uint8ClampedArray(res), width: w, height: h };
  }
  async edges(img: Img): Promise<Float32Array> {
    const { width: w, height: h } = img, n = w * h * 4, X = Math.ceil(w / 8), Y = Math.ceil(h / 8);
    return new Float32Array(await this.run(w, h, n, async (t) => {
      const src = t.upload(img.data), soft = t.mem(n * 4), out = t.mem(n);
      await t.step("soft", [{ buffer: src }, { buffer: soft }], X, Y); await t.step("sobel", [{ buffer: soft }, { buffer: out }], X, Y);
      return out;
    }));
  }
  async warp(img: Img, q: Quad, w: number, h: number): Promise<Img> {
    const res = await this.run(w, h, w * h * 4, async (t) => {
      const tex = t.own(this.dev.createTexture({ size: [img.width, img.height], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })), out = t.mem(w * h * 4);
      this.dev.queue.writeTexture({ texture: tex }, img.data as Uint8ClampedArray<ArrayBuffer>, { bytesPerRow: img.width * 4 }, [img.width, img.height]);
      await t.step("warp", [tex.createView(), this.dev.createSampler({ magFilter: "linear", minFilter: "linear" }), { buffer: out }], Math.ceil(w / 8), Math.ceil(h / 8));
      return out;
    }, { sw: img.width, sh: img.height, m: homography(w, h, q) });
    return { data: new Uint8ClampedArray(res), width: w, height: h };
  }
}
