/** Catalogo offline e abbinamento fra testo letto sulla carta e carte note. */
export interface SetInfo { id: string; name: string; serie: string; serieName: string; official: number; date: string; code: string; english: boolean; cards: Card[] }
export interface Card { id: string; num: string; name: string; nameId: number; rarity: string; hp: number; kind: "Pokémon" | "Allenatore" | "Energia"; types: string[]; attacks: number[]; dex: number; illustrator: string; set: SetInfo }
interface Raw { v: number; date: string; names: string[]; rarities: string[]; types: string[]; attacks: string[]; illustrators: string[]; sets: { i: string; n: string; s: string; sn: string; o: number; d: string; a: string; e: number; c: [string, number, number, number, number | number[], number[], number, number][] }[] }
/** `tag`: solo il numero, letto nel suo punto esatto. Alcune carte (energie, promo) non stampano il totale. */
export interface Reading { name: string; bottom: string; body?: string; tag?: string }
/** `likely`: indizi indipendenti concordano, si può proporre. `name`: il nome è chiaro ma non quale stampa, sceglie l'utente. */
export interface Match { card: Card; score: number; sure: boolean; level: "likely" | "name"; why: string[] }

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

/** Carta trovata dal disegno, con la somiglianza (0..1). */
export interface Seen { card: Card; sim: number }
/** Soglie tarate su foto vere rovinate apposta: le carte sbagliate restano sotto 0,45 con poco distacco. */
const SEEN = 0.45, STRONG = 0.52, LEAD = 0.1;
/** Senza un nome leggibile il disegno propone solo con somiglianza e distacco molto alti: la carta potrebbe mancare dall'indice. */
const ALONE = 0.7, ALONE_LEAD = 0.2;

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

  /** Restituisce solo carte con indizi solidi: meglio nessuna proposta che una sbagliata. "Sicura" solo se numero, totale e nome concordano senza rivali. */
  identify(r: Reading, limit = 8): Match[] {
    const nums = parseNumbers(r.bottom), name = plain(r.name), body = plain(r.body ?? "");
    // La sigla vale solo se precede il numero, come sulla carta: "PRE" o "SIT" isolati nel testo sono parole qualunque.
    const words = new Set<string>();
    for (const m of r.bottom.toUpperCase().matchAll(/([A-Z\d]{3,7})(?:[^A-Z\d\n]{1,3}[A-Z]{1,2})?[^A-Z\d\n]{0,4}[\dO]{2,3}(?![A-Z\d])/g)) for (const w of [m[1]!, m[1]!.replace(/(IT|I?N|T|I)$/, "")]) words.add(w); // "CRI IT" può uscire attaccato: CRIIT, CRIN
    const bare = /^\W*(?:[A-Z]{3,5}\W*(?:[A-Z]{1,2}\W+)?)?([\dO]{3})(?![\dA-Z/])/.exec((r.tag ?? "").toUpperCase()), only = bare && !(r.tag ?? "").includes("/") ? normNum(bare[1]!.replace(/O/g, "0")) : "";
    if (only) for (const st of this.sets) if (st.code.length > 2 && words.has(st.code)) for (const c of st.cards) if (normNum(c.num) === only) nums.push({ num: only, total: String(st.official) });
    const hp = [...r.name.matchAll(/(\d{2,3})/g)].map((m) => +m[1]!);
    const noisy = name.length > 160; // foto intera: i nomi di 3-4 lettere si trovano per caso
    const sim = this.names.map((n) => (name && n ? partial(n, name) * (noisy && n.length < 5 ? 0.75 : 1) : 0));
    // Se si legge "Charizard-ex", "Charizard" da solo non è in gara; lo stesso per Mew dentro Mewtwo.
    const strong = sim.flatMap((v, i) => (v >= 0.85 ? [i] : []));
    for (const i of strong) if (strong.some((j) => this.names[j]!.length > this.names[i]!.length && this.names[j]!.includes(this.names[i]!) && sim[j]! >= sim[i]! - 0.05)) sim[i]! *= 0.8;
    const pool = new Set<Card>();
    for (const n of nums) for (const c of this.byNum.get(n.num) ?? []) pool.add(c);
    for (let i = 0; i < sim.length; i++) if (sim[i]! >= 0.7) for (const c of this.byName.get(i) ?? []) pool.add(c);
    const attack = new Map<number, number>();
    const out: (Match & { hp: boolean; att: number })[] = [];
    for (const c of pool) {
      const k = normNum(c.num), why: string[] = [];
      let score = 0, full = false, att = 0;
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
      const ps = c.hp > 0 && hp.includes(c.hp);
      if (ps) { score += 0.05; why.push("PS"); }
      if (body && c.attacks.length) {
        let a = 0;
        for (const i of c.attacks) { let v = attack.get(i); if (v === undefined) { v = partial(this.attacks[i]!, body); attack.set(i, v); } a += v > 0.72 ? v : 0; }
        a /= c.attacks.length; att = a;
        if (a) { score += 0.22 * a; why.push("attacchi"); }
      }
      if (/[☆★δ]/.test(c.name)) score -= 0.01; // a parità, prima la carta comune
      const len = this.names[c.nameId]!.length, clear = noisy ? s >= 0.85 && len > 3 && (ps || att > 0 || code) : s >= 0.85 && (len > 5 || ((len > 3 || s === 1) && len > 2 && (ps || code)));
      const likely = (full && (s >= 0.55 || code || (ps && att > 0.5))) || (clear && code && score > 0.6);
      if (likely || clear) out.push({ card: c, score, sure: full && ((s >= 0.7 && len > 2) || code), level: likely ? "likely" : "name", why, hp: ps, att });
    }
    out.sort((a, b) => b.score - a.score || b.card.set.date.localeCompare(a.card.set.date));
    // "Charizard" 6/165 e "Charizard-ex" 6/165 esistono entrambe: se il suffisso può essersi perso, servono PS o sigla.
    const top = out[0];
    if (top?.sure && !top.hp && !top.why.includes("sigla")) {
      const mine = this.names[top.card.nameId]!, k = normNum(top.card.num);
      if ((this.byNum.get(k) ?? []).some((c) => c !== top.card && c.set.official === top.card.set.official && this.names[c.nameId]!.length > mine.length && this.names[c.nameId]!.includes(mine))) top.sure = false;
    }
    if (out[0]?.sure && out[1] && out[0].score - out[1].score < 0.06) out[0].sure = false;
    for (const m of out.slice(1)) m.sure = false;
    let keep = out.filter((m) => m.level === "likely");
    if (keep.length) keep = keep.filter((m) => m.score > keep[0]!.score - 0.2);
    else if (out[0]) {
      // Solo il nome: le stampe di quel nome, ristrette con PS e attacchi quando si leggono.
      const nameId = out[0].card.nameId;
      keep = out.filter((m) => m.card.nameId === nameId);
      for (const test of [(m: { hp: boolean }) => m.hp, (m: { att: number }) => m.att > 0.5] as ((m: { hp: boolean; att: number }) => boolean)[]) if (keep.some(test)) keep = keep.filter(test);
      if (keep.length === 1 && keep[0]!.hp && keep[0]!.att > 0.5) keep[0]!.level = "likely";
    }
    return keep.slice(0, limit).map(({ card, score, sure, level, why }) => ({ card, score, sure, level, why }));
  }

  /**
   * Riconosce dal solo codice stampato, senza vedere il resto della carta. `texts`: letture indipendenti dello stesso angolo.
   * Nome e disegno non possono smentire una cifra sbagliata, quindi il numero deve uscire uguale da più letture:
   * tre per la certezza, due per una proposta, e nessun altro numero valido in concorrenza.
   */
  byCode(texts: string[], limit = 8): Match[] {
    const votes = new Map<string, { cards: Set<Card>; n: number }>(), codes = new Map<string, number>();
    const vote = (key: string, cards: Card[], seen: Set<string>) => { if (!cards.length || seen.has(key)) return; seen.add(key); const v = votes.get(key) ?? { cards: new Set<Card>(), n: 0 }; for (const c of cards) v.cards.add(c); v.n++; votes.set(key, v); };
    for (const raw of texts) {
      // Il bordo chiaro attorno alle cifre si legge a volte come 1, la barra come 7/: con tre cifre per parte non c'è ambiguità.
      const t = raw.replace(/(?<!\d)(\d{3})7?\s?\/\s?(\d{3})[1l\])}|]*(?!\d)/g, "$1/$2 ");
      const seen = new Set<string>(), up = t.toUpperCase(), here = new Set<string>();
      for (const w of up.split(/[^A-Z0-9]+/)) for (const x of [w, w.replace(/(IT|I?N|T|I)$/, "")]) if (x.length > 2 && this.sets.some((s) => s.code === x)) here.add(x);
      for (const x of here) codes.set(x, (codes.get(x) ?? 0) + 1);
      for (const n of parseNumbers(t)) if (!n.guess && n.total) {
        const total = +n.total.replace(/^[A-Z]+/, "");
        vote(`${n.num}/${n.total}`, (this.byNum.get(n.num) ?? []).filter((c) => total === c.set.official || (/^[A-Z]/.test(n.total) && n.num.startsWith(n.total.replace(/\d+/, "")) && Math.abs(total - c.set.cards.length) < 3)), seen);
      }
      // Energie e promo non stampano il totale: sigla e tre cifre, vicine fra loro.
      for (const m of up.matchAll(/([A-Z\d]{3,7})(?:[^A-Z\d\n]{1,3}[A-Z]{1,2})?[^A-Z\d\n/]{0,4}(\d{3})(?![\dA-Z]|\s*\/)/g)) for (const x of new Set([m[1]!, m[1]!.replace(/(IT|I?N|T|I)$/, "")])) if (x.length > 2) {
        const cards = this.sets.filter((s) => s.code === x).flatMap((s) => s.cards.filter((c) => normNum(c.num) === normNum(m[2]!)));
        vote(`${x} ${normNum(m[2]!)}`, cards, seen);
      }
      for (const m of up.matchAll(/(?<![A-Z\d])(SWSH|SM|XY|BW|SVP|HGSS|DP)\s?(\d{2,3})(?![\d/])/g)) vote(`${m[1]}${m[2]}`, this.byNum.get(normNum(m[1]! + m[2]!)) ?? [], seen);
    }
    const rank = [...votes.entries()].sort((a, b) => b[1].n - a[1].n), [first, second] = rank;
    if (!first || first[1].n < 2 || (second && second[1].n >= first[1].n)) return [];
    const [key, { cards, n }] = first, all = [...cards], best = Math.max(0, ...codes.values());
    const named = all.filter((c) => codes.get(c.set.code) === best && best > 0 && c.set.code.length > 2), pool = named.length ? named : all;
    if (pool.length > limit) return [];
    // La sigla e il totale si controllano a vicenda. Senza sigla, un numero che vale per una sola carta deve uscire quattro volte.
    const one = pool.length === 1, sure = one && n >= (named.length ? 3 : 4) && !(second && second[1].n * 3 > n);
    return pool.sort((a, b) => b.set.date.localeCompare(a.set.date)).map((card) => ({ card, score: Math.min(1, n / 4), sure, level: one ? "likely" : "name", why: [`codice ${key}`, `${n} letture`, ...(named.length ? ["sigla"] : [])] }));
  }

  /** Distacco fra il nome più somigliante e il primo nome diverso. */
  private lead(seen: Seen[]): number { return seen[0]!.sim - (seen.find((s) => s.card.nameId !== seen[0]!.card.nameId)?.sim ?? 0); }
  /** Il disegno indica con chiarezza un nome solo. */
  clear(seen: Seen[] | null | undefined): boolean { return !!seen?.[0] && seen[0].sim >= STRONG && this.lead(seen) >= LEAD; }

  /**
   * Unisce testo e disegno, che sono indizi indipendenti. Il disegno da solo non dà mai certezza: le ristampe hanno
   * lo stesso disegno e alcune carte non hanno immagine nell'indice. La certezza richiede il numero stampato.
   */
  fuse(text: Match[], r: Reading, seen: Seen[] | null | undefined, indexed: (c: Card) => boolean = () => true): Match[] {
    const top = seen?.[0], lead = text[0];
    if (!top || top.sim < SEEN) return text;
    const clear = this.clear(seen);
    if (lead?.sure) {
      if (clear && indexed(lead.card) && lead.card.nameId !== top.card.nameId && !seen!.some((s) => s.card === lead.card && s.sim > top.sim - LEAD)) return text.map((m) => ({ ...m, sure: false, why: [...m.why, "il disegno dice altro"] }));
      return text;
    }
    const near = seen!.filter((s) => s.sim >= Math.max(SEEN, top.sim - 0.15)), nums = parseNumbers(`${r.tag ?? ""} \n ${r.bottom}`).filter((n) => !n.guess);
    const bare = /^\D*(\d{3})\D*$/.exec(r.tag ?? "")?.[1], name = plain(r.name);
    // "Beedrill" non conferma "Beedrill V": fra nomi con la stessa prima parola vale quello che torna meglio.
    const says = (c: Card) => {
      if (name.length < 3) return false;
      const own = this.names[c.nameId]!, fit = partial(own, name), head = own.split(" ")[0]!;
      return fit >= 0.8 && !this.names.some((n) => n !== own && n.split(" ")[0] === head && (n.length < own.length ? partial(n, name) > fit + 0.03 : partial(n, name) >= fit && n.includes(own)));
    };
    const hit = near.filter(({ card: c }) => nums.some((n) => n.num === normNum(c.num) && !!n.total && +n.total.replace(/^[A-Z]+/, "") === c.set.official) && (says(c) || (c.nameId === top.card.nameId && clear)));
    const make = (s: Seen, sure: boolean, level: Match["level"], why: string): Match => ({ card: s.card, score: s.sim, sure, level, why: [`disegno ${Math.round(s.sim * 100)}%`, why] });
    if (hit.length === 1) return [make(hit[0]!, true, "likely", "numero e totale"), ...near.filter((s) => s !== hit[0]).slice(0, 4).map((s) => make(s, false, "name", ""))];
    // Le energie si somigliano tutte e molte mancano dall'indice: per loro serve il numero.
    if (!clear || top.card.kind === "Energia") return text;
    const named = says(top.card);
    if (!named && (top.sim < ALONE || this.lead(seen!) < ALONE_LEAD)) return text;
    const same = seen!.filter((s) => s.card.nameId === top.card.nameId && s.sim >= SEEN), rest = same.filter((s) => s.sim < top.sim - 0.08);
    const alone = same.length - rest.length === 1;
    // Una ristampa senza immagine con lo stesso nome e numero toglierebbe la certezza.
    const digits = !!bare && normNum(bare) === normNum(top.card.num) && !this.cards.some((c) => c !== top.card && c.nameId === top.card.nameId && normNum(c.num) === normNum(top.card.num) && !indexed(c));
    if (digits && named && alone) return [make(top, true, "likely", "numero e nome")];
    // Un numero letto bene che appartiene a un'altra carta dello stesso nome vince sul disegno.
    if (lead?.level === "likely") return text;
    return same.slice(0, 6).map((s) => make(s, false, alone ? "likely" : "name", named ? "nome" : ""));
  }

  /** Quanto il testo assomiglia al miglior nome del catalogo (da 5 lettere in su: i più corti escono per caso). */
  nameFit(text: string): number { const t = plain(text); let best = 0; if (t.length > 3) for (const n of this.names) if (n.length > 4) { const v = partial(n, t); if (v > best) best = v; } return best; }

  /** Sigla di un'espansione conosciuta, se il testo ne contiene una. */
  knownCode(text: string): string { for (const w of text.toUpperCase().split(/[^A-Z0-9]+/)) for (const x of [w, w.replace(/(IT|I?N|T|I)$/, "")]) if (x.length > 2 && this.sets.some((s) => s.code === x)) return x; return ""; }

  /** Numero letto con un totale che esiste davvero: utile per avviare la ricerca a mano. */
  hint(text: string): string { const n = parseNumbers(text).find((x) => !x.guess && x.total && this.sets.some((s) => s.official === +x.total.replace(/\D/g, ""))); return n ? `${n.num}/${n.total}` : ""; }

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
