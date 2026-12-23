/** Catalogo offline e abbinamento fra testo letto sulla carta e carte note. */
export interface SetInfo { id: string; name: string; serie: string; serieName: string; official: number; date: string; code: string; english: boolean; cards: Card[] }
export interface Card { id: string; num: string; name: string; nameId: number; rarity: string; hp: number; kind: "Pokémon" | "Allenatore" | "Energia"; types: string[]; attacks: number[]; dex: number; illustrator: string; set: SetInfo }
interface Raw { v: number; date: string; names: string[]; rarities: string[]; types: string[]; attacks: string[]; illustrators: string[]; sets: { i: string; n: string; s: string; sn: string; o: number; d: string; a: string; e: number; c: [string, number, number, number, number | number[], number[], number, number][] }[] }
export interface Reading { name: string; bottom: string; body?: string }
export interface Match { card: Card; score: number; sure: boolean; why: string[] }

const RARITY: Record<string, string> = { Common: "Comune", Uncommon: "Non comune", Rare: "Rara", "Double rare": "Doppia rara", "Ultra Rare": "Ultra rara", "Secret Rare": "Segreta", "Illustration rare": "Illustrazione rara", "Special illustration rare": "Illustrazione rara speciale", "Hyper rare": "Iper rara", Promo: "Promo", None: "Senza rarità", "Holo Rare": "Rara holo", "Rare Holo": "Rara holo", "Shiny rare": "Shiny rara", "Shiny Ultra Rare": "Shiny ultra rara", "Radiant Rare": "Radiante", "Amazing Rare": "Straordinaria" };
const TYPE: Record<string, string> = { Grass: "Erba", Fire: "Fuoco", Water: "Acqua", Lightning: "Lampo", Psychic: "Psico", Fighting: "Lotta", Darkness: "Oscurità", Metal: "Metallo", Dragon: "Drago", Fairy: "Folletto", Colorless: "Incolore" };

export const plain = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** "006" → "6", "TG05" → "TG5": confronta numeri scritti in modi diversi. */
export const normNum = (s: string): string => s.toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, "$1");

/** Somiglianza 0..1 della miglior porzione di `text` con `pat` (Levenshtein semi-globale). */
export function partial(pat: string, text: string): number {
  const p = ` ${pat} `, t = ` ${text} `, m = p.length, n = t.length;
  let prev = new Uint8Array(n + 1), cur = new Uint8Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    const c = p.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j - 1]! + (c === t.charCodeAt(j - 1) ? 0 : 1), prev[j]! + 1, cur[j - 1]! + 1);
    [prev, cur] = [cur, prev];
  }
  let best = m;
  for (let j = 0; j <= n; j++) if (prev[j]! < best) best = prev[j]!;
  return 1 - best / pat.length < 0 ? 0 : 1 - best / pat.length;
}

export interface Num { num: string; total: string; guess?: boolean }
/** Estrae i possibili numeri da collezione, correggendo le confusioni tipiche dell'OCR. */
export function parseNumbers(text: string): Num[] {
  const out: Num[] = [], add = (num: string, total: string) => { const v = { num: normNum(num), total: normNum(total) }; if (!out.some((o) => o.num === v.num && o.total === v.total)) out.push(v); };
  const t = text.toUpperCase().replace(/[|\\]/g, "/");
  const fix = (s: string) => s.replace(/[OQD]/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2");
  for (const m of t.matchAll(/(TG|GG|SV|RC|SH|AR|H)?([\dOQDILSBZ]{1,3})\s*\/\s*(TG|GG|SV|RC|SH|AR|H)?([\dOQDILSBZ]{1,3})(?![\dA-Z])/g)) {
    const a = fix(m[2]!), b = fix(m[4]!);
    if (/\d/.test(m[2]! + m[4]!)) add((m[1] ?? "") + a, (m[3] ?? "") + b);
  }
  // Barra letta come cifra o persa: "11102" può essere 1/102. Lo decide poi il totale delle espansioni note.
  for (const m of t.matchAll(/(?<![\d/])(?!(?:19|20)\d\d(?!\d))\d{4,7}(?![\d/])/g)) for (const len of [2, 3]) for (const gap of [1, 0]) {
    const s = m[0], cut = s.length - len, num = s.slice(0, cut - gap);
    if (num && num.length < 4 && s[cut] !== "0" && (!gap || "17".includes(s[cut - 1]!))) out.push({ num: normNum(num), total: normNum(s.slice(cut)), guess: true });
  }
  for (const m of t.matchAll(/\b(SWSH|SM|XY|BW|HGSS|DP)\s?(\d{2,3})\b/g)) add(m[1]! + m[2]!, "");
  for (const m of t.matchAll(/\b(?:SVP|MEP)\s*(?:EN|IT)?\s*(\d{3})\b/g)) add(m[1]!, "");
  return out;
}

export class Catalog {
  readonly sets: SetInfo[] = [];
  readonly cards: Card[] = [];
  readonly byId = new Map<string, Card>();
  readonly names: string[];
  readonly date: string;
  private readonly attacks: string[];
  private readonly byNum = new Map<string, Card[]>();
  private readonly byName = new Map<number, Card[]>();

  constructor(raw: Raw) {
    this.names = raw.names.map(plain);
    this.attacks = raw.attacks.map(plain);
    this.date = raw.date;
    for (const s of raw.sets) {
      const set: SetInfo = { id: s.i, name: s.n.trim(), serie: s.s, serieName: s.sn, official: s.o, date: s.d, code: s.a.toUpperCase(), english: !!s.e, cards: [] };
      for (const [num, n, r, hp, t, att, dex, ill] of s.c) {
        const rar = raw.rarities[r]!;
        const card: Card = { id: `${s.i}-${num}`, num, name: raw.names[n]!, nameId: n, rarity: RARITY[rar] ?? rar, hp, kind: t === -1 ? "Allenatore" : t === -2 ? "Energia" : "Pokémon", types: Array.isArray(t) ? t.map((x) => TYPE[raw.types[x]!] ?? raw.types[x]!) : [], attacks: att, dex, illustrator: raw.illustrators[ill]!, set };
        set.cards.push(card); this.cards.push(card); this.byId.set(card.id, card);
        const k = normNum(num);
        (this.byNum.get(k) ?? this.byNum.set(k, []).get(k)!).push(card);
        (this.byName.get(n) ?? this.byName.set(n, []).get(n)!).push(card);
      }
      this.sets.push(set);
    }
  }

  /** Ordina le carte più probabili. "Sicura" solo se numero, totale e nome concordano senza rivali. */
  identify(r: Reading, limit = 6): Match[] {
    const nums = parseNumbers(r.bottom), name = plain(r.name), body = plain(r.body ?? ""), words = new Set(r.bottom.toUpperCase().split(/[^A-Z0-9]+/).flatMap((w) => [w, w.replace(/(IT|I?N|T)$/, "")])); // "CRI IT" può uscire attaccato: CRIIT, CRIN
    const hp = [...r.name.matchAll(/(\d{2,3})/g)].map((m) => +m[1]!);
    const noisy = name.length > 160; // foto intera: i nomi di 3-4 lettere si trovano per caso
    const sim = this.names.map((n) => (name && n ? partial(n, name) * (noisy && n.length < 5 ? 0.75 : 1) : 0));
    const pool = new Set<Card>();
    for (const n of nums) for (const c of this.byNum.get(n.num) ?? []) pool.add(c);
    for (let i = 0; i < sim.length; i++) if (sim[i]! >= 0.7) for (const c of this.byName.get(i) ?? []) pool.add(c);
    const attack = new Map<number, number>();
    const out: Match[] = [];
    for (const c of pool) {
      const k = normNum(c.num), why: string[] = [];
      let score = 0, full = false;
      const s = this.names[c.nameId]!.length > 2 ? sim[c.nameId]! : sim[c.nameId]! * 0.6, long = Math.min(1, this.names[c.nameId]!.length / 10);
      for (const n of nums) if (n.num === k) {
        const digits = n.total.replace(/^[A-Z]+/, "");
        full = !!n.total && (+digits === c.set.official || (/^[A-Z]/.test(n.total) && k.startsWith(n.total.replace(/\d+/, "")) && Math.abs(+digits - c.set.cards.length) < 3));
        if (n.guess) { if (full && s >= 0.8) score = Math.max(score, 0.38); else full = false; if (full) break; continue; }
        const promo = !n.total && (/^[A-Z]/.test(k) || /p$/.test(c.set.id));
        score = Math.max(score, full || promo ? 0.45 : 0.14);
        full ||= promo;
        if (full) break;
      }
      if (score) why.push(full ? "numero e totale" : "solo numero");
      if (s > 0.5) { score += 0.4 * s * s + 0.04 * long * s; why.push(`nome ${Math.round(s * 100)}%`); }
      const code = c.set.code.length > 2 && words.has(c.set.code);
      if (code) { score += full ? 0.25 : 0.1; why.push("sigla"); }
      if (c.hp && hp.includes(c.hp)) { score += 0.05; why.push("PS"); }
      if (body && c.attacks.length) {
        let a = 0;
        for (const i of c.attacks) { let v = attack.get(i); if (v === undefined) { v = partial(this.attacks[i]!, body); attack.set(i, v); } a += v > 0.72 ? v : 0; }
        a /= c.attacks.length;
        if (a) { score += 0.22 * a; why.push("attacchi"); }
      }
      if (/[☆★δ]/.test(c.name)) score -= 0.01; // a parità, prima la carta comune
      out.push({ card: c, score, sure: full && ((s >= 0.7 && this.names[c.nameId]!.length > 2) || code), why });
    }
    out.sort((a, b) => b.score - a.score || b.card.set.date.localeCompare(a.card.set.date));
    if (out[0]?.sure && out[1] && out[0].score - out[1].score < 0.06) out[0].sure = false;
    for (const m of out.slice(1)) m.sure = false;
    return out.slice(0, limit).filter((m) => m.score > 0.12);
  }

  /** Ricerca manuale: nome, numero ("6/165"), nome del set, in qualsiasi combinazione. */
  search(q: string, limit = 40): Card[] {
    const nums = parseNumbers(q), terms = plain(q.replace(/\S+\/\S+/g, " ")).split(" ").filter(Boolean);
    const base = nums.length ? nums.flatMap((n) => (this.byNum.get(n.num) ?? []).filter((c) => !n.total || +n.total.replace(/\D/g, "") === c.set.official)) : this.cards;
    const out: Card[] = [];
    if (!nums.length && !terms.length) return out;
    for (let i = base.length - 1; i >= 0 && out.length < limit; i--) {
      const c = base[i]!, hay = ` ${this.names[c.nameId]!} ${plain(c.set.name)} ${normNum(c.num).toLowerCase()} ${c.set.code.toLowerCase()} `;
      if (terms.every((t) => hay.includes(` ${/^\d+$/.test(t) ? +t + " " : t}`))) out.push(c);
    }
    return out;
  }
}
export function imageUrl(c: Card, q: "low" | "high" = "low"): string {
  return `https://assets.tcgdex.net/${c.set.english ? "en" : "it"}/${c.set.serie}/${c.set.id}/${encodeURIComponent(c.num)}/${q}.webp`;
}
