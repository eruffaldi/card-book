/**
 * Estrae il catalogo italiano dal repository TCGdex (licenza MIT) in un JSON colonnare compatto.
 * I sorgenti .ts del repository sono letti come AST: nessun codice esterno viene eseguito.
 * Uso: tsx scripts/catalog.ts <cartella-cards-database>
 */
import ts from "typescript";
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { gzipSync } from "node:zlib";

const root = process.argv[2];
if (!root) throw new Error("Indicare la cartella di cards-database");
type Obj = Record<string, any>;

function literal(n: ts.Expression): any {
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n)) return literal(n.expression);
  if (ts.isArrayLiteralExpression(n)) return n.elements.map((e) => literal(e as ts.Expression));
  if (ts.isObjectLiteralExpression(n)) {
    const o: Obj = {};
    for (const p of n.properties)
      if (ts.isPropertyAssignment(p)) {
        const k = ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name) || ts.isNumericLiteral(p.name) ? p.name.text : "";
        o[k] = literal(p.initializer);
      }
    return o;
  }
  return undefined;
}
function readObject(file: string): Obj {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  for (const s of sf.statements)
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        if (d.initializer && ts.isObjectLiteralExpression(d.initializer)) return literal(d.initializer);
  return {};
}

const dict = () => {
  const list: string[] = [], map = new Map<string, number>();
  return { list, id(s: string) { let i = map.get(s); if (i === undefined) { i = list.length; list.push(s); map.set(s, i); } return i; } };
};
const names = dict(), rarities = dict(), types = dict(), attacks = dict(), illustrators = dict();
const sets: any[] = [];
const report: string[] = [];
const data = join(root, "data");
for (const serieName of readdirSync(data).filter((x) => statSync(join(data, x)).isDirectory())) {
  const serie = readObject(join(data, serieName + ".ts"));
  if (serie.id === "tcgp") continue; // solo gioco digitale
  for (const f of readdirSync(join(data, serieName)).filter((x) => x.endsWith(".ts"))) {
    const set = readObject(join(data, serieName, f));
    const dir = join(data, serieName, basename(f, ".ts"));
    if (!set.id || !existsSync(dir)) continue;
    const cards: any[] = [];
    let total = 0, italian = 0;
    for (const cf of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      total++;
      const c = readObject(join(dir, cf));
      const name = c.name?.it ?? c.name?.en;
      if (!name) continue;
      if (c.name.it) italian++;
      cards.push([
        basename(cf, ".ts"), names.id(String(name).trim()), rarities.id(c.rarity ?? "None"), c.hp ?? 0,
        c.category === "Pokemon" ? (c.types ?? []).map((t: string) => types.id(t)) : c.category === "Trainer" ? -1 : -2,
        (c.attacks ?? []).map((a: Obj) => a.name?.it).filter(Boolean).map((s: string) => attacks.id(s.trim())),
        c.dexId?.[0] ?? 0, illustrators.id(c.illustrator ?? ""),
      ]);
    }
    if (!cards.length) continue;
    cards.sort((a, b) => String(a[0]).localeCompare(String(b[0]), "it", { numeric: true }));
    const date = typeof set.releaseDate === "string" ? set.releaseDate : set.releaseDate?.it ?? set.releaseDate?.en ?? "";
    sets.push({ i: set.id, n: set.name?.it ?? set.name?.en, s: serie.id, sn: serie.name?.it ?? serie.name?.en, o: set.cardCount?.official ?? cards.length, d: date, a: set.abbreviations?.official ?? "", e: italian ? 0 : 1, c: cards });
    report.push(`${set.id}\t${set.name?.it ?? "(en) " + set.name?.en}\t${italian}/${total}\t${date}`);
  }
}
sets.sort((a, b) => a.d.localeCompare(b.d));
const out = { v: 1, date: new Date().toISOString().slice(0, 10), names: names.list, rarities: rarities.list, types: types.list, attacks: attacks.list, illustrators: illustrators.list, sets };
const gz = gzipSync(JSON.stringify(out), { level: 9 });
writeFileSync(new URL("../src/assets/catalog.json.gz", import.meta.url), gz);
console.log(report.join("\n"));
console.log("rarità:", rarities.list.join(" | "), "\ntipi:", types.list.join(" "));
console.log(`${sets.length} set, ${sets.reduce((n, s) => n + s.c.length, 0)} carte, ${gz.length} byte`);
