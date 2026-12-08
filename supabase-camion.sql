-- Appli Camion : à exécuter UNE fois dans Supabase > SQL Editor.
-- Les articles du camion vont dans la table budget_docs déjà créée pour Budget (coll = 'camion').

-- 1) Les téléphones abonnés au rappel du matin
create table if not exists public.camion_push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.camion_push_subs enable row level security;
drop policy if exists "camion abonnements: lecture" on public.camion_push_subs;
drop policy if exists "camion abonnements: ajout" on public.camion_push_subs;
drop policy if exists "camion abonnements: modification" on public.camion_push_subs;
drop policy if exists "camion abonnements: suppression" on public.camion_push_subs;
create policy "camion abonnements: lecture" on public.camion_push_subs for select using (auth.uid() = user_id);
create policy "camion abonnements: ajout" on public.camion_push_subs for insert with check (auth.uid() = user_id);
create policy "camion abonnements: modification" on public.camion_push_subs for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "camion abonnements: suppression" on public.camion_push_subs for delete using (auth.uid() = user_id);
grant select, insert, update, delete on public.camion_push_subs to authenticated;

-- 2) Réglages privés du rappel (remplis tout seuls par la fonction, invisibles depuis l'appli)
create table if not exists public.camion_push_config (
  id int primary key default 1,
  public_key text,
  private_key text,
  cron_token text
);
alter table public.camion_push_config enable row level security;
revoke all on public.camion_push_config from anon, authenticated;

-- 3) Le réveil : lundi au vendredi, 6h45 heure de Paris (deux lignes pour l'heure d'hiver et l'heure d'été)
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule(jobname) from cron.job where jobname in ('camion-rappel-hiver','camion-rappel-ete');
select cron.schedule('camion-rappel-hiver', '45 5 * * 1-5', $$
  select net.http_post(
    url := 'https://oazgpzpjdtpekgpyqtnr.supabase.co/functions/v1/Camion-rappel?action=cron',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-token',(select cron_token from public.camion_push_config where id = 1)),
    body := '{}'::jsonb
  );
$$);
select cron.schedule('camion-rappel-ete', '45 4 * * 1-5', $$
  select net.http_post(
    url := 'https://oazgpzpjdtpekgpyqtnr.supabase.co/functions/v1/Camion-rappel?action=cron',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-token',(select cron_token from public.camion_push_config where id = 1)),
    body := '{}'::jsonb
  );
$$);
