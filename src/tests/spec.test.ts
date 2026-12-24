/** Controlla la struttura di SPEC.md e la tracciabilità fra requisiti, test e rischi. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const spec = readFileSync(new URL("../../SPEC.md", import.meta.url), "utf8"), here = new URL("./", import.meta.url);
const rows = spec.split("\n").filter((l) => /^\| (UR|SR|SSR|RISK)-\d+ \|/.test(l)).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
const ids = (s: string) => s.match(/\b(?:UR|SR|SSR)-\d+/g) ?? [], level = (p: string) => rows.filter((r) => r[0]!.startsWith(`${p}-`));
const known = new Set(rows.map((r) => r[0]!)), UR = level("UR"), SR = level("SR"), SSR = level("SSR"), RISK = level("RISK");
const tests = new Set(readdirSync(here).filter((f) => f.endsWith(".test.ts")).flatMap((f) => [...readFileSync(new URL(f, here), "utf8").matchAll(/^test\("(SSR-\d+)/gm)].map((m) => m[1]!)));

test("SPEC identificativi unici e padri esistenti al livello superiore", () => {
  assert.ok(UR.length && SR.length && SSR.length && RISK.length); assert.equal(known.size, rows.length);
  for (const [set, up] of [[SR, "UR-"], [SSR, "SR-"]] as const) for (const r of set) { const p = ids(r[1]!); assert.ok(p.length, `${r[0]} senza padre`); for (const x of p) assert.ok(x.startsWith(up) && known.has(x), `${r[0]} → ${x}`); }
});
test("SPEC ogni requisito è scomposto al livello inferiore", () => {
  for (const [set, down] of [[UR, SR], [SR, SSR]] as const) { const used = new Set(down.flatMap((r) => ids(r[1]!))); for (const r of set) assert.ok(used.has(r[0]!), `${r[0]} senza figli`); }
});
test("SPEC i requisiti verificati con T coincidono con i test esistenti", () => {
  for (const r of SSR) assert.match(r[3]!, /^[TDI]$/, r[0]);
  assert.deepEqual(SSR.filter((r) => r[3] === "T").map((r) => r[0]!).sort(), [...tests].sort());
});
test("SPEC i rischi citano requisiti esistenti", () => { for (const r of RISK) for (const x of ids(r.join(" "))) assert.ok(known.has(x), `${r[0]} → ${x}`); });
