-- Additive changes. Existing bookings, prices and public booking switches stay unchanged.
begin;

alter table public.room_bookings
  add column if not exists liqpay_waiting boolean not null default false;

-- The PMaietok app reads the legacy booking table directly. Keep guest
-- addresses and delivery state in a separate, server-only table.
create table if not exists public.room_booking_confirmations (
  booking_id uuid primary key references public.room_bookings(id) on delete cascade,
  email text not null check (char_length(email) between 6 and 254),
  started_at timestamptz,
  sent_at timestamptz,
  receipt jsonb
);
alter table public.room_booking_confirmations enable row level security;
revoke all on public.room_booking_confirmations from public,anon,authenticated;
grant select,insert,update on public.room_booking_confirmations to service_role;

-- Use the existing allocation/closure safeguards, and store the address in
-- the same transaction. A failure rolls back the entire reservation.
create or replace function public.create_online_room_booking(
  p_code text, p_name text, p_phone text, p_room integer, p_category text,
  p_check_in date, p_check_out date, p_nights integer, p_guests integer,
  p_extra_bed boolean, p_amount integer, p_email text
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  created jsonb;
  recipient text := btrim(p_email);
begin
  if recipient is null or char_length(recipient) not between 6 and 254
    or recipient !~ '^[^[:space:]@]+@[^[:space:]@.]+(\.[^[:space:]@.]+)+$' then
    raise exception 'BAD_EMAIL';
  end if;
  select to_jsonb(b) into created from public.create_room_booking(
    p_code, p_name, p_phone, p_room, p_category, p_check_in, p_check_out,
    p_nights, p_guests, p_extra_bed, p_amount, false
  ) b;
  if created->>'id' is null then raise exception 'ROOM_NOT_CREATED'; end if;
  insert into public.room_booking_confirmations (booking_id,email)
    values ((created->>'id')::uuid,recipient);
  return created;
end;
$$;

revoke all on function public.create_online_room_booking(text,text,text,integer,text,date,date,integer,integer,boolean,integer,text) from public,anon,authenticated;
grant execute on function public.create_online_room_booking(text,text,text,integer,text,date,date,integer,integer,boolean,integer,text) to service_role;
notify pgrst, 'reload schema';
commit;
