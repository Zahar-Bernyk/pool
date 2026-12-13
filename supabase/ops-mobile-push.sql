-- Apply separately from the paused room-confirmation release.
begin;
create table if not exists public.ops_push_devices (
  token text primary key check (token ~ '^[0-9a-f]{32,200}$'),
  staff_email text not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.ops_push_events (
  change_id uuid primary key references public.ops_changes(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.ops_push_devices enable row level security;
alter table public.ops_push_events enable row level security;
revoke all on public.ops_push_devices,public.ops_push_events from public,anon,authenticated;
grant select,insert,update,delete on public.ops_push_devices to service_role;
grant select,insert on public.ops_push_events to service_role;

create or replace view public.ops_push_recipients with (security_invoker=true) as
select d.token
from public.ops_push_devices d
join public.staff_roles s on s.email=d.staff_email
where s.active is true and s.role in ('admin','superadmin')
  and d.updated_at>=now()-interval '90 days';
revoke all on public.ops_push_recipients from public,anon,authenticated;
grant select on public.ops_push_recipients to service_role;
notify pgrst,'reload schema';
commit;
