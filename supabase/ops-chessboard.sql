-- Deploy with the hotel operations release. Does not copy any guest data.
begin;

create table if not exists public.ops_rooms (
  hotel text not null check (hotel in ('manor', 'opal')),
  number integer not null,
  description text not null,
  capacity integer not null check (capacity between 1 and 8),
  primary key (hotel, number)
);

insert into public.ops_rooms (hotel, number, description, capacity) values
  ('manor',21,'Два окремі ліжка',2), ('manor',22,'Двоспальне',2),
  ('manor',23,'Двоспальне + крісло-диван',3), ('manor',24,'Двоспальне',2),
  ('manor',31,'Два окремі ліжка',2), ('manor',32,'Двоспальне + диван',4),
  ('manor',33,'Два окремі ліжка',2), ('manor',34,'Двоспальне',2),
  ('manor',41,'Двоспальне + односпальне',3), ('manor',42,'Двоспальне + крісло-диван',3),
  ('manor',43,'Два окремі ліжка',2), ('manor',44,'Двоспальне',2),
  ('opal',1,'Односпальне окреме',1), ('opal',2,'Двоспальне',2),
  ('opal',3,'Двоспальне',2), ('opal',4,'Двоспальне',2),
  ('opal',5,'Двоспальне + диван',3), ('opal',6,'Двоспальне',2),
  ('opal',7,'Два двоспальні / 2 кімнати',4)
on conflict (hotel,number) do nothing;

create table if not exists public.ops_entries (
  id uuid primary key default gen_random_uuid(),
  hotel text not null,
  room integer not null,
  foreign key (hotel,room) references public.ops_rooms (hotel,number),
  check_in date not null,
  check_out date not null check (check_out > check_in and check_out - check_in <= 370),
  kind text not null check (kind in ('booking','closed')),
  status text not null default 'active' check (status in ('active','cancelled')),
  guests text[] not null default '{}',
  sharing text not null default 'private' check (sharing in ('private','women','men')),
  note text not null default '' check (length(note) <= 1000),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  check ((kind='closed' and cardinality(guests)=0 and sharing='private') or
         (kind='booking' and cardinality(guests) between 1 and 8))
);
create index if not exists ops_entries_active_dates on public.ops_entries (hotel,room,check_in,check_out) where status='active';

create table if not exists public.ops_changes (
  id uuid primary key,
  hotel text not null,
  actor uuid not null,
  action text not null,
  change jsonb not null,
  prior jsonb,
  result jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.ops_ai_quota (
  user_id uuid not null,
  minute timestamptz not null,
  usage integer not null default 1,
  primary key (user_id,minute)
);

alter table public.ops_rooms enable row level security;
alter table public.ops_entries enable row level security;
alter table public.ops_changes enable row level security;
alter table public.ops_ai_quota enable row level security;
revoke all on public.ops_rooms,public.ops_entries,public.ops_changes,public.ops_ai_quota from public,anon,authenticated;
grant select on public.ops_rooms to service_role;
grant select,insert,update on public.ops_entries to service_role;
grant select,insert on public.ops_changes to service_role;
grant select,insert,update,delete on public.ops_ai_quota to service_role;

create or replace function public.ops_take_ai_slot(p_actor uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
  delete from public.ops_ai_quota where minute < date_trunc('minute', now()) - interval '24 hours';
  insert into public.ops_ai_quota as q (user_id,minute) values (p_actor,date_trunc('minute',now()))
    on conflict (user_id,minute) do update set usage=q.usage+1 returning usage into n;
  return n<=8;
end; $$;
revoke all on function public.ops_take_ai_slot(uuid) from public,anon,authenticated;
grant execute on function public.ops_take_ai_slot(uuid) to service_role;

-- A single lock serializes inventory changes with the public booking flow.
create schema if not exists hotel_ops_internal;
revoke all on schema hotel_ops_internal from public,anon,authenticated;
create or replace function hotel_ops_internal.guard_web_booking()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status is distinct from 'active' then return new; end if;
  if TG_OP='UPDATE' then
    if (new.room,new.check_in,new.check_out,new.status) is not distinct from (old.room,old.check_in,old.check_out,old.status) then
      return new;
    end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pidhoretsky.hotel-ops.manor',0));
  if exists (select from public.ops_entries e where e.hotel='manor' and e.room=new.room
             and e.status='active' and e.check_in<new.check_out and e.check_out>new.check_in) then
    raise exception using message='ROOM_TAKEN',errcode='P0001';
  end if;
  return new;
end; $$;
revoke all on function hotel_ops_internal.guard_web_booking() from public,anon,authenticated;
drop trigger if exists ops_guard_web_booking on public.room_bookings;
create trigger ops_guard_web_booking before insert or update of room,check_in,check_out,status
  on public.room_bookings for each row execute function hotel_ops_internal.guard_web_booking();

create or replace function public.ops_apply_change(p_actor uuid,p_hotel text,p_id uuid,p_change jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  a text := p_change->>'action';
  room_no integer := (p_change->>'room')::integer;
  lo date := (p_change->>'check_in')::date;
  hi date := (p_change->>'check_out')::date;
  guests_in text[] := '{}';
  mode text := coalesce(p_change->>'sharing','private');
  remarks text := coalesce(p_change->>'note','');
  item_id uuid := (p_change->>'id')::uuid;
  cap integer;
  old_row public.ops_entries%rowtype;
  blk public.ops_entries%rowtype;
  prior jsonb;
  answer jsonb;
  changed integer := 0;
  replay public.ops_changes%rowtype;
begin
  if p_hotel not in ('manor','opal') or p_actor is null or p_id is null or a not in ('book','edit','cancel','close','open') or a is null then
    raise exception 'OPS_INVALID';
  end if;
  if a='book' then item_id := null; end if;
  perform pg_advisory_xact_lock(hashtextextended('pidhoretsky.hotel-ops.'||p_hotel,0));
  select * into replay from public.ops_changes where id=p_id;
  if found then
    if replay.actor<>p_actor or replay.hotel<>p_hotel or replay.change<>p_change then raise exception 'OPS_INVALID'; end if;
    return replay.result;
  end if;
  if a in ('edit','cancel') then
    select * into old_row from public.ops_entries where id=item_id and hotel=p_hotel and kind='booking' and status='active';
    if not found or old_row.version is distinct from (p_change->>'version')::integer then raise exception 'OPS_STALE'; end if;
    prior := to_jsonb(old_row);
  end if;

  if a='cancel' then
    update public.ops_entries set status='cancelled',version=version+1,updated_at=now() where id=item_id;
    answer := jsonb_build_object('id',item_id,'changed',1);
  else
    select capacity into cap from public.ops_rooms where hotel=p_hotel and number=room_no;
    if cap is null or lo is null or hi is null or hi<=lo or hi-lo>370
       or lo<'2020-01-01'::date or hi>'2100-01-01'::date then raise exception 'OPS_INVALID'; end if;

    if a in ('book','edit') then
      select coalesce(array_agg(btrim(s)),'{}') into guests_in from jsonb_array_elements_text(coalesce(p_change->'guests','[]'::jsonb)) as t(s);
      if cardinality(guests_in) not between 1 and cap or mode not in ('private','women','men')
        or exists(select from unnest(guests_in) g where g is null or length(g) not between 2 and 100)
        or length(remarks)>1000 then raise exception 'OPS_INVALID'; end if;
    end if;

    if a in ('book','edit','close') and p_hotel='manor' then
      if exists(select from public.room_bookings e where e.room=room_no and e.status='active'
        and e.check_in<hi and e.check_out>lo) then
        raise exception 'OPS_WEB_BOOKED';
      end if;
      if a in ('book','edit') and exists(
        select from public.room_closures c cross join lateral generate_series(greatest(c.start_date,lo)::timestamp,least(c.end_date,hi-1)::timestamp,interval '1 day') as dt(day)
        where (c.room is null or c.room=room_no) and c.start_date<hi and c.end_date>=lo
          and (coalesce(cardinality(c.weekdays),0)=0 or extract(dow from dt.day)::int=any(c.weekdays))
      ) then raise exception 'OPS_WEB_CLOSED'; end if;
    end if;

    if a='open' or (a in ('book','edit') and coalesce((p_change->>'reopen')::boolean,false)) then
      for blk in select * from public.ops_entries e where e.hotel=p_hotel and e.room=room_no
                  and e.kind='closed' and e.status='active' and e.check_in<hi and e.check_out>lo for update loop
        update public.ops_entries set status='cancelled',version=version+1,updated_at=now() where id=blk.id;
        if blk.check_in<lo then insert into public.ops_entries(hotel,room,check_in,check_out,kind,note)
          values (p_hotel,room_no,blk.check_in,lo,'closed',blk.note); end if;
        if blk.check_out>hi then insert into public.ops_entries(hotel,room,check_in,check_out,kind,note)
          values (p_hotel,room_no,hi,blk.check_out,'closed',blk.note); end if;
        changed := changed+1;
      end loop;
    end if;

    if a='open' then
      if changed=0 then raise exception 'OPS_NOT_CLOSED'; end if;
      answer := jsonb_build_object('changed',changed);
    end if;

    if a='close' then
      if exists(select from public.ops_entries e where e.hotel=p_hotel and e.room=room_no and e.status='active'
                and e.check_in<hi and e.check_out>lo) then raise exception 'OPS_OVERLAP'; end if;
      insert into public.ops_entries(hotel,room,check_in,check_out,kind,note)
        values(p_hotel,room_no,lo,hi,'closed',remarks) returning id into item_id;
      answer := jsonb_build_object('id',item_id,'changed',1);
    end if;

    if a in ('book','edit') then
      if exists(select from public.ops_entries e where e.hotel=p_hotel and e.room=room_no and e.status='active'
          and e.id is distinct from item_id and e.check_in<hi and e.check_out>lo
          and (e.kind='closed' or e.sharing='private' or mode='private' or e.sharing<>mode)) then
        raise exception 'OPS_SHARING';
      end if;
      if exists(select from generate_series(lo::timestamp,(hi-1)::timestamp,interval '1 day') t(day)
          where cardinality(guests_in)+(select coalesce(sum(cardinality(e.guests)),0) from public.ops_entries e
            where e.hotel=p_hotel and e.room=room_no and e.status='active' and e.kind='booking'
              and e.id is distinct from item_id and e.check_in<=t.day::date and e.check_out>t.day::date)>cap) then
        raise exception 'OPS_CAPACITY';
      end if;
      if exists(select from public.ops_entries e cross join lateral unnest(e.guests) eg(name)
                cross join lateral unnest(guests_in) ig(name) where e.hotel=p_hotel and e.status='active' and e.kind='booking'
                and e.id is distinct from item_id and e.check_in<hi and e.check_out>lo and lower(btrim(eg.name))=lower(btrim(ig.name))) then
        raise exception 'OPS_DUPLICATE';
      end if;
      if a='book' then
        insert into public.ops_entries (hotel,room,check_in,check_out,kind,guests,sharing,note)
          values(p_hotel,room_no,lo,hi,'booking',guests_in,mode,remarks) returning id into item_id;
      else
        update public.ops_entries set room=room_no,check_in=lo,check_out=hi,guests=guests_in,sharing=mode,
            note=remarks,version=version+1,updated_at=now() where id=item_id;
      end if;
      answer := jsonb_build_object('id',item_id,'changed',changed+1);
    end if;
  end if;
  insert into public.ops_changes(id,hotel,actor,action,change,prior,result) values(p_id,p_hotel,p_actor,a,p_change,prior,answer);
  return answer;
end; $$;

revoke all on function public.ops_apply_change(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ops_apply_change(uuid,text,uuid,jsonb) to service_role;
commit;
