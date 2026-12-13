-- Reuse single-change rules for all final placements under the existing inventory lock.
begin;
create or replace function public.ops_apply_batch(
  p_actor uuid,p_hotel text,p_id uuid,p_changes jsonb,p_preview boolean
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item jsonb;
  a text;
  item_id uuid;
  target_ids uuid[] := '{}';
  place integer := 0;
  ans jsonb;
  results jsonb := '[]';
  replay public.ops_changes%rowtype;
  failure text;
begin
  if p_hotel not in ('manor','opal') or p_hotel is null or p_actor is null or p_id is null or p_preview is null
     or p_changes is null or jsonb_typeof(p_changes)<>'array' then raise exception 'OPS_INVALID'; end if;
  if jsonb_array_length(p_changes) not between 1 and 30 then raise exception 'OPS_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pidhoretsky.hotel-ops.'||p_hotel,0));

  select * into replay from public.ops_changes where id=p_id;
  if found then
    if replay.actor<>p_actor or replay.hotel<>p_hotel or replay.action<>'batch' or replay.change<>p_changes
      then raise exception 'OPS_INVALID'; end if;
    return replay.result;
  end if;

  -- Changes to the same booking cannot be merged implicitly.
  for item in select value from jsonb_array_elements(p_changes) loop
    place := place+1;
    a := item->>'action';
    if a is null or a not in ('book','edit','cancel') or item->>'reopen'='true'
      then return jsonb_build_object('ok',false,'row',place,'code','OPS_INVALID'); end if;
    if a in ('edit','cancel') then
      item_id := (item->>'id')::uuid;
      if item_id is null or item_id=any(target_ids) then
        return jsonb_build_object('ok',false,'row',place,'code','OPS_INVALID');
      end if;
      if not exists(select from public.ops_entries where id=item_id and hotel=p_hotel and kind='booking'
        and status='active' and version=(item->>'version')::integer) then
        return jsonb_build_object('ok',false,'row',place,'code','OPS_STALE');
      end if;
      target_ids := array_append(target_ids,item_id);
    end if;
  end loop;

  begin
    -- Release only the old placements, without losing references, versions or audit history.
    -- A transaction makes this temporary state invisible to all other clients.
    update public.ops_entries set status='cancelled' where id=any(target_ids);
    place := 0;
    for item in select value from jsonb_array_elements(p_changes) loop
      place := place+1;
      if item->>'action' in ('edit','cancel') then
        update public.ops_entries set status='active' where id=(item->>'id')::uuid;
      end if;
      ans:=public.ops_apply_change(p_actor,p_hotel,gen_random_uuid(),item);
      results:=results||jsonb_build_array(ans);
    end loop;

    ans:=jsonb_build_object('ok',true,'changed',place,'results',results);
    -- Preview executes the exact same checks and always rolls back all writes, including audit.
    if p_preview then raise sqlstate 'PBO01'; end if;
    insert into public.ops_changes(id,hotel,actor,action,change,prior,result)
      values(p_id,p_hotel,p_actor,'batch',p_changes,null,ans);
    return ans;
  exception
    when sqlstate 'PBO01' then
      return jsonb_build_object('ok',true,'changed',place);
    when raise_exception then
      get stacked diagnostics failure = MESSAGE_TEXT;
      if failure not in ('OPS_WEB_BOOKED','OPS_WEB_CLOSED','OPS_SHARING','OPS_CAPACITY','OPS_DUPLICATE','OPS_STALE','OPS_INVALID')
        then raise; end if;
      return jsonb_build_object('ok',false,'row',place,'code',failure);
  end;
end;
$$;
revoke all on function public.ops_apply_batch(uuid,text,uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.ops_apply_batch(uuid,text,uuid,jsonb,boolean) to service_role;
notify pgrst,'reload schema';
commit;
