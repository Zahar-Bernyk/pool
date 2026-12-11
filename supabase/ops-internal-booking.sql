-- Internal operations ignore public sales closures. Do not change public booking
-- inventory, existing reservations, staff closures or access grants.
begin;
do $migration$
declare
  definition text;
  public_closure_check constant text := $clause$
      if a in ('book','edit') and exists(
        select from public.room_closures c cross join lateral generate_series(greatest(c.start_date,lo)::timestamp,least(c.end_date,hi-1)::timestamp,interval '1 day') as dt(day)
        where (c.room is null or c.room=room_no) and c.start_date<hi and c.end_date>=lo
          and (coalesce(cardinality(c.weekdays),0)=0 or extract(dow from dt.day)::int=any(c.weekdays))
      ) then raise exception 'OPS_WEB_CLOSED'; end if;$clause$;
begin
  perform pg_advisory_xact_lock(hashtextextended('pidhoretsky.hotel-ops.manor',0));
  definition:=pg_get_functiondef('public.ops_apply_change(uuid,text,uuid,jsonb)'::regprocedure);
  if position('OPS_WEB_BOOKED' in definition)=0 or position('OPS_CAPACITY' in definition)=0 then
    raise exception 'Unexpected hotel operations function. Review before applying.';
  end if;
  if position(public_closure_check in definition)>0 then
    execute replace(definition,public_closure_check,'');
  elsif position('OPS_WEB_CLOSED' in definition)>0 then
    raise exception 'Public closure check changed upstream. Review before applying.';
  end if;
end;
$migration$;
commit;
