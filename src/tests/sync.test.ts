/** Prove della sincronizzazione contro lo schema SQL vero, eseguito da un Postgres locale (PGlite) con i ruoli di Supabase. */
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { readConfig, syncStore, type Wire } from "../cloud";
import { LocalStore, MemoryDb, type Entry, type Remote } from "../store";

const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b", db = new PGlite();
const sql = readFileSync(new URL("../../supabase/schema.sql", import.meta.url), "utf8");
before(async () => {
  await db.exec(`create role anon; create role authenticated; create schema auth; grant usage on schema auth, public to anon, authenticated; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    insert into auth.users values ('${A}'), ('${B}');`);
  await db.exec(sql); await db.exec(sql); // rieseguibile
});
const as = <T>(uid: string, q: string, p: unknown[] = [], role = "authenticated") => db.transaction(async (t) => { await t.exec(`set local role ${role}; set local request.jwt.claim.sub = '${uid}'`); return (await t.query<T>(q, p)).rows; });
const wire = (uid: string): Wire => ({
  pull: (after, limit) => as<Remote>(uid, "select id,card,variant,cond,qty,note,added,rev::int as rev,mut from public.carte where rev > $1 order by rev limit $2", [after, limit]),
  push: async (rows) => (await as<{ r: { ok: boolean; row: Remote }[] }>(uid, "select public.salva_carte($1::jsonb) as r", [JSON.stringify(rows)]))[0]!.r,
});
let k = 0;
const card = (id: string, o: Partial<Entry> = {}): Entry => ({ id, card: "sv03.5-006", variant: "Holo", cond: "NM", qty: 1, note: "", thumb: "", added: "2026-12-23", ...o });
const dev = () => new LocalStore(new MemoryDb(), `d${++k}`), get = async (s: LocalStore, id: string) => (await s.all()).find((e) => e.id === id);

test("SSR-401 una carta passa da un dispositivo all'altro, la foto resta dov'è", async () => { const p = dev(), q = dev(); await p.put(card("a1", { thumb: "foto" })); await syncStore(p, wire(A)); assert.equal(await syncStore(q, wire(A)), true); assert.deepEqual(await get(q, "a1"), card("a1")); assert.equal((await get(p, "a1"))!.thumb, "foto"); assert.equal(await p.pendingCount(), 0); });
test("SSR-402 copie aggiunte senza rete su due dispositivi si sommano", async () => {
  const p = dev(), q = dev(); await p.put(card("a2")); await syncStore(p, wire(A)); await syncStore(q, wire(A));
  await p.put(card("a2", { qty: 2 })); await q.put(card("a2", { qty: 3, note: "dal PC" }));
  await syncStore(p, wire(A)); await syncStore(q, wire(A)); await syncStore(p, wire(A));
  for (const s of [p, q]) assert.deepEqual([(await get(s, "a2"))!.qty, (await get(s, "a2"))!.note], [4, "dal PC"]);
});
test("SSR-403 la stessa carta nuova su due dispositivi conta due", async () => { const p = dev(), q = dev(); await p.put(card("a3")); await q.put(card("a3")); await syncStore(p, wire(A)); await syncStore(q, wire(A)); assert.equal((await get(q, "a3"))!.qty, 2); });
test("SSR-404 una carta tolta sparisce ovunque e si può riaggiungere", async () => { const p = dev(), q = dev(); await p.put(card("a4")); await syncStore(p, wire(A)); await syncStore(q, wire(A)); await q.remove("a4"); await syncStore(q, wire(A)); await syncStore(p, wire(A)); assert.equal(await get(p, "a4"), undefined); await p.put(card("a4")); await syncStore(p, wire(A)); await syncStore(q, wire(A)); assert.equal((await get(q, "a4"))!.qty, 1); });
test("SSR-405 una risposta persa non raddoppia le copie", async () => {
  const p = dev(), w = wire(A); await p.put(card("a5"));
  await assert.rejects(syncStore(p, { ...w, push: async (r) => { await w.push(r); throw new Error("rete"); } }));
  await p.put(card("a5", { qty: 2 })); await syncStore(p, w); assert.equal((await get(p, "a5"))!.qty, 2);
  assert.equal((await as<{ qty: number }>(A, "select qty from public.carte where id='a5'"))[0]!.qty, 2);
});
test("SSR-406 una modifica fatta durante l'invio non si perde", async () => { const p = dev(), q = dev(), w = wire(A); await p.put(card("a6")); let once = true; await syncStore(p, { ...w, push: async (r) => { const x = await w.push(r); if (once) { once = false; await p.put(card("a6", { qty: 5 })); } return x; } }); await syncStore(q, w); assert.equal((await get(q, "a6"))!.qty, 5); });
test("SSR-407 raccolte grandi, a pagine e a blocchi", async () => { const p = dev(), q = dev(); await p.absorb(Array.from({ length: 1230 }, (_, i) => card(`g${i}`))); await syncStore(p, wire(B)); await syncStore(q, wire(B)); assert.equal((await q.all()).length, 1230); });
test("SSR-408 un utente non legge, non scrive e non cancella le carte altrui", async () => {
  assert.equal((await as(B, "select 1 from public.carte where id='a1'")).length, 0);
  await as(B, "delete from public.carte where id='a1'"); assert.equal((await as(A, "select 1 from public.carte where id='a1'")).length, 1);
  await assert.rejects(as(B, "update public.carte set qty=9")); await assert.rejects(as(B, `insert into public.carte(user_id,id,card,variant,cond,qty,rev,mut) values('${A}','z','z','z','z',1,1,'${A}')`));
  await assert.rejects(as("", "select * from public.carte", [], "anon")); await assert.rejects(as("", "select public.salva_carte('[]')", [], "anon")); await assert.rejects(as("", "select public.salva_carte('[]')"));
});
test("SSR-409 il server rifiuta valori fuori limite", async () => { await assert.rejects(wire(A).push([{ ...card("n"), qty: -1, rev: 0, mut: A }])); });
test("SSR-410 configurazione: vuota, valida, chiave segreta", () => {
  assert.equal(readConfig('{"url":"","key":""}'), null);
  assert.deepEqual(readConfig('{"url":"https://abc.supabase.co/","key":"sb_publishable_x"}'), { url: "https://abc.supabase.co", key: "sb_publishable_x" });
  assert.throws(() => readConfig('{"url":"https://abc.supabase.co","key":"sb_secret_x"}'), /segreta/);
  assert.throws(() => readConfig(JSON.stringify({ url: "https://abc.supabase.co", key: `a.${btoa('{"role":"service_role"}')}.c` })), /segreta/);
  assert.throws(() => readConfig('{"url":"http://abc.it","key":"k"}'));
});
