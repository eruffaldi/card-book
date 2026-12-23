-- Raccoglitore carte: tabella, regole di accesso e funzione di scrittura.
-- Incollare tutto nel SQL Editor di Supabase e premere Run. Si può rieseguire senza perdere dati.

create sequence if not exists public.carte_rev;

create table if not exists public.carte (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null check (length(id) between 1 and 160),
  card       text        not null check (length(card) between 1 and 80),
  variant    text        not null check (length(variant) <= 40),
  cond       text        not null check (length(cond) <= 10),
  qty        integer     not null check (qty between 0 and 9999), -- 0 = tolta: serve agli altri dispositivi
  note       text        not null default '' check (length(note) <= 2000),
  added      text        not null default '' check (length(added) <= 40),
  rev        bigint      not null,
  mut        uuid        not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists carte_user_rev on public.carte (user_id, rev);

-- Ognuno vede e cancella solo le proprie righe; si scrive solo con salva_carte.
alter table public.carte enable row level security;
revoke all on public.carte from anon, authenticated;
revoke all on sequence public.carte_rev from anon, authenticated;
grant select, delete on public.carte to authenticated;
drop policy if exists "carte: leggo le mie" on public.carte;
create policy "carte: leggo le mie" on public.carte for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "carte: cancello le mie" on public.carte;
create policy "carte: cancello le mie" on public.carte for delete to authenticated using ((select auth.uid()) = user_id);

-- Accetta una riga solo se il dispositivo partiva dall'ultima revisione; altrimenti restituisce quella attuale.
create or replace function public.salva_carte(righe jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me  uuid := auth.uid();
  r   jsonb;
  cur public.carte;
  yes boolean;
  res jsonb := '[]'::jsonb;
begin
  if me is null then raise exception 'accesso richiesto' using errcode = '42501'; end if;
  if jsonb_typeof(righe) <> 'array' or jsonb_array_length(righe) > 500 then raise exception 'righe non valide' using errcode = '22023'; end if;
  -- Una scrittura alla volta per utente: le revisioni diventano visibili in ordine.
  perform pg_advisory_xact_lock(hashtextextended(me::text, 0));
  for r in select value from jsonb_array_elements(righe) loop
    select * into cur from public.carte c where c.user_id = me and c.id = r->>'id';
    if not found then
      insert into public.carte as c (user_id, id, card, variant, cond, qty, note, added, rev, mut)
      values (me, r->>'id', r->>'card', r->>'variant', r->>'cond', (r->>'qty')::int, coalesce(r->>'note', ''), coalesce(r->>'added', ''), nextval('public.carte_rev'), (r->>'mut')::uuid)
      returning * into cur;
      yes := true;
    elsif cur.mut = (r->>'mut')::uuid then
      yes := true; -- già ricevuta: la risposta precedente si era persa
    elsif cur.rev = (r->>'rev')::bigint then
      update public.carte c set qty = (r->>'qty')::int, note = coalesce(r->>'note', ''), rev = nextval('public.carte_rev'), mut = (r->>'mut')::uuid, updated_at = now()
      where c.user_id = me and c.id = cur.id returning * into cur;
      yes := true;
    else
      yes := false;
    end if;
    res := res || jsonb_build_object('ok', yes, 'row', to_jsonb(cur) - 'user_id' - 'updated_at');
  end loop;
  if (select count(*) from public.carte c where c.user_id = me) > 50000 then raise exception 'troppe carte' using errcode = '54000'; end if;
  return res;
end $$;
revoke all on function public.salva_carte(jsonb) from public, anon;
grant execute on function public.salva_carte(jsonb) to authenticated;
