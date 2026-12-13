begin;
create extension if not exists pg_net with schema extensions;
alter table public.ops_push_devices
  add column if not exists shift_alerts boolean not null default true,
  add column if not exists shift_digest boolean not null default true;

create table if not exists public.pm_shift_runs (
  id uuid primary key default gen_random_uuid(),
  slot text unique not null, ticket text unique not null,
  created_at timestamptz not null default now(), finished_at timestamptz,
  kind text not null check (kind in ('scan','probe')),
  probe_hash text, status text not null default 'queued' check (status in ('queued','running','ok','failed')),
  issue_count integer, accepted integer, failures integer, problem text,
  check ((kind='probe') = (probe_hash is not null))
);
create table if not exists public.pm_shift_receipts (
  device text not null, day date not null, digest boolean not null default false,
  delivered text[] not null default '{}', primary key (device,day)
);
alter table public.pm_shift_runs enable row level security;
alter table public.pm_shift_receipts enable row level security;
revoke all on public.pm_shift_runs,public.pm_shift_receipts from public,anon,authenticated,service_role;
grant select,update on public.pm_shift_runs to service_role;
grant select,insert,update on public.pm_shift_receipts to service_role;

create or replace function public.pm_shift_enqueue(p_probe_hash text default null)
returns void language plpgsql security invoker set search_path='' as $$
declare
  nonce text := gen_random_uuid()::text || gen_random_uuid()::text;
  probe boolean := p_probe_hash is not null;
begin
  if probe and p_probe_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid target'; end if;
  delete from public.pm_shift_runs where created_at < now()-interval '14 days';
  delete from public.pm_shift_receipts where day < current_date-14;
  insert into public.pm_shift_runs(slot,ticket,kind,probe_hash)
    values (case when probe then 'probe:1.11-14' else 'scan:'||floor(extract(epoch from now())/900)::bigint end,
      encode(sha256(convert_to(nonce,'UTF8')),'hex'),case when probe then 'probe' else 'scan' end,p_probe_hash)
    on conflict(slot) do nothing;
  if found then
    perform net.http_post(url:='https://reservations.pidgoretskyymaietok.com/api/reservations/shift/run',
      headers:=jsonb_build_object('Content-Type','application/json','Authorization','Shift '||nonce),
      body:='{}'::jsonb,timeout_milliseconds:=50000);
  end if;
end $$;
revoke all on function public.pm_shift_enqueue(text) from public,anon,authenticated,service_role;
select cron.schedule('pmaietok-shift-v1','*/15 * * * *','select public.pm_shift_enqueue();');
notify pgrst,'reload schema';
commit;
