-- Run after ops-pin-gate.sql. Add a private login history, without changing bookings.
begin;
create table if not exists public.ops_access_log (
  id uuid primary key,
  actor uuid not null,
  display_name text not null check (char_length(display_name) between 3 and 121),
  logged_in_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.ops_access_log add column if not exists access_role text
  not null default 'viewer' check (access_role in ('viewer','editor'));
create index if not exists ops_access_log_recent on public.ops_access_log (logged_in_at desc);
alter table public.ops_access_log enable row level security;
revoke all on public.ops_access_log from public,anon,authenticated;
grant select,insert,update on public.ops_access_log to service_role;

create or replace function public.ops_role_pin_attempt(
  p_client uuid,p_budget uuid,p_role text,p_session uuid,p_actor uuid,p_name text
) returns text language plpgsql security invoker set search_path='' as $$
declare moment timestamptz;
begin
  if p_client is null or p_budget is null or p_client=p_budget
    or p_session is null or p_actor is null or p_name is null
    or char_length(p_name) not between 3 and 121
    or (p_role is not null and p_role not in ('viewer','editor')) then return 'denied'; end if;

  -- One shared budget covers both PINs, all submitted names and all clients.
  perform pg_advisory_xact_lock(hashtextextended('hotel-ops:shared-pin:' || p_budget::text,0));
  moment:=clock_timestamp();
  if exists(select from public.ops_pin_limits
    where (user_id=p_client and window_start>moment-interval '15 minutes' and attempts>=5)
       or (user_id=p_budget and window_start>moment-interval '1 hour' and attempts>=12)
  ) then return 'limited'; end if;

  if p_role is not null then
    insert into public.ops_access_log(id,actor,display_name,access_role,logged_in_at)
      values(p_session,p_actor,p_name,p_role,moment);
    return 'allowed';
  end if;

  insert into public.ops_pin_limits as lim(user_id,window_start,attempts)
    values(p_client,moment,1),(p_budget,moment,1)
    on conflict(user_id) do update set
      window_start=case when lim.window_start<=moment-case when lim.user_id=p_budget then interval '1 hour' else interval '15 minutes' end
        then moment else lim.window_start end,
      attempts=case when lim.window_start<=moment-case when lim.user_id=p_budget then interval '1 hour' else interval '15 minutes' end
        then 1 else lim.attempts+1 end;
  return 'denied';
end; $$;
revoke all on function public.ops_role_pin_attempt(uuid,uuid,text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.ops_role_pin_attempt(uuid,uuid,text,uuid,uuid,text) to service_role;
commit;
