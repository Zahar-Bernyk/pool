-- Adds rate-limiting for the hotel staff PIN gate. No guest data is changed.
begin;
create table if not exists public.ops_pin_limits (
  user_id uuid primary key,
  window_start timestamptz not null,
  attempts integer not null check (attempts > 0)
);
alter table public.ops_pin_limits enable row level security;
revoke all on public.ops_pin_limits from public,anon,authenticated;
grant select,insert,update on public.ops_pin_limits to service_role;

create or replace function public.ops_take_pin_attempt(p_actor uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare n integer; moment timestamptz := clock_timestamp();
begin
  if p_actor is null then return false; end if;
  insert into public.ops_pin_limits as lim(user_id,window_start,attempts) values (p_actor,moment,1)
    on conflict(user_id) do update set
      window_start=case when lim.window_start<=moment-interval '15 minutes' then moment else lim.window_start end,
      attempts=case when lim.window_start<=moment-interval '15 minutes' then 1 else least(lim.attempts+1,6) end
    returning attempts into n;
  return n<=5;
end; $$;
revoke all on function public.ops_take_pin_attempt(uuid) from public,anon,authenticated;
grant execute on function public.ops_take_pin_attempt(uuid) to service_role;
commit;
