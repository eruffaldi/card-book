/** Account Google e sincronizzazione con Supabase. L'app funziona anche senza: tutto passa prima dal LocalStore. */
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import type { LocalStore, Remote } from "./store";

export interface CloudConfig { url: string; key: string }
/** Legge la configurazione della pagina. Vuota = solo locale. Rifiuta le chiavi segrete: finirebbero in mano a tutti. */
export function readConfig(text: string): CloudConfig | null {
  const c = JSON.parse(text || "{}") as Partial<CloudConfig>, url = (c.url ?? "").trim().replace(/\/+$/, ""), key = (c.key ?? "").trim();
  if (!url && !key) return null;
  if (!/^https:\/\/[^/]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) throw new Error("l'indirizzo di Supabase non è valido");
  if (!key) throw new Error("manca la chiave pubblica di Supabase");
  let role = "";
  if (key.split(".").length === 3) try { role = (JSON.parse(atob(key.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { role?: string }).role ?? ""; } catch { /* non è un JWT */ }
  if (key.startsWith("sb_secret_") || role === "service_role") throw new Error("nella pagina c'è una chiave segreta di Supabase: revocala e usa quella pubblica (sb_publishable_…)");
  return { url, key };
}
/** Trasporto minimo usato dalla sincronizzazione: separato per poterlo provare senza rete. */
export interface Wire { pull(after: number, limit: number): Promise<Remote[]>; push(rows: Remote[]): Promise<{ ok: boolean; row: Remote }[]> }

/** Riceve le novità, invia le modifiche, e ripete se nel frattempo un altro dispositivo ha scritto. */
export async function syncStore(s: LocalStore, w: Wire, page = 1000, batch = 200): Promise<boolean> {
  let changed = false, cur = await s.cursor();
  for (;;) {
    const rows = await w.pull(cur, page);
    if (rows.length) { cur = rows[rows.length - 1]!.rev; changed = (await s.incoming(rows, cur)) || changed; }
    if (rows.length < page) break;
  }
  for (let round = 0; round < 500; round++) {
    const out = await s.outgoing(batch);
    if (!out.length) return changed;
    changed = (await s.incoming((await w.push(out)).map((r) => r.row))) || changed;
  }
  throw new Error("la sincronizzazione non si assesta");
}

export class Cloud implements Wire {
  private readonly db: SupabaseClient;
  user: User | null = null;
  constructor(cfg: CloudConfig) {
    this.db = createClient(cfg.url, cfg.key, { auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } });
  }
  /** Completa un eventuale ritorno da Google e riprende la sessione salvata. */
  async start(on: (u: User | null) => void): Promise<User | null> {
    const { data, error } = await this.db.auth.getSession();
    if (error) console.error(error);
    this.user = data.session?.user ?? null;
    // Le chiamate a Supabase dentro questo evento lo bloccherebbero: si esce subito.
    this.db.auth.onAuthStateChange((ev, ses) => { if (ev === "SIGNED_OUT" || ev === "SIGNED_IN") setTimeout(() => { const u = ses?.user ?? null; if (u?.id !== this.user?.id) { this.user = u; on(u); } }); });
    return this.user;
  }
  async signIn(): Promise<void> {
    const { error } = await this.db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } } });
    if (error) throw error;
  }
  async signOut(): Promise<void> { this.user = null; const { error } = await this.db.auth.signOut({ scope: "local" }); if (error) console.error(error); }
  async pull(after: number, limit: number): Promise<Remote[]> {
    const { data, error } = await this.db.from("carte").select("id,card,variant,cond,qty,note,added,rev,mut").gt("rev", after).order("rev").limit(limit);
    if (error) throw new Error(error.message);
    return data as Remote[];
  }
  async push(rows: Remote[]) {
    const { data, error } = await this.db.rpc("salva_carte", { righe: rows });
    if (error) throw new Error(error.message);
    return data as { ok: boolean; row: Remote }[];
  }
  async wipe(): Promise<void> {
    const { error } = await this.db.from("carte").delete().eq("user_id", this.user!.id);
    if (error) throw new Error(error.message);
  }
}
