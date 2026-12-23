/**
 * Persistenza locale prima di tutto. L'app vede solo Store; LocalStore tiene anche ciò che serve
 * a sincronizzare (revisione, ultimo valore concordato col server, modifiche da inviare).
 */
export interface Entry { id: string; card: string; variant: string; cond: string; qty: number; note: string; thumb: string; added: string }
export interface Store {
  readonly durable: boolean;
  all(): Promise<Entry[]>;
  put(e: Entry): Promise<void>;
  remove(id: string): Promise<void>;
  replace(es: Entry[]): Promise<void>;
}
/** Riga come la vede il server. Le foto restano sul dispositivo. */
export interface Remote { id: string; card: string; variant: string; cond: string; qty: number; note: string; added: string; rev: number; mut: string }
export interface Rec extends Entry { rev: number; base: number; baseNote: string; dirty: boolean; mut: string; sent: string }
export const entryId = (card: string, variant: string, cond: string): string => `${card}|${variant}|${cond}`;

export interface RawDb {
  readonly durable: boolean;
  records(): Promise<Partial<Rec>[]>;
  write(put: Rec[], meta?: number, clear?: boolean): Promise<void>;
  cursor(): Promise<number>;
}
export class MemoryDb implements RawDb {
  readonly durable = false;
  private m = new Map<string, Rec>();
  private c = 0;
  async records() { return [...this.m.values()].map((r) => ({ ...r })); }
  async cursor() { return this.c; }
  async write(put: Rec[], meta?: number, clear = false) { if (clear) this.m.clear(); for (const r of put) this.m.set(r.id, { ...r }); if (meta !== undefined) this.c = meta; }
}
export class IdbDb implements RawDb {
  readonly durable = true;
  private constructor(private readonly db: IDBDatabase) {}
  static open(name: string): Promise<IdbDb> {
    return new Promise((ok, ko) => {
      const r = indexedDB.open(name, 2);
      r.onupgradeneeded = () => { for (const [s, o] of [["entries", { keyPath: "id" }], ["meta", {}]] as const) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, o); };
      r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(new IdbDb(r.result)); };
      r.onerror = () => ko(r.error);
      r.onblocked = () => ko(new Error("Chiudi le altre schede dell'app e riprova"));
    });
  }
  private tx<T>(mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
    return new Promise((ok, ko) => {
      const t = this.db.transaction(["entries", "meta"], mode), r = fn(t);
      t.oncomplete = () => ok(r ? r.result : undefined);
      t.onerror = t.onabort = () => ko(t.error);
    });
  }
  async records() { return (await this.tx<Partial<Rec>[]>("readonly", (t) => t.objectStore("entries").getAll())) ?? []; }
  async cursor() { return (await this.tx<number>("readonly", (t) => t.objectStore("meta").get("cursor"))) ?? 0; }
  async write(put: Rec[], meta?: number, clear = false) {
    await this.tx("readwrite", (t) => { const s = t.objectStore("entries"); if (clear) s.clear(); for (const r of put) s.put(r); if (meta !== undefined) t.objectStore("meta").put(meta, "cursor"); });
  }
}

export class LocalStore implements Store {
  onchange: () => void = () => undefined;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly db: RawDb, readonly name: string) {}
  static async open(name: string): Promise<LocalStore> {
    try { return new LocalStore(await IdbDb.open(name), name); } catch (e) { console.error(e); return new LocalStore(new MemoryDb(), name); }
  }
  get durable() { return this.db.durable; }
  /** Letture e scritture in fila, anche fra schede diverse: nessuna modifica si perde durante la sincronizzazione. */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => (typeof navigator !== "undefined" && navigator.locks ? navigator.locks.request(`db:${this.name}`, fn) : fn()) as Promise<T>;
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }
  private async map(): Promise<Map<string, Rec>> {
    return new Map((await this.db.records()).map((r) => [r.id!, { rev: 0, base: 0, baseNote: "", dirty: true, mut: crypto.randomUUID(), sent: "", ...r } as Rec]));
  }
  private edit(old: Rec | undefined, e: Entry): Rec {
    return { rev: 0, base: 0, baseNote: "", sent: "", ...old, id: e.id, card: e.card, variant: e.variant, cond: e.cond, qty: e.qty, note: e.note, thumb: e.thumb, added: e.added, dirty: true, mut: crypto.randomUUID() };
  }
  async all(): Promise<Entry[]> {
    return this.locked(async () => [...(await this.map()).values()].filter((r) => r.qty > 0).map(({ id, card, variant, cond, qty, note, thumb, added }) => ({ id, card, variant, cond, qty, note, thumb, added })));
  }
  async put(e: Entry) { await this.locked(async () => this.db.write([this.edit((await this.map()).get(e.id), e)])); this.onchange(); }
  /** Una carta tolta resta come riga a zero, così anche gli altri dispositivi la tolgono. */
  async remove(id: string) { await this.locked(async () => { const r = (await this.map()).get(id); if (r) await this.db.write([this.edit(r, { ...r, qty: 0, thumb: "" })]); }); this.onchange(); }
  async replace(es: Entry[]) {
    await this.locked(async () => { const m = await this.map(), keep = new Set(es.map((e) => e.id)); await this.db.write([...[...m.values()].filter((r) => !keep.has(r.id) && r.qty > 0).map((r) => this.edit(r, { ...r, qty: 0, thumb: "" })), ...es.map((e) => this.edit(m.get(e.id), e))]); });
    this.onchange();
  }
  /** Somma le carte di un'altra raccolta a questa. */
  async absorb(es: Entry[]) {
    await this.locked(async () => { const m = await this.map(); await this.db.write(es.map((e) => { const o = m.get(e.id); return this.edit(o, o && o.qty > 0 ? merge(o, e) : e); })); });
    this.onchange();
  }
  async clear() { await this.locked(() => this.db.write([], 0, true)); }
  cursor() { return this.db.cursor(); }
  async pendingCount() { return this.locked(async () => [...(await this.map()).values()].filter((r) => r.dirty).length); }

  /** Righe da inviare; ricorda quale modifica parte, per riconoscerla se la risposta si perde. */
  async outgoing(max: number): Promise<Remote[]> {
    return this.locked(async () => {
      const rs = [...(await this.map()).values()].filter((r) => r.dirty).slice(0, max).map((r) => ({ ...r, sent: r.mut }));
      if (rs.length) await this.db.write(rs);
      return rs.map(({ id, card, variant, cond, qty, note, added, rev, mut }) => ({ id, card, variant, cond, qty, note, added, rev, mut }));
    });
  }
  /** Applica righe del server unendole alle modifiche locali non ancora inviate. Dice se è cambiato qualcosa da mostrare. */
  async incoming(rows: Remote[], cursor?: number): Promise<boolean> {
    return this.locked(async () => {
      const m = await this.map(), out: Rec[] = [];
      let changed = false;
      for (const r of rows) {
        const l = m.get(r.id), n = reconcile(l, r);
        if (!n) continue;
        if ((l?.qty ?? 0) !== n.qty || (l?.note ?? "") !== n.note) changed = true;
        out.push(n); m.set(n.id, n);
      }
      if (out.length || cursor !== undefined) await this.db.write(out, cursor);
      return changed;
    });
  }
}

/**
 * Unione a tre vie. Le quantità sono contatori: si riapplica la differenza locale al valore del server,
 * così una copia aggiunta sul telefono e una sul PC fanno due, non una.
 */
export function reconcile(l: Rec | undefined, r: Remote): Rec | null {
  const synced = { rev: r.rev, base: r.qty, baseNote: r.note };
  if (!l) return { ...r, thumb: "", ...synced, dirty: false, sent: "" };
  if (r.rev <= l.rev) return null;
  if (!l.dirty || l.mut === r.mut) return { ...l, ...synced, qty: r.qty, note: r.note, added: r.added || l.added, mut: r.mut, dirty: false, sent: "" };
  if (l.sent === r.mut) return { ...l, ...synced, sent: "" }; // il mio invio era arrivato; intanto ho modificato ancora
  return { ...l, ...synced, qty: Math.max(0, Math.min(9999, r.qty + l.qty - l.base)), note: l.note !== l.baseNote ? l.note : r.note, mut: crypto.randomUUID(), sent: "" };
}

/** Unisce una scansione alle copie già presenti con stessa carta, versione e stato. */
export function merge(old: Entry | undefined, add: Entry): Entry {
  return old ? { ...old, qty: old.qty + add.qty, thumb: old.thumb || add.thumb, note: old.note || add.note } : add;
}

/** Valida un backup: rifiuta file estranei, scarta righe malformate. */
export function parseBackup(text: string, known: (card: string) => boolean): { entries: Entry[]; skipped: number } {
  const j = JSON.parse(text) as { app?: string; entries?: unknown[] };
  if (j?.app !== "raccoglitore-carte" || !Array.isArray(j.entries)) throw new Error("Il file non è un backup del raccoglitore");
  const map = new Map<string, Entry>();
  let skipped = 0;
  for (const x of j.entries as Partial<Entry>[]) {
    const qty = Number(x?.qty);
    if (!x || typeof x.card !== "string" || !known(x.card) || !Number.isInteger(qty) || qty < 1) { skipped++; continue; }
    const variant = String(x.variant ?? "Normale"), cond = String(x.cond ?? "NM"), id = entryId(x.card, variant, cond);
    const thumb = typeof x.thumb === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(x.thumb) ? x.thumb : "";
    map.set(id, merge(map.get(id), { id, card: x.card, variant, cond, qty, note: String(x.note ?? ""), thumb, added: String(x.added ?? "") }));
  }
  return { entries: [...map.values()], skipped };
}
export const csvCell = (v: string | number): string => {
  let s = String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // evita che Excel la esegua come formula
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
