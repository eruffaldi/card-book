/** Worker del riconoscimento dal disegno: DINOv2-small in WebAssembly, fuori dal filo dell'interfaccia. */
import * as ort from "onnxruntime-web/wasm";
import { Index, SIDE, prepare, type Box } from "./visual-core";
import type { Img } from "./vision";

let session: ort.InferenceSession, index: Index, box: Box;
type Msg = { id: number; init?: { wasm: ArrayBuffer; model: ArrayBuffer; index: ArrayBuffer; input: number; dim: number; box: Box }; img?: Img };
let line: Promise<unknown> = Promise.resolve();
async function handle(m: Msg): Promise<unknown> {
  if (m.init) {
    ort.env.wasm.wasmBinary = m.init.wasm; ort.env.wasm.numThreads = 1;
    index = new Index(m.init.index, m.init.input, m.init.dim); box = m.init.box;
    session = await ort.InferenceSession.create(new Uint8Array(m.init.model), { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return index.count;
  }
  const x = new ort.Tensor("float32", prepare(m.img!, box), [1, 3, SIDE, SIDE]), r = await session.run({ [session.inputNames[0]!]: x }), out = r.last_hidden_state ?? r[session.outputNames[0]!]!;
  return index.search((out.data as Float32Array).subarray(0, out.dims[2]));
}
self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  line = line.then(() => handle(m)).then((ok) => postMessage({ id: m.id, ok }), (err: unknown) => postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) }));
};
