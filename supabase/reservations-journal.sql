-- Additive migration. Existing reservations and payments stay in their original tables.
begin;

create table public.reservation_clients (
  id uuid primary key,
  name text not null check(char_length(name) between 2 and 160),
  phone text not null default '' check(char_length(phone)<=50),
  email text not null default '' check(char_length(email)<=254),
  note text not null default '' check(char_length(note)<=2000),
  version integer not null default 1,
  changed_by text not null,
  updated_at timestamptz not null default now()
);
create table public.reservation_orders (
  id uuid primary key,
  title text not null check(char_length(title) between 2 and 160),
  client_id uuid not null references public.reservation_clients(id),
  service_date date not null,
  status text not null check(status in ('tentative','confirmed','completed','cancelled')),
  total_minor bigint check(total_minor between 0 and 10000000000),
  note text not null default '' check(char_length(note)<=2000),
  version integer not null default 1,
  changed_by text not null,
  updated_at timestamptz not null default now()
);
create index reservation_orders_client on public.reservation_orders(client_id);
create index reservation_orders_date on public.reservation_orders(service_date desc);
create table public.reservation_activity (
  id uuid primary key,
  source text not null check(source in ('internal','online','event','pool','order')),
  source_id uuid not null,
  kind text not null check(kind in ('comment','deposit','refund')),
  amount_minor bigint check(amount_minor between 1 and 10000000000),
  method text check(method in ('cash','card','transfer','other')),
  note text not null default '' check(char_length(note)<=2000),
  actor text not null,
  created_at timestamptz not null default now(),
  check ((kind='comment' and amount_minor is null and method is null and length(btrim(note))>0) or
         (kind in ('deposit','refund') and amount_minor is not null and method is not null))
);
create index reservation_activity_record on public.reservation_activity(source,source_id,created_at desc);
create table public.reservation_client_links (
  source text not null check(source in ('internal','online','event','pool')),
  source_id uuid not null,
  client_id uuid not null references public.reservation_clients(id),
  changed_by text not null,
  created_at timestamptz not null default now(),
  primary key(source,source_id)
);
create index reservation_client_links_client on public.reservation_client_links(client_id);

alter table public.reservation_clients enable row level security;
alter table public.reservation_orders enable row level security;
alter table public.reservation_activity enable row level security;
alter table public.reservation_client_links enable row level security;

revoke all on public.reservation_clients,public.reservation_orders,public.reservation_activity,public.reservation_client_links from public,anon,authenticated;
grant select,insert,update on public.reservation_clients,public.reservation_orders,public.reservation_client_links to service_role;
grant select,insert on public.reservation_activity to service_role;

create view public.reservation_journal with (security_invoker=true) as
with rows as (
  select 'internal'::text as source, e.id, 'Готель'::text as category, e.hotel,
    coalesce(r.display_name,'Номер '||e.room) as title, null::text as code, e.check_in as start_date,
    e.check_out as end_date, e.status::text, array_to_string(e.guests,' + ') as client_name,
    null::text as phone, null::text as email, e.note, null::bigint as total_minor,
    null::bigint as online_paid_minor, null::uuid as client_id
  from public.ops_entries e left join public.ops_rooms r on r.hotel=e.hotel and r.number=e.room
  where e.kind='booking'
  union all
  select 'online',id,'Готель','manor','Номер '||room,code,check_in,check_out,status::text,
    name,phone,null,null,round(amount::numeric*100)::bigint,
    case when paid then round(amount::numeric*100)::bigint end,null
  from public.room_bookings
  union all
  select 'event',id,'Події',null,
    case event_type when 'wedding' then 'Весілля' when 'banquet' then 'Банкет' when 'photo' then 'Фотосесія'
      when 'ceremony' then 'Виїзна церемонія' when 'corporate' then 'Корпоратив' else 'Подія' end
      || case when coalesce(venue,'')='' then '' else ' · '||venue end,
    code,event_date,end_date,status::text,client_name,phone,email,notes,round(price_total::numeric*100)::bigint,
    null,null
  from public.event_bookings
  union all
  select 'pool',id,'Басейн',null,'Шезлонги',code,date,null,status::text,name,phone,null,null,
    round(amount::numeric*100)::bigint,case when paid then round(amount::numeric*100)::bigint end,null
  from public.bookings
  union all
  select 'order',o.id,'Замовлення',null,o.title,null,o.service_date,null,o.status,c.name,c.phone,c.email,o.note,
    o.total_minor,null,c.id
  from public.reservation_orders o join public.reservation_clients c on c.id=o.client_id
)
select rows.source,rows.id,rows.category,rows.hotel,rows.title,rows.code,rows.start_date,rows.end_date,rows.status,
  coalesce(linked.name,rows.client_name) as client_name,coalesce(nullif(linked.phone,''),rows.phone) as phone,
  coalesce(nullif(linked.email,''),rows.email) as email,rows.note,rows.total_minor,rows.online_paid_minor,
  coalesce(rows.client_id,l.client_id) as client_id,
  concat_ws(' ',rows.title,rows.code,rows.client_name,rows.phone,rows.email,linked.name,linked.email,linked.phone) as search_text
from rows
left join public.reservation_client_links l on l.source=rows.source and l.source_id=rows.id
left join public.reservation_clients linked on linked.id=l.client_id;

-- Contacts seen on bookings are indexed without creating new CRM rows or fuzzy-merging names.
create view public.reservation_contacts with (security_invoker=true) as
select source||':'||id::text as id,source,id as source_id,client_name as name,phone,email,note,
  start_date as last_date,search_text,null::integer as version
from public.reservation_journal where client_id is null and nullif(btrim(client_name),'') is not null
union all
select 'client:'||c.id::text,'client',c.id,c.name,c.phone,c.email,c.note,null,
  concat_ws(' ',c.name,c.phone,c.email),c.version
from public.reservation_clients c;

create view public.reservation_timeline with (security_invoker=true) as
select a.id::text,a.source,a.source_id,a.kind,a.note,a.method,a.actor,a.amount_minor,a.created_at,
  concat_ws(' ',a.note,r.search_text) as search_text
from public.reservation_activity a
join public.reservation_journal r on r.source=a.source and r.id=a.source_id
union all
select 'event:'||p.id,'event',p.booking_id,p.kind::text,p.note,p.method,p.taken_by_name,
  round(p.amount::numeric*100)::bigint,p.paid_at,concat_ws(' ',r.search_text,p.note)
from public.event_payments p join public.reservation_journal r on r.source='event' and r.id=p.booking_id
union all
select 'online:'||r.source||':'||r.id,r.source,r.id,'online_paid',null,null,null,r.online_paid_minor,
  case when r.source='online' then o.created_at else b.created_at end,r.search_text
from public.reservation_journal r
left join public.room_bookings o on r.source='online' and o.id=r.id
left join public.bookings b on r.source='pool' and b.id=r.id
where r.online_paid_minor is not null
union all
select 'note:'||r.source||':'||r.id,r.source,r.id,'comment',r.note,null,null,null,
  r.start_date::timestamp at time zone 'Europe/Kyiv',concat_ws(' ',r.search_text,r.note)
from public.reservation_journal r where nullif(btrim(r.note),'') is not null;

revoke all on public.reservation_journal,public.reservation_contacts,public.reservation_timeline from public,anon,authenticated;
grant select on public.reservation_journal,public.reservation_contacts,public.reservation_timeline to service_role;
commit;
