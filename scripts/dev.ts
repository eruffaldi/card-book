/** Server di sviluppo: ricompone la pagina a ogni richiesta. */
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
createServer((q, r) => {
  if (q.url !== "/") { r.writeHead(404).end(); return; }
  try { execFileSync("npx", ["tsx", "scripts/bundle.ts"]); r.setHeader("content-type", "text/html; charset=utf-8"); r.end(readFileSync("dist/index.html")); }
  catch (e) { r.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(String((e as { stderr?: Buffer }).stderr ?? e)); }
}).listen(3000, () => console.log("http://localhost:3000"));
